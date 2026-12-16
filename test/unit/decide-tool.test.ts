import { describe, expect, it } from "vitest";
import { decideTool, permissionKey, readToolInfo, resolveMcp, type ToolInfoView } from "../../src/guard/decide.js";
import { agentFor, managed, rule } from "./support/decide-helpers.js";

const tool = (id: string, a: ReturnType<typeof agentFor>, name: string, info: ToolInfoView = {}, call: { codemode: unknown; input?: unknown } = { codemode: false }) =>
  decideTool(managed(id), name, info, call, a);
const mk = (rules: ReturnType<typeof rule>[], extra: Record<string, unknown> = {}, id = "freedom/mu") =>
  agentFor({ version: 3, profiles: { p: { extends: ["freedom:v06-base"], rules, ...extra } }, default: "p" }, id);
const decideWithSource = (a: ReturnType<typeof agentFor>, name: string, info: ToolInfoView, source: "default" | "legacy" | "v3", id = "freedom/mu") =>
  decideTool(managed(id), name, info, { codemode: false }, a, source);

describe("execute.before: spec 5.2", () => {
  const kira = agentFor({ version: 3 }, "freedom/kira");
  const ro = agentFor({ version: 3 }, "freedom/andrew");
  it("freedom_prepare_session is blocked", () => expect(tool("freedom/kira", kira, "freedom_prepare_session").reason).toBe("HOLD"));
  it("permissionKey", () => {
    expect(permissionKey("x", { permission: "edit" })).toBe("edit");
    expect(permissionKey("write", {})).toBe("edit");
    expect(permissionKey("patch", {})).toBe("edit");
    expect(permissionKey("read", {})).toBe("read");
    expect(permissionKey("mystery", {})).toBe("mystery");
  });
  it("read-only edit/write/patch is blocked even when info is missing", () => {
    for (const t of ["edit", "write", "patch"]) expect(tool("freedom/andrew", ro, t).disposition).toBe("BLOCK");
    for (const t of ["edit", "write", "patch"]) expect(tool("freedom/kira", kira, t).disposition).toBe("REQUIRE_NATIVE");
  });
  it("asserting tool with ask requires Native", () => {
    const d = tool("freedom/kira", kira, "shell");
    expect([d.disposition, d.freedom_decision, d.key_class]).toEqual(["REQUIRE_NATIVE", "ask", "NATIVE_ASSERTING"]);
  });
  it("delegates built-in write aliases but not unrelated tools with the same permission key", () => {
    const a = mk([rule("edit", "ask")]);
    for (const name of ["write", "patch"]) {
      expect(decideWithSource(a, name, { permission: "edit" }, "v3").disposition).toBe("REQUIRE_NATIVE");
    }
    expect(decideWithSource(a, "custom_writer", { permission: "edit" }, "v3")).toMatchObject({
      disposition: "BLOCK",
      reason: "ASK_UNAVAILABLE",
    });
  });
  it("keeps default and legacy tools inside the v0.6.0 name set while v3 allows configured tools", () => {
    const a = mk([rule("edit", "allow"), rule("custom_tool", "allow")], {}, "freedom/kira");
    expect(decideWithSource(a, "custom_tool", {}, "default").reason).toBe("PROFILE_DENY");
    expect(decideWithSource(a, "custom_tool", {}, "legacy").reason).toBe("PROFILE_DENY");
    expect(decideWithSource(a, "custom_tool", {}, "v3").disposition).toBe("PASS_THROUGH");
    expect(decideWithSource(a, "patch", { permission: "edit" }, "legacy", "freedom/kira").disposition).toBe("REQUIRE_NATIVE");
  });
  it("blocks unknown declared tools in default and legacy while v3 honors the declaration", () => {
    const a = mk([rule("read", "allow"), rule("custom_tool", "allow")], {}, "freedom/kira");
    for (const source of ["default", "legacy"] as const) {
      expect(decideWithSource(a, "custom_tool", { permission: "read" }, source)).toMatchObject({
        disposition: "BLOCK",
        reason: "PROFILE_DENY",
      });
    }
    expect(decideWithSource(a, "custom_tool", { permission: "read" }, "v3")).toMatchObject({
      disposition: "PASS_THROUGH",
      reason: "NATIVE_UNCHANGED",
    });
  });
  it("non-asserting tool: ask blocks, allow passes, mixed blocks", () => {
    expect(tool("freedom/mu", mk([rule("opencode_session_search", "ask")]), "opencode_session_search").reason).toBe("ASK_UNAVAILABLE");
    expect(tool("freedom/mu", mk([rule("opencode_session_search", "allow")]), "opencode_session_search").disposition).toBe("PASS_THROUGH");
    expect(tool("freedom/mu", mk([rule("opencode_session_search", "allow"), rule("opencode_session_search", "deny", "secret*")]), "opencode_session_search").disposition).toBe("BLOCK");
    expect(tool("freedom/mu", mk([]), "opencode_session_search").reason).toBe("PROFILE_DENY");
  });
  it("execute: ask/deny block, allow passes, codemode flag does not change it", () => {
    for (const cm of [false, true]) {
      expect(tool("freedom/mu", mk([rule("execute", "ask")]), "execute", {}, { codemode: cm }).disposition).toBe("BLOCK");
      expect(tool("freedom/mu", mk([rule("execute", "deny")]), "execute", {}, { codemode: cm }).disposition).toBe("BLOCK");
      expect(tool("freedom/mu", mk([rule("execute", "allow")]), "execute", {}, { codemode: cm }).disposition).toBe("PASS_THROUGH");
    }
  });
  it("unidentified is blocked", () => expect(decideTool({ kind: "UNIDENTIFIED" }, "read", {}, { codemode: false }, undefined).reason).toBe("UNIDENTIFIED"));
  it("other identity classes pass through", () => expect(decideTool({ kind: "NON_FREEDOM" }, "read", {}, { codemode: false }, undefined).disposition).toBe("PASS_THROUGH"));
  it("readToolInfo reads own data only", () => {
    expect(readToolInfo({ options: { namespace: "a_b", permission: "edit" } })).toEqual({ namespace: "a_b", permission: "edit" });
    const o = {};
    Object.defineProperty(o, "options", { get: () => { throw new Error("evaluated"); } });
    expect(readToolInfo(o)).toEqual({});
    expect(readToolInfo(undefined)).toEqual({});
    expect(readToolInfo({ options: { namespace: 1 } })).toEqual({});
  });
});

describe("F-001: MCP collision table (servers a and a_b both produce action a_b_c)", () => {
  const A = (...m: [string, string, "allow" | "ask" | "deny"][]) => mk([], { mcp: m.map(([server, tool, effect]) => ({ server, tool, effect })) });
  const KEY = "a_b_c";
  const r = (a: ReturnType<typeof mk>, ns: string | undefined) => resolveMcp(KEY, ns, a);
  const blocked = (x: ReturnType<typeof resolveMcp>) => (x.kind === "BLOCK" ? x.reason : x.kind);

  it("a deny / a_b allow", () => {
    expect(blocked(r(A(["a", "b_c", "deny"], ["a_b", "c", "allow"]), "a"))).toBe("MCP_PROFILE_DENY");
    // a_b later => its allow also wins natively => delegate
    expect(r(A(["a", "b_c", "deny"], ["a_b", "c", "allow"]), "a_b")).toEqual({ kind: "NATIVE", ownEffect: "allow" });
    // a later => native deny wins => block
    expect(blocked(r(A(["a_b", "c", "allow"], ["a", "b_c", "deny"]), "a_b"))).toBe("PROFILE_DENY");
  });
  it("a allow / a_b deny", () => {
    expect(blocked(r(A(["a", "b_c", "allow"], ["a_b", "c", "deny"]), "a_b"))).toBe("MCP_PROFILE_DENY");
    expect(blocked(r(A(["a", "b_c", "allow"], ["a_b", "c", "deny"]), "a"))).toBe("PROFILE_DENY"); // a_b later: native deny
    expect(r(A(["a_b", "c", "deny"], ["a", "b_c", "allow"]), "a")).toEqual({ kind: "NATIVE", ownEffect: "allow" });
  });
  it("a ask / a_b allow: ask against reachable allow is always a conflict", () => {
    expect(blocked(r(A(["a", "b_c", "ask"], ["a_b", "c", "allow"]), "a"))).toBe("MCP_RULE_CONFLICT");
    expect(r(A(["a_b", "c", "allow"], ["a", "b_c", "ask"]), "a")).toEqual({ kind: "NATIVE", ownEffect: "ask" });
  });
  it("a allow / a_b ask (reverse)", () => {
    expect(blocked(r(A(["a_b", "c", "ask"], ["a", "b_c", "allow"]), "a_b"))).toBe("MCP_RULE_CONFLICT");
    expect(r(A(["a", "b_c", "allow"], ["a_b", "c", "ask"]), "a_b")).toEqual({ kind: "NATIVE", ownEffect: "ask" });
  });
  it("identity: missing and mismatched namespaces", () => {
    const only = A(["a", "*", "allow"]);
    expect(blocked(r(only, undefined))).toBe("MCP_IDENTITY_UNAVAILABLE");
    expect(blocked(r(only, "a_b"))).toBe("MCP_IDENTITY_MISMATCH");
  });
  it("built-in namespaced tools are not MCP", () => expect(resolveMcp("opencode_session_search", "opencode.session", A(["a", "*", "allow"])).kind).toBe("NOT_MCP"));
  it("success control: a new server with no overlapping prefix works with no product change", () => {
    const a = A(["fixture", "*", "allow"]);
    const d = tool("freedom/mu", a, "fixture_echo", { namespace: "fixture" });
    expect([d.disposition, d.reason, d.key_class]).toEqual(["REQUIRE_NATIVE", "NATIVE_REQUIRED", "MCP"]);
    expect(tool("freedom/mu", a, "fixture_echo", { namespace: "other" }).reason).toBe("MCP_IDENTITY_MISMATCH");
    expect(tool("freedom/mu", a, "fixture_echo", {}).reason).toBe("MCP_IDENTITY_UNAVAILABLE");
  });
  it("a plain flat-name rule with ask is not an MCP rule and blocks as non-asserting", () => {
    const a = mk([rule("nexus_*", "ask")]);
    expect(tool("freedom/mu", a, "nexus_search", { namespace: "nexus" }).reason).toBe("ASK_UNAVAILABLE");
  });
  it("Review Focus 3: a server name with a dot round-trips", () => {
    const a = A(["cf-mcp-portal.personal", "*", "allow"]);
    expect(tool("freedom/mu", a, "cf-mcp-portal_personal_x", { namespace: "cf-mcp-portal_personal" }).disposition).toBe("REQUIRE_NATIVE");
  });
});
