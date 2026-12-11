import { AGENT_SPECS } from "../agents/catalog.js";
import { FreedomError } from "../errors.js";
import type { EvaluateEvent, ExecuteBeforeEvent, NativePort, NativeRegistration } from "../native.js";
import type { AgentState } from "../prepare/machine.js";
import { ceilingFor, type Role } from "./matrix.js";

/** Spec 7 identity classes. `FREEDOM` = the ID is in the catalog. */
export type Identity = { kind: "FREEDOM"; id: string } | { kind: "NON_FREEDOM"; id: string } | { kind: "UNIDENTIFIED" };

export interface GuardDeps {
  /** The registry's per-agent state (spec 6.4). */
  state(id: string): AgentState;
  sessionAgent: NativePort["sessionAgent"];
}

type Effect = EvaluateEvent["effect"];

const ROLES: ReadonlyMap<string, Role> = new Map(AGENT_SPECS.map((s) => [s.id, s.role]));

/**
 * Ceiling action -> host tool names (ledger R3, host v2.5.1 registry ids):
 *   read -> read, glob -> glob, grep -> grep, question -> question, skill -> skill, shell -> shell,
 *   edit -> edit, write, patch (all three check the `edit` action).
 * Every other tool name is outside the allowlist, including `execute` (Code Mode), `subagent`, `webfetch`,
 * `websearch`, `opencode_*`, `classify`, `automation_*`, `generate_*`, MCP and plugin tools, the `bash` alias
 * (the host renames it to `shell` before plugin hooks), and unknown names.
 */
const ACTION_TOOLS: ReadonlyMap<string, readonly string[]> = new Map([
  ["read", ["read"]],
  ["glob", ["glob"]],
  ["grep", ["grep"]],
  ["question", ["question"]],
  ["skill", ["skill"]],
  ["shell", ["shell"]],
  ["edit", ["edit", "write", "patch"]],
]);

const allowlistFor = (role: Role): ReadonlySet<string> =>
  new Set([...ceilingFor(role)].flatMap((action) => ACTION_TOOLS.get(action) ?? []));

const TOOL_ALLOWLIST: Readonly<Record<Role, ReadonlySet<string>>> = Object.freeze({
  implementer: allowlistFor("implementer"),
  "read-only": allowlistFor("read-only"),
});

/** A `Map`, not an object: inherited keys such as "constructor" must not look like known effects. */
const RANK: ReadonlyMap<string, number> = new Map([
  ["allow", 0],
  ["ask", 1],
  ["deny", 2],
]);

export function classify(agentID: string | undefined): Identity {
  if (typeof agentID !== "string" || agentID === "") return { kind: "UNIDENTIFIED" };
  return ROLES.has(agentID) ? { kind: "FREEDOM", id: agentID } : { kind: "NON_FREEDOM", id: agentID };
}

/**
 * The role to enforce, per the spec 6.4 table: every state except COLLIDED_DISPOSED is guarded. A state that
 * cannot be read is treated as unconfirmed, so the agent stays guarded (fail-closed).
 */
export function guardedRole(identity: Identity, state: (id: string) => AgentState): Role | undefined {
  if (identity.kind !== "FREEDOM") return undefined;
  const role = ROLES.get(identity.id);
  if (role === undefined) return undefined;
  let current: AgentState;
  try {
    current = state(identity.id);
  } catch {
    current = "UNKNOWN";
  }
  return current === "COLLIDED_DISPOSED" ? undefined : role;
}

/** The effect a guarded agent may get at most. `received` is returned when the guard has nothing to tighten. */
function guardedTarget(id: string, role: Role, action: string, received: Effect): { effect: Effect; message?: string } {
  // An effect outside allow/ask/deny cannot be reasoned about: a guarded agent gets deny (fail-closed).
  if (!RANK.has(received)) return { effect: "deny", message: `Freedom: ${id} received an unrecognised permission effect` };
  if (!ceilingFor(role).has(action)) return { effect: "deny", message: `Freedom: ${id} may not ${action}` };
  if (role === "implementer" && action === "shell" && received === "allow") {
    return { effect: "ask", message: `Freedom: ${id} requires approval for shell` };
  }
  return { effect: received };
}

const UNIDENTIFIED_TARGET = (received: Effect): { effect: Effect; message?: string } =>
  received === "allow" ? { effect: "ask", message: "Freedom: agent identity could not be confirmed" } : { effect: received };

async function resolveEvaluateIdentity(event: EvaluateEvent, deps: GuardDeps): Promise<Identity> {
  const direct = classify(event.agent);
  if (direct.kind !== "UNIDENTIFIED") return direct;
  const read = await deps.sessionAgent(event.sessionID);
  if (!read.ok) return { kind: "UNIDENTIFIED" };
  return classify(read.agent);
}

/**
 * `permission.hook("evaluate")`. Mutates `event` in place. Never throws (a throw would be a host defect), and
 * never loosens: the final effect is the received one or stricter (allow < ask < deny). An effect value
 * outside the known three is left alone unless the target is `deny`.
 */
export async function onEvaluate(event: EvaluateEvent, deps: GuardDeps): Promise<void> {
  try {
    const received = event.effect;
    let target: { effect: Effect; message?: string };
    try {
      const identity = await resolveEvaluateIdentity(event, deps);
      if (identity.kind === "UNIDENTIFIED") {
        target = UNIDENTIFIED_TARGET(received);
      } else {
        const role = guardedRole(identity, (id) => deps.state(id));
        if (role === undefined) return; // NON_FREEDOM or COLLIDED_DISPOSED: untouched
        target = guardedTarget(identity.id, role, event.action, received);
      }
    } catch {
      target = UNIDENTIFIED_TARGET(received);
    }
    const before = RANK.get(received);
    const after = RANK.get(target.effect);
    const tighter = before === undefined ? target.effect === "deny" : after !== undefined && after > before;
    if (!tighter) return;
    event.effect = target.effect;
    if (target.message !== undefined) event.message = target.message;
  } catch {
    // Malformed or frozen event: nothing safe to do without throwing into the host.
  }
}

/**
 * `tool.hook("execute.before")`. Identity comes from `event.agent` only (spec 7). Rejects with `GUARD_BLOCKED`
 * for a guarded agent's tool outside its role's allowlist, and for an UNIDENTIFIED caller. The same rule applies
 * to nested Code Mode calls (`codemode: true`).
 */
export async function onExecuteBefore(event: ExecuteBeforeEvent, deps: GuardDeps): Promise<void> {
  if (typeof event !== "object" || event === null) {
    throw new FreedomError("GUARD_BLOCKED", "tool call event is malformed", {});
  }
  const identity = classify(event.agent);
  const tool = event.tool;
  if (identity.kind === "UNIDENTIFIED") {
    throw new FreedomError("GUARD_BLOCKED", `tool ${String(tool)} called without an agent identity`, { tool });
  }
  const role = guardedRole(identity, (id) => deps.state(id));
  if (role === undefined) return;
  if (typeof tool === "string" && TOOL_ALLOWLIST[role].has(tool)) return;
  throw new FreedomError("GUARD_BLOCKED", `${identity.id} may not use tool ${String(tool)}`, {
    agent: identity.id,
    tool,
  });
}

/**
 * Result of `installGuard`. `residual` counts hooks that were registered but whose withdrawal could not be confirmed
 * (their dispose rejected): such a hook may still be active, so the caller must not report "nothing registered".
 */
export type GuardInstall =
  | { ok: true; registrations: NativeRegistration[] }
  | { ok: false; error: string; residual: number };

/** Never throws: `String(e)` itself throws for values such as `Object.create(null)`. */
const message = (e: unknown): string => {
  try {
    return e instanceof Error ? e.message : String(e);
  } catch {
    return "unprintable error";
  }
};

/**
 * Registers both guard hooks through the port (the guard never sees ctx: spec 4, ledger R13). Never rejects. If the
 * second registration fails, the first is disposed and the outcome of that disposal is reported.
 */
export async function installGuard(
  port: Pick<NativePort, "permissionHook" | "toolHook" | "sessionAgent">,
  registry: { state(id: string): AgentState },
): Promise<GuardInstall> {
  const deps: GuardDeps = { state: (id) => registry.state(id), sessionAgent: (id) => port.sessionAgent(id) };
  let evaluate: NativeRegistration;
  try {
    evaluate = await port.permissionHook((event) => onEvaluate(event, deps));
  } catch (e) {
    return { ok: false, error: message(e), residual: 0 };
  }
  try {
    const tool = await port.toolHook((event) => onExecuteBefore(event, deps));
    return { ok: true, registrations: [evaluate, tool] };
  } catch (e) {
    const withdrawn = await Promise.resolve()
      .then(() => evaluate.dispose())
      .then(
        () => true,
        () => false,
      );
    return { ok: false, error: message(e), residual: withdrawn ? 0 : 1 };
  }
}
