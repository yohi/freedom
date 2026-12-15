import type { AgentSpec } from "../agents/catalog.js";
import { AGENT_SPECS } from "../agents/catalog.js";
import { CAPABILITIES, invariantFor, isCapabilityID, isEffect, rankOf, type CapabilityID, type Effect } from "./capabilities.js";
import { rulesFor, type Rule } from "./matrix.js";

type AgentID = AgentSpec["id"];

export interface PermissionPolicy {
  readonly agents: Readonly<Partial<Record<AgentID, Readonly<Partial<Record<CapabilityID, Effect>>>>>>;
  readonly observe: boolean;
}
export type ParsePermissionResult = { ok: true; policy: PermissionPolicy } | { ok: false; error: string };

const deepFreezePolicy = (agents: Record<string, Record<string, Effect>>, observe: boolean): PermissionPolicy => {
  for (const caps of Object.values(agents)) Object.freeze(caps);
  return Object.freeze({ agents: Object.freeze(agents) as PermissionPolicy["agents"], observe });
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

export function parsePermissionPolicy(raw: unknown): ParsePermissionResult {
  if (raw === undefined) return { ok: true, policy: DEFAULT_PERMISSION_POLICY };
  const top = plainEntries(raw);
  if (top === undefined) return fail("must be a plain object");
  let observe = false;
  const agents: Record<string, Record<string, Effect>> = Object.create(null) as Record<string, Record<string, Effect>>;
  for (const [key, value] of top) {
    if (key === "observe") {
      if (typeof value !== "boolean") return fail("observe must be a boolean");
      observe = value;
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
          if (!isCapabilityID(capId)) return fail("unsupported capability");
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
  return { ok: true, policy: deepFreezePolicy(plain, observe) };
}

/** The owner's effect for the agent, or the invariant when unspecified. Never wider than the invariant. */
export function ownerEffect(policy: PermissionPolicy, spec: AgentSpec, id: CapabilityID): Effect {
  const invariant = invariantFor(spec.role, id);
  const entry = Object.hasOwn(policy.agents, spec.id) ? policy.agents[spec.id] : undefined;
  const set = entry !== undefined && Object.hasOwn(entry, id) ? entry[id] : undefined;
  return set !== undefined && rankOf(set) > rankOf(invariant) ? set : invariant;
}

/** Native rules: the baseline prefix unchanged, then one restriction rule per action the owner tightened. */
export function rulesForAgent(spec: AgentSpec, policy: PermissionPolicy): readonly Rule[] {
  const rules: Rule[] = [...rulesFor(spec.role)];
  for (const cap of CAPABILITIES) {
    const owner = ownerEffect(policy, spec, cap.id);
    if (rankOf(owner) <= rankOf(invariantFor(spec.role, cap.id))) continue;
    for (const action of cap.actions) rules.push({ action, resource: "*", effect: owner });
  }
  return rules;
}
