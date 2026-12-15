import type { AgentSpec } from "../agents/catalog.js";
import { capabilityForAction, capabilityForTool, invariantFor, isEffect, rankOf, type CapabilityID, type Effect } from "./capabilities.js";
import { ownerEffect, type PermissionPolicy } from "./policy.js";

export type DecisionSubject =
  | { kind: "MANAGED"; spec: AgentSpec }
  | { kind: "UNIDENTIFIED" }
  | { kind: "NON_FREEDOM" }
  | { kind: "COLLIDED_DISPOSED" };

export type Reason =
  | "NATIVE_UNCHANGED"
  | "NATIVE_MORE_RESTRICTIVE"
  | "INVARIANT_LIMIT"
  | "OWNER_RESTRICTION"
  | "UNKNOWN_EFFECT"
  | "UNKNOWN_CAPABILITY"
  | "UNIDENTIFIED"
  | "NOT_MANAGED"
  | "NATIVE_REQUIRED";
export type Disposition = "UNCHANGED" | "TIGHTEN" | "BLOCK" | "PASS_THROUGH" | "REQUIRE_NATIVE";

export interface Decision {
  readonly stage: "evaluate" | "execute.before";
  readonly agent: AgentSpec["id"] | "UNIDENTIFIED" | "NON_FREEDOM" | "COLLIDED_DISPOSED";
  readonly capability: CapabilityID | "UNKNOWN";
  readonly invariant: Effect | null;
  readonly owner: Effect | null;
  readonly native_received: Effect | null;
  readonly freedom_decision: Effect | null;
  readonly reason: Reason;
  readonly disposition: Disposition;
  readonly final_host_effect: "UNKNOWN";
}

const make = (d: Omit<Decision, "final_host_effect">): Decision => Object.freeze({ ...d, final_host_effect: "UNKNOWN" as const });
const agentOf = (s: DecisionSubject): Decision["agent"] => (s.kind === "MANAGED" ? s.spec.id : s.kind);
const maxEffect = (...e: Effect[]): Effect => e.reduce((a, b) => (rankOf(b) > rankOf(a) ? b : a));

/** Pure decision for `permission.evaluate`. Never retains a raw input value. */
export function resolveEvaluate(subject: DecisionSubject, action: unknown, received: unknown, policy: PermissionPolicy): Decision {
  const capability = capabilityForAction(action);
  const known = isEffect(received) ? received : null;
  const base = { stage: "evaluate" as const, agent: agentOf(subject), capability: capability ?? ("UNKNOWN" as const), native_received: known };
  const none = { invariant: null, owner: null };

  if (subject.kind === "NON_FREEDOM" || subject.kind === "COLLIDED_DISPOSED") {
    return make({ ...base, ...none, freedom_decision: null, reason: "NOT_MANAGED", disposition: "PASS_THROUGH" });
  }
  const settle = (freedom: Effect, reason: Reason, extra: { invariant: Effect | null; owner: Effect | null }): Decision =>
    make({ ...base, ...extra, freedom_decision: freedom, reason, disposition: freedom === known ? "UNCHANGED" : "TIGHTEN" });

  if (subject.kind === "UNIDENTIFIED") {
    const freedom: Effect = known === null ? "deny" : known === "allow" ? "ask" : known;
    return settle(freedom, "UNIDENTIFIED", none);
  }
  const spec = subject.spec;
  if (known === null) {
    const inv = capability === undefined ? null : invariantFor(spec.role, capability);
    return settle("deny", "UNKNOWN_EFFECT", { invariant: inv, owner: capability === undefined ? null : ownerEffect(policy, spec, capability) });
  }
  if (capability === undefined) return settle("deny", "UNKNOWN_CAPABILITY", none);

  const invariant = invariantFor(spec.role, capability);
  const owner = ownerEffect(policy, spec, capability);
  const limit = maxEffect(invariant, owner);
  const freedom = maxEffect(limit, known);
  const reason: Reason =
    rankOf(freedom) > rankOf(known)
      ? rankOf(owner) > rankOf(invariant) ? "OWNER_RESTRICTION" : "INVARIANT_LIMIT"
      : rankOf(known) > rankOf(limit) ? "NATIVE_MORE_RESTRICTIVE" : "NATIVE_UNCHANGED";
  return settle(freedom, reason, { invariant, owner });
}

/** Pure decision for `tool.execute.before`. allow/ask are never a final permission, only REQUIRE_NATIVE. */
export function resolveTool(subject: DecisionSubject, tool: unknown, policy: PermissionPolicy): Decision {
  const capability = capabilityForTool(tool);
  const base = { stage: "execute.before" as const, agent: agentOf(subject), capability: capability ?? ("UNKNOWN" as const), native_received: null };
  const none = { invariant: null, owner: null };
  if (subject.kind === "NON_FREEDOM" || subject.kind === "COLLIDED_DISPOSED") {
    return make({ ...base, ...none, freedom_decision: null, reason: "NOT_MANAGED", disposition: "PASS_THROUGH" });
  }
  if (subject.kind === "UNIDENTIFIED") {
    return make({ ...base, ...none, freedom_decision: "deny", reason: "UNIDENTIFIED", disposition: "BLOCK" });
  }
  if (capability === undefined) {
    return make({ ...base, ...none, freedom_decision: "deny", reason: "UNKNOWN_CAPABILITY", disposition: "BLOCK" });
  }
  const invariant = invariantFor(subject.spec.role, capability);
  const owner = ownerEffect(policy, subject.spec, capability);
  const effect = maxEffect(invariant, owner);
  if (effect === "deny") {
    const reason: Reason = rankOf(owner) > rankOf(invariant) ? "OWNER_RESTRICTION" : "INVARIANT_LIMIT";
    return make({ ...base, invariant, owner, freedom_decision: "deny", reason, disposition: "BLOCK" });
  }
  return make({ ...base, invariant, owner, freedom_decision: effect, reason: "NATIVE_REQUIRED", disposition: "REQUIRE_NATIVE" });
}
