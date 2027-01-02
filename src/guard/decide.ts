import { AGENT_SPECS, type AnyAgentSpec } from "../agents/catalog.js";
import { HOLD_ACTIONS } from "../policy/resolve.js";
import { effectFor, mostPermissive, rankOf, reachableEffects, wildcardMatch, isEffect, type Effect } from "../policy/match.js";
import type { AgentID, AgentPolicy } from "../policy/types.js";
import { fetchURLAllowed } from "./fetch-url.js";
import { WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED, WEBFETCH_DIRECT_SOURCE_CONFIRMED } from "./gates.js";

/**
 * The pure decision contract of the permission guard (spec 5.2, 5.3, 6.2, 8.2). No I/O, no logging. It replaces the
 * v0.6.0 capability engine; the cutover to it is a single step (F-003).
 */
export type DecisionSubject =
  | { kind: "MANAGED"; spec: AnyAgentSpec; registryVerified?: boolean }
  | { kind: "UNIDENTIFIED" }
  | { kind: "NON_FREEDOM" }
  | { kind: "COLLIDED_DISPOSED" };

export type Reason =
  | "HOLD"
  | "ASK_UNAVAILABLE"
  | "PROFILE_DENY"
  | "PROFILE_CEILING"
  | "MCP_PROFILE_DENY"
  | "MCP_RULE_CONFLICT"
  | "MCP_IDENTITY_MISMATCH"
  | "MCP_IDENTITY_UNAVAILABLE"
  | "CODEMODE_FETCH_DENIED"
  | "RESOURCE_NOT_ALLOWED"
  | "ASK_NOT_SUPPORTED"
  | "AGENT_UNVERIFIED"
  | "DELEGATE_NOT_ALLOWED"
  | "DOCUMENT_APPROVAL"
  | "DOCUMENT_REFUSED"
  | "UNIDENTIFIED"
  | "UNKNOWN_EFFECT"
  | "NATIVE_UNCHANGED"
  | "NOT_MANAGED"
  | "NATIVE_REQUIRED";
export type KeyClass = "NATIVE_ASSERTING" | "NON_ASSERTING" | "MCP" | "CODEMODE_FETCH" | "HOLD";
export type Disposition = "UNCHANGED" | "TIGHTEN" | "BLOCK" | "PASS_THROUGH" | "REQUIRE_NATIVE";

export interface Decision {
  readonly stage: "evaluate" | "execute.before";
  readonly agent: AgentID | "UNIDENTIFIED" | "NON_FREEDOM" | "COLLIDED_DISPOSED";
  readonly key_class: KeyClass | null;
  readonly native_received: Effect | null;
  readonly freedom_decision: Effect | null;
  readonly reason: Reason;
  readonly disposition: Disposition;
  readonly final_host_effect: "UNKNOWN";
}

const make = (d: Omit<Decision, "final_host_effect">): Decision => Object.freeze({ ...d, final_host_effect: "UNKNOWN" as const });
const agentOf = (s: DecisionSubject): Decision["agent"] => (s.kind === "MANAGED" ? s.spec.id : s.kind);

/**
 * Tools whose body calls `permission.assert` on the pinned host (OpenCode v2.5.1, `tool/plugin/*.ts`): only these get a
 * Native `ask` prompt. Re-check when the host version changes. MCP tools matched by an `mcp` rule also assert (mcp.ts).
 */
export const ASSERTING_TOOLS: ReadonlySet<string> = new Set([
  "read", "glob", "grep", "edit", "write", "patch", "shell", "webfetch", "websearch", "skill", "question", "subagent", "todowrite",
]);
/** Tool names covered by the v0.6.0 guard, before v3 made tool permissions configurable. */
const V06_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read", "glob", "grep", "edit", "write", "patch", "shell", "question", "skill", "webfetch",
]);
/** The key a tool is authorised under when the host did not give one (host `write`/`patch` declare `edit`). */
const COMPAT: ReadonlyMap<string, string> = new Map([["write", "edit"], ["patch", "edit"]]);

export interface ToolInfoView {
  readonly namespace?: string;
  readonly permission?: string;
}

const ownDataValue = (obj: unknown, key: string): unknown => {
  if (typeof obj !== "object" || obj === null) return undefined;
  const d = Object.getOwnPropertyDescriptor(obj, key);
  return d !== undefined && "value" in d ? (d.value as unknown) : undefined;
};

/** Reads `info.options.{namespace,permission}` as own data only; an accessor or a non-string is treated as absent. */
export function readToolInfo(info: unknown): ToolInfoView {
  try {
    const options = ownDataValue(info, "options");
    const namespace = ownDataValue(options, "namespace");
    const permission = ownDataValue(options, "permission");
    return {
      ...(typeof namespace === "string" && namespace !== "" ? { namespace } : {}),
      ...(typeof permission === "string" && permission !== "" ? { permission } : {}),
    };
  } catch {
    return {};
  }
}

export function permissionKey(tool: string, info: ToolInfoView): string {
  return info.permission ?? COMPAT.get(tool) ?? tool;
}

// ---- WebFetch path knowledge (spec 8.2) ------------------------------------------------------------------------

export type WebfetchPath = "DIRECT" | "CODEMODE_TOOL";
export interface WebfetchSourceView {
  readonly sourceId?: string;
  readonly hasMethod: boolean;
  readonly sessionID?: string;
  readonly agent?: AgentID;
}
export const LEDGER_CAPACITY = 1024;

/** WebFetch-only, bounded (FIFO), in-memory. Only ever used to positively confirm a normal WebFetch tool call. */
export class WebfetchLedger {
  private readonly map = new Map<string, { agent: AgentID; path: WebfetchPath }>();
  record(sessionID: string, callID: string, value: { agent: AgentID; path: WebfetchPath }): void {
    const key = `${sessionID}\u0000${callID}`;
    this.map.delete(key);
    this.map.set(key, { agent: value.agent, path: value.path });
    while (this.map.size > LEDGER_CAPACITY) this.map.delete(this.map.keys().next().value as string);
  }
  get(sessionID: string, callID: string): { agent: AgentID; path: WebfetchPath } | undefined {
    return this.map.get(`${sessionID}\u0000${callID}`);
  }
}

/** The agent's Code Mode `execute` action can only be denied (so the guard rejects the `execute` tool before it runs). */
export const executeEffectivelyProhibited = (agent: AgentPolicy): boolean =>
  mostPermissive(reachableEffects(agent.rules, "execute")) === "deny";

/**
 * Whether an evaluate event for `webfetch` is a normal WebFetch tool call (as opposed to a Code Mode fetch). With Code
 * Mode effectively prohibited, always. Otherwise only a positively confirmed, ledgered call on a confirmed path.
 */
export function webfetchIsNormal(agent: AgentPolicy, view: WebfetchSourceView | undefined, ledger: WebfetchLedger): boolean {
  if (executeEffectivelyProhibited(agent)) return true;
  if (view === undefined || view.hasMethod) return false;
  if (view.sourceId === undefined || view.sessionID === undefined || view.agent === undefined) return false;
  const entry = ledger.get(view.sessionID, view.sourceId);
  if (entry === undefined || entry.agent !== view.agent) return false;
  if (entry.path === "DIRECT") return WEBFETCH_DIRECT_SOURCE_CONFIRMED;
  if (entry.path === "CODEMODE_TOOL") return WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED;
  return false;
}

/** Builds the view from an evaluate event, reading own data only. `agent` is the confirmed Freedom agent id. */
export function webfetchViewFrom(event: { sessionID: unknown; source?: unknown; metadata?: unknown }, agent: AgentID | undefined): WebfetchSourceView {
  let sourceId: string | undefined;
  let hasMethod = true; // unreadable metadata is not evidence of a normal WebFetch
  let sessionID: string | undefined;
  try {
    const id = ownDataValue(event.source, "id");
    if (typeof id === "string" && id !== "") sourceId = id;
    hasMethod = event.metadata !== undefined && event.metadata !== null && typeof event.metadata === "object"
      ? Object.getOwnPropertyDescriptor(event.metadata, "method") !== undefined
      : event.metadata !== undefined && event.metadata !== null;
    if (typeof event.sessionID === "string") sessionID = event.sessionID;
  } catch {
    hasMethod = true;
  }
  return { ...(sourceId !== undefined ? { sourceId } : {}), hasMethod, ...(sessionID !== undefined ? { sessionID } : {}), ...(agent !== undefined ? { agent } : {}) };
}

// ---- delegation (orchestrator only) ------------------------------------------------------------------------------

const DELEGATES: ReadonlySet<string> = new Set(AGENT_SPECS.map((s) => s.id));

/** Whether this call is an orchestrator's delegation, whose target Freedom checks itself: host-wide rules may allow any agent. */
export const isDelegation = (subject: DecisionSubject, key: unknown): boolean =>
  subject.kind === "MANAGED" && subject.spec.role === "orchestrator" && key === "subagent";

/** The target of a `subagent` tool input: its `agent` field as own data. Description and markers are never consulted. */
export const delegationTargets = (input: unknown): readonly unknown[] => [ownDataValue(input, "agent")];

/** The strictest effect over all targets. Anything but specialists whose definition is verified as Freedom's is denied. */
function decideDelegation(agent: AgentPolicy, targets: unknown, verified: boolean | undefined): { effect: Effect; reason: Reason } {
  if (!Array.isArray(targets) || targets.length === 0) return { effect: "deny", reason: "DELEGATE_NOT_ALLOWED" };
  let effect: Effect = "allow";
  for (const target of targets as unknown[]) {
    if (typeof target !== "string" || !DELEGATES.has(target)) return { effect: "deny", reason: "DELEGATE_NOT_ALLOWED" };
    effect = maxRank(effect, effectFor(agent.rules, "subagent", target));
  }
  if (effect === "deny") return { effect, reason: "DELEGATE_NOT_ALLOWED" };
  return verified === true ? { effect, reason: "PROFILE_CEILING" } : { effect: "deny", reason: "AGENT_UNVERIFIED" };
}

// ---- evaluate ---------------------------------------------------------------------------------------------------

export interface EvaluateInput {
  readonly action: unknown;
  readonly received: unknown;
  readonly resources?: unknown;
  readonly webfetch?: WebfetchSourceView;
  /** For a delegation: every target is VERIFIED in the registry. */
  readonly delegatesVerified?: boolean;
}

const maxRank = (a: Effect, b: Effect): Effect => (rankOf(b) > rankOf(a) ? b : a);
const isHold = (key: string): boolean => HOLD_ACTIONS.includes(key);

function keyClassFor(key: string, agent: AgentPolicy): KeyClass {
  if (agent.mcp.some((b) => wildcardMatch(key, b.action, false))) return "MCP";
  return ASSERTING_TOOLS.has(key) ? "NATIVE_ASSERTING" : "NON_ASSERTING";
}

/** Pure decision for `permission.evaluate`. Never retains a raw input value. */
export function decideEvaluate(subject: DecisionSubject, input: EvaluateInput, agent: AgentPolicy | undefined, ledger: WebfetchLedger): Decision {
  const known = isEffect(input.received) ? input.received : null;
  const action = input.action;
  const base = { stage: "evaluate" as const, agent: agentOf(subject), native_received: known };
  const settle = (freedom: Effect, reason: Reason, key_class: KeyClass | null): Decision =>
    make({ ...base, key_class, freedom_decision: freedom, reason, disposition: freedom === known ? "UNCHANGED" : "TIGHTEN" });

  if (subject.kind === "NON_FREEDOM" || subject.kind === "COLLIDED_DISPOSED") {
    return make({ ...base, key_class: null, freedom_decision: null, reason: "NOT_MANAGED", disposition: "PASS_THROUGH" });
  }
  if (subject.kind === "UNIDENTIFIED") {
    return settle(known === null ? "deny" : known === "allow" ? "ask" : known, "UNIDENTIFIED", null);
  }
  if (known === null) return settle("deny", "UNKNOWN_EFFECT", null);
  if (typeof action !== "string" || agent === undefined) return settle("deny", "PROFILE_DENY", null);
  if (isHold(action)) return settle("deny", "HOLD", "HOLD");

  if (isDelegation(subject, action)) {
    const d = decideDelegation(agent, input.resources, input.delegatesVerified);
    const effect = maxRank(known, d.effect);
    return settle(effect, effect === known ? "NATIVE_UNCHANGED" : d.reason, "NATIVE_ASSERTING");
  }

  let keyClass: KeyClass = keyClassFor(action, agent);
  let strictEffect: Effect | undefined;
  let strictReason: Reason = "NATIVE_UNCHANGED";

  if (action === "webfetch") {
    if (!webfetchIsNormal(agent, input.webfetch, ledger)) {
      keyClass = "CODEMODE_FETCH";
      if (agent.codemodeFetch === "deny") return settle(maxRank(known, "deny"), "CODEMODE_FETCH_DENIED", keyClass);
    }
    if (agent.fetchPrefixes.length > 0 && known !== "deny") {
      if (known === "ask") return settle("deny", "ASK_NOT_SUPPORTED", keyClass);
      if (subject.registryVerified !== true) return settle("deny", "AGENT_UNVERIFIED", keyClass);
      const resources = input.resources;
      const inside = Array.isArray(resources) && resources.length > 0 &&
        resources.every((r: unknown) => fetchURLAllowed(r, agent.fetchPrefixes));
      if (!inside) return settle("deny", "RESOURCE_NOT_ALLOWED", keyClass);
      strictEffect = "allow";
      strictReason = "NATIVE_UNCHANGED";
    }
  }

  // G-f: action-level ceiling from the agent's own resolved rules. Narrower host rules stay in force (never loosened).
  const limit = mostPermissive(reachableEffects(agent.rules, action));
  let freedom = maxRank(known, limit);
  if (strictEffect !== undefined) freedom = maxRank(freedom, strictEffect);
  const reason: Reason = rankOf(freedom) > rankOf(known) ? (limit === "deny" ? "PROFILE_DENY" : "PROFILE_CEILING") : strictReason;
  return settle(freedom, reason, keyClass);
}

// ---- execute.before --------------------------------------------------------------------------------------------

export type McpResolution =
  | { kind: "NOT_MCP" }
  | { kind: "BLOCK"; reason: "MCP_IDENTITY_UNAVAILABLE" | "MCP_IDENTITY_MISMATCH" | "MCP_PROFILE_DENY" | "MCP_RULE_CONFLICT" | "PROFILE_DENY" }
  | { kind: "NATIVE"; ownEffect: Effect };

/**
 * Spec 6.2: resolves the effect of an MCP tool from the rules of the namespace it actually declares, then applies the fixed
 * collision table. `ask` against a reachable `allow` is always a conflict and is denied; Native deny/ask is never relaxed.
 */
export function resolveMcp(key: string, namespace: string | undefined, agent: AgentPolicy): McpResolution {
  const matching = agent.mcp.filter((b) => wildcardMatch(key, b.action, false));
  if (matching.length === 0) return { kind: "NOT_MCP" };
  if (namespace === undefined) return { kind: "BLOCK", reason: "MCP_IDENTITY_UNAVAILABLE" };
  const own = matching.filter((b) => b.namespace === namespace);
  if (own.length === 0) return { kind: "BLOCK", reason: "MCP_IDENTITY_MISMATCH" };
  const ownEffect = own[own.length - 1]!.effect;
  const nativeEffect = mostPermissive(reachableEffects(agent.rules, key));
  if (ownEffect === "deny") return { kind: "BLOCK", reason: "MCP_PROFILE_DENY" };
  if (nativeEffect === "deny") return { kind: "BLOCK", reason: "PROFILE_DENY" };
  if (ownEffect === "ask" && nativeEffect === "allow") return { kind: "BLOCK", reason: "MCP_RULE_CONFLICT" };
  return { kind: "NATIVE", ownEffect };
}

/** The url of a plain-object tool input, read without running an accessor; undefined when absent or not a string. */
function inputURL(input: unknown): string | undefined {
  const v = ownDataValue(input, "url");
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const prototype = Object.getPrototypeOf(input) as unknown;
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  return typeof v === "string" ? v : undefined;
}

export interface ToolCallView {
  readonly codemode: unknown;
  readonly input?: unknown;
  readonly delegatesVerified?: boolean;
}

/** Pure decision for `tool.execute.before`. allow/ask are never a final permission here, only REQUIRE_NATIVE. */
export function decideTool(
  subject: DecisionSubject,
  tool: unknown,
  info: ToolInfoView,
  call: ToolCallView,
  agent: AgentPolicy | undefined,
  source: "default" | "legacy" | "v3" = "v3",
): Decision {
  const base = { stage: "execute.before" as const, agent: agentOf(subject), native_received: null };
  const block = (reason: Reason, key_class: KeyClass | null, effect: Effect = "deny"): Decision =>
    make({ ...base, key_class, freedom_decision: effect, reason, disposition: "BLOCK" });

  if (subject.kind === "NON_FREEDOM" || subject.kind === "COLLIDED_DISPOSED") {
    return make({ ...base, key_class: null, freedom_decision: null, reason: "NOT_MANAGED", disposition: "PASS_THROUGH" });
  }
  if (subject.kind === "UNIDENTIFIED") return block("UNIDENTIFIED", null);
  if (typeof tool !== "string" || agent === undefined) return block("PROFILE_DENY", null);
  if (isHold(tool)) return block("HOLD", "HOLD");
  if (source !== "v3" && !V06_TOOL_NAMES.has(tool)) return block("PROFILE_DENY", null);

  const key = permissionKey(tool, info);
  if (isHold(key)) return block("HOLD", "HOLD");

  if (isDelegation(subject, key)) {
    const d = decideDelegation(agent, delegationTargets(call.input), call.delegatesVerified);
    if (d.effect === "deny") return block(d.reason, "NATIVE_ASSERTING");
  }

  const mcp = resolveMcp(key, info.namespace, agent);
  if (mcp.kind === "BLOCK") return block(mcp.reason, "MCP");
  if (mcp.kind === "NATIVE") {
    return make({ ...base, key_class: "MCP", freedom_decision: mcp.ownEffect, reason: "NATIVE_REQUIRED", disposition: "REQUIRE_NATIVE" });
  }

  const reach = reachableEffects(agent.rules, key);
  const limit = mostPermissive(reach);
  if (limit === "deny") return block("PROFILE_DENY", ASSERTING_TOOLS.has(key) ? "NATIVE_ASSERTING" : "NON_ASSERTING");

  if (key === "webfetch" && agent.fetchPrefixes.length > 0) {
    // Strict fetch mode (v0.6.0 research.fetch): verified registry, direct call only, and an allowed url.
    if (subject.registryVerified !== true) return block("AGENT_UNVERIFIED", "NATIVE_ASSERTING");
    if (call.codemode === true && executeEffectivelyProhibited(agent)) return block("RESOURCE_NOT_ALLOWED", "NATIVE_ASSERTING");
    const url = inputURL(call.input)?.split("#")[0];
    if (!fetchURLAllowed(url, agent.fetchPrefixes)) return block("RESOURCE_NOT_ALLOWED", "NATIVE_ASSERTING");
  }

  if (ASSERTING_TOOLS.has(tool)) {
    return make({ ...base, key_class: "NATIVE_ASSERTING", freedom_decision: limit, reason: "NATIVE_REQUIRED", disposition: "REQUIRE_NATIVE" });
  }
  // Native approval cannot happen for this tool: ask is not allow, and a partly denied tool is denied as a whole (5.3).
  if (reach.has("ask") || reach.has("deny")) return block("ASK_UNAVAILABLE", "NON_ASSERTING");
  return make({ ...base, key_class: "NON_ASSERTING", freedom_decision: "allow", reason: "NATIVE_UNCHANGED", disposition: "PASS_THROUGH" });
}
