export type Role = "implementer" | "read-only";
export type OrchestratorRole = "orchestrator";
export type { Rule, Effect } from "../policy/match.js";
import { AGENT_SPECS } from "../agents/catalog.js";
import type { Rule } from "../policy/match.js";

const r = (action: string, resource: string, effect: Rule["effect"]): Readonly<Rule> =>
  Object.freeze({ action, resource, effect });

// Spec section 7. Last-match-wins: general rules first, specific overrides after.
export const common: readonly Readonly<Rule>[] = [
  r("*", "*", "deny"),
  r("read", "*", "allow"),
  r("glob", "*", "allow"),
  r("grep", "*", "allow"),
  r("read", "*.env", "ask"),
  r("read", "*.env.*", "ask"),
  r("read", "*.env.example", "allow"),
  r("question", "*", "allow"),
  r("skill", "*", "allow"),
];

const denies: readonly Readonly<Rule>[] = [
  r("external_directory", "*", "deny"),
  r("execute", "*", "deny"),
  r("subagent", "*", "deny"),
  r("freedom_prepare_session", "*", "deny"),
  r("webfetch", "*", "deny"),
  r("websearch", "*", "deny"),
];

const RULES: Readonly<Record<Role | OrchestratorRole, readonly Readonly<Rule>[]>> = Object.freeze({
  implementer: Object.freeze([
    ...common,
    r("edit", "*", "allow"),
    // No automatic shell allows (ledger R15): the host may match a chained command such as
    // `git status; rm -rf x` against a prefix pattern. Every shell command needs approval.
    r("shell", "*", "ask"),
    ...denies,
  ]),
  "read-only": Object.freeze([...common, r("edit", "*", "deny"), r("shell", "*", "deny"), ...denies]),
  // Everything not listed stays under the base deny. `todowrite` only returns the list it is given (host v2.5.1).
  orchestrator: Object.freeze([...common, r("todowrite", "*", "allow"), ...AGENT_SPECS.map((s) => r("subagent", s.id, "allow"))]),
});

export const rulesFor = (role: Role | OrchestratorRole): readonly Rule[] => RULES[role];
