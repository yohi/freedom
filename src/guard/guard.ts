import { ALL_AGENT_SPECS, type AnyAgentSpec } from "../agents/catalog.js";
import { FreedomError } from "../errors.js";
import type { EvaluateEvent, ExecuteBeforeEvent, NativePort, NativeRegistration, WorktreePort } from "../native.js";
import type { AgentState } from "../prepare/machine.js";
import { DEFAULT_RESOLVED_POLICY } from "../policy/legacy.js";
import { WORKTREE_TOOLS } from "../policy/resolve.js";
import type { AgentID, AgentPolicy, ResolvedPolicy } from "../policy/types.js";
import type { OrchestratorRole, Role } from "./matrix.js";
import {
  WebfetchLedger,
  decideEvaluate,
  decideTool,
  delegationTargets,
  isDelegation,
  permissionKey,
  readToolInfo,
  webfetchViewFrom,
  type Decision,
  type DecisionSubject,
} from "./decide.js";
import type { DocumentGuard, DocumentVerdict } from "./documents.js";
import type { WorktreeGuard } from "./worktree.js";

/** Spec 7 identity classes. `FREEDOM` = the ID is in the catalog. */
export type Identity = { kind: "FREEDOM"; id: string } | { kind: "NON_FREEDOM"; id: string } | { kind: "UNIDENTIFIED" };

export interface GuardEvaluateObservation {
  readonly correlationID: string;
  readonly event: Readonly<Pick<EvaluateEvent, "sessionID" | "agent" | "action" | "resources" | "effect" | "message">>;
  readonly decision: Decision;
  readonly applied: boolean;
}

export interface GuardDeps {
  /** The registry's per-agent state (spec 6.4). */
  state(id: string): AgentState;
  /** The state after pending rechecks settled. Used only for the target of an orchestrator's delegation; absent = unverified. */
  status?(id: string): Promise<{ state: AgentState }>;
  sessionAgent: NativePort["sessionAgent"];
  /** The same immutable policy snapshot the registry projects into the native rules. Defaults to the v0.6.0 behaviour. */
  readonly policy?: ResolvedPolicy;
  /** WebFetch call records for path confirmation (spec 8.2). One per installed guard; WebFetch only, never used for MCP. */
  readonly ledger?: WebfetchLedger;
  /** Present when the Owner opted `freedom/murrue` in to the Worktree tools. */
  readonly worktree?: Pick<WorktreeGuard, "before" | "after" | "delegation">;
  /** Present when the Owner opted an agent in to saving its own documents. */
  readonly documents?: Pick<DocumentGuard, "before" | "evaluate">;
  /** Called only for an actual tighten / block. `applied` is whether the change was confirmed. Never alters a decision. */
  readonly observe?: (decision: Decision, applied: boolean) => void;
  /** Test-only paired evidence for one evaluate-hook invocation; never affects authorization. */
  readonly onEvaluateObservation?: (observation: GuardEvaluateObservation) => void;
}

const NO_LEDGER = new WebfetchLedger();
const agentPolicyOf = (policy: ResolvedPolicy, subject: DecisionSubject): AgentPolicy | undefined =>
  subject.kind === "MANAGED" && Object.hasOwn(policy.agents, subject.spec.id) ? policy.agents[subject.spec.id] : undefined;

const SPECS: ReadonlyMap<string, AnyAgentSpec> = new Map(ALL_AGENT_SPECS.map((s) => [s.id, s]));
let evaluateObservationSequence = 0;

export function classify(agentID: string | undefined): Identity {
  if (typeof agentID !== "string" || agentID === "") return { kind: "UNIDENTIFIED" };
  return SPECS.has(agentID) ? { kind: "FREEDOM", id: agentID } : { kind: "NON_FREEDOM", id: agentID };
}

/**
 * The role to enforce, per the spec 6.4 table: every state except COLLIDED_DISPOSED is guarded. A state that
 * cannot be read is treated as unconfirmed, so the agent stays guarded (fail-closed).
 */
export function guardedRole(identity: Identity, state: (id: string) => AgentState): Role | OrchestratorRole | undefined {
  if (identity.kind !== "FREEDOM") return undefined;
  const role = SPECS.get(identity.id)?.role;
  if (role === undefined) return undefined;
  let current: AgentState;
  try {
    current = state(identity.id);
  } catch {
    current = "UNKNOWN";
  }
  return current === "COLLIDED_DISPOSED" ? undefined : role;
}

/** The decision subject for an identity. */
function subjectFor(identity: Identity, state: (id: string) => AgentState, policy: ResolvedPolicy): DecisionSubject {
  if (identity.kind === "UNIDENTIFIED") return { kind: "UNIDENTIFIED" };
  const spec = SPECS.get(identity.id);
  if (identity.kind === "NON_FREEDOM" || spec === undefined) return { kind: "NON_FREEDOM" };
  // Not opted in: Freedom registered no such agent, so one with this ID is the user's own.
  if (spec.role === "orchestrator" && !Object.hasOwn(policy.agents, spec.id)) return { kind: "NON_FREEDOM" };
  let current: AgentState = "UNKNOWN";
  try {
    current = state(identity.id);
  } catch {
    // Registry failures must never grant Erica's research.fetch exception.
  }
  if (current === "COLLIDED_DISPOSED") return { kind: "COLLIDED_DISPOSED" };
  return { kind: "MANAGED", spec, registryVerified: current === "VERIFIED" };
}

/** Whether every target is a verified Freedom definition. A failed read is not a verification. */
async function delegatesVerified(deps: GuardDeps, targets: unknown): Promise<boolean> {
  if (deps.status === undefined || !Array.isArray(targets)) return false;
  try {
    for (const id of targets as unknown[]) {
      if (typeof id !== "string" || (await deps.status(id)).state !== "VERIFIED") return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** The message for a tightened effect: fixed text plus the agent id and the action name, as before. */
function messageFor(d: Decision, id: string, action: unknown): string {
  if (d.reason === "UNIDENTIFIED") return "Freedom: agent identity could not be confirmed";
  if (d.reason === "UNKNOWN_EFFECT") return `Freedom: ${id} received an unrecognised permission effect`;
  if (d.freedom_decision === "ask") return `Freedom: ${id} requires approval for ${String(action)}`;
  return `Freedom: ${id} may not ${String(action)}`;
}

async function resolveEvaluateIdentity(event: EvaluateEvent, deps: GuardDeps): Promise<Identity> {
  const direct = classify(event.agent);
  if (direct.kind !== "UNIDENTIFIED") return direct;
  const read = await deps.sessionAgent(event.sessionID);
  if (!read.ok) return { kind: "UNIDENTIFIED" };
  return classify(read.agent);
}

/** Observer failures never reach the authorization path. */
function notify(deps: GuardDeps, decision: Decision, applied: boolean): void {
  if (deps.observe === undefined) return;
  try {
    deps.observe(decision, applied);
  } catch {
    // swallowed: observation can neither change nor block a decision
  }
}

/** Separate test-only observation failures from the authorization path. */
function notifyEvaluateObservation(
  deps: GuardDeps,
  event: EvaluateEvent,
  decision: Decision,
  applied: boolean,
): void {
  if (deps.onEvaluateObservation === undefined) return;
  try {
    const correlationID = `evaluate-${++evaluateObservationSequence}`;
    const eventSnapshot = Object.freeze({
      sessionID: event.sessionID,
      agent: event.agent,
      action: event.action,
      resources: Object.freeze([...event.resources]),
      effect: event.effect,
      message: event.message,
    });
    deps.onEvaluateObservation(Object.freeze({ correlationID, event: eventSnapshot, decision, applied }));
  } catch {
    // swallowed: test evidence can neither change nor block a decision
  }
}

/** The document checks, for an `edit` the rules do not already deny to an agent with the `documents` opt-in. */
async function documentVerdict(event: EvaluateEvent, deps: GuardDeps, decision: Decision, agent: AgentPolicy | undefined): Promise<DocumentVerdict | undefined> {
  if (agent?.documents === undefined || event.action !== "edit" || decision.freedom_decision === "deny") return undefined;
  if (decision.freedom_decision !== "allow") return { effect: "deny", reason: "ASK_NOT_SUPPORTED" };
  if (deps.documents === undefined) return { effect: "deny", reason: "CHECK_FAILED" };
  return deps.documents.evaluate(event, decision.agent, agent.documents, () => delegatesVerified(deps, [decision.agent]));
}

const documentDecision = (d: Decision, v: DocumentVerdict): Decision =>
  v.effect === "allow" ? d : Object.freeze({ ...d, freedom_decision: v.effect, reason: v.effect === "ask" ? "DOCUMENT_APPROVAL" : "DOCUMENT_REFUSED", disposition: "TIGHTEN" });

const documentMessage = (id: string, v: DocumentVerdict & { effect: "deny" }): string =>
  `Freedom: ${id} may not save this document: ${v.reason}. ${v.reason === "CHANGE_UNKNOWN" ? "The text to replace may not match exactly once: read the file and correct the call." : "Do not retry it another way."}${v.feedback ? ` ${v.feedback}` : ""}`;

/**
 * `permission.hook("evaluate")`. Mutates `event` in place. Never throws (a throw would be a host defect), and
 * never loosens: the final effect is the received one or stricter (allow < ask < deny). The decision comes from
 * the Resolver. The effect is applied and confirmed separately from the message, and the observer is separate again.
 */
export async function onEvaluate(event: EvaluateEvent, deps: GuardDeps): Promise<void> {
  try {
    const policy = deps.policy ?? DEFAULT_RESOLVED_POLICY;
    const received = event.effect;
    let subject: DecisionSubject;
    let id = "";
    try {
      const identity = await resolveEvaluateIdentity(event, deps);
      subject = subjectFor(identity, (x) => deps.state(x), policy);
      if (identity.kind === "FREEDOM") id = identity.id;
    } catch {
      subject = { kind: "UNIDENTIFIED" };
    }
    let resources: unknown;
    try {
      resources = event.resources;
    } catch {
      resources = undefined; // an unreadable resource list is never an allowed one
    }
    const agent = agentPolicyOf(policy, subject);
    let webfetch: ReturnType<typeof webfetchViewFrom> | undefined;
    try {
      webfetch = webfetchViewFrom(event, subject.kind === "MANAGED" ? (subject.spec.id as AgentID) : undefined);
    } catch {
      webfetch = undefined; // unreadable source data is never evidence of a normal WebFetch
    }
    const verified = isDelegation(subject, event.action) ? await delegatesVerified(deps, resources) : undefined;
    let decision = decideEvaluate(
      subject,
      { action: event.action, received, resources, webfetch, delegatesVerified: verified },
      agent,
      deps.ledger ?? NO_LEDGER,
    );
    const document = await documentVerdict(event, deps, decision, agent);
    if (document !== undefined) decision = documentDecision(decision, document);
    if (decision.disposition !== "TIGHTEN" || decision.freedom_decision === null) return;
    const target = decision.freedom_decision;
    let applied = false;
    try {
      event.effect = target;
      applied = event.effect === target;
    } catch {
      applied = false;
    }
    if (applied) {
      try {
        event.message = document?.effect === "deny" ? documentMessage(id, document) : messageFor(decision, id, event.action);
      } catch {
        // The effect stays applied: a message that cannot be written is not a reason to loosen or re-decide.
      }
    }
    notify(deps, decision, applied);
    notifyEvaluateObservation(deps, event, decision, applied);
  } catch {
    // Malformed or frozen event: nothing safe to do without throwing into the host.
  }
}

/**
 * Records a WebFetch tool call that was not blocked, so a later `webfetch` evaluate can be recognised as that call (spec 8.2).
 * The record never changes a decision; a failure here only means the later evaluate cannot be confirmed (deny-side).
 */
function recordWebfetch(deps: GuardDeps, event: ExecuteBeforeEvent, tool: unknown, info: ReturnType<typeof readToolInfo>, subject: DecisionSubject, codemode: unknown): void {
  if (deps.ledger === undefined || subject.kind !== "MANAGED" || typeof tool !== "string") return;
  try {
    if (permissionKey(tool, info) !== "webfetch") return;
    const { sessionID, id } = event;
    if (typeof sessionID !== "string" || typeof id !== "string") return;
    deps.ledger.record(sessionID, id, { agent: subject.spec.id as AgentID, path: codemode === true ? "CODEMODE_TOOL" : "DIRECT" });
  } catch {
    // unrecorded: the later evaluate falls back to codemode.fetch
  }
}

/**
 * The checks behind an orchestrator's `worktree` opt-in, for a call every other rule let pass: the Worktree tools
 * themselves, and delegation while a move is unconfirmed. Returns the reason of a refusal.
 */
async function worktreeRefusal(deps: GuardDeps, event: ExecuteBeforeEvent, key: string, subject: DecisionSubject, agent: AgentPolicy | undefined): Promise<string | undefined> {
  if (subject.kind !== "MANAGED" || subject.spec.role !== "orchestrator" || agent?.worktree === undefined) return undefined;
  const tools: readonly string[] = WORKTREE_TOOLS;
  const own = tools.includes(key) || tools.includes(event.tool);
  if (!own && key !== "subagent") return undefined;
  if (deps.worktree === undefined) return "CHECK_FAILED";
  if (!own) return deps.worktree.delegation(event);
  return (await delegatesVerified(deps, [subject.spec.id])) ? deps.worktree.before(event) : "AGENT_UNVERIFIED";
}

/** Every tool that uses `edit`, for an agent with the `documents` opt-in. Returns the reason of a refusal. */
async function documentRefusal(deps: GuardDeps, event: ExecuteBeforeEvent, key: string, subject: DecisionSubject, agent: AgentPolicy | undefined): Promise<string | undefined> {
  if (subject.kind !== "MANAGED" || agent?.documents === undefined || key !== "edit") return undefined;
  return deps.documents === undefined ? "CHECK_FAILED" : deps.documents.before(event, agent.documents, () => delegatesVerified(deps, [subject.spec.id]));
}

/**
 * `tool.hook("execute.before")`. Identity comes from `event.agent` only (spec 7). Rejects with `GUARD_BLOCKED`
 * for a guarded agent's tool outside its role's allowlist or denied by the owner policy, and for an UNIDENTIFIED
 * caller. The same rule applies to nested Code Mode calls (`codemode: true`). An allow/ask capability is never a
 * final permission here: the native rules and the evaluate hook own that.
 */
export async function onExecuteBefore(event: ExecuteBeforeEvent, deps: GuardDeps): Promise<void> {
  if (typeof event !== "object" || event === null) {
    throw new FreedomError("GUARD_BLOCKED", "tool call event is malformed", {});
  }
  const identity = classify(event.agent);
  const tool = event.tool;
  let call: { codemode: unknown; input: unknown };
  try {
    call = { codemode: event.codemode, input: event.input };
  } catch {
    call = { codemode: true, input: undefined }; // unreadable call data fails closed
  }
  let info: ReturnType<typeof readToolInfo> = {};
  try {
    info = readToolInfo(event.info);
  } catch {
    info = {};
  }
  const policy = deps.policy ?? DEFAULT_RESOLVED_POLICY;
  const subject = subjectFor(identity, (id) => deps.state(id), policy);
  const verified = typeof tool === "string" && isDelegation(subject, permissionKey(tool, info))
    ? await delegatesVerified(deps, delegationTargets(call.input))
    : undefined;
  const decision = decideTool(subject, tool, info, { ...call, delegatesVerified: verified }, agentPolicyOf(policy, subject), policy.source);
  if (decision.disposition !== "BLOCK") {
    const args = [deps, event, permissionKey(tool, info), subject, agentPolicyOf(policy, subject)] as const;
    const refusal = (await worktreeRefusal(...args)) ?? (await documentRefusal(...args));
    if (refusal !== undefined) {
      throw new FreedomError("GUARD_BLOCKED", `${identity.kind === "FREEDOM" ? identity.id : "agent"} may not use tool ${tool}: ${refusal}`, { tool, reason: refusal });
    }
    recordWebfetch(deps, event, tool, info, subject, call.codemode);
    return;
  }
  notify(deps, decision, true);
  if (identity.kind === "UNIDENTIFIED") {
    throw new FreedomError("GUARD_BLOCKED", `tool ${String(tool)} called without an agent identity`, { tool });
  }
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

/** The Worktree checks and the one further hook they need. */
export interface WorktreeInstall {
  readonly guard: Pick<WorktreeGuard, "before" | "after" | "delegation" | "start" | "stop">;
  readonly port: Pick<WorktreePort, "afterHook">;
}

/**
 * Registers the guard hooks through the port (the guard never sees ctx: spec 4, ledger R13): two, and `execute.after` with
 * the Worktree opt-in. Never rejects. If a registration fails, the earlier ones are disposed and the outcome is reported.
 */
export async function installGuard(
  port: Pick<NativePort, "permissionHook" | "toolHook" | "sessionAgent">,
  registry: Pick<GuardDeps, "state" | "status">,
  policy: ResolvedPolicy = DEFAULT_RESOLVED_POLICY,
  observe?: GuardDeps["observe"],
  onEvaluateObservation?: GuardDeps["onEvaluateObservation"],
  worktree?: WorktreeInstall,
  documents?: GuardDeps["documents"],
): Promise<GuardInstall> {
  const deps: GuardDeps = {
    state: (id) => registry.state(id),
    ...(registry.status !== undefined ? { status: (id: string) => registry.status!(id) } : {}),
    sessionAgent: (id) => port.sessionAgent(id),
    policy,
    ledger: new WebfetchLedger(),
    observe,
    onEvaluateObservation,
    ...(worktree !== undefined ? { worktree: worktree.guard } : {}),
    ...(documents !== undefined ? { documents } : {}),
  };
  const registrations: NativeRegistration[] = [];
  try {
    registrations.push(await port.permissionHook((event) => onEvaluate(event, deps)));
    registrations.push(await port.toolHook((event) => onExecuteBefore(event, deps)));
    if (worktree !== undefined) {
      const { guard } = worktree;
      const after = await worktree.port.afterHook((event) => guard.after(event));
      guard.start();
      registrations.push({
        dispose: () => {
          guard.stop();
          return after.dispose();
        },
      });
    }
    return { ok: true, registrations };
  } catch (e) {
    const withdrawn = await Promise.allSettled(registrations.map((r) => Promise.resolve().then(() => r.dispose())));
    return { ok: false, error: message(e), residual: withdrawn.filter((w) => w.status === "rejected").length };
  }
}
