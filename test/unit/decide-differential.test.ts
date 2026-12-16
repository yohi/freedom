import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { WebfetchLedger, decideEvaluate, decideTool, readToolInfo, type DecisionSubject } from "../../src/guard/decide.js";
import { parseLegacyPermissions } from "../../src/policy/legacy.js";
import { parsePermissionPolicy } from "../support/v06-oracle/policy.js";
import { resolveEvaluate, resolveTool, type DecisionSubject as OracleSubject } from "../support/v06-oracle/resolver.js";

/** v0.6.0 oracle vs the new engine, over representative legacy configurations. Any divergence is a test failure (0 allowed). */
const erica = { enable: { "freedom/erica": { "research.fetch": { allow: ["https://docs.example.com/", "https://api.example.org/v1/"] } } } };
const CONFIGS: unknown[] = [
  undefined, {}, { observe: true },
  { agents: { "freedom/kira": { capabilities: { "filesystem.edit": "ask" } } } },
  { agents: { "freedom/kira": { capabilities: { "filesystem.edit": "deny", "shell.execute": "deny" } } } },
  { agents: { "freedom/andrew": { capabilities: { "skill.load": "deny" } }, "freedom/meyrin": { capabilities: { "filesystem.search": "deny" } } } },
  erica,
  { ...erica, agents: { "freedom/erica": { capabilities: { "filesystem.read": "ask" } }, "freedom/kira": { capabilities: { "shell.execute": "deny" } } } },
];
const ACTIONS = ["read", "glob", "grep", "edit", "shell", "question", "skill", "webfetch", "websearch", "execute", "subagent", "external_directory", "nexus_x", "freedom_prepare_session", "todowrite"];
const EFFECTS: unknown[] = ["allow", "ask", "deny", "Allow", "bogus", undefined, null];
const TOOLS = ["read", "glob", "grep", "edit", "write", "patch", "shell", "question", "skill", "webfetch", "websearch", "execute", "subagent", "unknown_tool", "opencode_session_search", "freedom_prepare_session"];
const URLS: unknown[] = [
  ["https://docs.example.com/a"], ["https://api.example.org/v1/x"], ["https://evil.example.com/"], ["http://docs.example.com/a"], [], ["https://docs.example.com/a", "https://evil.example.com/"], undefined, "https://docs.example.com/a",
];

const subjects = (spec: (typeof AGENT_SPECS)[number]): [DecisionSubject, OracleSubject][] => [
  [{ kind: "MANAGED", spec, registryVerified: true }, { kind: "MANAGED", spec, registryVerified: true }],
  [{ kind: "MANAGED", spec, registryVerified: false }, { kind: "MANAGED", spec, registryVerified: false }],
  [{ kind: "UNIDENTIFIED" }, { kind: "UNIDENTIFIED" }],
  [{ kind: "NON_FREEDOM" }, { kind: "NON_FREEDOM" }],
  [{ kind: "COLLIDED_DISPOSED" }, { kind: "COLLIDED_DISPOSED" }],
];

describe("differential: evaluate", () => {
  CONFIGS.forEach((cfg, ci) => {
    it(`config #${ci}`, () => {
      const adapted = parseLegacyPermissions(cfg);
      const oracle = parsePermissionPolicy(cfg);
      if (!adapted.ok || !oracle.ok) throw new Error("setup");
      let n = 0;
      for (const spec of AGENT_SPECS) {
        const agent = adapted.policy.agents[spec.id]!;
        for (const [sn, so] of subjects(spec)) for (const action of ACTIONS) for (const received of EFFECTS) for (const resources of URLS) {
          if (action !== "webfetch" && resources !== URLS[0]) continue;
          const a = decideEvaluate(sn, { action, received, resources }, agent, new WebfetchLedger());
          const o = resolveEvaluate(so, action, received, oracle.policy, resources);
          const where = JSON.stringify({ id: spec.id, subject: sn.kind, action, received, resources });
          expect([a.freedom_decision, a.disposition], where).toEqual([o.freedom_decision, o.disposition]);
          n++;
        }
      }
      expect(n).toBeGreaterThan(1000);
    });
  });
});

describe("differential: execute.before", () => {
  CONFIGS.forEach((cfg, ci) => {
    it(`config #${ci}`, () => {
      const adapted = parseLegacyPermissions(cfg);
      const oracle = parsePermissionPolicy(cfg);
      if (!adapted.ok || !oracle.ok) throw new Error("setup");
      for (const spec of AGENT_SPECS) {
        const agent = adapted.policy.agents[spec.id]!;
        for (const [sn, so] of subjects(spec)) for (const tool of TOOLS) for (const codemode of [false, true]) for (const withInfo of [false, true]) for (const url of [undefined, "https://docs.example.com/a", "https://evil.example.com/", "https://docs.example.com/a#frag"]) {
          const input = url === undefined ? {} : { url };
          // `info` as the host gives it: write/patch declare `edit`; absent info exercises the compatibility table.
          const info = withInfo && (tool === "write" || tool === "patch") ? readToolInfo({ options: { permission: "edit" } }) : readToolInfo(undefined);
          const a = decideTool(sn, tool, info, { codemode, input }, agent);
          const o = resolveTool(so, tool, oracle.policy, { codemode, input });
          const where = JSON.stringify({ id: spec.id, subject: sn.kind, tool, codemode, withInfo, url });
          expect([a.disposition === "BLOCK", a.disposition === "PASS_THROUGH" && sn.kind !== "MANAGED" ? "PASS_THROUGH" : "x"], where)
            .toEqual([o.disposition === "BLOCK", o.disposition === "PASS_THROUGH" && sn.kind !== "MANAGED" ? "PASS_THROUGH" : "x"]);
        }
      }
    });
  });
});
