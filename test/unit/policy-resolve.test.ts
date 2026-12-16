import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { rulesFor } from "../../src/guard/matrix.js";
import { mostPermissive, reachableEffects } from "../../src/policy/match.js";
import { HOLD_ACTIONS, normalizeNamespace, normalizeToolPattern } from "../../src/policy/resolve.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";

const ok = (raw: unknown) => {
  const r = parsePolicyV3(raw);
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const r = (action: string, effect: "allow" | "ask" | "deny", resource = "*") => ({ action, resource, effect });
const eff = (rules: readonly { action: string; resource: string; effect: "allow" | "ask" | "deny" }[], a: string) => [...reachableEffects(rules, a)].sort();

const spec11 = {
  version: 3,
  profiles: {
    read: { extends: ["freedom:v06-base"] },
    explore: { extends: ["read"], mcp: [{ server: "codegraph", tool: "*", effect: "allow" }, { server: "nexus", tool: "*", effect: "allow" }] },
    implement: {
      extends: ["explore"],
      rules: [r("edit", "allow"), r("shell", "ask"), r("todowrite", "allow"), r("external_directory", "ask"), r("subagent", "allow"), r("execute", "allow"), r("shell", "deny", "opencode *")],
      codemode: { fetch: "deny" },
    },
  },
  default: "read",
  agents: { "freedom/kira": { profile: "implement" } },
};

describe("namespace normalisation", () => {
  it("replaces unsafe characters", () => {
    expect(normalizeNamespace("fixture.v3")).toBe("fixture_v3");
    expect(normalizeNamespace("cf-mcp-portal.personal")).toBe("cf-mcp-portal_personal");
    expect(normalizeNamespace("A b")).toBe("A_b");
    expect(normalizeToolPattern("ctx7_*")).toBe("ctx7_*");
    expect(normalizeToolPattern("a.b?")).toBe("a_b?");
  });
  it("rejects normalized namespace collisions across different agents", () => {
    expect(parsePolicyV3({
      version: 3,
      profiles: {
        first: { mcp: [{ server: "fixture.v3", tool: "echo", effect: "allow" }] },
        second: { mcp: [{ server: "fixture_v3", tool: "echo", effect: "allow" }] },
      },
      agents: {
        "freedom/kira": { profile: "first" },
        "freedom/mu": { profile: "second" },
      },
    })).toMatchObject({ ok: false, error: expect.stringContaining("normalise to the same namespace") });
  });
});

describe("resolution", () => {
  it("builds the kira rule order from the spec section 11 example", () => {
    const kira = ok(spec11).agents["freedom/kira"]!;
    const head = kira.rules.slice(0, 2);
    expect(head[0]).toEqual(r("*", "deny"));
    expect(head[1]).toEqual(r("read", "allow"));
    const actions = kira.rules.map((x) => `${x.action}:${x.effect}`);
    const mcpAt = actions.indexOf("codegraph_*:allow");
    expect(mcpAt).toBeGreaterThan(actions.indexOf("question:allow"));
    expect(actions.indexOf("nexus_*:allow")).toBe(mcpAt + 1);
    expect(actions.indexOf("edit:allow")).toBeGreaterThan(mcpAt);
    expect(kira.rules[kira.rules.length - 1]).toEqual(r("freedom_prepare_session", "deny"));
  });
  it("edit reaches allow and shell reaches ask (Review Focus 2 control)", () => {
    const kira = ok(spec11).agents["freedom/kira"]!;
    expect(eff(kira.rules, "edit")).toEqual(["allow"]);
    expect(eff(kira.rules, "shell")).toEqual(["ask", "deny"]); // `opencode *` deny is a narrower resource rule
    expect(mostPermissive(reachableEffects(kira.rules, "shell"))).toBe("ask");
    expect(eff(kira.rules, "execute")).toEqual(["allow"]);
  });
  it("assigns unassigned agents the v0.6 role profile when there is no default", () => {
    const p = ok({ version: 3 });
    for (const spec of AGENT_SPECS) {
      const rules = p.agents[spec.id]!.rules;
      for (const a of ["read", "edit", "shell", "execute", "webfetch", "websearch", "subagent", "foo"])
        expect(mostPermissive(reachableEffects(rules, a))).toBe(mostPermissive(reachableEffects(rulesFor(spec.role), a)));
    }
  });
  it("applies `default` to unassigned agents", () => {
    const p = ok(spec11);
    expect(eff(p.agents["freedom/andrew"]!.rules, "edit")).toEqual(["deny"]);
    expect(p.agents["freedom/andrew"]!.mcp).toEqual([]);
  });
  it("projects mcp rules to namespace_tool actions", () => {
    const p = ok({ version: 3, profiles: { m: { mcp: [{ server: "cf-mcp-portal", tool: "context7_*", effect: "allow" }] } }, default: "m" });
    const a = p.agents["freedom/meyrin"]!;
    expect(a.rules.some((x) => x.action === "cf-mcp-portal_context7_*" && x.effect === "allow")).toBe(true);
    expect(a.mcp).toEqual([{ namespace: "cf-mcp-portal", action: "cf-mcp-portal_context7_*", effect: "allow" }]);
  });
  it("places webfetch prefix rules, then the HOLD rule, last", () => {
    const p = ok({ version: 3, profiles: { w: { webfetch: { prefixes: ["https://docs.example.com/"] } } }, default: "w" });
    const rules = p.agents["freedom/erica"]!.rules;
    const i = rules.findIndex((x) => x.action === "webfetch" && x.resource === "https://docs.example.com/*");
    expect(i).toBeGreaterThan(0);
    expect(rules[rules.length - 1]).toEqual(r(HOLD_ACTIONS[0]!, "deny"));
    expect(i).toBeLessThan(rules.length - 1);
    expect(p.agents["freedom/erica"]!.fetchPrefixes).toEqual(["https://docs.example.com/"]);
  });
  it("scalars: last wins; prefixes concatenate without duplicates", () => {
    const p = ok({
      version: 3,
      profiles: {
        a: { webfetch: { prefixes: ["https://a.example.com/", "https://b.example.com/"] }, codemode: { fetch: "rules" } },
        b: { extends: ["a"], webfetch: { prefixes: ["https://b.example.com/", "https://c.example.com/"] }, codemode: { fetch: "deny" } },
      },
      agents: { "freedom/erica": { profile: "b", codemode: { fetch: "rules" } } },
    });
    const e = p.agents["freedom/erica"]!;
    expect(e.fetchPrefixes).toEqual(["https://a.example.com/", "https://b.example.com/", "https://c.example.com/"]);
    expect(e.codemodeFetch).toBe("rules");
    expect(p.agents["freedom/mu"]!.codemodeFetch).toBe("deny");
  });
  it("agent override rules come after the profile", () => {
    const p = ok({ version: 3, profiles: { a: { rules: [r("websearch", "deny")] } }, default: "a", agents: { "freedom/cagalli": { rules: [r("websearch", "allow")] } } });
    expect(eff(p.agents["freedom/cagalli"]!.rules, "websearch")).toEqual(["allow"]);
    expect(eff(p.agents["freedom/mu"]!.rules, "websearch")).toEqual(["deny"]);
  });
  it("linearises diamonds: parents first, left to right, first occurrence kept", () => {
    const p = ok({ version: 3, profiles: { a: { rules: [r("x1", "allow")] }, b: { extends: ["a"], rules: [r("x2", "allow")] }, c: { extends: ["a"], rules: [r("x3", "allow")] }, d: { extends: ["b", "c"], rules: [r("x4", "allow")] } }, default: "d" });
    const names = p.agents["freedom/mu"]!.rules.filter((x) => /^x\d$/.test(x.action)).map((x) => x.action);
    expect(names).toEqual(["x1", "x2", "x3", "x4"]);
  });
  it("warns once when a v0.6 compatibility profile is combined with others", () => {
    const p = ok({ version: 3, profiles: { x: {} }, default: "x", agents: { "freedom/kira": { profile: "x" } }});
    expect(p.warnings).toEqual([]);
    const q = ok({ version: 3, profiles: { x: { extends: ["freedom:v06-implementer", "freedom:none"] } }, default: "x" });
    expect(q.warnings).toEqual(["policy: a v0.6 compatibility profile is combined with other profiles; later rules may cancel earlier ones"]);
  });
  it("keeps hold even when the owner allows it", () => {
    const p = ok({ version: 3, profiles: { a: { rules: [r("freedom_prepare_session", "allow")] } }, default: "a" });
    for (const spec of AGENT_SPECS) expect(eff(p.agents[spec.id]!.rules, "freedom_prepare_session")).toEqual(["deny"]);
  });
});

describe("policy document validation order", () => {
  it.each([
    {
      name: "parses profiles before checking default",
      raw: { version: 3, profiles: { invalid: { unsupported: true } }, default: "missing" },
      error: "invalid policy: a profile contains an unsupported key or is not a plain object",
    },
    {
      name: "checks profile inheritance before default",
      raw: { version: 3, profiles: { child: { extends: ["missing"] } }, default: "missing" },
      error: "invalid policy: extends references an unknown profile",
    },
    {
      name: "checks default before agent entries",
      raw: { version: 3, default: "missing", agents: { "freedom/unknown": {} } },
      error: "invalid policy: default must name an existing profile",
    },
    {
      name: "checks agent entries before observe",
      raw: { version: 3, agents: { "freedom/unknown": {} }, observe: "yes" },
      error: "invalid policy: unsupported agent",
    },
  ])("$name", ({ raw, error }) => {
    expect(parsePolicyV3(raw)).toEqual({ ok: false, error });
  });
});
