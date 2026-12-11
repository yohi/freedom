export type Role = "implementer" | "read-only";
export type Rule = { action: string; resource: string; effect: "allow" | "ask" | "deny" };

const r = (action: string, resource: string, effect: Rule["effect"]): Readonly<Rule> =>
  Object.freeze({ action, resource, effect });

// Spec section 7. Last-match-wins: general rules first, specific overrides after.
const common: readonly Readonly<Rule>[] = [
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

const RULES: Readonly<Record<Role, readonly Readonly<Rule>[]>> = Object.freeze({
  implementer: Object.freeze([
    ...common,
    r("edit", "*", "allow"),
    // No automatic shell allows (ledger R15): the host may match a chained command such as
    // `git status; rm -rf x` against a prefix pattern. Every shell command needs approval.
    r("shell", "*", "ask"),
    ...denies,
  ]),
  "read-only": Object.freeze([...common, r("edit", "*", "deny"), r("shell", "*", "deny"), ...denies]),
});

const CEILINGS: Readonly<Record<Role, ReadonlySet<string>>> = Object.freeze({
  implementer: new Set(["read", "glob", "grep", "edit", "shell", "question", "skill"]),
  "read-only": new Set(["read", "glob", "grep", "question", "skill"]),
});

export const rulesFor = (role: Role): readonly Rule[] => RULES[role];
export const ceilingFor = (role: Role): ReadonlySet<string> => CEILINGS[role];
