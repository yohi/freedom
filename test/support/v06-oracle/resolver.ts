// Frozen copy of the v0.6.0 authorization engine (spec 4). Test-only comparison baseline: nothing in src/ imports it.
import type { AgentSpec } from "../../../src/agents/catalog.js";
import { capabilityForAction, capabilityForTool, invariantFor, isEffect, rankOf, type CapabilityID, type Effect } from "./capabilities.js";
import { fetchURLAllowed } from "../../../src/guard/fetch-url.js";
import { fetchAllowFor, ownerEffect, type PermissionPolicy } from "./policy.js";

export type DecisionSubject =
  | { kind: "MANAGED"; spec: AgentSpec; registryVerified?: boolean }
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
  | "NATIVE_REQUIRED"
  | "RESOURCE_NOT_ALLOWED"
  | "ASK_NOT_SUPPORTED"
  | "AGENT_UNVERIFIED";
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
const maxEffect = (a: Effect, b: Effect): Effect => (rankOf(b) > rankOf(a) ? b : a);

function researchFetchEvaluate(
  received: Effect,
  registryVerified: boolean,
  resources: unknown,
  allow: readonly string[],
): { effect: Effect; reason: Reason } {
  if (received === "ask") return { effect: "deny", reason: "ASK_NOT_SUPPORTED" };
  if (!registryVerified) return { effect: "deny", reason: "AGENT_UNVERIFIED" };
  const inside = Array.isArray(resources) && resources.length > 0 &&
    resources.every((resource: unknown) => fetchURLAllowed(resource, allow));
  return inside
    ? { effect: "allow", reason: "NATIVE_UNCHANGED" }
    : { effect: "deny", reason: "RESOURCE_NOT_ALLOWED" };
}

/** Pure decision for `permission.evaluate`. Never retains a raw input value. */
export function resolveEvaluate(subject: DecisionSubject, action: unknown, received: unknown, policy: PermissionPolicy, resources?: unknown): Decision {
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
  const allow = capability === "research.fetch" ? fetchAllowFor(policy, spec) : [];
  if (allow.length > 0 && known !== "deny") {
    const result = researchFetchEvaluate(known, subject.registryVerified === true, resources, allow);
    return settle(result.effect, result.reason, { invariant, owner });
  }
  const limit = maxEffect(invariant, owner);
  const freedom = maxEffect(limit, known);
  const reason: Reason =
    rankOf(freedom) > rankOf(known)
      ? rankOf(owner) > rankOf(invariant) ? "OWNER_RESTRICTION" : "INVARIANT_LIMIT"
      : rankOf(known) > rankOf(limit) ? "NATIVE_MORE_RESTRICTIVE" : "NATIVE_UNCHANGED";
  return settle(freedom, reason, { invariant, owner });
}

/** Pure decision for `tool.execute.before`. allow/ask are never a final permission, only REQUIRE_NATIVE. */
/** The url of a plain-object tool input, read without running an accessor; undefined when absent or not a string. */
function inputURL(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  try {
    if (Array.isArray(input)) return undefined;
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const d = Object.getOwnPropertyDescriptor(input, "url");
    return d !== undefined && "value" in d && typeof d.value === "string" ? d.value : undefined;
  } catch {
    return undefined;
  }
}

export function resolveTool(
  subject: DecisionSubject,
  tool: unknown,
  policy: PermissionPolicy,
  call?: { readonly codemode: unknown; readonly input: unknown },
): Decision {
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
  const allow = capability === "research.fetch" ? fetchAllowFor(policy, subject.spec) : [];
  if (allow.length > 0) {
    if (subject.registryVerified !== true) {
      return make({ ...base, invariant, owner, freedom_decision: "deny", reason: "AGENT_UNVERIFIED", disposition: "BLOCK" });
    }
    // research.fetch, enabled: the call must be direct (not Code Mode) and carry an allowed url (fragment ignored, as the host does).
    const url = call === undefined || call.codemode === true ? undefined : inputURL(call.input)?.split("#")[0];
    if (!fetchURLAllowed(url, allow)) {
      return make({ ...base, invariant, owner, freedom_decision: "deny", reason: "RESOURCE_NOT_ALLOWED", disposition: "BLOCK" });
    }
    return make({ ...base, invariant, owner, freedom_decision: "allow", reason: "NATIVE_REQUIRED", disposition: "REQUIRE_NATIVE" });
  }
  const effect = maxEffect(invariant, owner);
  if (effect === "deny") {
    const reason: Reason = rankOf(owner) > rankOf(invariant) ? "OWNER_RESTRICTION" : "INVARIANT_LIMIT";
    return make({ ...base, invariant, owner, freedom_decision: "deny", reason, disposition: "BLOCK" });
  }
  return make({ ...base, invariant, owner, freedom_decision: effect, reason: "NATIVE_REQUIRED", disposition: "REQUIRE_NATIVE" });
}
