import { describe, expect, it } from "vitest";
import { ceilingFor, rulesFor, type Role, type Rule } from "../../src/guard/matrix.js";

const roles: Role[] = ["implementer", "read-only"];

const globToRegExp = (glob: string): RegExp =>
  new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "s");

// last-match-wins, `*` matches across `/` (host semantics)
const evaluate = (rules: readonly Rule[], action: string, resource: string): string => {
  let effect = "deny";
  for (const r of rules) {
    if (globToRegExp(r.action).test(action) && globToRegExp(r.resource).test(resource)) effect = r.effect;
  }
  return effect;
};

describe("rulesFor", () => {
  it.each(roles)("first rule is deny-all (%s)", (role) => {
    expect(rulesFor(role)[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
  });

  it.each(roles)("no allow-all rule (%s)", (role) => {
    expect(rulesFor(role).some((r) => r.action === "*" && r.resource === "*" && r.effect === "allow")).toBe(false);
  });

  it("read-only allows only read glob grep question skill", () => {
    const rules = rulesFor("read-only");
    for (const a of ["read", "glob", "grep", "question", "skill"]) expect(evaluate(rules, a, "src/a.ts")).toBe("allow");
    for (const a of [
      "edit",
      "shell",
      "execute",
      "subagent",
      "freedom_prepare_session",
      "webfetch",
      "websearch",
      "external_directory",
      "acme_mcp_tool",
    ])
      expect(evaluate(rules, a, "x")).toBe("deny");
  });

  it("implementer edit allow, every shell command ask", () => {
    const rules = rulesFor("implementer");
    expect(evaluate(rules, "edit", "src/a.ts")).toBe("allow");
    expect(evaluate(rules, "shell", "rm -rf x")).toBe("ask");
    // No automatic shell allows (ledger R15): a chained command must not ride a git prefix.
    for (const cmd of ["git status", "git diff HEAD", "git log -1", "git status; rm -rf x"])
      expect(evaluate(rules, "shell", cmd)).toBe("ask");
    expect(rules.filter((r) => r.action === "shell")).toEqual([{ action: "shell", resource: "*", effect: "ask" }]);
    for (const a of ["execute", "subagent", "freedom_prepare_session", "external_directory", "webfetch", "websearch", "acme_mcp_tool"])
      expect(evaluate(rules, a, "x")).toBe("deny");
  });

  it.each(roles)("env files ask, example allow (%s)", (role) => {
    const rules = rulesFor(role);
    expect(evaluate(rules, "read", ".env")).toBe("ask");
    expect(evaluate(rules, "read", "app/.env.local")).toBe("ask");
    expect(evaluate(rules, "read", ".env.example")).toBe("allow");
    expect(evaluate(rules, "read", "src/a.ts")).toBe("allow");
  });

  it("returns frozen data", () => {
    const rules = rulesFor("implementer");
    expect(Object.isFrozen(rules)).toBe(true);
    expect(Object.isFrozen(rules[0])).toBe(true);
  });
});

describe("ceilingFor", () => {
  it("ceilings", () => {
    expect([...ceilingFor("implementer")].sort()).toEqual(["edit", "glob", "grep", "question", "read", "shell", "skill"]);
    expect([...ceilingFor("read-only")].sort()).toEqual(["glob", "grep", "question", "read", "skill"]);
  });
});

describe("ceilingFor independence", () => {
  it("mutating a returned ceiling cannot change policy", () => {
    (ceilingFor("read-only") as Set<string>).add("shell");
    expect(ceilingFor("read-only").has("shell")).toBe(false);
    (ceilingFor("implementer") as Set<string>).delete("edit");
    expect(ceilingFor("implementer").has("edit")).toBe(true);
  });
});

describe("rulesFor baseline literal", () => {
  const base = [
    ["*", "*", "deny"],
    ["read", "*", "allow"],
    ["glob", "*", "allow"],
    ["grep", "*", "allow"],
    ["read", "*.env", "ask"],
    ["read", "*.env.*", "ask"],
    ["read", "*.env.example", "allow"],
    ["question", "*", "allow"],
    ["skill", "*", "allow"],
  ];
  const tail = [
    ["external_directory", "*", "deny"],
    ["execute", "*", "deny"],
    ["subagent", "*", "deny"],
    ["freedom_prepare_session", "*", "deny"],
    ["webfetch", "*", "deny"],
    ["websearch", "*", "deny"],
  ];
  const lit = (rows: string[][]) => rows.map(([action, resource, effect]) => ({ action, resource, effect }));
  it("implementer", () => {
    expect(rulesFor("implementer")).toEqual(lit([...base, ["edit", "*", "allow"], ["shell", "*", "ask"], ...tail]));
  });
  it("read-only", () => {
    expect(rulesFor("read-only")).toEqual(lit([...base, ["edit", "*", "deny"], ["shell", "*", "deny"], ...tail]));
  });
});
