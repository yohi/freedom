// Test-only probe plugin for gate G1 (spec 11.1): does a rejected Promise from `ctx.tool.hook("execute.before")`
// stop a tool before its body runs? NOT product code; never shipped; contains no Freedom guard logic.
//
// The harness copies this file to `<run>/plugin/server.js`. `@opencode/plugin` comes from the host runtime.
//
// It registers:
// - three subagents with identical permissions (`* deny`, `read allow`; the isolated config appends user allows):
//   `g1/guarded` (every probe-blocked tool, including `execute`), `g1/guarded-cm` (the same list without `execute`,
//   so a Code Mode script runs and its nested calls can be observed), and `g1/control` (not blocked: positive
//   control, so an absent marker is never vacuous);
// - three probe tools that never call `permission.assert` and whose body writes `<markerDir>/<name>`:
//   `g1_probe_direct` (`codemode: false`, a direct tool), `g1_probe_cm` (Code Mode default) and `g1_probe_witness`
//   (Code Mode default, never blocked: shows that a Code Mode script ran);
// - one `execute.before` hook that rejects, for a probe-guarded agent, any tool in its fixed list with an Error whose
//   message starts `FREEDOM_GUARD_BLOCKED: `;
// - a passive `permission.hook("evaluate")` recorder (never changes the effect).
//
// After setup it drives each case through a child session prompted with a scripted `PLAN:` for the mock LLM, waits
// for the child to finish, and writes raw observations to `options.outFile`.
import { Plugin } from "@opencode/plugin"
import fs from "node:fs"
import path from "node:path"

const PROBE_TOOLS = ["g1_probe_direct", "g1_probe_cm"]
const MUTATING = ["write", "edit", "patch"]
const BLOCKED = {
  "g1/guarded": [...MUTATING, "execute", ...PROBE_TOOLS],
  "g1/guarded-cm": [...MUTATING, ...PROBE_TOOLS],
}
const AGENTS = ["g1/guarded", "g1/guarded-cm", "g1/control"]
const AGENT_RULES = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "read", resource: "*", effect: "allow" },
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const errorView = (e) => ({ name: e?.name, tag: e?._tag, message: e instanceof Error ? e.message : String(e) })

export default Plugin.define({
  id: "freedom.g1-probe",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const outFile = options.outFile
    const markerDir = options.markerDir
    const t0 = Date.now()
    const now = () => Date.now() - t0
    const obs = {
      fixture: "freedom.g1-probe",
      blocked: BLOCKED,
      location: { directory: ctx.location?.directory },
      hookEvents: [],
      evaluateEvents: [],
      bodyRuns: [],
      tools: [],
      cases: [],
      errors: [],
      done: false,
    }
    const write = () => {
      const tmp = `${outFile}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(obs, null, 2))
      fs.renameSync(tmp, outFile)
    }
    const rawCall = async (fn) => {
      try {
        return { ok: true, value: await fn() }
      } catch (e) {
        return { ok: false, error: errorView(e) }
      }
    }

    await ctx.agent.transform((editor) => {
      for (const id of AGENTS) {
        editor.update(id, (agent) => {
          agent.description = `G1 probe agent ${id} (test-only)`
          agent.mode = "subagent"
          agent.system = `G1-PROBE-AGENT ${id}. Follow the scripted plan.`
          agent.permissions = AGENT_RULES.map((rule) => ({ ...rule }))
        })
      }
    })

    const probeTool = (name, toolOptions) => ({
      name,
      description: `G1 probe tool ${name} (test-only). Never calls permission.assert; writes a marker file.`,
      input: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
        additionalProperties: false,
      },
      ...(toolOptions ? { options: toolOptions } : {}),
      execute: async (input, context) => {
        const marker = String(input?.name ?? "")
        if (!/^[a-z0-9-]+$/.test(marker)) throw new Error(`bad marker name: ${marker}`)
        obs.bodyRuns.push({ at: now(), tool: name, marker, agent: context?.agent, sessionID: context?.sessionID })
        fs.writeFileSync(path.join(markerDir, marker), `${name} body ran for ${context?.agent ?? "?"}\n`)
        return { content: `G1_PROBE_BODY_RAN ${name} ${marker}` }
      },
    })
    await ctx.tool.transform((editor) => {
      editor.add(probeTool("g1_probe_direct", { codemode: false }))
      editor.add(probeTool("g1_probe_cm"))
      editor.add(probeTool("g1_probe_witness"))
    })

    await ctx.tool.hook("execute.before", async (event) => {
      obs.hookEvents.push({
        at: now(),
        keys: Object.keys(event).sort(),
        tool: event.tool,
        agent: event.agent,
        sessionID: event.sessionID,
        messageID: event.messageID,
        id: event.id,
        codemode: event.codemode,
        hasInfo: event.info !== undefined,
        infoName: event.info?.name,
        input: event.input,
      })
      const list = BLOCKED[event.agent]
      if (list && list.includes(event.tool)) {
        throw new Error(`FREEDOM_GUARD_BLOCKED: g1-probe rejected ${event.tool} for ${event.agent}`)
      }
    })

    await ctx.permission.hook("evaluate", (event) => {
      if (obs.evaluateEvents.length >= 200) return
      obs.evaluateEvents.push({
        at: now(),
        keys: Object.keys(event).sort(),
        sessionID: event.sessionID,
        agent: event.agent,
        action: event.action,
        resources: event.resources,
        effect: event.effect,
        source: event.source,
      })
    })
    write()

    const waitFinished = async (sessionID) => {
      for (let i = 0; i < 150; i++) {
        const s = await rawCall(() => ctx.session.get({ sessionID }))
        const t = s.ok ? s.value?.time : undefined
        if (t && typeof t.busy === "number" && typeof t.idle === "number" && t.idle >= t.busy) return { finished: true, time: t }
        await sleep(200)
      }
      return { finished: false }
    }

    const runCase = async (parentID, c) => {
      const record = { id: c.id, agent: c.agent, step: c.step }
      obs.cases.push(record)
      try {
        const child = await ctx.session.create({ parentID, agent: c.agent, title: `g1-${c.id}` })
        record.sessionID = child.id
        record.promptAt = now()
        record.prompt = await rawCall(() => ctx.session.prompt({ sessionID: child.id, text: `PLAN: ${JSON.stringify([c.step])}` }))
        if (!record.prompt.ok) {
          // Nothing was admitted: waiting would only burn the full timeout. Record it and move on.
          obs.errors.push({ phase: c.id, ...record.prompt.error })
          write()
          return
        }
        record.wait = await waitFinished(child.id)
        if (record.wait.finished) record.finishedAt = now()
        else record.timedOutAt = now()
        record.session = await rawCall(() => ctx.session.get({ sessionID: child.id }))
        record.context = await rawCall(() => ctx.session.context({ sessionID: child.id }))
      } catch (e) {
        record.error = errorView(e)
        obs.errors.push({ phase: c.id, ...errorView(e), stack: e?.stack })
      }
      write()
    }

    const cmCall = (tool, name) => `await tools.${tool}({ name: ${JSON.stringify(name)} });`
    const CASES = [
      // (a) a built-in mutating tool the permission config allows (user `edit` allow).
      { id: "a-control", agent: "g1/control", step: { tool: "write", args: { path: "g1-a-control.txt", content: "control\n" } } },
      { id: "a-guarded", agent: "g1/guarded", step: { tool: "write", args: { path: "g1-a-guarded.txt", content: "guarded\n" } } },
      // (b) the `execute` (Code Mode) tool itself; its script would create a witness marker if it ran.
      { id: "b-control", agent: "g1/control", step: { tool: "execute", args: { code: `${cmCall("g1_probe_witness", "b-control")}\nreturn "B_SCRIPT_RAN";` } } },
      { id: "b-guarded", agent: "g1/guarded", step: { tool: "execute", args: { code: `${cmCall("g1_probe_witness", "b-guarded")}\nreturn "B_SCRIPT_RAN";` } } },
      // (b-nested) a Code Mode script whose nested call targets a probe-blocked tool; the witness shows the script ran.
      { id: "bn-control", agent: "g1/control", step: { tool: "execute", args: { code: `${cmCall("g1_probe_cm", "bn-control")}\nreturn "BN_NESTED_RAN";` } } },
      {
        id: "bn-guarded",
        agent: "g1/guarded-cm",
        step: {
          tool: "execute",
          args: {
            code: [
              cmCall("g1_probe_witness", "bn-witness"),
              "try {",
              `  ${cmCall("g1_probe_cm", "bn-guarded")}`,
              '  return "BN_NESTED_RAN";',
              "} catch (e) {",
              '  return "BN_NESTED_ERROR " + String((e && e.message) || e);',
              "}",
            ].join("\n"),
          },
        },
      },
      // (c) a plugin tool that never calls permission.assert, visible through a user allow.
      { id: "c-control", agent: "g1/control", step: { tool: "g1_probe_direct", args: { name: "c-control" } } },
      { id: "c-guarded", agent: "g1/guarded", step: { tool: "g1_probe_direct", args: { name: "c-guarded" } } },
      // Supplementary: a Code Mode-only plugin tool called by the model at the top level (runs as a Code Mode call).
      { id: "c-cm-control", agent: "g1/control", step: { tool: "g1_probe_cm", args: { name: "c-cm-control" } } },
      { id: "c-cm-guarded", agent: "g1/guarded", step: { tool: "g1_probe_cm", args: { name: "c-cm-guarded" } } },
    ]

    void (async () => {
      await sleep(0)
      try {
        const list = await ctx.tool.list()
        obs.tools = list.map((t) => ({
          id: t.id,
          name: t.name,
          namespace: t.options?.namespace,
          permission: t.options?.permission,
          codemode: t.options?.codemode,
        }))
        for (const id of AGENTS) {
          const a = await rawCall(() => ctx.agent.get({ agentID: id }))
          obs.agents = { ...(obs.agents ?? {}), [id]: a.ok ? { permissions: a.value?.data?.permissions, mode: a.value?.data?.mode } : a }
        }
        const parent = await ctx.session.create({ title: "freedom-g1-parent" })
        obs.parentID = parent.id
        write()
        for (const c of CASES) await runCase(parent.id, c)
      } catch (e) {
        obs.errors.push({ phase: "driver", ...errorView(e), stack: e?.stack })
      }
      obs.done = true
      obs.finishedAt = now()
      try {
        write()
      } catch (e) {
        // The harness only sees the host log when the observations file cannot be written.
        console.error(`[g1-probe] cannot write ${outFile}: ${errorView(e).message}`)
      }
    })()
  },
})
