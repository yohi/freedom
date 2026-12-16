import { describe, expect, it } from "vitest";
import { rulesFor } from "../../src/guard/matrix.js";
import { actionMatches, isEffect, type Effect, type Rule, mostPermissive, rankOf, reachableEffects, strictest, wildcardMatch } from "../../src/policy/match.js";
import { hostWildcardMatch } from "./support/host-wildcard.js";

const set = (...e: Effect[]) => new Set<Effect>(e);

describe("reachableEffects", () => {
  it("read-only cannot reach edit", () => expect(reachableEffects(rulesFor("read-only"), "edit")).toEqual(set("deny")));
  it("implementer read reaches allow and ask (.env)", () => expect(reachableEffects(rulesFor("implementer"), "read")).toEqual(set("allow", "ask")));
  it("no rules means ask", () => expect(reachableEffects([], "x")).toEqual(set("ask")));
  const ruleCases: { name: string; rules: readonly Rule[]; action: string; expected: Effect[] }[] = [
    {
      name: "a later total rule replaces the set",
      rules: [
        { action: "*", resource: "*", effect: "deny" },
        { action: "nexus_*", resource: "*", effect: "allow" },
      ],
      action: "nexus_search",
      expected: ["allow"],
    },
    {
      name: "a partial resource rule adds to the set",
      rules: [
        { action: "read", resource: "*", effect: "deny" },
        { action: "read", resource: "src/*", effect: "allow" },
      ],
      action: "read",
      expected: ["deny", "allow"],
    },
    {
      name: "a later `* *` allow replaces a prior deny",
      rules: [
        { action: "read", resource: "*", effect: "deny" },
        { action: "read", resource: "* *", effect: "allow" },
      ],
      action: "read",
      expected: ["allow"],
    },
    {
      name: "a `project *` allow adds an effect without replacing the prior deny",
      rules: [
        { action: "read", resource: "*", effect: "deny" },
        { action: "read", resource: "project *", effect: "allow" },
      ],
      action: "read",
      expected: ["deny", "allow"],
    },
  ];
  for (const { name, rules, action, expected } of ruleCases) {
    it(name, () => expect(reachableEffects(rules, action)).toEqual(set(...expected)));
  }
});

describe("actionMatches", () => {
  it("a wildcard rule never matches the explicit action artifact_publish", () =>
    expect(actionMatches({ action: "*", resource: "*", effect: "allow" }, "artifact_publish")).toBe(false));
  it("wildcard deny and ask rules match the explicit action", () => {
    for (const effect of ["deny", "ask"] as const) {
      expect(actionMatches({ action: "*", resource: "*", effect }, "artifact_publish")).toBe(true);
      expect(reachableEffects([{ action: "*", resource: "*", effect }], "artifact_publish")).toEqual(set(effect));
    }
  });
  it("an exact rule matches the explicit action", () =>
    expect(actionMatches({ action: "artifact_publish", resource: "*", effect: "allow" }, "artifact_publish")).toBe(true));
  it("an exact allow reaches the explicit action", () =>
    expect(reachableEffects([{ action: "artifact_publish", resource: "*", effect: "allow" }], "artifact_publish")).toEqual(set("allow")));
  it("an unmatched wildcard allow does not reach the explicit action", () => {
    const rule = { action: "artifact_pub*", resource: "*", effect: "allow" as const };
    expect(actionMatches(rule, "artifact_publish")).toBe(false);
    expect(reachableEffects([rule], "artifact_publish")).toEqual(set("ask"));
  });
  it("globs match", () => expect(actionMatches({ action: "a_*", resource: "*", effect: "deny" }, "a_b_c")).toBe(true));
});

describe("effect helpers", () => {
  it("orders effects", () => {
    expect(mostPermissive(set("deny", "ask"))).toBe("ask");
    expect(mostPermissive(set("deny", "allow"))).toBe("allow");
    expect(strictest(set("allow", "ask"))).toBe("ask");
    expect(strictest(set("allow", "deny"))).toBe("deny");
    expect(rankOf("allow")).toBeLessThan(rankOf("deny"));
    expect(isEffect("Allow")).toBe(false);
    expect(isEffect("ask")).toBe(true);
  });
});

describe("wildcardMatch mirrors the host", () => {
  const inputs = ["a", "a b", "a b c", "", "x/y", "a.b", "https://e.com/a/..", "read"];
  const patterns = ["*", "a", "a *", "a*", "?", "a.b", "*/..", "https://e.com/*", "re?d", "git *"];
  for (const i of inputs) for (const p of patterns)
    it(`${JSON.stringify(i)} ~ ${JSON.stringify(p)}`, () => expect(wildcardMatch(i, p, false)).toBe(hostWildcardMatch(i, p, false)));
});
