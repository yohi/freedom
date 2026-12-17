import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { mostPermissive, reachableEffects } from "../../src/policy/match.js";
import { parseLegacyPermissions } from "../../src/policy/legacy.js";
import { parsePermissionPolicy as oracleParse, rulesForAgent as oracleRules, fetchAllowFor as oracleFetch } from "../support/v06-oracle/policy.js";

const caps = (id: string, c: Record<string, unknown>) => ({ agents: { [id]: { capabilities: c } } });
const erica2 = { enable: { "freedom/erica": { "research.fetch": { allow: ["https://docs.example.com/", "https://api.example.org/v1/"] } } } };

const VALID: [string, unknown][] = [
  ["undefined", undefined],
  ["empty", {}],
  ["empty agents", { agents: {} }],
  ["kira edit ask", caps("freedom/kira", { "filesystem.edit": "ask" })],
  ["kira edit deny + shell deny", caps("freedom/kira", { "filesystem.edit": "deny", "shell.execute": "deny" })],
  ["andrew skill deny", caps("freedom/andrew", { "skill.load": "deny" })],
  ["meyrin search deny", caps("freedom/meyrin", { "filesystem.search": "deny" })],
  ["same as invariant", caps("freedom/kira", { "filesystem.edit": "allow", "shell.execute": "ask" })],
  ["observe", { observe: true }],
  ["erica one prefix", { enable: { "freedom/erica": { "research.fetch": { allow: ["https://docs.example.com/"] } } } }],
  ["erica two prefixes", erica2],
  ["erica + restriction + observe", { ...erica2, observe: true, agents: { "freedom/kira": { capabilities: { "filesystem.edit": "ask" } } } }],
  ["empty enable", { enable: {} }],
];
const INVALID: [string, unknown][] = [
  ["array", []],
  ["unknown key", { policy: 1 }],
  ["widening", caps("freedom/andrew", { "filesystem.edit": "allow" })],
  ["unknown capability", caps("freedom/kira", { "research.fetch": "ask" })],
  ["unknown agent", caps("freedom/nobody", {})],
  ["bad effect", caps("freedom/kira", { "shell.execute": "Deny" })],
  ["observe string", { observe: "yes" }],
  ["non-erica enable", { enable: { "freedom/kira": { "research.fetch": { allow: ["https://a.example.com/"] } } } }],
  ["bad prefix", { enable: { "freedom/erica": { "research.fetch": { allow: ["http://a.example.com/"] } } } }],
  ["dup prefix", { enable: { "freedom/erica": { "research.fetch": { allow: ["https://a.example.com/", "https://a.example.com/"] } } } }],
];

describe("legacy adapter golden", () => {
  for (const [name, raw] of VALID) {
    it(`valid: ${name}`, () => {
      const adapted = parseLegacyPermissions(raw);
      const oracle = oracleParse(raw);
      if (!adapted.ok || !oracle.ok) throw new Error("expected both ok");
      expect(adapted.policy.source).toBe(raw === undefined ? "default" : "legacy");
      expect(adapted.policy.observe).toBe(oracle.policy.observe);
      for (const spec of AGENT_SPECS) {
        const a = adapted.policy.agents[spec.id]!;
        expect(a.rules).toEqual(oracleRules(spec, oracle.policy));
        expect(a.fetchPrefixes).toEqual(oracleFetch(oracle.policy, spec));
        expect(a.mcp).toEqual([]);
        expect(a.codemodeFetch).toBe("deny");
        // The static premise of spec 8.2: Code Mode is effectively prohibited for every legacy agent.
        expect(mostPermissive(reachableEffects(a.rules, "execute"))).toBe("deny");
      }
    });
  }
  for (const [name, raw] of INVALID) {
    it(`invalid: ${name}`, () => {
      const adapted = parseLegacyPermissions(raw);
      const oracle = oracleParse(raw);
      expect(oracle.ok).toBe(false);
      expect(adapted).toEqual(oracle);
    });
  }
  it("accessors are not evaluated", () => {
    const raw = {};
    Object.defineProperty(raw, "observe", { enumerable: true, get: () => { throw new Error("evaluated"); } });
    expect(parseLegacyPermissions(raw).ok).toBe(false);
  });
});
