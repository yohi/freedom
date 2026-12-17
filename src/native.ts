import type { Plugin } from "@opencode/plugin";
import type { AgentView } from "./agents/integrity.js";
import type { Rule } from "./guard/matrix.js";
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
