import { describe, expect, it } from "vitest";
import { murrue as MURRUE } from "../../src/agents/specs/murrue.js";
import { effectFor, type Effect, type Rule } from "../../src/policy/match.js";
import { WORKTREE_TOOLS } from "../../src/policy/resolve.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";
import type { AgentPolicy, ResolvedPolicy } from "../../src/policy/types.js";

const ID = MURRUE.id;
const GRANT = { projects: [{ root: "/p", directory: ".native-worktrees" }], plugins: [{ type: "local", path: "/x" }] };
const rule = (action: string, effect: Effect, resource = "*"): Rule => ({ action, resource, effect });
const parse = (agent: unknown, extra: object = {}): ResolvedPolicy => {
  const r = parsePolicyV3({ version: 3, ...extra, agents: { [ID]: agent } });
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const murrue = (agent: unknown, extra: object = {}): AgentPolicy => parse(agent, extra).agents[ID]!;
const effectOf = (p: AgentPolicy, a: string) => effectFor(p.rules, a, "x");
const effects = (p: AgentPolicy) => WORKTREE_TOOLS.map((t) => effectOf(p, t));
const ALL = ["allow", "allow", "allow"];
const NONE = ["deny", "deny", "deny"];

describe("worktree grant: fixed ceiling", () => {
  it("is off without the grant", () => {
    expect(effects(murrue({}))).toEqual(NONE);
    expect(murrue({}).worktree).toBeUndefined();
  });
  it("plain rules cannot allow the tools", () => {
    const p = murrue({ rules: [rule("opencode_*", "allow"), rule("*", "allow")] });
    expect(effects(p)).toEqual(NONE);
    expect(effectOf(p, "opencode_worktree_remove")).toBe("deny");
  });
  it("the grant allows exactly the three tools", () => {
    const p = murrue({ worktree: GRANT, rules: [rule("execute", "allow")] });
    expect(effects(p)).toEqual(ALL);
    for (const a of ["opencode_worktree_remove", "opencode_session_rename", "execute", "edit", "shell", "freedom_prepare_session"]) {
      expect(effectOf(p, a), a).toBe("deny");
    }
  });
  it.each([
    ["exact deny", [rule("opencode_worktree_create", "deny")], ["allow", "deny", "allow"]],
    ["ask", [rule("opencode_session_move", "ask")], ["allow", "allow", "deny"]],
    ["wildcard deny", [rule("opencode_*", "deny")], NONE],
    ["deny everything", [rule("*", "deny")], NONE],
    ["narrow deny", [rule("opencode_worktree_create", "deny", "x/*")], ["allow", "deny", "allow"]],
    ["later allow replaces an earlier deny", [rule("opencode_*", "deny"), rule("opencode_*", "allow")], ALL],
    ["a narrow allow does not lift a deny", [rule("opencode_*", "deny"), rule("opencode_*", "allow", "x/*")], NONE],
  ] as const)("keeps the Owner's explicit refusal: %s", (_n, rules, want) => {
    expect(effects(murrue({ worktree: GRANT, rules }))).toEqual(want);
  });
  it("keeps a refusal written in a profile, or as an mcp rule", () => {
    const profiles = { mine: { extends: ["freedom:orchestrator"], rules: [rule("opencode_worktree_create", "deny")] } };
    expect(effects(murrue({ worktree: GRANT, profile: "mine" }, { profiles }))).toEqual(["allow", "deny", "allow"]);
    expect(effects(murrue({ worktree: GRANT, mcp: [{ server: "opencode", tool: "session_*", effect: "deny" }] }))).toEqual(["allow", "allow", "deny"]);
  });
  it("an mcp allow cannot pass the ceiling", () => {
    expect(effects(murrue({ mcp: [{ server: "opencode", tool: "*", effect: "allow" }] }))).toEqual(NONE);
  });
  it("does not change the eight specialists", () => {
    const strip = (p: ResolvedPolicy) => Object.entries(p.agents).filter(([id]) => id !== ID);
    expect(strip(parse({ worktree: GRANT }))).toEqual(strip(parse({})));
    expect(strip(parse({}))).toHaveLength(8);
  });
});

describe("worktree grant: schema", () => {
  it("resolves the placement directory and freezes the grant", () => {
    const g = murrue({ worktree: { projects: [{ root: "/p", directory: ".native-worktrees" }, { root: "/q", directory: "/abs/wt" }], plugins: [{ type: "package", target: "a@1", version: "1" }, { type: "package", target: "b" }], recovered: ["id-1"] } }).worktree!;
    expect(g).toEqual({
      projects: [{ root: "/p", directory: "/p/.native-worktrees" }, { root: "/q", directory: "/abs/wt" }],
      plugins: [{ type: "package", target: "a@1", version: "1" }, { type: "package", target: "b" }],
      recovered: ["id-1"],
    });
    expect(Object.isFrozen(g) && Object.isFrozen(g.projects[0]) && Object.isFrozen(g.plugins)).toBe(true);
    expect(murrue({ worktree: GRANT }).worktree!.recovered).toEqual([]);
  });
  const project = (root: unknown, directory: unknown = ".w") => ({ ...GRANT, projects: [{ root, directory }] });
  const plugins = (...list: unknown[]) => ({ ...GRANT, plugins: list });
  it.each([
    ["null", null],
    ["unknown key", { ...GRANT, x: 1 }],
    ["missing plugins", { projects: GRANT.projects }],
    ["empty projects", { ...GRANT, projects: [] }],
    ["65 projects", { ...GRANT, projects: Array.from({ length: 65 }, (_, i) => ({ root: `/p${i}`, directory: ".w" })) }],
    ["relative root", project("p")], ["unnormalised root", project("/p/../q")], ["trailing slash", project("/p/")], ["root /", project("/")],
    ["directory is root", project("/p", ".")], ["directory above root", project("/p/q", "/p")], ["directory escapes", project("/p/q", "..")],
    ["empty directory", project("/p", "")], ["control character", project("/p\n")], ["directory padding", project("/p", " .w")],
    ["inside .git", project("/p", ".git/w")],
    ["duplicate root", { ...GRANT, projects: [...GRANT.projects, ...GRANT.projects] }],
    ["project extra key", { ...GRANT, projects: [{ root: "/p", directory: ".w", x: 1 }] }],
    ["no plugins", plugins()], ["duplicate plugin", plugins(GRANT.plugins[0], GRANT.plugins[0])],
    ["empty target", plugins({ type: "package", target: "" })], ["bad version", plugins({ type: "package", target: "a", version: "" })],
    ["relative local", plugins({ type: "local", path: "x" })], ["builtin", plugins({ type: "builtin" })], ["sdk", plugins({ type: "sdk" })],
    ["local with version", plugins({ type: "local", path: "/x", version: "1" })],
    ["recovered not strings", { ...GRANT, recovered: [1] }],
    ["accessor", Object.defineProperty({ plugins: GRANT.plugins }, "projects", { enumerable: true, get: () => GRANT.projects })],
  ])("rejects %s", (_n, worktree) => {
    expect(parsePolicyV3({ version: 3, agents: { [ID]: { worktree } } }).ok).toBe(false);
  });
  it("is accepted for freedom/murrue only", () => {
    expect(parsePolicyV3({ version: 3, agents: { "freedom/kira": { worktree: GRANT } } }).ok).toBe(false);
    expect(parsePolicyV3({ version: 3, profiles: { p: { worktree: GRANT } } }).ok).toBe(false);
  });
});
