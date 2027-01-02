import type { Plugin } from "@opencode/plugin";
import type { AgentView } from "./agents/integrity.js";
import type { Rule } from "./guard/matrix.js";
import type { PluginRef } from "./policy/types.js";
import type { Idleness, SessionRead, SessionView } from "./prepare/machine.js";

/**
 * Gate G3 (spec 11.1): the meaning of `SessionInfo.time.busy` / `time.idle` is NOT_PROVEN. While this is
 * `false`, `sessionGet` never reports `IDLE` (spec 8.3). Only Task 6 Step 5 may flip it, together with the
 * time rule in `idleFromTime` and a unit test for that rule.
 */
export const G3_CONFIRMED = false as boolean;

/**
 * The parts of the plugin context Freedom touches. Spec 4: this module is the only one that touches ctx;
 * every other module (AgentRegistry included) works through `NativePort`.
 */
export type FreedomContext = Pick<Plugin.Context, "agent" | "event" | "permission" | "session" | "tool" | "worktree">;

/** The SDK's agent editor (`@opencode/plugin` `AgentEditor`), as passed to an `agent.transform` callback. */
export type AgentEditor = Parameters<Parameters<Plugin.Context["agent"]["transform"]>[0]>[0];
/** A native registration: `dispose()` withdraws that one contribution. */
export type NativeRegistration = { readonly dispose: () => Promise<void> };

/**
 * The `permission.hook("evaluate")` event (`@opencode/plugin` `PermissionEvaluation`). The host passes the same
 * object to every callback and reads `effect` / `message` back, so callbacks mutate it in place. The host does
 * not enforce tighten-only, and a rejection here is a host defect (die): callbacks must never throw.
 */
export interface EvaluateEvent {
  readonly sessionID: string;
  readonly agent?: string;
  readonly action: string;
  readonly resources: ReadonlyArray<string>;
  readonly metadata?: Record<string, unknown>;
  readonly source?: unknown;
  effect: "allow" | "ask" | "deny";
  message?: string;
}

/**
 * The `tool.hook("execute.before")` event (`@opencode/plugin` `ToolHooks["execute.before"]`). A rejection
 * fails that one tool call before its body runs (gate G1). Fires for direct calls, nested Code Mode calls
 * (`codemode: true`), and unknown or hidden tool names.
 */
export interface ExecuteBeforeEvent {
  tool: string;
  readonly codemode: boolean;
  readonly sessionID: string;
  readonly agent: string;
  readonly messageID: string;
  readonly id: string;
  input: unknown;
  /** `Tool.Info` of the tool being called (public type). Read only through `readToolInfo`: it may be absent or unreadable. */
  readonly info?: unknown;
}

/**
 * The `tool.hook("execute.after")` event. Fires once a call that ran is settled, and not after an interruption or a host
 * crash. The host reads `result` back, so replacing it changes what the model is told.
 */
export type ExecuteAfterEvent = Omit<ExecuteBeforeEvent, "input"> & { readonly input: unknown } & (
  | { readonly status: "completed"; result: { readonly output?: unknown; readonly content?: unknown; readonly metadata?: unknown } }
  | { readonly status: "error"; error: unknown }
);

/** `agent: undefined` means the read succeeded and the agent is absent. */
export type AgentRead = { ok: true; agent: AgentView | undefined } | { ok: false; reason: string };

/** The agent recorded on a session, read through `session.get` only (no conversation history). */
export type SessionAgentRead = { ok: true; agent: string | undefined } | { ok: false; reason: string };

export interface NativePort {
  /** `ctx.agent.transform`. The callback must be synchronous and must not throw. */
  agentTransform(cb: (editor: AgentEditor) => void): Promise<NativeRegistration>;
  /** `ctx.event.subscribe({ types: ["agent.updated"], signal })`. Aborting `signal` closes the stream. */
  agentUpdates(signal: AbortSignal): AsyncIterable<unknown>;
  agentGet(id: string): Promise<AgentRead>;
  /** `ctx.permission.hook("evaluate", cb)`. */
  permissionHook(cb: (event: EvaluateEvent) => Promise<void>): Promise<NativeRegistration>;
  /** `ctx.tool.hook("execute.before", cb)`. */
  toolHook(cb: (event: ExecuteBeforeEvent) => Promise<void>): Promise<NativeRegistration>;
  sessionGet(id: string): Promise<SessionRead>;
  /**
   * The session's agent ID, from `session.get` alone. The Permission Guard uses it to fill in a missing
   * `event.agent`; unlike `sessionGet` it never reads the conversation, so it adds no history-sized wait to a
   * permission evaluation. `agent: undefined` means the session is absent or has no agent.
   */
  sessionAgent(id: string): Promise<SessionAgentRead>;
  /** Never passes `location` (N1). Rejects on failure or an invalid id. */
  sessionCreate(i: { parentID: string; agent: string; title: string }): Promise<{ id: string }>;
  sessionMove(id: string, directory: string): Promise<void>;
  sessionRemove(id: string): Promise<void>;
  worktreeRoots(projectID: string): Promise<string[]>;
  projectOf(sessionID: string): Promise<string>;
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isStr = (v: unknown): v is string => typeof v === "string";
const optStr = (v: unknown): v is string | undefined => v === undefined || typeof v === "string";

/**
 * core/src/plugin/host.ts `agent.get` fails with a plain `Error("Agent not found: <id>")` when the agent is
 * absent; no tag exists. Only that exact message is treated as "absent"; anything else is a failed read.
 */
const isAgentNotFound = (e: unknown, id: string): boolean => e instanceof Error && e.message === `Agent not found: ${id}`;

/** core/src/session/session.ts `get` fails with `Session.NotFoundError` (Schema.TaggedError) when absent. */
const isSessionNotFound = (e: unknown): boolean => isObj(e) && e._tag === "Session.NotFoundError";

function toRules(v: unknown): Rule[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Rule[] = [];
  for (const r of v) {
    if (!isObj(r) || !isStr(r.action) || !isStr(r.resource)) return undefined;
    if (r.effect !== "allow" && r.effect !== "ask" && r.effect !== "deny") return undefined;
    out.push({ action: r.action, resource: r.resource, effect: r.effect });
  }
  return out;
}

function toAgentView(id: string, data: unknown): AgentView | undefined {
  if (!isObj(data) || data.id !== id || !isStr(data.mode)) return undefined;
  if (!optStr(data.description) || !optStr(data.system)) return undefined;
  const permissions = toRules(data.permissions);
  if (permissions === undefined) return undefined;
  return { id, description: data.description, system: data.system, mode: data.mode, permissions };
}

/** Spec 8.3 user/assistant evidence. Control entries (location-switched, agent-selected, ...) are not. */
const hasConversation = (messages: unknown): boolean | undefined => {
  if (!Array.isArray(messages)) return undefined;
  return messages.some((m) => isObj(m) && (m.type === "user" || m.type === "assistant"));
};

/**
 * Time-based classification under the semantics confirmed by gate G3. Not confirmed yet: returns UNKNOWN.
 * Step 5 encodes the observed rule here (and only then may it return IDLE or ACTIVE).
 */
function idleFromTime(_time: unknown): Idleness {
  return "UNKNOWN";
}

async function classify(ctx: FreedomContext, sessionID: string, time: unknown): Promise<Idleness> {
  let conversation: boolean | undefined;
  try {
    conversation = hasConversation(await ctx.session.context({ sessionID }));
  } catch {
    return "UNKNOWN";
  }
  if (conversation === undefined) return "UNKNOWN";
  // ACTIVE evidence only ever blocks (handoff, deletion), so it is safe to report without G3.
  if (conversation) return "ACTIVE";
  // Never IDLE from history alone, and never IDLE while G3 is unconfirmed.
  if (!G3_CONFIRMED) return "UNKNOWN";
  return idleFromTime(time);
}

export function createNativePort(ctx: FreedomContext): NativePort {
  const readSession = async (sessionID: string): Promise<Record<string, unknown> | undefined> => {
    try {
      const info: unknown = await ctx.session.get({ sessionID });
      if (!isObj(info)) throw new Error("session.get returned a malformed session");
      return info;
    } catch (e) {
      if (isSessionNotFound(e)) return undefined;
      throw e;
    }
  };

  return {
    async agentTransform(cb) {
      const registration = await ctx.agent.transform(cb);
      return { dispose: () => registration.dispose() };
    },

    agentUpdates(signal) {
      return ctx.event.subscribe({ types: ["agent.updated"], signal });
    },

    async agentGet(id) {
      try {
        const out: unknown = await ctx.agent.get({ agentID: id });
        const view = isObj(out) ? toAgentView(id, out.data) : undefined;
        if (view === undefined) return { ok: false, reason: "agent.get returned a malformed agent" };
        return { ok: true, agent: view };
      } catch (e) {
        if (isAgentNotFound(e, id)) return { ok: true, agent: undefined };
        return { ok: false, reason: msg(e) };
      }
    },

    async permissionHook(cb) {
      const registration = await ctx.permission.hook("evaluate", (event) => cb(event));
      return { dispose: () => registration.dispose() };
    },

    async toolHook(cb) {
      const registration = await ctx.tool.hook("execute.before", (event) => cb(event));
      return { dispose: () => registration.dispose() };
    },

    async sessionGet(id) {
      let info: Record<string, unknown> | undefined;
      try {
        info = await readSession(id);
      } catch (e) {
        return { ok: false, reason: msg(e) };
      }
      if (info === undefined) return { ok: true, session: undefined };
      const location = info.location;
      if (info.id !== id || !optStr(info.parentID) || !optStr(info.agent) || !isObj(location) || !isStr(location.directory)) {
        return { ok: false, reason: "session.get returned a malformed session" };
      }
      const session: SessionView = {
        id,
        ...(info.parentID !== undefined ? { parentID: info.parentID } : {}),
        ...(info.agent !== undefined ? { agent: info.agent } : {}),
        directory: location.directory,
        idleness: await classify(ctx, id, info.time),
      };
      return { ok: true, session };
    },

    async sessionAgent(id) {
      try {
        const info = await readSession(id);
        if (info === undefined) return { ok: true, agent: undefined };
        if (info.id !== id || !optStr(info.agent)) return { ok: false, reason: "session.get returned a malformed session" };
        return { ok: true, agent: info.agent };
      } catch (e) {
        return { ok: false, reason: msg(e) };
      }
    },

    async sessionCreate({ parentID, agent, title }) {
      const created: unknown = await ctx.session.create({ parentID, agent, title });
      const id = isObj(created) ? created.id : undefined;
      if (!isStr(id) || id === "") throw new Error("session.create returned an invalid session id");
      return { id };
    },

    async sessionMove(id, directory) {
      await ctx.session.move({ sessionID: id, directory });
    },

    async sessionRemove(id) {
      await ctx.session.remove({ sessionID: id });
    },

    async worktreeRoots(projectID) {
      const list: unknown = await ctx.worktree.list({ projectID });
      if (!Array.isArray(list)) throw new Error("worktree.list returned a malformed list");
      return list.map((w) => {
        if (!isObj(w) || !isStr(w.directory)) throw new Error("worktree.list returned a malformed entry");
        return w.directory;
      });
    },

    async projectOf(sessionID) {
      const info = await readSession(sessionID);
      if (info === undefined) throw new Error(`session not found: ${sessionID}`);
      if (!isStr(info.projectID) || info.projectID === "") throw new Error("session has no projectID");
      return info.projectID;
    },
  };
}

// ---- Worktree guard (orchestrator opt-in) --------------------------------------------------------------------------

export type WorktreeContext = Pick<Plugin.Context, "agent" | "app" | "event" | "location" | "plugin" | "session" | "storage" | "tool" | "worktree">;
type Json = Parameters<Plugin.Context["storage"]["set"]>[1];

/** Where a session is, and the permission rules it carries itself (the host applies them after the agent's). */
export interface SessionPlace {
  readonly id: string;
  readonly projectID: string;
  directory: string;
  readonly workspaceID?: string;
  readonly permissions: readonly Rule[];
}

/** Host reads of the Worktree guard. Every method rejects on a failure or an unexpected shape. */
export interface WorktreePort {
  readonly host: { readonly version: string; readonly directory: string; readonly workspaceID?: string; readonly projectID: string; readonly canonical: string };
  plugins(): Promise<readonly { source: PluginRef | { type: "builtin" | "sdk" }; active: boolean; updating: boolean }[]>;
  worktrees(projectID: string): Promise<readonly { directory: string; strategy?: string }[]>;
  /** undefined = the host says the session does not exist. */
  session(id: string): Promise<SessionPlace | undefined>;
  /** Direct children in this directory, archived ones included: the sessions the host moves along. */
  children(parentID: string, directory: string): Promise<readonly string[]>;
  waitIdle(id: string, signal: AbortSignal): Promise<void>;
  projectUpdates(signal: AbortSignal): AsyncIterable<unknown>;
  /** The agent's rules as the host holds them: Freedom's, then those the host appended. */
  hostRules(agentID: string): Promise<readonly Rule[]>;
  afterHook(cb: (event: ExecuteAfterEvent) => Promise<void>): Promise<NativeRegistration>;
  readonly storage: {
    set(key: string, value: Json): Promise<void>;
    remove(key: string): Promise<void>;
    scan(prefix: string): Promise<readonly { key: string; value: unknown }[]>;
  };
}

/** Host access of the document checks. Every method rejects on a failure or an unexpected shape. */
export interface DocumentPort extends Pick<WorktreePort, "plugins" | "session"> {
  /** `projectDirectory`: the root of the checkout or worktree this Location is in. */
  readonly host: WorktreePort["host"] & { readonly projectDirectory: string };
  toolNames(): Promise<readonly string[]>;
  integrations(): Promise<readonly string[]>;
  /** `ctx.permission.assert`: rules, hooks and, on `ask`, a prompt. Resolves when allowed, rejects otherwise. */
  approve(input: Pick<EvaluateEvent, "sessionID" | "agent" | "action" | "resources" | "metadata" | "source">): Promise<void>;
}

const malformed = (what: string): Error => new Error(`${what} returned an unexpected shape`);
const PAGE = 100;
const MAX_PAGES = 20;

function toPlugin(p: unknown): { source: PluginRef | { type: "builtin" | "sdk" }; active: boolean; updating: boolean } {
  if (!isObj(p) || !isObj(p.source) || !isObj(p.state)) throw malformed("plugin.list");
  const s = p.source;
  const rest = { active: p.state.status === "active", updating: s.updating !== undefined };
  if (s.type === "builtin" || s.type === "sdk") return { source: { type: s.type }, ...rest };
  if (s.type === "local" && isStr(s.path)) return { source: { type: "local", path: s.path }, ...rest };
  if (s.type === "package" && isStr(s.target) && optStr(s.version)) {
    return { source: { type: "package", target: s.target, ...(s.version !== undefined ? { version: s.version } : {}) }, ...rest };
  }
  throw malformed("plugin.list");
}

export function createWorktreePort(ctx: WorktreeContext): WorktreePort {
  const { location } = ctx;
  return {
    host: {
      version: ctx.app.version,
      directory: location.directory,
      ...(location.workspaceID !== undefined ? { workspaceID: location.workspaceID } : {}),
      projectID: location.project.id,
      canonical: location.project.canonical,
    },
    async plugins() {
      const out: unknown = await ctx.plugin.list();
      if (!isObj(out) || !Array.isArray(out.data)) throw malformed("plugin.list");
      return out.data.map(toPlugin);
    },
    async worktrees(projectID) {
      const list: unknown = await ctx.worktree.list({ projectID });
      if (!Array.isArray(list)) throw malformed("worktree.list");
      return list.map((w: unknown) => {
        if (!isObj(w) || !isStr(w.directory) || !optStr(w.strategy)) throw malformed("worktree.list");
        return { directory: w.directory, ...(w.strategy !== undefined ? { strategy: w.strategy } : {}) };
      });
    },
    async session(id) {
      let info: unknown;
      try {
        info = await ctx.session.get({ sessionID: id });
      } catch (e) {
        if (isSessionNotFound(e)) return undefined;
        throw e;
      }
      if (!isObj(info) || info.id !== id || !isStr(info.projectID) || !isObj(info.location)) throw malformed("session.get");
      const { directory, workspaceID } = info.location;
      const permissions = info.permissions === undefined ? [] : toRules(info.permissions);
      if (!isStr(directory) || !optStr(workspaceID) || permissions === undefined) throw malformed("session.get");
      return { id, projectID: info.projectID, directory, permissions, ...(workspaceID !== undefined ? { workspaceID } : {}) };
    },
    async children(parentID, directory) {
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const input = { parentID, directory, limit: PAGE, ...(cursor !== undefined ? { cursor } : {}) };
        const out: unknown = await ctx.session.list(input as Parameters<typeof ctx.session.list>[0]);
        if (!isObj(out) || !Array.isArray(out.data) || !isObj(out.cursor)) throw malformed("session.list");
        const next = out.cursor.next ?? undefined; // null at the end
        if (!optStr(next)) throw malformed("session.list");
        for (const s of out.data as unknown[]) {
          // The filters are checked again: a listing that ignored them must not pass for a complete one.
          if (!isObj(s) || !isStr(s.id) || s.parentID !== parentID || !isObj(s.location) || s.location.directory !== directory) throw malformed("session.list");
          ids.push(s.id);
        }
        cursor = next;
        if (cursor === undefined || out.data.length === 0) return ids;
      }
      throw new Error("session.list did not end");
    },
    async waitIdle(id, signal) {
      await ctx.session.wait({ sessionID: id } as Parameters<typeof ctx.session.wait>[0], { signal });
    },
    projectUpdates(signal) {
      return ctx.event.subscribe({ types: ["project.updated"], signal });
    },
    async hostRules(agentID) {
      const out: unknown = await ctx.agent.get({ agentID });
      const view = isObj(out) ? toAgentView(agentID, out.data) : undefined;
      if (view === undefined) throw malformed("agent.get");
      return view.permissions;
    },
    async afterHook(cb) {
      const registration = await ctx.tool.hook("execute.after", (event) => cb(event as unknown as ExecuteAfterEvent));
      return { dispose: () => registration.dispose() };
    },
    storage: {
      set: (key, value) => ctx.storage.set(key, value),
      remove: (key) => ctx.storage.remove(key),
      async scan(prefix) {
        const entries: { key: string; value: unknown }[] = [];
        let after: string | undefined;
        for (let page = 0; page < MAX_PAGES; page++) {
          const out: unknown = await ctx.storage.scan({ prefix, limit: PAGE, ...(after !== undefined ? { after } : {}) });
          if (!isObj(out) || !Array.isArray(out.entries) || !optStr(out.next)) throw malformed("storage.scan");
          for (const e of out.entries as unknown[]) {
            if (!isObj(e) || !isStr(e.key) || !e.key.startsWith(prefix)) throw malformed("storage.scan");
            entries.push({ key: e.key, value: e.value });
          }
          after = out.next;
          if (after === undefined) return entries;
        }
        throw new Error("storage.scan did not end");
      },
    },
  };
}

export type DocumentContext = WorktreeContext & Pick<Plugin.Context, "integration" | "permission">;

export function createDocumentPort(ctx: DocumentContext): DocumentPort {
  const { host, plugins, session } = createWorktreePort(ctx);
  const ids = (list: unknown, what: string): string[] => {
    if (!Array.isArray(list)) throw malformed(what);
    return list.map((x: unknown) => {
      if (!isObj(x) || !isStr(x.id)) throw malformed(what);
      return x.id;
    });
  };
  return {
    host: { ...host, projectDirectory: ctx.location.project.directory },
    plugins,
    session,
    toolNames: async () => ids(await ctx.tool.list(), "tool.list"),
    async integrations() {
      const out: unknown = await ctx.integration.list();
      return ids(isObj(out) ? out.data : undefined, "integration.list");
    },
    approve: (input) => ctx.permission.assert(input as Parameters<typeof ctx.permission.assert>[0]),
  };
}
