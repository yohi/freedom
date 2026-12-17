// Frozen v0.6.0 native permission matrix. Keep independent from src/guard/matrix.ts.
export type Role = "implementer" | "read-only";
export type Rule = { readonly action: string; readonly resource: string; readonly effect: "allow" | "ask" | "deny" };

const rule = (action: string, resource: string, effect: Rule["effect"]): Rule =>
  Object.freeze({ action, resource, effect });

const common: readonly Rule[] = Object.freeze([
  rule("*", "*", "deny"),
  rule("read", "*", "allow"),
  rule("glob", "*", "allow"),
  rule("grep", "*", "allow"),
  rule("read", "*.env", "ask"),
  rule("read", "*.env.*", "ask"),
  rule("read", "*.env.example", "allow"),
  rule("question", "*", "allow"),
  rule("skill", "*", "allow"),
]);

const denies: readonly Rule[] = Object.freeze([
  rule("external_directory", "*", "deny"),
  rule("execute", "*", "deny"),
  rule("subagent", "*", "deny"),
  rule("freedom_prepare_session", "*", "deny"),
  rule("webfetch", "*", "deny"),
  rule("websearch", "*", "deny"),
]);

const RULES: Readonly<Record<Role, readonly Rule[]>> = Object.freeze({
  implementer: Object.freeze([
    ...common,
    rule("edit", "*", "allow"),
    rule("shell", "*", "ask"),
    ...denies,
  ]),
  "read-only": Object.freeze([
    ...common,
    rule("edit", "*", "deny"),
    rule("shell", "*", "deny"),
    ...denies,
  ]),
});

export const rulesFor = (role: Role): readonly Rule[] => RULES[role];
