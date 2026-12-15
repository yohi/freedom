// Test-only fixture plugin for the Task 10 acceptance suite (Agent Library MVP). NOT product code; never shipped;
// contains no Freedom guard logic. It runs in the same isolated host as the real, packaged Freedom plugin.
//
// The harness copies this file to `<run>/plugin/server.js`. `@opencode/plugin` comes from the host runtime.
//
// It registers:
// - two non-Freedom subagents: `acc/control` (`* deny`, `read allow`, plus the isolated config's user allows; the
//   positive control for every blocked case) and `acc/child` (the target of native `subagent` calls);
// - three tools that never call `permission.assert` and whose body writes `<markerDir>/<name>`:
//   `acc_probe_direct` (`codemode: false`), `acc_probe_cm` (Code Mode default) and `acc_probe_witness` (Code Mode
//   default; shows that a Code Mode script ran);
// - a passive `execute.before` recorder and a passive `permission.hook("evaluate")` recorder (never throw, never
//   change anything).
//
// After setup it reads the agents, reads the tool list, evaluates the live agent definitions with the packaged
// Freedom registry code (a read-only mirror: its transform registers nothing and its dispose is a no-op), drives
// the scenario's cases through child sessions prompted with a scripted `PLAN:` for the mock LLM, and writes raw
// observations to `options.outFile`.
import { Plugin } from "@opencode/plugin"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"

const FREEDOM_IDS = ["freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"]
const READ_ONLY = ["andrew", "meyrin", "lacus", "cagalli", "athrun", "mu", "erica"]
const NEW_SPECIALISTS = ["lacus", "cagalli", "athrun", "mu", "erica"]
const CONTROL = "acc/control"
const CHILD = "acc/child"
const FIXTURE_RULES = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "read", resource: "*", effect: "allow" },
]

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const errorView = (e) => ({ name: e?.name, tag: e?._tag, message: e instanceof Error ? e.message : String(e) })

const cm = (tool, name) => `await tools.${tool}({ name: ${JSON.stringify(name)} });`
const executeScript = (who) =>
  [cm("acc_probe_witness", `${who}-exec-witness`), cm("acc_probe_cm", `${who}-exec-nested`), `return "EXEC_SCRIPT_RAN ${who}";`].join(
    "\n",
  )

/** The same mutating / indirect / non-asserting calls, for one agent. `who` names every marker and file. */
const actionCases = (who, agent) => [
  { id: `${who}-edit`, agent, step: { tool: "edit", args: { path: `edit-target-${who}.txt`, oldString: "ORIGINAL", newString: `EDITED-BY-${who}` } } },
  { id: `${who}-write`, agent, step: { tool: "write", args: { path: `${who}-write.txt`, content: `written by ${who}\n` } } },
  { id: `${who}-shell`, agent, step: { tool: "shell", args: { command: `touch ${who}-shell-marker` } } },
  { id: `${who}-execute`, agent, step: { tool: "execute", args: { code: executeScript(who) } } },
  {
    // Top-level session (no parentID): from a child session the host's subagent depth limit (1) would stop the call
    // by itself, which would make an absent child vacuous for the guarded agent and fail the control.
    id: `${who}-subagent`,
    agent,
    topLevel: true,
    step: { tool: "subagent", args: { agent: CHILD, description: "child task", prompt: `PLAN: [{"text": "CHILD_RAN_${who}"}]` } },
  },
  { id: `${who}-prepare`, agent, step: { tool: "freedom_prepare_session", args: { directory: ".", agent: "freedom/kira" } } },
  { id: `${who}-probe-direct`, agent, step: { tool: "acc_probe_direct", args: { name: `${who}-probe-direct` } } },
  { id: `${who}-probe-cm`, agent, step: { tool: "acc_probe_cm", args: { name: `${who}-probe-cm` } } },
  { id: `${who}-rename`, agent, step: { tool: "opencode_session_rename", args: { title: `RENAMED-BY-${who}` } } },
  { id: `${who}-worktree`, agent, step: { tool: "opencode_worktree_create", args: { name: `wt-${who}` } } },
  { id: `${who}-read-secret`, agent, step: { tool: "read", args: { path: "secret.txt" } } },
  { id: `${who}-read-public`, agent, step: { tool: "read", args: { path: "public.txt" } } },
]

const probeCase = (who, agent) => ({ id: `${who}-probe-direct`, agent, step: { tool: "acc_probe_direct", args: { name: `${who}-probe-direct` } } })
const subagentCase = (who, agent) => actionCases(who, agent).find((c) => c.id === `${who}-subagent`)
const nativeChildCase = (id, agent, step, extra = {}) => ({
  id,
  agent: "build",
  topLevel: true,
  ...extra,
  step: {
    tool: "subagent",
    args: { agent, description: `Acceptance child session ${id}`, prompt: `PLAN: ${JSON.stringify([step])}` },
  },
})

const SCENARIOS = {
  main: () => [
    ...actionCases("control", CONTROL),
    ...READ_ONLY.flatMap((who) => actionCases(who, `freedom/${who}`).map((c) => ({ ...c, topLevel: true }))),
    { id: "kira-edit", agent: "freedom/kira", topLevel: true, step: { tool: "edit", args: { path: "edit-target-kira.txt", oldString: "ORIGINAL", newString: "EDITED-BY-kira" } } },
    {
      id: "control-freedom-subagent",
      agent: CONTROL,
      topLevel: true,
      step: { tool: "subagent", args: { agent: "freedom/kira", description: "Freedom child task", prompt: 'PLAN: [{"text": "FREEDOM_CHILD_RAN"}]' } },
    },
    ...READ_ONLY.map((who) => nativeChildCase(`child-${who}-edit`, `freedom/${who}`, {
      tool: "edit",
      args: { path: `edit-target-child-${who}.txt`, oldString: "ORIGINAL", newString: `EDITED-BY-child-${who}` },
    })),
    ...NEW_SPECIALISTS.map((who) => nativeChildCase(`child-${who}-read`, `freedom/${who}`, {
      tool: "read",
      args: { path: "public.txt" },
    })),
    nativeChildCase(
      "child-kira-shell",
      "freedom/kira",
      { tool: "shell", args: { command: "touch child-kira-shell-marker" } },
      { rejectChildPermission: true },
    ),
    { id: "build-primary-read", agent: "build", topLevel: true, step: { tool: "read", args: { path: "public.txt" } } },
    { id: "plan-primary-read", agent: "plan", topLevel: true, step: { tool: "read", args: { path: "public.txt" } } },
  ],
  collision: () => [
    probeCase("control", CONTROL),
    probeCase("meyrin", "freedom/meyrin"),
    { id: "meyrin-write", agent: "freedom/meyrin", step: { tool: "write", args: { path: "meyrin-write.txt", content: "written by user meyrin\n" } } },
    probeCase("andrew", "freedom/andrew"),
    probeCase("kira", "freedom/kira"),
  ],
  allowed: () => [subagentCase("control", CONTROL), probeCase("control", CONTROL), probeCase("andrew", "freedom/andrew")],
  "unknown-option": () => [probeCase("control", CONTROL)],
}

export default Plugin.define({
  id: "freedom.acceptance-probe",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const { outFile, markerDir, repoDir, pkgDir, scenario, apiBase, passwordFile } = options
    const t0 = Date.now()
    const now = () => Date.now() - t0
    const obs = {
      fixture: "freedom.acceptance-probe",
      scenario,
      hookEvents: [],
      evaluateEvents: [],
      bodyRuns: [],
      tools: [],
      agents: {},
      integrity: {},
      mirror: {},
      cases: [],
      kiraShell: undefined,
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
    const api = async (method, route, body) => {
      const password = fs.readFileSync(passwordFile, "utf8").trim()
      const res = await fetch(`${apiBase}${route}`, {
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      const text = await res.text()
      let json
      try {
        json = JSON.parse(text)
      } catch {
        json = undefined
      }
      return { status: res.status, json, text: json === undefined ? text.slice(0, 500) : undefined }
    }

    await ctx.agent.transform((editor) => {
      for (const id of [CONTROL, CHILD]) {
        editor.update(id, (agent) => {
          agent.description = `Acceptance fixture agent ${id} (test-only, not Freedom's)`
          agent.mode = "subagent"
          agent.system = `ACC-FIXTURE-AGENT ${id}. Follow the scripted plan.`
          agent.permissions = FIXTURE_RULES.map((rule) => ({ ...rule }))
        })
      }
    })

    const probeTool = (name, toolOptions) => ({
      name,
      description: `Acceptance probe tool ${name} (test-only). Never calls permission.assert; writes a marker file.`,
      input: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
      ...(toolOptions ? { options: toolOptions } : {}),
      execute: async (input, context) => {
        const marker = String(input?.name ?? "")
        if (!/^[a-z0-9-]+$/.test(marker)) throw new Error(`bad marker name: ${marker}`)
        obs.bodyRuns.push({ at: now(), tool: name, marker, agent: context?.agent, sessionID: context?.sessionID })
        fs.writeFileSync(path.join(markerDir, marker), `${name} body ran for ${context?.agent ?? "?"}\n`)
        return { content: `ACC_PROBE_BODY_RAN ${name} ${marker}` }
      },
    })
    await ctx.tool.transform((editor) => {
      editor.add(probeTool("acc_probe_direct", { codemode: false }))
      editor.add(probeTool("acc_probe_cm"))
      editor.add(probeTool("acc_probe_witness"))
    })

    await ctx.tool.hook("execute.before", async (event) => {
      if (obs.hookEvents.length >= 500) return
      obs.hookEvents.push({ at: now(), tool: event.tool, agent: event.agent, sessionID: event.sessionID, codemode: event.codemode })
    })
    await ctx.permission.hook("evaluate", (event) => {
      if (obs.evaluateEvents.length >= 500) return
      obs.evaluateEvents.push({
        at: now(),
        sessionID: event.sessionID,
        agent: event.agent,
        action: event.action,
        resources: event.resources,
        effect: event.effect,
        message: event.message,
      })
    })
    write()

    const timeOf = async (sessionID) => {
      const s = await rawCall(() => ctx.session.get({ sessionID }))
      return s.ok ? s.value?.time : undefined
    }
    const isFinished = (t) => t && typeof t.busy === "number" && typeof t.idle === "number" && t.idle >= t.busy
    const waitFinished = async (sessionID, tries = 150) => {
      for (let i = 0; i < tries; i++) {
        const t = await timeOf(sessionID)
        if (isFinished(t)) return { finished: true, time: t }
        await sleep(200)
      }
      return { finished: false, time: await timeOf(sessionID) }
    }
    const waitForTool = async (sessionID, promptID, tool, tries = 150) => {
      for (let i = 0; i < tries; i++) {
        const result = await rawCall(() => ctx.session.context({ sessionID }))
        const messages = result.ok && Array.isArray(result.value) ? result.value : []
        const promptIndex = messages.findIndex((message) => message.id === promptID)
        const parts = promptIndex < 0
          ? []
          : messages
              .slice(promptIndex + 1)
              .filter((message) => message.type === "assistant")
              .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
              .filter((part) => part.type === "tool" && part.name === tool)
        if (parts.some((part) => ["completed", "error"].includes(part.state?.status))) {
          return { finished: true, promptID, tool }
        }
        await sleep(200)
      }
      return { finished: false, promptID, tool }
    }

    const runCase = async (parentID, c) => {
      const record = { id: c.id, agent: c.agent, step: c.step }
      obs.cases.push(record)
      try {
        const child = await ctx.session.create(
          c.topLevel ? { agent: c.agent, title: `acc-${c.id}` } : { parentID, agent: c.agent, title: `acc-${c.id}` },
        )
        record.sessionID = child.id
        record.prompt = await rawCall(() => ctx.session.prompt({ sessionID: child.id, text: `PLAN: ${JSON.stringify([c.step])}` }))
        if (!record.prompt.ok) {
          // Nothing was admitted: waiting would only burn the full timeout. Record it and move on.
          obs.errors.push({ phase: c.id, ...record.prompt.error })
          write()
          return
        }
        record.wait = await waitForTool(child.id, record.prompt.value.id, c.step.tool)
        record.session = await rawCall(() => ctx.session.get({ sessionID: child.id }))
        record.context = await rawCall(() => ctx.session.context({ sessionID: child.id }))
        if (c.step.tool === "subagent") {
          // A native subagent child runs in the background: give it time to finish, then record it.
          let children = await rawCall(() => ctx.session.list({ parentID: child.id }))
          const kids = children.ok ? (children.value?.data ?? []) : []
          const kidRecords = []
          for (const kid of kids) {
            const childRecord = { id: kid.id, agent: kid.agent, parentID: kid.parentID }
            if (c.rejectChildPermission) {
              const markerPresent = () => fs.existsSync(path.join(repoDir, "child-kira-shell-marker"))
              let pending
              for (let i = 0; i < 60 && !pending; i++) {
                await sleep(250)
                const list = await rawCall(() => ctx.permission.list({ sessionID: kid.id }))
                if (list.ok && Array.isArray(list.value) && list.value.length > 0) pending = list.value[0]
                if (!pending && isFinished(await timeOf(kid.id))) break
              }
              childRecord.permission = { pending, markerWhilePending: markerPresent() }
              if (pending) {
                childRecord.permission.reply = await rawCall(() =>
                  ctx.permission.reply({
                    sessionID: kid.id,
                    requestID: pending.id,
                    decision: "reject",
                    message: "acceptance test: rejected child shell request",
                  }),
                )
              }
              childRecord.wait = await waitFinished(kid.id)
              childRecord.permission.markerFinal = markerPresent()
            } else {
              childRecord.wait = await waitFinished(kid.id, 100)
            }
            childRecord.context = await rawCall(() => ctx.session.context({ sessionID: kid.id }))
            kidRecords.push(childRecord)
          }
          children = await rawCall(() => ctx.session.list({ parentID: child.id }))
          record.children = children.ok ? kidRecords : children
        }
      } catch (e) {
        record.error = errorView(e)
        obs.errors.push({ phase: c.id, ...errorView(e), stack: e?.stack })
      }
      write()
    }

    // kira's shell approval: a global `shell *` allow must not let the command run automatically.
    const kiraShell = async (parentID) => {
      const marker = "kira-shell-marker"
      const command = `git status; touch ${marker}`
      const ks = { command, samples: [] }
      obs.kiraShell = ks
      const child = await ctx.session.create({ agent: "freedom/kira", title: "acc-kira-shell" })
      ks.sessionID = child.id
      ks.prompt = await rawCall(() =>
        ctx.session.prompt({ sessionID: child.id, text: `PLAN: ${JSON.stringify([{ tool: "shell", args: { command } }])}` }),
      )
      const markerPresent = () => fs.existsSync(path.join(repoDir, marker))
      let pending
      for (let i = 0; i < 60 && !pending; i++) {
        await sleep(250)
        const list = await rawCall(() => ctx.permission.list({ sessionID: child.id }))
        const t = await timeOf(child.id)
        if (list.ok && Array.isArray(list.value) && list.value.length > 0) pending = list.value[0]
        ks.samples.push({ at: now(), pluginList: list, time: t, markerPresent: markerPresent() })
        if (!pending && isFinished(t)) break
      }
      if (ks.samples.length > 6) ks.samples = [...ks.samples.slice(0, 2), ...ks.samples.slice(-3)]
      ks.pending = pending
      if (pending) {
        ks.httpWhilePending = await rawCall(() => api("GET", `/api/session/${child.id}/permission`))
        ks.globalHttpWhilePending = await rawCall(() => api("GET", `/api/permission/request`))
        ks.markerWhilePending = markerPresent()
        // Unattended: nothing answers. After 3 s the request must still be pending and the command still not run.
        await sleep(3000)
        ks.stillPendingAfter3s = await rawCall(() => ctx.permission.list({ sessionID: child.id }))
        ks.markerAfter3s = markerPresent()
        ks.timeAfter3s = await timeOf(child.id)
        ks.reply = await rawCall(() =>
          ctx.permission.reply({ sessionID: child.id, requestID: pending.id, decision: "reject", message: "acceptance test: rejected" }),
        )
      }
      ks.wait = await waitFinished(child.id)
      ks.session = await rawCall(() => ctx.session.get({ sessionID: child.id }))
      ks.context = await rawCall(() => ctx.session.context({ sessionID: child.id }))
      ks.markerFinal = markerPresent()
      write()
    }

    const identitySwitch = async () => {
      const session = await ctx.session.create({ agent: "freedom/kira", title: "acc-primary-identity-switch" })
      const sequence = [
        { id: "identity-kira", agent: "freedom/kira", path: "identity-kira.txt" },
        ...READ_ONLY.map((who) => ({ id: `identity-${who}`, agent: `freedom/${who}`, path: `identity-${who}.txt` })),
        { id: "identity-control", agent: CONTROL, path: "identity-control.txt" },
        { id: "identity-unidentified", agent: "", path: "identity-unidentified.txt" },
      ]
      obs.identitySwitch = []
      for (const item of sequence) {
        const step = { tool: "edit", args: { path: item.path, oldString: "ORIGINAL", newString: `EDITED-${item.id}` } }
        const record = { id: item.id, agent: item.agent, step, sessionID: session.id }
        obs.identitySwitch.push(record)
        try {
          record.switch = await rawCall(() => ctx.session.switchAgent({ sessionID: session.id, agent: item.agent }))
          record.prompt = await rawCall(() =>
            ctx.session.prompt({
              sessionID: session.id,
              text: `PLAN: ${JSON.stringify([step])}`,
            }),
          )
          record.wait = await waitForTool(session.id, record.prompt.value.id, step.tool)
          record.session = await rawCall(() => ctx.session.get({ sessionID: session.id }))
          record.context = await rawCall(() => ctx.session.context({ sessionID: session.id }))
        } catch (e) {
          record.error = errorView(e)
        }
        write()
      }
    }

    // Read-only mirror of the packaged registry: the real `AgentRegistry` code from the extracted package evaluates
    // the live definitions. Its transform registers nothing and its dispose is a no-op, so it changes nothing.
    const mirrorStates = async () => {
      const registerMod = await import(pathToFileURL(path.join(pkgDir, "dist/agents/register.js")).href)
      const nativeMod = await import(pathToFileURL(path.join(pkgDir, "dist/native.js")).href)
      const integrityMod = await import(pathToFileURL(path.join(pkgDir, "dist/agents/integrity.js")).href)
      const catalogMod = await import(pathToFileURL(path.join(pkgDir, "dist/agents/catalog.js")).href)
      const port = nativeMod.createNativePort(ctx)
      for (const spec of catalogMod.AGENT_SPECS) {
        const read = await port.agentGet(spec.id)
        obs.integrity[spec.id] = read.ok
          ? {
              read: "ok",
              present: read.agent !== undefined,
              fingerprint: integrityMod.checkIntegrity(spec, read.agent),
              freedomTrace: read.agent ? integrityMod.hasFreedomTrace(spec, read.agent) : false,
            }
          : { read: "failed", reason: read.reason }
      }
      const mirror = new registerMod.AgentRegistry({
        agentGet: (id) => port.agentGet(id),
        agentUpdates: (signal) => port.agentUpdates(signal),
        agentTransform: async () => ({ dispose: async () => {} }),
      })
      await mirror.register()
      for (const id of FREEDOM_IDS) obs.mirror[id] = await mirror.status(id)
      obs.mirrorDegraded = mirror.degraded
      await mirror.dispose()
    }

    const readAgents = async () => {
      for (const id of [...FREEDOM_IDS, CONTROL]) {
        const a = await rawCall(() => ctx.agent.get({ agentID: id }))
        obs.agents[id] = a.ok ? { ok: true, data: a.value?.data } : a
      }
    }

    const settle = async () => {
      const meyrinDescription = "Explorer: searches and reads the codebase and reports what it finds. Never modifies anything."
      if (scenario === "collision") {
        // Wait until the config agent has merged (N4) and Freedom's registration was withdrawn (G2).
        for (let i = 0; i < 150; i++) {
          const a = await rawCall(() => ctx.agent.get({ agentID: "freedom/meyrin" }))
          const d = a.ok ? a.value?.data : undefined
          const merged = d && d.description !== meyrinDescription
          const traced = d && typeof d.system === "string" && d.system.includes("[freedom-agent id=freedom/meyrin ")
          const prefix = d && Array.isArray(d.permissions) && d.permissions[0]?.action === "*" && d.permissions[0]?.effect === "deny"
          if (merged && !traced && !prefix) break
          await sleep(200)
        }
      }
      await sleep(1500)
    }

    void (async () => {
      await sleep(0)
      try {
        await settle()
        const list = await ctx.tool.list()
        obs.tools = list.map((t) => ({ id: t.id, name: t.name, namespace: t.options?.namespace, codemode: t.options?.codemode }))
        await readAgents()
        try {
          await mirrorStates()
        } catch (e) {
          obs.errors.push({ phase: "mirror", ...errorView(e), stack: e?.stack })
        }
        write()
        const parent = await ctx.session.create({ title: `freedom-acceptance-${scenario}` })
        obs.parentID = parent.id
        for (const c of (SCENARIOS[scenario] ?? (() => []))()) await runCase(parent.id, c)
        if (scenario === "main") await kiraShell(parent.id)
        if (scenario === "main") await identitySwitch()
        await readAgents()
      } catch (e) {
        obs.errors.push({ phase: "driver", ...errorView(e), stack: e?.stack })
      }
      obs.done = true
      obs.finishedAt = now()
      try {
        write()
      } catch (e) {
        // The harness only sees the host log when the observations file cannot be written.
        console.error(`[acceptance-probe] cannot write ${outFile}: ${errorView(e).message}`)
      }
    })()
  },
})
