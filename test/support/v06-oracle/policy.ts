// Frozen copy of the v0.6.0 authorization engine (spec 4). Test-only comparison baseline: nothing in src/ imports it.
import type { AgentSpec } from "../../../src/agents/catalog.js";
import { AGENT_SPECS } from "../../../src/agents/catalog.js";
import { CAPABILITIES, invariantFor, isEffect, isRestrictableCapabilityID, rankOf, type CapabilityID, type Effect } from "./capabilities.js";
import { isFetchPrefix, MAX_FETCH_PREFIXES, nativeFetchRules } from "../../../src/guard/fetch-url.js";
import { rulesFor, type Rule } from "../../../src/guard/matrix.js";

type AgentID = AgentSpec["id"];

export interface PermissionPolicy {
  readonly agents: Readonly<Partial<Record<AgentID, Readonly<Partial<Record<CapabilityID, Effect>>>>>>;
  readonly observe: boolean;
  /** research.fetch allowlist for freedom/erica (spec R0.2.1 5.2). Empty = disabled. */
  readonly ericaFetch: readonly string[];
}
export type ParsePermissionResult = { ok: true; policy: PermissionPolicy } | { ok: false; error: string };

const deepFreezePolicy = (agents: Record<string, Record<string, Effect>>, observe: boolean, ericaFetch: readonly string[] = []): PermissionPolicy => {
  for (const caps of Object.values(agents)) Object.freeze(caps);
  return Object.freeze({ agents: Object.freeze(agents) as PermissionPolicy["agents"], observe, ericaFetch: Object.freeze([...ericaFetch]) });
};

export const DEFAULT_PERMISSION_POLICY: PermissionPolicy = deepFreezePolicy({}, false);

const KNOWN_AGENTS: ReadonlyMap<string, AgentSpec> = new Map(AGENT_SPECS.map((s) => [s.id, s]));
const fail = (reason: string): ParsePermissionResult => ({ ok: false, error: `invalid permissions: ${reason}` });

/** Own enumerable string-keyed data properties of a plain object, read without invoking accessors. */
function plainEntries(value: unknown): [string, unknown][] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return undefined;
  const out: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return undefined;
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (d === undefined || !d.enumerable || !("value" in d)) return undefined;
    out.push([key, d.value as unknown]);
  }
  return out;
}

/** Own data string elements of a dense plain Array (only index keys and `length`); never runs an accessor. */
function plainStringArray(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  const lengthDesc = Object.getOwnPropertyDescriptor(value, "length");
  const length: unknown = lengthDesc !== undefined && "value" in lengthDesc ? lengthDesc.value : undefined;
  if (typeof length !== "number" || !Number.isInteger(length) || length < 1 || length > max) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1) return undefined; // every index plus `length`, nothing else, no holes
  const out: string[] = new Array<string>(length);
  for (const key of keys) {
    if (key === "length") continue;
    if (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length) return undefined;
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (d === undefined || !d.enumerable || !("value" in d) || typeof d.value !== "string") return undefined;
    out[Number(key)] = d.value;
  }
  return out;
}

function parseEricaFetch(raw: unknown): string[] | string {
  const enable = plainEntries(raw);
  if (enable === undefined) return "enable must be a plain object";
  if (enable.length === 0) return [];
  if (enable.length !== 1 || enable[0]![0] !== "freedom/erica") return "enable supports only the research.fetch contract of one agent";
  const cap = plainEntries(enable[0]![1]);
  if (cap === undefined || cap.length !== 1 || cap[0]![0] !== "research.fetch") return "enable entry must contain only research.fetch";
  const body = plainEntries(cap[0]![1]);
  if (body === undefined || body.length !== 1 || body[0]![0] !== "allow") return "research.fetch must contain only allow";
  const list = plainStringArray(body[0]![1], MAX_FETCH_PREFIXES);
  if (list === undefined) return "allow must be a dense array of 1 to 32 strings";
  const seen = new Set<string>();
  for (const entry of list) {
    if (!isFetchPrefix(entry)) return "allow contains an unsupported entry";
    if (seen.has(entry)) return "allow contains a duplicate";
    seen.add(entry);
  }
  return list;
}

export function parsePermissionPolicy(raw: unknown): ParsePermissionResult {
  if (raw === undefined) return { ok: true, policy: DEFAULT_PERMISSION_POLICY };
  const top = plainEntries(raw);
  if (top === undefined) return fail("must be a plain object");
  let observe = false;
  let ericaFetch: string[] = [];
  const agents: Record<string, Record<string, Effect>> = Object.create(null) as Record<string, Record<string, Effect>>;
  for (const [key, value] of top) {
    if (key === "observe") {
      if (typeof value !== "boolean") return fail("observe must be a boolean");
      observe = value;
    } else if (key === "enable") {
      const parsed = parseEricaFetch(value);
      if (typeof parsed === "string") return fail(parsed);
      ericaFetch = parsed;
    } else if (key === "agents") {
      const list = plainEntries(value);
      if (list === undefined) return fail("agents must be a plain object");
      for (const [id, agentValue] of list) {
        const spec = KNOWN_AGENTS.get(id);
        if (spec === undefined) return fail("unsupported agent");
        const agentEntries = plainEntries(agentValue);
        if (agentEntries === undefined) return fail("agent entry must be a plain object");
        if (agentEntries.length !== 1 || agentEntries[0]![0] !== "capabilities") return fail("agent entry must contain only capabilities");
        const capEntries = plainEntries(agentEntries[0]![1]);
        if (capEntries === undefined) return fail("capabilities must be a plain object");
        const caps: Record<string, Effect> = Object.create(null) as Record<string, Effect>;
        for (const [capId, effect] of capEntries) {
          if (!isRestrictableCapabilityID(capId)) return fail("unsupported capability");
          if (!isEffect(effect)) return fail("unsupported effect");
          if (rankOf(effect) < rankOf(invariantFor(spec.role, capId))) return fail("a permission may only be restricted, never widened");
          caps[capId] = effect;
        }
        agents[id] = caps;
      }
    } else {
      return fail("unsupported key");
    }
  }
  // Copy into ordinary frozen objects so the snapshot never aliases the raw input.
  const plain: Record<string, Record<string, Effect>> = {};
  for (const [id, caps] of Object.entries(agents)) plain[id] = { ...caps };
  return { ok: true, policy: deepFreezePolicy(plain, observe, ericaFetch) };
}

/** The owner's effect for the agent, or the invariant when unspecified. Never wider than the invariant. */
export function ownerEffect(policy: PermissionPolicy, spec: AgentSpec, id: CapabilityID): Effect {
  const invariant = invariantFor(spec.role, id);
  const entry = Object.hasOwn(policy.agents, spec.id) ? policy.agents[spec.id] : undefined;
  const set = entry !== undefined && Object.hasOwn(entry, id) ? entry[id] : undefined;
  return set !== undefined && rankOf(set) > rankOf(invariant) ? set : invariant;
}

/** The research.fetch allowlist that applies to the agent: only freedom/erica has one. */
export function fetchAllowFor(policy: PermissionPolicy, spec: AgentSpec): readonly string[] {
  return spec.id === "freedom/erica" ? policy.ericaFetch : [];
}

/** Native rules: the baseline prefix unchanged, then one restriction rule per action the owner tightened. */
export function rulesForAgent(spec: AgentSpec, policy: PermissionPolicy): readonly Rule[] {
  const rules: Rule[] = [...rulesFor(spec.role)];
  for (const cap of CAPABILITIES) {
    const owner = ownerEffect(policy, spec, cap.id);
    if (rankOf(owner) <= rankOf(invariantFor(spec.role, cap.id))) continue;
    for (const action of cap.actions) rules.push({ action, resource: "*", effect: owner });
  }
  rules.push(...nativeFetchRules(fetchAllowFor(policy, spec)));
  return rules;
}
