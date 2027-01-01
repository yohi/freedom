import { describe, expect, it } from "vitest";
import { AGENT_SPECS, ALL_AGENT_SPECS } from "../../src/agents/catalog.js";
import { effectFor, type Effect, type Rule } from "../../src/policy/match.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";
import type { AgentPolicy, ResolvedPolicy } from "../../src/policy/types.js";

const A = "freedom/athrun", L = "freedom/lacus";
const GRANT = { projects: ["/p"], plugins: [{ type: "local", path: "/x" }] };
const SPEC = "docs/superpowers/specs/2027-01-02-a-design.md", PLAN = "docs/superpowers/plans/2027-01-02-a.md";
const rule = (action: string, effect: Effect, resource = "*"): Rule => ({ action, resource, effect });
const raw = (agents: unknown, extra: object = {}) => parsePolicyV3({ version: 3, ...extra, agents });
const parse = (agents: unknown, extra: object = {}): ResolvedPolicy => {
  const r = raw(agents, extra);
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const agent = (id: string, entry: object, extra: object = {}): AgentPolicy => parse({ [id]: entry }, extra).agents[id]!;
const edit = (p: AgentPolicy, resource: string) => effectFor(p.rules, "edit", resource);

describe("documents grant: projection", () => {
  it("is off without the key", () => {
    for (const id of [A, L]) {
      const p = agent(id, {});
      expect([edit(p, SPEC), edit(p, PLAN), "documents" in p]).toEqual(["deny", "deny", false]);
      expect(p.rules.at(-1)).toEqual(rule("freedom_prepare_session", "deny"));
    }
  });
  it("allows only the agent's own directory, and nothing else", () => {
    const a = agent(A, { documents: GRANT }), l = agent(L, { documents: GRANT });
    expect([edit(a, SPEC), edit(a, PLAN), edit(l, SPEC), edit(l, PLAN)]).toEqual(["allow", "deny", "deny", "allow"]);
    for (const p of [a, l]) {
      for (const r of ["src/a.ts", "opencode.json", ".git/config", "docs/superpowers/specs/a.txt", "/etc/x.md"]) expect(edit(p, r), r).toBe("deny");
      for (const x of ["shell", "execute", "subagent", "external_directory", "webfetch", "nexus_write"]) expect(effectFor(p.rules, x, "x"), x).toBe("deny");
    }
    expect(a.documents).toEqual(GRANT);
    expect([a.documents, a.documents!.projects, a.documents!.plugins, a.documents!.plugins[0]].every(Object.isFrozen)).toBe(true);
  });
  it("replaces a wider edit rule of the Owner", () => {
    expect(edit(agent(A, { documents: GRANT, rules: [rule("edit", "allow")] }), "src/a.ts")).toBe("deny");
  });
  it.each([
    ["deny", [rule("edit", "deny")]],
    ["ask", [rule("edit", "ask")]],
    ["wildcard deny", [rule("*", "deny")]],
    ["narrow deny", [rule("edit", "deny", "docs/superpowers/specs/2027-*")]],
  ])("keeps the Owner's explicit refusal: %s", (_n, rules) => {
    expect(edit(agent(A, { documents: GRANT, rules }), SPEC)).toBe("deny");
    expect(edit(agent(A, { documents: GRANT, profile: "mine" }, { profiles: { mine: { rules } } }), SPEC)).toBe("deny");
  });
  it("changes no other agent", () => {
    const strip = (p: ResolvedPolicy) => Object.entries(p.agents).filter(([id]) => id !== A && id !== L);
    expect(strip(parse({ [A]: { documents: GRANT }, [L]: { documents: GRANT } }))).toEqual(strip(parse({})));
    expect(strip(parse({}))).toHaveLength(AGENT_SPECS.length - 2);
  });
});

describe("documents grant: schema", () => {
  it("only Athrun and Lacus accept the key", () => {
    for (const s of ALL_AGENT_SPECS) expect(raw({ [s.id]: { documents: GRANT } }).ok, s.id).toBe(s.id === A || s.id === L);
    expect(raw({}, { profiles: { p: { documents: GRANT } } }).ok).toBe(false);
  });
  it.each([
    ["null", null], ["true", true], ["empty", {}], ["no plugins", { projects: ["/p"] }], ["no projects", { plugins: GRANT.plugins }],
    ["empty projects", { ...GRANT, projects: [] }], ["relative project", { ...GRANT, projects: ["p"] }],
    ["not normalised", { ...GRANT, projects: ["/p/../q"] }], ["root", { ...GRANT, projects: ["/"] }], ["duplicate project", { ...GRANT, projects: ["/p", "/p"] }],
    ["empty plugins", { ...GRANT, plugins: [] }], ["bad plugin", { ...GRANT, plugins: ["x"] }],
    ["duplicate plugin", { ...GRANT, plugins: [GRANT.plugins[0], GRANT.plugins[0]] }], ["unknown key", { ...GRANT, directory: "src" }],
  ])("rejects %s", (_n, documents) => {
    expect(raw({ [A]: { documents } }).ok).toBe(false);
  });
});

describe("documents: agent definitions", () => {
  const system = (id: string) => ALL_AGENT_SPECS.find((s) => s.id === id)!.system;
  it("Athrun and Lacus save only their own documents, and approve nothing", () => {
    for (const [id, place] of [[A, "docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md"], [L, "docs/superpowers/plans/YYYY-MM-DD-<topic>.md"]] as const) {
      expect(system(id)).toContain(place);
      expect(system(id)).toMatch(/is available.*only your own.*native approval.*Otherwise return the text/);
      expect(system(id)).toContain("Do not approve work");
    }
  });
  it("Murrue has the author save, with Kira as the fallback", () => {
    expect(system("freedom/murrue")).toContain("Have the author save it: freedom/athrun its design, freedom/lacus its plan. Have Kira write the file only if they cannot save it");
  });
});
