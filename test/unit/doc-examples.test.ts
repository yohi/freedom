import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";

/** Every concrete `policy` example in docs/permission-v3.md must be accepted by the real parser. */
const doc = readFileSync(path.join(__dirname, "../../docs/permission-v3.md"), "utf8");
const blocks = [...doc.matchAll(/```jsonc\n([\s\S]*?)```/g)].map((m) => m[1]!).filter((b) => /"version": ?3/.test(b) && !b.includes("<"));

describe("docs/permission-v3.md examples", () => {
  it("has the three concrete examples", () => expect(blocks.length).toBe(3));
  blocks.forEach((b, i) => {
    it(`example #${i + 1} parses`, () => {
      const r = parsePolicyV3(JSON.parse(b.replace(/^\s*\/\/.*$/gm, "")));
      expect(r.ok).toBe(true);
    });
  });
  it("the eight-agent example gives every agent a policy and no compatibility warning", () => {
    const r = parsePolicyV3(JSON.parse(blocks[2]!));
    if (!r.ok) throw new Error(r.error);
    for (const s of AGENT_SPECS) expect(r.policy.agents[s.id]).toBeDefined();
    expect(r.policy.warnings).toEqual([]);
  });
});
