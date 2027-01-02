// Test-only fixture plugin for the v3 gates and acceptance (plan Task 0 / 8). NOT product code; never shipped.
//
// Passive observer + case driver. It NEVER changes a decision: its hooks only append to a JSONL file and return.
// Recorded values are limited to fixed fixture-derived fields (tool name, call id, codemode flag, agent, the MCP
// namespace, the evaluate action/resources/source id/metadata.method). Tool input, URLs' bodies and credentials are
// not recorded.
//
// Options: { outFile, jsonlFile, repoDir?, cases?: [{ id, agent, steps, asChild?, switchTo?, children?, waitMs?, pending?: { marker, decision?, link? } }] }
// Each case creates one session with `agent`, optionally switches to `switchTo`, prompts the scripted mock LLM with
// `PLAN: <steps>` and records the session context. `outFile` is written atomically with `done: true` at the end.
import { Plugin } from "@opencode/plugin"
import fs from "node:fs"

const errorView = (e) => ({ name: e?.name, tag: e?._tag, message: e instanceof Error ? e.message : String(e) })
const FIXED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])

export const sanitizeExecute = (event) => {
  const ns = event?.info?.options?.namespace
  return {
    kind: "execute.before",
    tool: typeof event?.tool === "string" ? event.tool : undefined,
    id: typeof event?.id === "string" ? event.id : undefined,
    codemode: event?.codemode === true,
    agent: typeof event?.agent === "string" ? event.agent : undefined,
    sessionID: typeof event?.sessionID === "string" ? event.sessionID : undefined,
    namespace: typeof ns === "string" ? ns : undefined,
    codemodeOption: typeof event?.info?.options?.codemode === "boolean" ? event.info.options.codemode : undefined,
    // Key NAMES only (never values): lets the gate tell "namespace absent" from "info absent / different shape".
    shape: {
      event: Object.keys(event ?? {}).sort((a, b) => a.localeCompare(b, "en")),
      info: event?.info && typeof event.info === "object" ? Object.keys(event.info).sort((a, b) => a.localeCompare(b, "en")) : typeof event?.info,
      options: event?.info?.options && typeof event.info.options === "object" ? Object.keys(event.info.options).sort((a, b) => a.localeCompare(b, "en")) : typeof event?.info?.options,
    },
  }
}

export const sanitizeEvaluate = (event) => {
  const source = event?.source
  const method = event?.metadata?.method
  return {
    kind: "evaluate",
    action: typeof event?.action === "string" ? event.action : undefined,
    resources: Array.isArray(event?.resources) ? event.resources.filter((r) => typeof r === "string").slice(0, 8) : undefined,
    sourceID: typeof source?.id === "string" ? source.id : source === undefined ? "absent" : "present-no-id",
    method: typeof method === "string" && FIXED_METHODS.has(method) ? method : method === undefined ? "absent" : "other",
    agent: typeof event?.agent === "string" ? event.agent : undefined,
    sessionID: typeof event?.sessionID === "string" ? event.sessionID : undefined,
    effect: event?.effect,
  }
}

const settled = (promise) => promise.then(() => "RESOLVED", () => "REJECTED")

/** Worktree gate (host facts the Worktree guard relies on). Fixture data only. */
async function observeHost(ctx, obs, append) {
  const tools = await ctx.tool.list()
  obs.host = {
    appVersion: ctx.app.version,
    location: ctx.location,
    tools: Object.fromEntries(tools.filter((t) => /^opencode_(worktree_(list|create|remove)|session_move)$/.test(t.id))
      .map((t) => [t.id, [t.options?.namespace ?? null, t.options?.permission ?? null]])),
    projectUpdated: [],
  }
  append({ kind: "storage.seen", directory: ctx.location.directory, value: (await ctx.storage.get("gate/shared")) ?? null })
  await ctx.storage.set(`gate/by/${ctx.location.directory}`, { at: 1 })
  await ctx.storage.set("gate/shared", { from: ctx.location.directory })
  const page = await ctx.storage.scan({ prefix: "gate/by/", limit: 1 })
  append({ kind: "storage.scan", directory: ctx.location.directory, entries: page.entries, next: page.next ?? null })
  await ctx.tool.hook("execute.after", (event) => {
    append({ kind: "execute.after", tool: event.tool, status: event.status, output: event.result?.output })
    if (event.tool === "opencode_worktree_list" && event.status === "completed") event.result = { content: "REPLACED_BY_AFTER" }
  })
  void (async () => {
    for await (const event of ctx.event.subscribe({ types: ["project.updated"] })) {
      obs.host.projectUpdated.push(event)
      append({ kind: "project.updated", directory: ctx.location.directory, event })
    }
  })().catch(() => append({ kind: "project.updated.lost" }))
}

async function observeWait(ctx, obs) {
  // Empty while this plugin's own setup runs: read after every plugin has loaded.
  const list = await ctx.plugin.list()
  obs.host.plugins = (list.data ?? []).map((p) => ({ source: p.source, state: p.state?.status }))
  const idle = await ctx.session.create({ title: "wait-idle" })
  obs.host.waitIdle = await settled(ctx.session.wait({ sessionID: idle.id }, { signal: AbortSignal.timeout(5000) }))
  const busy = await ctx.session.create({ title: "wait-busy" })
  await ctx.session.prompt({ sessionID: busy.id, text: 'PLAN: [{"text":"x","sleep":6}]' })
  const from = Date.now()
  obs.host.waitBusyAborted = await settled(ctx.session.wait({ sessionID: busy.id }, { signal: AbortSignal.timeout(500) }))
  obs.host.waitBusyMs = Date.now() - from
}

export default Plugin.define({
  id: "freedom.gates-v3-observer",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const t0 = Date.now()
    const now = () => Date.now() - t0
    // A second Location (a worktree) loads this plugin again: only the repo's instance drives the cases.
    const driver = options.repoDir === undefined || ctx.location?.directory === options.repoDir
    const obs = { fixture: "freedom.gates-v3-observer", done: false, errors: [], cases: [], agents: undefined }
    const append = (record) => {
      if (typeof options.jsonlFile !== "string") return
      try {
        fs.appendFileSync(options.jsonlFile, `${JSON.stringify({ at: now(), ...record })}\n`)
      } catch {
        // an observation failure must never affect the host
      }
    }
    const write = () => {
      if (!driver) return
      const tmp = `${options.outFile}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(obs, null, 2))
      fs.renameSync(tmp, options.outFile)
    }
    const rawCall = async (fn) => {
      try {
        return { ok: true, value: await fn() }
      } catch (e) {
        return { ok: false, error: errorView(e) }
      }
    }

    // Passive hooks: record and return; never throw, never mutate the event.
    await ctx.tool.hook("execute.before", async (event) => {
      append(sanitizeExecute(event))
    })
    await ctx.permission.hook("evaluate", (event) => {
      append(sanitizeEvaluate(event))
    })
    write()
    if (options.observeHost) await observeHost(ctx, obs, append)
    if (!driver) return

    void (async () => {
      try {
        for (let i = 0; options.gateFile && i < 480 && !fs.existsSync(options.gateFile); i++) await new Promise((r) => setTimeout(r, 250))
        // Let the host finish loading every plugin (Freedom registers its agents in its own setup).
        await new Promise((r) => setTimeout(r, 1500))
        if (options.observeHost) await observeWait(ctx, obs)
        obs.agents = await rawCall(() => ctx.agent.list())
        // Tool list as the host exposes it (F-4 (i)); the API shape is not guaranteed, so absence is recorded as such.
        obs.toolList = typeof ctx.tool?.list === "function"
          ? await rawCall(async () => {
              const list = await ctx.tool.list()
              return Array.isArray(list) ? list.map((t) => (typeof t === "string" ? t : t?.name)).filter((n) => typeof n === "string") : "unrecognized"
            })
          : "UNAVAILABLE"
        write()
        for (const c of options.cases ?? []) {
          const record = { id: c.id, agent: c.agent, steps: c.steps, startedAt: now() }
          obs.cases.push(record)
          try {
            // asChild: a Native child session (parentID) of a parent session with the same agent; the parent is never prompted.
            const parent = c.asChild ? await ctx.session.create({ agent: c.agent, title: `v3-${c.id}-parent` }) : undefined
            const session = await ctx.session.create({ agent: c.agent, title: `v3-${c.id}`, ...(parent ? { parentID: parent.id } : {}) })
            record.sessionID = session.id
            record.created = session
            if (c.permissions) record.setPermissions = await rawCall(() => ctx.session.update({ sessionID: session.id, permissions: c.permissions }))
            if (c.switchTo) record.switch = await rawCall(() => ctx.session.switchAgent({ sessionID: session.id, agent: c.switchTo }))
            const promptCall = rawCall(() => ctx.session.prompt({ sessionID: session.id, text: `PLAN: ${JSON.stringify(c.steps)} CASE:${c.id}:${c.keepPlan ? " KEEP_PLAN" : ""}` }))
            if (c.pending) {
              // Native ask: the host must hold a pending request; nothing answers it unattended; then the fixture answers it (default: reject).
              // pending: { marker } = a file (relative to options.repoDir) that the scripted command would create.
              const markerPresent = () => fs.existsSync(`${options.repoDir}/${c.pending.marker}`)
              let pending
              for (let i = 0; i < 60 && !pending; i++) {
                await new Promise((r) => setTimeout(r, 250))
                const list = await rawCall(() => ctx.permission.list({ sessionID: session.id }))
                if (list.ok && Array.isArray(list.value) && list.value.length > 0) pending = list.value[0]
              }
              record.pendingView = pending
                ? { id: pending.id, action: pending.action, resources: pending.resources, message: pending.message, save: pending.save ?? null, files: pending.metadata?.files?.map((f) => f.status), required: pending.metadata?.required ?? null }
                : undefined
              if (pending) {
                record.markerWhilePending = markerPresent()
                await new Promise((r) => setTimeout(r, 3000))
                const again = await rawCall(() => ctx.permission.list({ sessionID: session.id }))
                record.stillPendingAfter3s = again.ok && Array.isArray(again.value) ? again.value.map((x) => x.id) : "UNOBSERVED"
                record.markerAfter3s = markerPresent()
                const { decision = "reject", link } = c.pending
                if (link) {
                  fs.rmSync(`${options.repoDir}/${link.path}`)
                  fs.symlinkSync(link.target, `${options.repoDir}/${link.path}`)
                }
                record.reply = await rawCall(() => ctx.permission.reply({ sessionID: session.id, requestID: pending.id, decision, ...(decision === "reject" ? { message: "v3 targeted test: rejected" } : {}) }))
              }
            }
            record.prompt = await promptCall
            if (record.prompt.ok) {
              const deadline = Date.now() + (c.waitMs ?? 60000)
              for (;;) {
                const ctxRes = await rawCall(() => ctx.session.context({ sessionID: session.id }))
                record.context = ctxRes
                const parts = ctxRes.ok && Array.isArray(ctxRes.value)
                  ? ctxRes.value.filter((m) => m.type === "assistant" && Array.isArray(m.content)).flatMap((m) => m.content.filter((p) => p.type === "tool"))
                  : []
                const finished = parts.length >= c.steps.reduce((n, s) => n + (s.tools?.length ?? 1), 0) && parts.every((p) => p.state?.status === "completed" || p.state?.status === "error")
                record.finished = finished
                if (finished || Date.now() > deadline) break
                await new Promise((r) => setTimeout(r, 500))
              }
            }
            record.session = await rawCall(() => ctx.session.get({ sessionID: session.id }))
            if (c.children) record.children = await rawCall(() => ctx.session.list({ parentID: session.id }))
          } catch (e) {
            record.error = errorView(e)
            obs.errors.push({ id: c.id, ...errorView(e) })
          }
          record.endedAt = now()
          write()
        }
      } catch (e) {
        obs.errors.push({ phase: "driver", ...errorView(e) })
      }
      obs.done = true
      write()
    })()
  },
})
