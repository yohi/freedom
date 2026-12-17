import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebfetchLedger, decideEvaluate, webfetchViewFrom, type WebfetchSourceView } from "../../src/guard/decide.js";
import { agentFor, managed, rule } from "./support/decide-helpers.js";

const g = vi.hoisted(() => ({ direct: false, tool: false }));
vi.mock("../../src/guard/gates.js", () => ({
  get WEBFETCH_DIRECT_SOURCE_CONFIRMED() { return g.direct; },
  get WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED() { return g.tool; },
}));

beforeEach(() => { g.direct = false; g.tool = false; });
const ledger = () => new WebfetchLedger();
const ev = (subject: ReturnType<typeof managed>, agent: ReturnType<typeof agentFor>, action: unknown, received: unknown, extra: { resources?: unknown; webfetch?: WebfetchSourceView } = {}, l = ledger()) =>
  decideEvaluate(subject, { action, received, ...extra }, agent, l);

const legacyAgents = (id: string, prefixes?: string[]) => {
  // A v3 profile equivalent to the v0.6.0 Erica research.fetch setup.
  return agentFor({ version: 3, profiles: { e: { extends: ["freedom:v06-read-only"], webfetch: prefixes === undefined ? {} : { prefixes } } }, default: "e" }, id);
};

describe("decideEvaluate: spec 5.2 steps", () => {
  const readOnly = agentFor({ version: 3 }, "freedom/andrew");
  const kira = agentFor({ version: 3 }, "freedom/kira");
  it("HOLD action is denied", () => {
    const d = ev(managed("freedom/kira"), kira, "freedom_prepare_session", "allow");
    expect([d.freedom_decision, d.reason, d.key_class]).toEqual(["deny", "HOLD", "HOLD"]);
  });
  it("G-f: a host websearch allow does not widen a read-only agent", () => {
    const d = ev(managed("freedom/andrew"), readOnly, "websearch", "allow");
    expect([d.freedom_decision, d.reason, d.disposition]).toEqual(["deny", "PROFILE_DENY", "TIGHTEN"]);
  });
  it("shell allow becomes ask for the implementer", () => {
    const d = ev(managed("freedom/kira"), kira, "shell", "allow");
    expect([d.freedom_decision, d.reason]).toEqual(["ask", "PROFILE_CEILING"]);
  });
  it("a profile that allows websearch leaves it unchanged", () => {
    const a = agentFor({ version: 3, profiles: { r: { rules: [rule("websearch", "allow")] } }, default: "r" }, "freedom/erica");
    const d = ev(managed("freedom/erica"), a, "websearch", "allow");
    expect([d.freedom_decision, d.disposition, d.reason]).toEqual(["allow", "UNCHANGED", "NATIVE_UNCHANGED"]);
  });
  it("S-03: action-level ceiling only; a resource outside the profile's allowed path is not blocked", () => {
    // Spec 5.2 step 4 / 15: the ceiling is per action. Profile allows `read` only for src/*, the host says allow for /etc/hosts.
    const a = agentFor({ version: 3, profiles: { r: { rules: [rule("read", "deny"), rule("read", "allow", "src/*")] } }, default: "r" }, "freedom/mu");
    const d = ev(managed("freedom/mu"), a, "read", "allow", { resources: ["/etc/hosts"] });
    expect([d.freedom_decision, d.reason, d.disposition]).toEqual(["allow", "NATIVE_UNCHANGED", "UNCHANGED"]);
  });
  it("never loosens deny/ask; unknown effect is denied", () => {
    expect(ev(managed("freedom/kira"), kira, "read", "deny").freedom_decision).toBe("deny");
    expect(ev(managed("freedom/kira"), kira, "read", "ask").freedom_decision).toBe("ask");
    const d = ev(managed("freedom/kira"), kira, "read", "Allow");
    expect([d.freedom_decision, d.reason]).toEqual(["deny", "UNKNOWN_EFFECT"]);
  });
  it("identity classes", () => {
    expect(decideEvaluate({ kind: "NON_FREEDOM" }, { action: "x", received: "allow" }, undefined, ledger()).disposition).toBe("PASS_THROUGH");
    expect(decideEvaluate({ kind: "COLLIDED_DISPOSED" }, { action: "x", received: "allow" }, undefined, ledger()).reason).toBe("NOT_MANAGED");
    const u = decideEvaluate({ kind: "UNIDENTIFIED" }, { action: "x", received: "allow" }, undefined, ledger());
    expect([u.freedom_decision, u.reason]).toEqual(["ask", "UNIDENTIFIED"]);
  });
  it("the decision never carries a host verdict", () => expect(ev(managed("freedom/kira"), kira, "read", "allow").final_host_effect).toBe("UNKNOWN"));
});

describe("strict URL prefix (webfetch.prefixes)", () => {
  const P = ["https://docs.example.com/"];
  const erica = legacyAgents("freedom/erica", P);
  const url = "https://docs.example.com/a";
  it("allows inside the prefix, denies outside, denies ask, needs a verified registry", () => {
    expect(ev(managed("freedom/erica"), erica, "webfetch", "allow", { resources: [url] }).freedom_decision).toBe("allow");
    expect(ev(managed("freedom/erica"), erica, "webfetch", "allow", { resources: ["https://evil.example.com/a"] }).reason).toBe("RESOURCE_NOT_ALLOWED");
    expect(ev(managed("freedom/erica"), erica, "webfetch", "ask", { resources: [url] }).reason).toBe("ASK_NOT_SUPPORTED");
    expect(ev(managed("freedom/erica", false), erica, "webfetch", "allow", { resources: [url] }).reason).toBe("AGENT_UNVERIFIED");
    expect(ev(managed("freedom/erica"), erica, "webfetch", "allow", { resources: ["not a url"] }).freedom_decision).toBe("deny");
    expect(ev(managed("freedom/erica"), erica, "webfetch", "allow", { resources: [] }).freedom_decision).toBe("deny");
    expect(ev(managed("freedom/erica"), erica, "webfetch", "deny", { resources: [url] }).freedom_decision).toBe("deny");
  });
  it("a legacy-style agent (execute prohibited) with a missing source is a normal WebFetch and succeeds (F-002)", () => {
    const d = ev(managed("freedom/erica"), erica, "webfetch", "allow", { resources: [url] });
    expect([d.freedom_decision, d.disposition, d.key_class]).toEqual(["allow", "UNCHANGED", "NATIVE_ASSERTING"]);
  });
  it("redirect hop outside the prefix is denied", () => {
    expect(ev(managed("freedom/erica"), erica, "webfetch", "allow", { resources: ["https://other.example.com/b"], webfetch: { hasMethod: false, sourceId: "x" } }).freedom_decision).toBe("deny");
  });
});

describe("WebFetch paths for an agent that can use Code Mode (F-002)", () => {
  const cm = (codemodeFetch?: "deny" | "rules", extra: Record<string, unknown> = {}) =>
    agentFor({
      version: 3,
      profiles: { c: { extends: ["freedom:v06-base"], rules: [rule("execute", "allow"), rule("webfetch", "allow", "https://*")], ...(codemodeFetch ? { codemode: { fetch: codemodeFetch } } : {}), ...extra } },
      default: "c",
    }, "freedom/kira");
  const S = "ses1", ID = "call1";
  const view = (o: Partial<WebfetchSourceView> = {}): WebfetchSourceView => ({ sourceId: ID, hasMethod: false, sessionID: S, agent: "freedom/kira", ...o });
  const res = { resources: ["https://mock.test/a"] };

  it("execute deny + normal WebFetch is judged normally without any source correlation", () => {
    const a = agentFor({ version: 3, profiles: { c: { extends: ["freedom:v06-base"], rules: [rule("webfetch", "allow", "https://*")] } }, default: "c" }, "freedom/kira");
    const d = ev(managed("freedom/kira"), a, "webfetch", "allow", res);
    expect([d.freedom_decision, d.key_class]).toEqual(["allow", "NATIVE_ASSERTING"]);
  });
  it("source missing and no method => Code Mode fetch (Review Focus 5)", () => {
    const d = ev(managed("freedom/kira"), cm(), "webfetch", "allow", res);
    expect([d.freedom_decision, d.reason, d.key_class]).toEqual(["deny", "CODEMODE_FETCH_DENIED", "CODEMODE_FETCH"]);
  });
  it("direct WebFetch tool: constant decides", () => {
    const l = ledger();
    l.record(S, ID, { agent: "freedom/kira", path: "DIRECT" });
    expect(ev(managed("freedom/kira"), cm(), "webfetch", "allow", { ...res, webfetch: view() }, l).reason).toBe("CODEMODE_FETCH_DENIED");
    g.direct = true;
    expect(ev(managed("freedom/kira"), cm(), "webfetch", "allow", { ...res, webfetch: view() }, l).freedom_decision).toBe("allow");
    // the other path's constant is not borrowed
    const l2 = ledger();
    l2.record(S, ID, { agent: "freedom/kira", path: "CODEMODE_TOOL" });
    expect(ev(managed("freedom/kira"), cm(), "webfetch", "allow", { ...res, webfetch: view() }, l2).reason).toBe("CODEMODE_FETCH_DENIED");
    g.tool = true;
    expect(ev(managed("freedom/kira"), cm(), "webfetch", "allow", { ...res, webfetch: view() }, l2).freedom_decision).toBe("allow");
  });
  it("direct fetch: GET (not in ledger), POST (method), redirect hop => deny by default, rules => unchanged", () => {
    g.direct = true; g.tool = true;
    const l = ledger();
    l.record(S, ID, { agent: "freedom/kira", path: "DIRECT" });
    for (const v of [view({ sourceId: "other" }), view({ hasMethod: true })]) {
      expect(ev(managed("freedom/kira"), cm("deny"), "webfetch", "allow", { ...res, webfetch: v }, l).reason).toBe("CODEMODE_FETCH_DENIED");
      expect(ev(managed("freedom/kira"), cm("rules"), "webfetch", "allow", { ...res, webfetch: v }, l).freedom_decision).toBe("allow");
    }
    // rules + ask stays ask (Native ask not relaxed)
    expect(ev(managed("freedom/kira"), cm("rules"), "webfetch", "ask", { ...res, webfetch: view({ hasMethod: true }) }, l).freedom_decision).toBe("ask");
  });
  it("rules mode keeps the strict prefix check", () => {
    const a = cm("rules", { webfetch: { prefixes: ["https://docs.example.com/"] } });
    expect(ev(managed("freedom/kira"), a, "webfetch", "allow", { resources: ["https://mock.test/a"], webfetch: view({ hasMethod: true }) }).reason).toBe("RESOURCE_NOT_ALLOWED");
  });
  it("ledger anomalies never turn deny into allow", () => {
    g.direct = true;
    const l = ledger();
    l.record(S, ID, { agent: "freedom/kira", path: "DIRECT" });
    expect(ev(managed("freedom/kira"), cm(), "webfetch", "allow", { ...res, webfetch: view({ sessionID: "other" }) }, l).reason).toBe("CODEMODE_FETCH_DENIED");
    expect(ev(managed("freedom/kira"), cm(), "webfetch", "allow", { ...res, webfetch: view({ agent: "freedom/mu" }) }, l).reason).toBe("CODEMODE_FETCH_DENIED");
    for (let i = 0; i < 1024; i++) l.record(S, `n${i}`, { agent: "freedom/kira", path: "DIRECT" }); // 1025th entry evicts the oldest
    expect(l.get(S, ID)).toBeUndefined();
    expect(ev(managed("freedom/kira"), cm(), "webfetch", "allow", { ...res, webfetch: view() }, l).reason).toBe("CODEMODE_FETCH_DENIED");
  });
  it("Native deny is not relaxed on any path", () => {
    g.direct = true;
    const l = ledger();
    l.record(S, ID, { agent: "freedom/kira", path: "DIRECT" });
    expect(ev(managed("freedom/kira"), cm("rules"), "webfetch", "deny", { ...res, webfetch: view() }, l).freedom_decision).toBe("deny");
  });
  it("webfetchViewFrom reads own data only and treats unreadable metadata as a method", () => {
    const v = webfetchViewFrom({ sessionID: S, source: { id: ID }, metadata: { url: "x" } }, "freedom/kira");
    expect(v).toEqual({ sourceId: ID, hasMethod: false, sessionID: S, agent: "freedom/kira" });
    expect(webfetchViewFrom({ sessionID: S, source: { id: ID }, metadata: { method: "POST" } }, "freedom/kira").hasMethod).toBe(true);
    const bad = {};
    Object.defineProperty(bad, "id", { get: () => { throw new Error("x"); } });
    expect(webfetchViewFrom({ sessionID: S, source: bad, metadata: {} }, "freedom/kira").sourceId).toBeUndefined();
  });
});
