import { AGENT_SPECS, type AgentSpec } from "../../../src/agents/catalog.js";
import type { DecisionSubject } from "../../../src/guard/decide.js";
import { parsePolicyV3 } from "../../../src/policy/schema.js";
import type { AgentPolicy } from "../../../src/policy/types.js";

export const spec = (id: string): AgentSpec => {
  const s = AGENT_SPECS.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
};
export const managed = (id: string, registryVerified = true): DecisionSubject => ({ kind: "MANAGED", spec: spec(id), registryVerified });
/** The AgentPolicy a v3 policy resolves to for one agent. */
export const agentFor = (policy: unknown, id: string): AgentPolicy => {
  const r = parsePolicyV3(policy);
  if (!r.ok) throw new Error(r.error);
  return r.policy.agents[id]!;
};
export const rule = (action: string, effect: "allow" | "ask" | "deny", resource = "*") => ({ action, resource, effect });
