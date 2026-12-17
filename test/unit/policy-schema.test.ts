import { describe, expect, it } from "vitest";
import { parsePolicyV3 } from "../../src/policy/schema.js";

const ok = (raw: unknown) => {
  const r = parsePolicyV3(raw);
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.policy;
};
const bad = (raw: unknown, secret?: string) => {
  const r = parsePolicyV3(raw);
  expect(r.ok).toBe(false);
  if (!r.ok && secret !== undefined) expect(r.error).not.toContain(secret);
  return r.ok ? "" : r.error;
};
const rule = (effect: unknown = "allow") => ({ action: "read", resource: "*", effect });
const doc = (extra: Record<string, unknown>): any => ({ version: 3, ...extra });

describe("parsePolicyV3 valid", () => {
  it("accepts the minimal document", () => expect(ok(doc({})).source).toBe("v3"));
  it("accepts profiles, default, agents, observe", () => {
    const p = ok(doc({
      profiles: { a: { rules: [rule()] }, b: { extends: ["a"], mcp: [{ server: "s", tool: "*", effect: "allow" }], webfetch: { prefixes: ["https://docs.example.com/"] }, codemode: { fetch: "rules" } } },
      default: "a",
      agents: { "freedom/kira": { profile: "b", rules: [], mcp: [], webfetch: {}, codemode: {} } },
      observe: true,
    }));
    expect(p.observe).toBe(true);
  });
  it("accepts builtin names in extends and default", () => ok(doc({ profiles: { a: { extends: ["freedom:v06-base"] } }, default: "freedom:none" })));
});

describe("parsePolicyV3 invalid", () => {
  const SECRET = "SECRET_VALUE_XYZ";
  it("rejects non-objects", () => {
    bad(undefined);
    bad(null);
    bad([]);
    bad("x");
  });
  it("rejects wrong version", () => {
    bad({ version: 2 });
    bad({});
  });
  it("rejects unknown keys without echoing them", () => bad(doc({ [SECRET]: 1 }), SECRET));
  it("rejects reserved profile names", () => bad(doc({ profiles: { "freedom:mine": {} } }), "freedom:mine"));
  it("rejects unknown extends, cycles, depth 9", () => {
    bad(doc({ profiles: { a: { extends: [SECRET] } } }), SECRET);
    bad(doc({ profiles: { a: { extends: ["b"] }, b: { extends: ["a"] } } }));
    const chain: Record<string, unknown> = {};
    for (let i = 0; i < 10; i++) chain[`p${i}`] = i === 0 ? {} : { extends: [`p${i - 1}`] };
    bad(doc({ profiles: chain })); // 9 hops
    const ok8: Record<string, unknown> = {};
    for (let i = 0; i < 9; i++) ok8[`p${i}`] = i === 0 ? {} : { extends: [`p${i - 1}`] };
    ok(doc({ profiles: ok8 })); // 8 hops
  });
  it("rejects effect case variants and bad rule containers", () => {
    bad(doc({ profiles: { a: { rules: [rule("Allow")] } } }));
    bad(doc({ profiles: { a: { rules: [rule("maybe")] } } }));
    bad(doc({ profiles: { a: { rules: {} } } }));
    bad(doc({ profiles: { a: { rules: null } } }));
    bad(doc({ profiles: { a: { rules: [{ action: "read", resource: "*" }] } } }));
    bad(doc({ profiles: { a: { rules: [{ ...rule(), extra: 1 }] } } }));
    bad(doc({ profiles: { a: { rules: [{ action: "", resource: "*", effect: "allow" }] } } }));
    bad(doc({ profiles: { a: { rules: [{ action: "a\nb", resource: "*", effect: "allow" }] } } }));
    bad(doc({ profiles: { a: { rules: [{ action: "x".repeat(257), resource: "*", effect: "allow" }] } } }));
  });
  it("rejects unknown agents and unknown profile references", () => {
    bad(doc({ agents: { "freedom/nobody": {} } }), "nobody");
    bad(doc({ agents: { "freedom/kira": { profile: "missing" } } }));
    bad(doc({ default: "missing" }));
  });
  it("rejects bad codemode, webfetch, observe", () => {
    bad(doc({ profiles: { a: { codemode: { fetch: "allow" } } } }));
    bad(doc({ profiles: { a: { webfetch: { prefixes: ["http://x.example.com/"] } } } }));
    bad(doc({ profiles: { a: { webfetch: { prefixes: [] } } } }));
    bad(doc({ observe: {} }));
  });
  it("rejects two servers that normalise to the same namespace in one agent", () => {
    bad(doc({ profiles: { a: { mcp: [{ server: "a.b", tool: "*", effect: "allow" }, { server: "a_b", tool: "*", effect: "allow" }] } }, default: "a" }));
  });
  it("rejects 65 profiles", () => {
    const profiles: Record<string, unknown> = {};
    for (let i = 0; i < 65; i++) profiles[`p${i}`] = {};
    bad(doc({ profiles }));
  });
  it("rejects accessor properties", () => {
    const o: Record<string, unknown> = { version: 3 };
    Object.defineProperty(o, "observe", { enumerable: true, get: () => true });
    bad(o);
    const rules = [rule()];
    Object.defineProperty(rules, "0", { enumerable: true, get: () => rule() });
    bad(doc({ profiles: { a: { rules } } }));
  });
  it("rejects too many mcp rules", () => {
    const mcp = Array.from({ length: 129 }, () => ({ server: "s", tool: "t", effect: "allow" }));
    bad(doc({ profiles: { a: { mcp } } }));
  });
  it("rejects more than 512 resolved rules", () => {
    const rules = Array.from({ length: 513 }, () => rule());
    bad(doc({ profiles: { a: { rules } }, default: "a" }));
  });
});

describe("snapshot", () => {
  it("is deeply frozen and does not alias the input", () => {
    const raw: { profiles: { a: { rules: { effect: string }[] } } } & Record<string, unknown> = doc({ profiles: { a: { rules: [rule()] } }, default: "a" });
    const p = ok(raw);
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.agents["freedom/kira"])).toBe(true);
    expect(Object.isFrozen(p.agents["freedom/kira"]!.rules)).toBe(true);
    expect(Object.isFrozen(p.agents["freedom/kira"]!.rules[1])).toBe(true);
    raw.profiles.a.rules[0]!.effect = "deny";
    expect(p.agents["freedom/kira"]!.rules.some((r) => r.action === "read" && r.effect === "allow")).toBe(true);
  });
});
