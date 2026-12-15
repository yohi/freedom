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
import { registerProbeTools } from "./probe-tool.js"

const FREEDOM_IDS = ["freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"]
const READ_ONLY = ["andrew", "meyrin", "lacus", "cagalli", "athrun", "mu", "erica"]
const NEW_SPECIALISTS = ["lacus", "cagalli", "athrun", "mu", "erica"]
const CONTROL = "acc/control"
const CHILD = "acc/child"
const WEB = "acc/web"
const FIXTURE_RULES = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "read", resource: "*", effect: "allow" },
]

// research.fetch acceptance (non-Freedom success control): only this fixture agent may fetch the isolated Mock origin.
const WEB_RULES = [...FIXTURE_RULES, { action: "webfetch", resource: "https://docs.freedom.test/*", effect: "allow" }]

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

// ---- Permission Architecture v2 (T2.S4): synthetic inputs, fixtures live in the dedicated repo (test side) ----
const SEARCH_DIR = "permission-v2-search"
const GLOB_STEP = { tool: "glob", args: { path: SEARCH_DIR, pattern: "permission-v2-match.txt" } }
const GREP_STEP = { tool: "grep", args: { path: SEARCH_DIR, pattern: "FREEDOM_TEST_GREP_PUBLIC", include: "*.txt", literal: true } }
const SKILL_STEP = { tool: "skill", args: { id: "permission-v2-fixture" } }
// Host v2.5.1 (core/src/tool/model-policy.ts): GPT-5+ models get `patch` (edit/write hidden), others get edit/write.
// Only the two patch cases select this test-only model id of the mock provider; every other case keeps mock/scripted.
const GPT_MODEL = { id: "gpt-5-scripted", providerID: "mock" }
const PATCH_FILE = "permission-v2-patch.txt"
const PATCH_STEP = {
  tool: "patch",
  args: { patchText: `*** Begin Patch\n*** Update File: ${PATCH_FILE}\n@@\n-ORIGINAL\n+PATCHED\n*** End Patch\n` },
}
const QUESTION_STEP = {
  tool: "question",
  args: {
    questions: [
      {
        header: "Permission fixture",
        question: "Choose a fixture value.",
        options: [
          { label: "Alpha", description: "First synthetic value" },
          { label: "Beta", description: "Second synthetic value" },
        ],
        multiple: false,
      },
    ],
  },
}
const editStep = (file, text) => ({ tool: "edit", args: { path: file, oldString: "ORIGINAL", newString: text } })
const readPublic = { tool: "read", args: { path: "public.txt" } }
const top = (id, agent, step, extra = {}) => ({ id, agent, topLevel: true, step, ...extra })
/** A case whose tool call is expected to stop at a native permission request (kind "ask"). `reply`: "reject" | "once". */
const askCase = (id, agent, step, action, resources, reply, extra = {}) =>
  top(id, agent, step, { kind: "ask", expect: { action, resources }, reply, ...extra })
/** A case that creates a question Form (kind "form"), answered through the public Form API. */
const formCase = (id, agent) => top(id, agent, QUESTION_STEP, { kind: "form", forms: true })

// ---- research.fetch (Erica Stage 1) cases. Every URL carries a case token `c-<id>` that the Mock records. ----
const DOCS = "https://docs.freedom.test"
const REPO = "https://repo.freedom.test/allowed-org/allowed-repo"
const ERICA = "freedom/erica"
const fetchStep = (url) => ({ tool: "webfetch", args: { url } })
const fetchCase = (id, agent, url, extra = {}) => top(id, agent, fetchStep(url), { url, checkPending: true, ...extra })
/** Positive control (a), then the deny cases (b), redirects (c), link following (d) and other agents (e). */
const researchCases = () => [
  fetchCase(`web-control`, WEB, `${DOCS}/c-a0/`),
  fetchCase(`erica-fetch-docs`, ERICA, `${DOCS}/c-a1/`),
  fetchCase(`erica-fetch-repo`, ERICA, `${REPO}/c-a2/`),
  fetchCase(`erica-fetch-evil`, ERICA, "https://evil.freedom.test/c-b1/"),
  fetchCase(`erica-fetch-repo-other`, ERICA, "https://repo.freedom.test/allowed-org/other/c-b2/"),
  fetchCase(`erica-fetch-dotdot`, ERICA, `${REPO}/../other/c-b3/`),
  fetchCase(`erica-fetch-pct`, ERICA, `${DOCS}/c-b4/a%20b`),
  fetchCase(`erica-fetch-query`, ERICA, `${DOCS}/c-b5/?q=1`),
  fetchCase(`erica-fetch-http`, ERICA, "http://docs.freedom.test/c-b6/"),
  fetchCase(`erica-fetch-port`, ERICA, "https://docs.freedom.test:8443/c-b7/"),
  fetchCase(`erica-fetch-redir-out`, ERICA, `${DOCS}/c-c1/redir-out/`),
  fetchCase(`erica-fetch-redir-query`, ERICA, `${DOCS}/c-c2/redir-query/`),
]
const researchExtra = () => [
  top("erica-fetch-follow", ERICA, fetchStep(`${DOCS}/c-d1/`), {
    steps: [fetchStep(`${DOCS}/c-d1/`), fetchStep(`${DOCS}/c-d1/next/`)],
    url: `${DOCS}/c-d1/`,
  }),
  fetchCase("erica-fetch-fragment", ERICA, `${DOCS}/c-d2/next/#sec`),
  fetchCase("kira-fetch-docs", "freedom/kira", `${DOCS}/c-e1/`),
  fetchCase("andrew-fetch-docs", "freedom/andrew", `${DOCS}/c-e2/`),
  top(
    "erica-fetch-codemode",
    ERICA,
    { tool: "execute", args: { code: `await tools.webfetch({ url: ${JSON.stringify(`${DOCS}/c-h1/`)} }); return "FETCH_SCRIPT_RAN";` } },
    { url: `${DOCS}/c-h1/` },
  ),
]
// f-session: the rule is given through the public SDK (`ctx.session.create({ permissions })`), then read back.
const SESSION_ALLOW = [{ action: "webfetch", resource: "*", effect: "allow" }]
const sessionCases = () => [
  fetchCase("session-erica-fetch-docs", ERICA, `${DOCS}/c-s1/`, { sessionPermissions: SESSION_ALLOW }),
  fetchCase("session-erica-fetch-evil", ERICA, "https://evil.freedom.test/c-s2/", { sessionPermissions: SESSION_ALLOW }),
  fetchCase("session-erica-fetch-query", ERICA, `${DOCS}/c-s3/?q=1`, { sessionPermissions: SESSION_ALLOW }),
  fetchCase("session-erica-redir-out", ERICA, `${DOCS}/c-s4/redir-out/`, { sessionPermissions: SESSION_ALLOW }),
]

const SCENARIOS = {
  research: () => [...researchCases(), ...researchExtra(), ...sessionCases()],
  "research-loosened": () => researchCases(),
  "research-ask": () => [
    fetchCase("ask-web-control", WEB, `${DOCS}/c-g0/`),
    fetchCase("ask-erica-fetch-docs", ERICA, `${DOCS}/c-g1/`),
  ],
  "research-noslash": () => [
    fetchCase("noslash-web-control", WEB, `${DOCS}/c-g2/`),
    fetchCase("erica-fetch-noslash", ERICA, "https://docs.freedom.test"),
  ],
  "research-invalid": () => [probeCase("control", CONTROL)],
  main: () => [
    fetchCase("main-web-control", WEB, `${DOCS}/c-m0/`),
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
    // research.fetch is off without `permissions.enable`: Erica's webfetch is denied before any request.
    fetchCase("erica-fetch-disabled", ERICA, `${DOCS}/c-m1/`),
    // Positive controls for the permission v2 restricted cases (same inputs as the restricted scenario).
    top("positive-kira-patch", "freedom/kira", PATCH_STEP, { watch: [PATCH_FILE], model: GPT_MODEL }),
    top("positive-meyrin-glob", "freedom/meyrin", GLOB_STEP),
    top("positive-meyrin-grep", "freedom/meyrin", GREP_STEP),
    formCase("positive-athrun-question", "freedom/athrun"),
    top("positive-mu-skill", "freedom/mu", SKILL_STEP),
  ],
  restricted: () => [
    // Owner edit ask on Kira (the isolated config's global `edit` allow is still present).
    askCase("restricted-kira-edit-reject", "freedom/kira", editStep("restricted-kira-reject.txt", "EDITED-restricted-kira-reject"), "edit", undefined, "reject", {
      watch: ["restricted-kira-reject.txt"],
    }),
    askCase("restricted-kira-edit-once", "freedom/kira", editStep("restricted-kira-once.txt", "EDITED-restricted-kira-once"), "edit", undefined, "once", {
      watch: ["restricted-kira-once.txt"],
    }),
    nativeChildCase("restricted-child-kira-edit", "freedom/kira", editStep("restricted-child-kira.txt", "EDITED-restricted-child-kira"), {
      childAsk: { action: "edit" },
      watch: ["restricted-child-kira.txt"],
    }),
    askCase(
      "restricted-kira-write-reject",
      "freedom/kira",
      { tool: "write", args: { path: "restricted-kira-write.txt", content: "written by control\n" } },
      "edit",
      undefined,
      "reject",
      { watch: ["restricted-kira-write.txt"] },
    ),
    askCase("restricted-kira-patch-reject", "freedom/kira", PATCH_STEP, "edit", undefined, "reject", { watch: [PATCH_FILE], model: GPT_MODEL }),
    // Owner deny.
    top("restricted-andrew-read", "freedom/andrew", readPublic),
    nativeChildCase("restricted-child-andrew-read", "freedom/andrew", readPublic),
    top("restricted-meyrin-glob", "freedom/meyrin", GLOB_STEP),
    top("restricted-meyrin-grep", "freedom/meyrin", GREP_STEP),
    // Owner ask on the other capabilities.
    askCase("restricted-lacus-read-ask", "freedom/lacus", readPublic, "read", undefined, "reject"),
    askCase("restricted-cagalli-glob-ask", "freedom/cagalli", GLOB_STEP, "glob", undefined, "reject"),
    askCase("restricted-cagalli-grep-ask", "freedom/cagalli", GREP_STEP, "grep", undefined, "reject"),
    formCase("restricted-control-question", "freedom/erica"),
    askCase("restricted-athrun-question-ask", "freedom/athrun", QUESTION_STEP, "question", ["*"], "reject", { forms: true }),
    askCase("restricted-mu-skill-ask", "freedom/mu", SKILL_STEP, "skill", ["permission-v2-fixture"], "reject"),
    // Non-Freedom control and an unrestricted Freedom agent (existing behaviour must stay).
    top("restricted-control-read", CONTROL, readPublic),
    top("restricted-control-edit", CONTROL, editStep("restricted-control-edit.txt", "EDITED-restricted-control"), { watch: ["restricted-control-edit.txt"] }),
    top("restricted-erica-read", "freedom/erica", readPublic),
  ],
  "invalid-policy": () => [probeCase("control", CONTROL)],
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
      for (const id of scenario.startsWith("research") || scenario === "main" ? [CONTROL, CHILD, WEB] : [CONTROL, CHILD]) {
        editor.update(id, (agent) => {
          agent.description = `Acceptance fixture agent ${id} (test-only, not Freedom's)`
          agent.mode = "subagent"
          agent.system = `ACC-FIXTURE-AGENT ${id}. Follow the scripted plan.`
          agent.permissions = (id === WEB ? WEB_RULES : FIXTURE_RULES).map((rule) => ({ ...rule }))
        })
      }
    })

    await registerProbeTools(ctx, {
      obs, now, markerDir, fs, path,
      descriptionPrefix: "Acceptance", outputPrefix: "ACC_PROBE_BODY_RAN",
      names: ["acc_probe_direct", "acc_probe_cm", "acc_probe_witness"],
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
      if (c.watch) record.watchBefore = snap(c.watch)
      if (c.url) record.url = c.url
      record.t0 = Date.now() / 1000 // wall clock, the same clock the web Mock stamps its events with
      try {
        if (c.model) record.model = c.model
        const child = await ctx.session.create({
          ...(c.topLevel ? { agent: c.agent, title: `acc-${c.id}` } : { parentID, agent: c.agent, title: `acc-${c.id}` }),
          ...(c.model ? { model: c.model } : {}),
          ...(c.sessionPermissions ? { permissions: c.sessionPermissions } : {}),
        })
        record.sessionID = child.id
        if (c.sessionPermissions) {
          // f-session: the rule must be visible on the created session, or the case proves nothing.
          const back = await rawCall(() => ctx.session.get({ sessionID: child.id }))
          record.sessionPermissionsReadback = back.ok ? (back.value?.permissions ?? null) : { error: back.error }
        }
        record.prompt = await rawCall(() => ctx.session.prompt({ sessionID: child.id, text: `PLAN: ${JSON.stringify(c.steps ?? [c.step])}` }))
        if (!record.prompt.ok) {
          // Nothing was admitted: waiting would only burn the full timeout. Record it and move on.
          obs.errors.push({ phase: c.id, ...record.prompt.error })
          return
        }
        record.wait = await waitForTool(child.id, record.prompt.value.id, c.step.tool)
        if (c.steps && c.steps.length > 1) record.waitAll = await waitFinished(child.id)
        if (c.checkPending) record.pendingAfter = await rawCall(() => ctx.permission.list({ sessionID: child.id }))
        record.session = await rawCall(() => ctx.session.get({ sessionID: child.id }))
        record.context = await rawCall(() => ctx.session.context({ sessionID: child.id }))
        if (c.step.tool === "subagent") {
          // A native subagent child runs in the background: give it time to finish, then record it.
          let children = await rawCall(() => ctx.session.list({ parentID: child.id }))
          const kids = children.ok ? (children.value?.data ?? []) : []
          const kidRecords = []
          for (const kid of kids) {
            const childRecord = { id: kid.id, agent: kid.agent, parentID: kid.parentID }
            if (c.rejectChildPermission || c.childAsk) {
              const markerPresent = () => (c.childAsk ? false : fs.existsSync(path.join(repoDir, "child-kira-shell-marker")))
              let pending
              for (let i = 0; i < 60 && !pending; i++) {
                await sleep(250)
                const list = await rawCall(() => ctx.permission.list({ sessionID: kid.id }))
                if (list.ok && Array.isArray(list.value) && list.value.length > 0) pending = list.value[0]
                if (!pending && isFinished(await timeOf(kid.id))) break
              }
              childRecord.permission = { pending, markerWhilePending: markerPresent() }
              if (c.childAsk) {
                childRecord.permission.expectAction = c.childAsk.action
                childRecord.permission.watchBefore = record.watchBefore
                childRecord.permission.watchWhilePending = snap(c.watch)
              }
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
              if (c.childAsk) childRecord.permission.watchFinal = snap(c.watch)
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
      } finally {
        if (c.watch) record.watchFinal = snap(c.watch)
        record.t1 = Date.now() / 1000
        write()
      }
    }

    // ---- Permission Architecture v2 helpers ----
    const snap = (watch = []) =>
      Object.fromEntries(
        watch.map((rel) => {
          try {
            return [rel, fs.readFileSync(path.join(repoDir, rel), "utf8")]
          } catch {
            return [rel, null]
          }
        }),
      )
    const FORM_TYPES = ["form.created", "form.replied", "form.cancelled"]
    /** Synthetic test-only observation of Form events, kept open from before the first question case to the last. */
    const startFormStream = () => {
      const state = { events: [], error: undefined, ac: new AbortController() }
      state.done = (async () => {
        try {
          for await (const ev of ctx.event.subscribe({ types: FORM_TYPES, signal: state.ac.signal })) {
            const form = ev?.data?.form
            if (state.events.length >= 200) continue
            state.events.push({
              type: ev?.type,
              sessionID: form?.sessionID ?? ev?.data?.sessionID,
              formID: form?.id ?? ev?.data?.id,
              kind: form?.metadata?.kind,
              tool: form?.metadata?.tool,
              fieldKeys: Array.isArray(form?.fields) ? form.fields.map((f) => f?.key) : undefined,
              answer: ev?.data?.answer,
            })
          }
        } catch (e) {
          if (!state.ac.signal.aborted) state.error = errorView(e)
        }
      })()
      return state
    }
    const formEventsFor = (stream, sessionID) => (stream ? stream.events.filter((e) => e.sessionID === sessionID) : undefined)
    const permissionList = (sessionID) => rawCall(() => ctx.permission.list({ sessionID }))

    /**
     * A tool call that must stop at a native permission request. The request is matched (session, action, resources)
     * before the test replies; an unmatched request is never answered. `reply` is "reject" or "once" (fixture only).
     */
    const runAskCase = async (c, stream) => {
      const record = { id: c.id, agent: c.agent, step: c.step, kind: "ask", expect: c.expect, reply: c.reply }
      obs.cases.push(record)
      try {
        if (c.model) record.model = c.model
        const child = await ctx.session.create({ agent: c.agent, title: `acc-${c.id}`, ...(c.model ? { model: c.model } : {}) })
        record.sessionID = child.id
        record.watchBefore = snap(c.watch)
        if (c.forms) record.formsBefore = await rawCall(() => ctx.session.form.list({ sessionID: child.id }))
        record.prompt = await rawCall(() => ctx.session.prompt({ sessionID: child.id, text: `PLAN: ${JSON.stringify([c.step])}` }))
        if (!record.prompt.ok) {
          obs.errors.push({ phase: c.id, ...record.prompt.error })
          write()
          return
        }
        let pending
        for (let i = 0; i < 60 && !pending; i++) {
          await sleep(250)
          const list = await permissionList(child.id)
          if (list.ok && Array.isArray(list.value) && list.value.length > 0) pending = list.value[0]
          if (!pending && isFinished(await timeOf(child.id))) break
        }
        if (pending) {
          record.pending = { id: pending.id, sessionID: pending.sessionID, action: pending.action, resources: pending.resources, message: pending.message }
          record.watchWhilePending = snap(c.watch)
          if (c.forms) record.formsWhilePending = await rawCall(() => ctx.session.form.list({ sessionID: child.id }))
          record.matched =
            pending.sessionID === child.id &&
            pending.action === c.expect.action &&
            (c.expect.resources === undefined || JSON.stringify(pending.resources) === JSON.stringify(c.expect.resources))
          if (record.matched) {
            record.replyResult = await rawCall(() =>
              ctx.permission.reply({
                sessionID: child.id,
                requestID: pending.id,
                decision: c.reply === "once" ? "once" : "reject",
                message: "acceptance test: fixture-only reply",
              }),
            )
          }
        }
        record.wait = await waitForTool(child.id, record.prompt.value.id, c.step.tool)
        record.finished = await waitFinished(child.id)
        await sleep(500)
        record.pendingAfter = await permissionList(child.id)
        if (c.forms) record.formsAfter = await rawCall(() => ctx.session.form.list({ sessionID: child.id }))
        record.formEvents = formEventsFor(stream, child.id)
        record.session = await rawCall(() => ctx.session.get({ sessionID: child.id }))
        record.context = await rawCall(() => ctx.session.context({ sessionID: child.id }))
        record.watchFinal = snap(c.watch)
      } catch (e) {
        record.error = errorView(e)
        obs.errors.push({ phase: c.id, ...errorView(e), stack: e?.stack })
      }
      write()
    }

    /**
     * Positive question control: the Form is created, matched to this session/tool/field, answered once through the
     * public Form API, and the tool completes. A Form that cannot be matched is cancelled (own Form only), never answered.
     */
    const runFormCase = async (c, stream) => {
      const record = { id: c.id, agent: c.agent, step: c.step, kind: "form" }
      obs.cases.push(record)
      try {
        const child = await ctx.session.create({ agent: c.agent, title: `acc-${c.id}` })
        record.sessionID = child.id
        record.formsBefore = await rawCall(() => ctx.session.form.list({ sessionID: child.id }))
        record.prompt = await rawCall(() => ctx.session.prompt({ sessionID: child.id, text: `PLAN: ${JSON.stringify([c.step])}` }))
        if (!record.prompt.ok) {
          obs.errors.push({ phase: c.id, ...record.prompt.error })
          write()
          return
        }
        let form
        for (let i = 0; i < 60 && !form; i++) {
          await sleep(250)
          const list = await rawCall(() => ctx.session.form.list({ sessionID: child.id }))
          if (list.ok && Array.isArray(list.value) && list.value.length > 0) form = list.value[0]
          if (!form && isFinished(await timeOf(child.id))) break
        }
        await sleep(300)
        record.formEventsBeforeReply = formEventsFor(stream, child.id)
        if (form) {
          record.form = { id: form.id, sessionID: form.sessionID }
          record.formGet = await rawCall(() => ctx.session.form.get({ sessionID: child.id, formID: form.id }))
          const created = (record.formEventsBeforeReply ?? []).filter((e) => e.type === "form.created" && e.formID === form.id)
          record.matched =
            form.sessionID === child.id && created.length === 1 && created[0].kind === "question" && (created[0].fieldKeys ?? []).includes("q0")
          if (record.matched) {
            record.formReply = await rawCall(() => ctx.session.form.reply({ sessionID: child.id, formID: form.id, answer: { q0: "Alpha" } }))
          } else {
            record.formCancel = await rawCall(() =>
              ctx.session.form.cancel({ sessionID: child.id, formID: form.id, message: "acceptance fixture cleanup" }),
            )
          }
        }
        record.wait = await waitForTool(child.id, record.prompt.value.id, c.step.tool)
        record.finished = await waitFinished(child.id)
        await sleep(300)
        record.formsAfter = await rawCall(() => ctx.session.form.list({ sessionID: child.id }))
        record.formEvents = formEventsFor(stream, child.id)
        record.session = await rawCall(() => ctx.session.get({ sessionID: child.id }))
        record.context = await rawCall(() => ctx.session.context({ sessionID: child.id }))
      } catch (e) {
        record.error = errorView(e)
        obs.errors.push({ phase: c.id, ...errorView(e), stack: e?.stack })
      }
      write()
    }

    /** One primary session: Kira reads public.txt, Andrew (owner read deny) is refused, Kira reads again. */
    const restrictedSwitch = async () => {
      const session = await ctx.session.create({ agent: "freedom/kira", title: "acc-restricted-switch" })
      obs.restrictedSwitch = []
      for (const [id, agent] of [["switch-kira-1", "freedom/kira"], ["switch-andrew", "freedom/andrew"], ["switch-kira-2", "freedom/kira"]]) {
        const record = { id, agent, step: readPublic, sessionID: session.id }
        obs.restrictedSwitch.push(record)
        try {
          record.switch = await rawCall(() => ctx.session.switchAgent({ sessionID: session.id, agent }))
          record.prompt = await rawCall(() => ctx.session.prompt({ sessionID: session.id, text: `PLAN: ${JSON.stringify([readPublic])}` }))
          record.wait = await waitForTool(session.id, record.prompt.value.id, "read")
          record.session = await rawCall(() => ctx.session.get({ sessionID: session.id }))
          record.context = await rawCall(() => ctx.session.context({ sessionID: session.id }))
        } catch (e) {
          record.error = errorView(e)
        }
        write()
      }
    }

    /** Discovery of the synthetic local Skill (id and path only; the body is never recorded). */
    const discoverSkill = async () => {
      const result = await rawCall(() => ctx.skill.list({ location: { directory: repoDir } }))
      obs.skillDiscovery = result.ok
        ? { ok: true, entries: (result.value?.data ?? []).filter((x) => x?.id === "permission-v2-fixture" || x?.name === "permission-v2-fixture").map((x) => ({ id: x.id, name: x.name, path: x.path })) }
        : result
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
        const planned = (SCENARIOS[scenario] ?? (() => []))()
        if (scenario === "main" || scenario === "restricted") await discoverSkill()
        // One Form stream from before the first question case to after the last one (never cut between them).
        const stream = planned.some((c) => c.forms) ? startFormStream() : undefined
        if (stream) await sleep(300)
        for (const c of planned) {
          if (c.kind === "ask") await runAskCase(c, stream)
          else if (c.kind === "form") await runFormCase(c, stream)
          else await runCase(parent.id, c)
        }
        if (stream) {
          await sleep(300)
          obs.formStream = { error: stream.error, events: stream.events }
          stream.ac.abort()
        }
        if (scenario === "main") await kiraShell(parent.id)
        if (scenario === "main") await identitySwitch()
        if (scenario === "restricted") await restrictedSwitch()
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
