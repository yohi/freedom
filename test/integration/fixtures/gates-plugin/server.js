// Test-only fixture plugin for gates G2 and G3 (ledger R2). NOT product code; never shipped.
//
// The harness copies this file into a per-run plugin directory and compiles Freedom's real sources into
// `./freedom/` next to it, so the imports below load Freedom's actual `AgentRegistry` and `createNativePort`.
// `@opencode/plugin` is provided to local plugins by the host runtime (plugin/src/runtime-modules.ts).
//
// Options (from the isolated config): { outFile: string, userAgentID: string, probeAgentID: string,
// childAgent: string, runSleepSeconds: number }. Observations are written to `outFile` as JSON.
import { Plugin } from "@opencode/plugin"
import fs from "node:fs"
import { AgentRegistry } from "./freedom/agents/register.js"
import { G3_CONFIRMED, createNativePort } from "./freedom/native.js"

const IDS = ["freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const errorView = (e) => ({
  name: e?.name,
  tag: e?._tag,
  message: e instanceof Error ? e.message : String(e),
})

export default Plugin.define({
  id: "freedom.gates-fixture",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const outFile = options.outFile
    const t0 = Date.now()
    const obs = {
      fixture: "freedom.gates-fixture",
      G3_CONFIRMED,
      setupStartedAt: t0,
      location: { directory: ctx.location?.directory, projectID: ctx.location?.project?.id },
      events: [],
      errors: [],
      g2: {},
      g3: {},
      done: false,
    }
    const write = () => {
      const tmp = `${outFile}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(obs, null, 2))
      fs.renameSync(tmp, outFile)
    }
    const now = () => Date.now() - t0

    const rawAgent = async (agentID) => {
      try {
        const out = await ctx.agent.get({ agentID })
        return { ok: true, at: now(), value: out }
      } catch (e) {
        return { ok: false, at: now(), error: errorView(e) }
      }
    }
    const rawCall = async (fn) => {
      try {
        return { ok: true, value: await fn() }
      } catch (e) {
        return { ok: false, error: errorView(e) }
      }
    }

    const port = createNativePort(ctx)
    // Pass-through tracer: records every agent read the registry makes and every dispose it performs, so the
    // registry's own pre-dispose (MISMATCH) view and post-dispose re-read are captured. Behaviour unchanged.
    obs.trace = []
    let registrationSeq = 0
    const traced = {
      agentUpdates: (signal) => port.agentUpdates(signal),
      agentGet: async (id) => {
        const result = await port.agentGet(id)
        obs.trace.push({ at: now(), op: "agentGet", id, result })
        return result
      },
      agentTransform: async (cb) => {
        const seq = registrationSeq++
        const registration = await port.agentTransform(cb)
        obs.trace.push({ at: now(), op: "agentTransform", seq })
        return {
          dispose: async () => {
            obs.trace.push({ at: now(), op: "dispose:start", seq })
            try {
              await registration.dispose()
              obs.trace.push({ at: now(), op: "dispose:ok", seq })
            } catch (e) {
              obs.trace.push({ at: now(), op: "dispose:threw", seq, error: errorView(e) })
              throw e
            }
          },
        }
      },
    }
    const registry = new AgentRegistry(traced)
    await registry.register()
    obs.setupRegisteredAt = now()
    write()

    // Independent observer of agent.updated (the registry has its own subscription).
    const abort = new AbortController()
    void (async () => {
      try {
        for await (const ev of ctx.event.subscribe({ types: ["agent.updated"], signal: abort.signal })) {
          obs.events.push({ at: now(), type: ev?.type })
        }
      } catch (e) {
        obs.events.push({ at: now(), streamError: errorView(e) })
      }
    })()

    const probeG2 = async () => {
      const g2 = obs.g2
      const userID = options.userAgentID ?? "freedom/meyrin"
      // Wait (outside setup) until the config agent has merged (N4): its description stops being Freedom's.
      g2.mergeSamples = []
      for (let i = 0; i < 100; i++) {
        const r = await rawAgent(userID)
        g2.mergeSamples.push(r)
        const description = r.ok ? r.value?.data?.description : undefined
        if (typeof description === "string" && description.startsWith("USER-DEFINED")) break
        await sleep(200)
      }
      if (g2.mergeSamples.length > 3) g2.mergeSamples = [g2.mergeSamples[0], ...g2.mergeSamples.slice(-2)]
      g2.rawBefore = {}
      for (const id of IDS) g2.rawBefore[id] = await rawAgent(id)

      g2.statusFirst = {}
      for (const id of IDS) g2.statusFirst[id] = { at: now(), ...(await registry.status(id)) }
      await sleep(2000) // let any agent.updated-driven rechecks (including the one from our dispose) settle
      g2.statusSettled = {}
      for (const id of IDS) g2.statusSettled[id] = { at: now(), ...(await registry.status(id)) }
      g2.degraded = registry.degraded

      g2.rawAfter = {}
      for (const id of IDS) g2.rawAfter[id] = await rawAgent(id)
      g2.portAfter = {}
      for (const id of IDS) g2.portAfter[id] = await port.agentGet(id)
      g2.trace = obs.trace.slice()

      const absent = options.probeAgentID ?? "freedom/does-not-exist"
      g2.absent = { id: absent, raw: await rawAgent(absent), port: await port.agentGet(absent) }
      write()
    }

    const snapshot = async (label, sessionID) => ({
      label,
      at: now(),
      get: await rawCall(() => ctx.session.get({ sessionID })),
      context: await rawCall(() => ctx.session.context({ sessionID })),
      port: await rawCall(() => port.sessionGet(sessionID)),
    })

    const probeG3 = async () => {
      const g3 = obs.g3
      const childAgent = options.childAgent ?? "freedom/kira"
      const runSleep = Number(options.runSleepSeconds ?? 6)
      const parent = await ctx.session.create({ title: "freedom-g3-parent" })
      g3.parent = parent
      const never = await ctx.session.create({ parentID: parent.id, agent: childAgent, title: "freedom-g3-never" })
      const run = await ctx.session.create({ parentID: parent.id, agent: childAgent, title: "freedom-g3-run" })
      g3.ids = { parent: parent.id, never: never.id, run: run.id }
      g3.neverPrompted = [await snapshot("never/created", never.id)]
      g3.runChild = [await snapshot("run/before-prompt", run.id)]
      write()

      const text = `PLAN: [{"text": "G3_CHILD_DONE", "sleep": ${runSleep}}]`
      g3.promptSentAt = now()
      g3.prompt = await rawCall(() => ctx.session.prompt({ sessionID: run.id, text }))
      g3.promptReturnedAt = now()
      // Tight sampling right after the prompt is admitted, to see the order in which `time.busy` and the user
      // message become visible (no sleep between samples).
      for (let i = 0; i < 25; i++) g3.runChild.push(await snapshot(`run/tight-${i}`, run.id))

      const finished = (s) => {
        const t = s.get.ok ? s.get.value?.time : undefined
        return t && typeof t.idle === "number" && typeof t.busy === "number" && t.idle >= t.busy
      }
      let doneSamples = 0
      for (let i = 0; i < 120 && doneSamples < 2; i++) {
        const s = await snapshot(`run/poll-${i}`, run.id)
        g3.runChild.push(s)
        if (finished(s)) doneSamples++
        await sleep(400)
      }
      await sleep(1500)
      g3.runChild.push(await snapshot("run/finished-settled", run.id))
      g3.neverPrompted.push(await snapshot("never/end", never.id))
      g3.parentEnd = await snapshot("parent/end", parent.id)

      // Supplementary (not one of the three G3 cases): a child whose prompt is queued with `resume: false`,
      // i.e. admitted to the inbox without starting the agent.
      const queued = await ctx.session.create({ parentID: parent.id, agent: childAgent, title: "freedom-g3-queued" })
      g3.ids.queued = queued.id
      g3.queued = [await snapshot("queued/created", queued.id)]
      g3.queuedPrompt = await rawCall(() =>
        ctx.session.prompt({ sessionID: queued.id, text: 'PLAN: [{"text": "G3_QUEUED"}]', resume: false }),
      )
      g3.queued.push(await snapshot("queued/after-prompt", queued.id))
      await sleep(1000)
      g3.queued.push(await snapshot("queued/after-1s", queued.id))
      write()
    }

    // Runs after setup returns (never inside setup or a transform callback).
    void (async () => {
      await sleep(0)
      try {
        await probeG2()
      } catch (e) {
        obs.errors.push({ phase: "g2", ...errorView(e), stack: e?.stack })
      }
      try {
        await probeG3()
      } catch (e) {
        obs.errors.push({ phase: "g3", ...errorView(e), stack: e?.stack })
      }
      obs.done = true
      obs.finishedAt = now()
      abort.abort()
      write()
    })()
  },
})
