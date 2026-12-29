/**
 * Action-level compatible evaluator. OpenCode v2.5.1 does not export its evaluator (spec H-15), so the non-path
 * part of `permission/policy.ts` (matchesAction L54-67, matchLast L104-112, reachableEffects L155-192) and
 * `util/wildcard.ts` (Wildcard.match L4-14) is mirrored here. Used only for action-level questions; resource-level
 * decisions stay with the host. `ignoresCase` is intentionally not ported (action names only). The one exception is
 * `effectFor`, whose result is written back as a rule and so must follow the host's case rule.
 */
export type Effect = "allow" | "ask" | "deny";
export interface Rule {
  readonly action: string;
  readonly resource: string;
  readonly effect: Effect;
}

const RANK: Readonly<Record<Effect, 0 | 1 | 2>> = { allow: 0, ask: 1, deny: 2 };
export const rankOf = (e: Effect): 0 | 1 | 2 => RANK[e];
export const isEffect = (v: unknown): v is Effect => v === "allow" || v === "ask" || v === "deny";

/** Host `Wildcard.match` (wildcard.ts L4-14). */
export function wildcardMatch(input: string, pattern: string, ignoreCase: boolean): boolean {
  const normalized = input.replaceAll("\\", "/");
  let escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?";
  return new RegExp("^" + escaped + "$", ignoreCase ? "si" : "s").test(normalized);
}

/** Actions a wildcard rule must not reach: only an exact rule matches them (policy.ts `explicitActions`). */
const EXPLICIT_ACTIONS: readonly string[] = ["artifact_publish"];

export function actionMatches(rule: Rule, action: string, ignoreCase = false): boolean {
  if (rule.effect === "allow" && EXPLICIT_ACTIONS.includes(action)) return rule.action === action;
  return wildcardMatch(action, rule.action, ignoreCase);
}

const coversEveryResource = (resource: string): boolean => resource === "*" || resource === "* *";

/**
 * Effects a call of `action` can end with, over all resources. Starts at {ask} (nothing matched means ask). A rule that
 * covers every resource replaces the set; a narrower rule adds its effect.
 */
export function reachableEffects(rules: readonly Rule[], action: string): ReadonlySet<Effect> {
  let set = new Set<Effect>(["ask"]);
  for (const rule of rules) {
    if (!actionMatches(rule, action)) continue;
    if (coversEveryResource(rule.resource)) set = new Set<Effect>([rule.effect]);
    else set.add(rule.effect);
  }
  return set;
}

/**
 * The effect of the last rule matching this exact resource (ask when none does), as the host's `matchLast` finds it. For
 * actions whose resource is not a path: there the host ignores case in both action and resource on Windows only.
 */
export function effectFor(rules: readonly Rule[], action: string, resource: string): Effect {
  const ignoreCase = process.platform === "win32";
  let effect: Effect = "ask";
  for (const rule of rules) {
    if (actionMatches(rule, action, ignoreCase) && wildcardMatch(resource, rule.resource, ignoreCase)) effect = rule.effect;
  }
  return effect;
}

/** allow > ask > deny. An empty set reads as deny (fail closed). */
export function mostPermissive(set: ReadonlySet<Effect>): Effect {
  if (set.has("allow")) return "allow";
  if (set.has("ask")) return "ask";
  return "deny";
}

/** deny > ask > allow. An empty set reads as deny. */
export function strictest(set: ReadonlySet<Effect>): Effect {
  if (set.has("deny") || set.size === 0) return "deny";
  if (set.has("ask")) return "ask";
  return "allow";
}
