import { rulesFor, type Rule } from "../guard/matrix.js";
import { markerFor, type AgentSpec } from "./catalog.js";

export { markerFor };

export type AgentView = {
  id: string;
  description?: string;
  system?: string;
  mode: string;
  permissions: readonly Rule[];
};

export type FingerprintResult = "MATCH" | "MISMATCH" | "ABSENT";

const sameRule = (a: Rule, b: Rule): boolean => a.action === b.action && a.resource === b.resource && a.effect === b.effect;

const hasRulePrefix = (spec: AgentSpec, view: AgentView): boolean => {
  const expected = rulesFor(spec.role);
  if (view.permissions.length < expected.length) return false;
  return expected.every((rule, i) => sameRule(rule, view.permissions[i]!));
};

/**
 * Definition integrity only (spec 6.3): the agent seen matches the expected
 * definition. This is NOT origin authentication. Fail-closed: the full system
 * prompt must be identical, not just the marker line.
 */
export const checkIntegrity = (spec: AgentSpec, view: AgentView | undefined): FingerprintResult => {
  if (view === undefined) return "ABSENT";
  if (view.system !== spec.system) return "MISMATCH";
  if (view.description !== spec.description) return "MISMATCH";
  if (view.mode !== "subagent") return "MISMATCH";
  if (!hasRulePrefix(spec, view)) return "MISMATCH";
  return "MATCH";
};

/** True if any marker line or the Freedom rule prefix is present (used to confirm disposal). */
export const hasFreedomTrace = (spec: AgentSpec, view: AgentView): boolean => {
  const needle = `[freedom-agent id=${spec.id} `;
  if (view.system?.split("\n").some((line) => line.includes(needle))) return true;
  return hasRulePrefix(spec, view);
};
