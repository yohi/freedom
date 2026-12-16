import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WebfetchLedger, type Decision } from "../../src/guard/decide.js";
import { onEvaluate, onExecuteBefore, type GuardDeps } from "../../src/guard/guard.js";
import type { EvaluateEvent, ExecuteBeforeEvent } from "../../src/native.js";
import { parseOptions } from "../../src/options.js";
import { parseLegacyPermissions } from "../../src/policy/legacy.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";
import type { ResolvedPolicy } from "../../src/policy/types.js";
import type { AgentState } from "../../src/prepare/machine.js";

const v3 = (raw: unknown): ResolvedPolicy => {
  const r = parsePolicyV3(raw);
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const deps = (policy: ResolvedPolicy, extra: Partial<GuardDeps> = {}, state: AgentState = "VERIFIED"): GuardDeps => ({
  state: () => state,
  sessionAgent: async () => ({ ok: true, agent: undefined }),
  policy,
  ledger: new WebfetchLedger(),
  ...extra,
});
const ev = (o: Partial<EvaluateEvent> & { action: string }): EvaluateEvent => ({ sessionID: "s1", agent: "freedom/kira", resources: ["*"], effect: "allow", ...o });
const call = (tool: string, o: Partial<ExecuteBeforeEvent> = {}): ExecuteBeforeEvent => ({ tool, codemode: false, sessionID: "s1", agent: "freedom/kira", messageID: "m", id: "c1", input: {}, ...o });
const rule = (action: string, effect: string, resource = "*") => ({ action, resource, effect });
const policyWith = (rules: unknown[], extra: Record<string, unknown> = {}) =>
  v3({ version: 3, profiles: { p: { extends: ["freedom:v06-base"], rules, ...extra } }, default: "p" });

describe("options: one policy snapshot", () => {
  const fs = { realpath: (p: string) => p, isDirectory: () => true };
  it("policy and permissions together are invalid; a policy warning reaches the caller", () => {
    expect(parseOptions({ policy: { version: 3 }, permissions: {} }, fs)).toEqual({ ok: false, error: "invalid options: permissions and policy cannot be combined" });
    const r = parseOptions({ policy: { version: 3, profiles: { x: { extends: ["freedom:v06-implementer", "freedom:none"] } }, default: "x" } }, fs);
    expect(r.ok && r.warnings).toHaveLength(1);
    expect(r.ok && r.options.policy.source).toBe("v3");
  });
});

describe("guard wired to ResolvedPolicy", () => {
  it("records only webfetch tool calls in the ledger (never MCP)", async () => {
    const policy = policyWith([rule("execute", "allow"), rule("webfetch", "allow", "https://*"), rule("fx_*", "allow")], { mcp: [{ server: "fx", tool: "*", effect: "allow" }] });
    const d = deps(policy);
    await onExecuteBefore(call("webfetch", { id: "w1" }), d);
    await onExecuteBefore(call("fx_echo", { id: "m1", info: { options: { namespace: "fx" } } }), d);
    expect(d.ledger!.get("s1", "w1")).toEqual({ agent: "freedom/kira", path: "DIRECT" });
    expect(d.ledger!.get("s1", "m1")).toBeUndefined();
    await onExecuteBefore(call("webfetch", { id: "w2", codemode: true }), d);
    expect(d.ledger!.get("s1", "w2")).toEqual({ agent: "freedom/kira", path: "CODEMODE_TOOL" });
  });
  it("a Code Mode capable agent: a ledgered direct WebFetch is normal (DIRECT confirmed by Gate F-3); a Code Mode fetch follows codemode.fetch", async () => {
    const policy = policyWith([rule("execute", "allow"), rule("webfetch", "allow", "https://*")]);
    const d = deps(policy);
    await onExecuteBefore(call("webfetch", { id: "w1" }), d);
    const direct = ev({ action: "webfetch", resources: ["https://x.test/"], source: { id: "w1" } });
    await onEvaluate(direct, d);
    expect(direct.effect).toBe("allow");
    // A Code Mode fetch: the source is the `execute` call (never ledgered) and the host attaches metadata.method.
    await onExecuteBefore(call("execute", { id: "x1" }), d);
    const viaCodeMode = ev({ action: "webfetch", resources: ["https://x.test/"], source: { id: "x1" }, metadata: { method: "GET" } });
    await onEvaluate(viaCodeMode, d);
    expect(viaCodeMode.effect).toBe("deny");
  });
  it("legacy Erica direct WebFetch with no source still works; Code Mode execute is blocked", async () => {
    const policy = parseLegacyPermissions({ enable: { "freedom/erica": { "research.fetch": { allow: ["https://docs.freedom.test/"] } } } });
    if (!policy.ok) throw new Error("x");
    const d = deps(policy.policy);
    const e = ev({ agent: "freedom/erica", action: "webfetch", resources: ["https://docs.freedom.test/a"] });
    await onEvaluate(e, d);
    expect(e.effect).toBe("allow");
    await expect(onExecuteBefore(call("execute", { agent: "freedom/erica" }), d)).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
    await expect(onExecuteBefore(call("webfetch", { agent: "freedom/erica", codemode: true, input: { url: "https://docs.freedom.test/a" } }), d)).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
    await expect(onExecuteBefore(call("webfetch", { agent: "freedom/erica", input: { url: "https://evil.test/a" } }), d)).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
  });
  it("write/patch map to edit when info is absent (legacy compatibility)", async () => {
    const legacy = parseLegacyPermissions(undefined);
    if (!legacy.ok) throw new Error("x");
    const d = deps(legacy.policy);
    for (const t of ["write", "patch"]) {
      await expect(onExecuteBefore(call(t), d)).resolves.toBeUndefined();
      await expect(onExecuteBefore(call(t, { agent: "freedom/andrew" }), d)).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
    }
  });
  it("F-001 wired: ask against a reachable allow is rejected; plain MCP success control passes", async () => {
    const policy = v3({
      version: 3,
      profiles: { p: { extends: ["freedom:v06-base"], mcp: [{ server: "a_b", tool: "c", effect: "allow" }, { server: "a", tool: "b_c", effect: "ask" }] } },
      default: "p",
    });
    const d = deps(policy);
    // namespace a (ask) while a_b allow was written first => native reachable is ask (a later): delegate
    await expect(onExecuteBefore(call("a_b_c", { info: { options: { namespace: "a" } } }), d)).resolves.toBeUndefined();
    const conflict = v3({
      version: 3,
      profiles: { p: { extends: ["freedom:v06-base"], mcp: [{ server: "a", tool: "b_c", effect: "ask" }, { server: "a_b", tool: "c", effect: "allow" }] } },
      default: "p",
    });
    await expect(onExecuteBefore(call("a_b_c", { info: { options: { namespace: "a" } } }), deps(conflict))).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
    await expect(onExecuteBefore(call("a_b_c", { info: { options: { namespace: "a_b" } } }), deps(conflict))).resolves.toBeUndefined();
    await expect(onExecuteBefore(call("a_b_c"), deps(conflict))).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
  });
  it("a delegated ask cannot be turned into allow by a host-added rule (G-f)", async () => {
    const policy = v3({ version: 3, profiles: { p: { extends: ["freedom:v06-base"], mcp: [{ server: "fx", tool: "*", effect: "ask" }] } }, default: "p" });
    const e = ev({ action: "fx_echo", effect: "allow" });
    await onEvaluate(e, deps(policy));
    expect(e.effect).toBe("ask");
  });
  it("Native deny/ask is never loosened and HOLD cannot be allowed by the owner", async () => {
    const policy = policyWith([rule("freedom_prepare_session", "allow"), rule("shell", "allow")]);
    const a = ev({ action: "freedom_prepare_session" });
    await onEvaluate(a, deps(policy));
    expect(a.effect).toBe("deny");
    const b = ev({ action: "shell", effect: "ask" });
    await onEvaluate(b, deps(policy));
    expect(b.effect).toBe("ask");
    await expect(onExecuteBefore(call("freedom_prepare_session"), deps(policy))).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
  });
  it("observation: fixed vocabulary only, and an observer that throws changes nothing", async () => {
    const policy = policyWith([rule("shell", "ask")]);
    const seen: Decision[] = [];
    const e = ev({ action: "shell", effect: "allow", resources: ["rm -rf /SECRETPATH"], metadata: { token: "s3cret" } });
    await onEvaluate(e, deps(policy, { observe: (x) => void seen.push(x) }));
    expect(e.effect).toBe("ask");
    expect(Object.keys(seen[0]!).sort()).toEqual(["agent", "disposition", "final_host_effect", "freedom_decision", "key_class", "native_received", "reason", "stage"]);
    expect(JSON.stringify(seen[0])).not.toMatch(/SECRETPATH|s3cret|s1/);
    expect(seen[0]!.final_host_effect).toBe("UNKNOWN");
    const e2 = ev({ action: "shell", effect: "allow" });
    await onEvaluate(e2, deps(policy, { observe: () => { throw new Error("log failed"); } }));
    expect(e2.effect).toBe("ask");
  });
});

describe("the old authorization engine is gone", () => {
  it("src has no reference to the capability engine", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = path.join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
      });
    const offenders = walk(path.join(__dirname, "../../src")).filter((f) => {
      if (f.endsWith(path.join("policy", "legacy.ts"))) return false;
      return /capabilities\.js|ownerEffect|ceilingFor|parsePermissionPolicy|guard\/resolver|guard\/policy/.test(readFileSync(f, "utf8"));
    });
    expect(offenders).toEqual([]);
    vi.fn();
  });
});
