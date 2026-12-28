import { rulesFor, type Rule } from "../guard/matrix.js";
import { markerFor, type AnyAgentSpec } from "./catalog.js";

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

/** The agent's projected rule list must be a prefix of what the host holds; the host may append rules after it. */
const hasRulePrefix = (view: AgentView, expected: readonly Rule[]): boolean => {
  if (view.permissions.length < expected.length) return false;
  return expected.every((rule, i) => sameRule(rule, view.permissions[i]!));
};

/**
 * Definition integrity only (spec 6.3): the agent seen matches the expected
 * definition. This is NOT origin authentication. Fail-closed: the full system
 * prompt must be identical, not just the marker line.
 */
export const checkIntegrity = (
  spec: AnyAgentSpec,
  view: AgentView | undefined,
  expected: readonly Rule[] = rulesFor(spec.role),
): FingerprintResult => {
  if (view === undefined) return "ABSENT";
  if (view.system !== spec.system) return "MISMATCH";
  if (view.description !== spec.description) return "MISMATCH";
  if (view.mode !== spec.mode) return "MISMATCH";
  if (!hasRulePrefix(view, expected)) return "MISMATCH";
  return "MATCH";
};

/** True if any marker line or the Freedom rule prefix is present (used to confirm disposal). */
export const hasFreedomTrace = (spec: AnyAgentSpec, view: AgentView, expected: readonly Rule[] = rulesFor(spec.role)): boolean => {
  const needle = `[freedom-agent id=${spec.id} `;
  if (view.system?.split("\n").some((line) => line.includes(needle))) return true;
  return hasRulePrefix(view, expected);
};
