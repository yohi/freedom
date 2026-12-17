import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { rulesFor } from "../../src/guard/matrix.js";
import { nativeFetchRules } from "../../src/guard/fetch-url.js";
import { DEFAULT_PERMISSION_POLICY, fetchAllowFor, ownerEffect, parsePermissionPolicy, rulesForAgent } from "../support/v06-oracle/policy.js";

const spec = (id: string) => {
  const s = AGENT_SPECS.find((x) => x.id === id);
  if (s === undefined) throw new Error(id);
  return s;
};
const ok = (raw: unknown) => {
  const r = parsePermissionPolicy(raw);
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const caps = (id: string, c: Record<string, unknown>) => ({ agents: { [id]: { capabilities: c } } });

describe("parsePermissionPolicy / rulesForAgent", () => {
  it("empty policy retains baseline rules", () => {
    for (const s of AGENT_SPECS) {
      expect(rulesForAgent(s, DEFAULT_PERMISSION_POLICY)).toEqual(rulesFor(s.role));
    }
    for (const raw of [undefined, {}, { agents: {} }, { agents: { "freedom/kira": { capabilities: {} } } }, { observe: false }]) {
      const p = ok(raw);
      expect(p.observe).toBe(false);
      for (const s of AGENT_SPECS) expect(rulesForAgent(s, p)).toEqual(rulesFor(s.role));
    }
  });

  it("owner restrictions append without altering prefix", () => {
    const p = ok({
      agents: {
        "freedom/kira": { capabilities: { "filesystem.edit": "ask" } },
        "freedom/andrew": { capabilities: { "skill.load": "deny" } },
        "freedom/meyrin": { capabilities: { "filesystem.search": "deny" } },
      },
      observe: true,
    });
    expect(p.observe).toBe(true);
    const kira = rulesForAgent(spec("freedom/kira"), p);
    expect(kira.slice(0, -1)).toEqual(rulesFor("implementer"));
    expect(kira.at(-1)).toEqual({ action: "edit", resource: "*", effect: "ask" });
    expect(rulesForAgent(spec("freedom/andrew"), p).slice(rulesFor("read-only").length)).toEqual([
      { action: "skill", resource: "*", effect: "deny" },
    ]);
    expect(rulesForAgent(spec("freedom/meyrin"), p).slice(rulesFor("read-only").length)).toEqual([
      { action: "glob", resource: "*", effect: "deny" },
      { action: "grep", resource: "*", effect: "deny" },
    ]);
    const same = ok({
      agents: {
        "freedom/kira": { capabilities: { "filesystem.edit": "allow", "shell.execute": "ask" } },
        "freedom/erica": { capabilities: { "filesystem.edit": "deny" } },
      },
    });
    expect(rulesForAgent(spec("freedom/kira"), same)).toEqual(rulesFor("implementer"));
    expect(rulesForAgent(spec("freedom/erica"), same)).toEqual(rulesFor("read-only"));
  });

  it("ownerEffect defaults to the invariant", () => {
    const p = ok(caps("freedom/kira", { "filesystem.edit": "ask" }));
    expect(ownerEffect(p, spec("freedom/kira"), "filesystem.edit")).toBe("ask");
    expect(ownerEffect(p, spec("freedom/kira"), "shell.execute")).toBe("ask");
    expect(ownerEffect(p, spec("freedom/andrew"), "filesystem.edit")).toBe("deny");
    expect(ownerEffect(p, spec("freedom/andrew"), "filesystem.read")).toBe("allow");
  });

  const bad: [string, unknown][] = [
    ["kira shell allow", caps("freedom/kira", { "shell.execute": "allow" })],
    ["andrew edit ask", caps("freedom/andrew", { "filesystem.edit": "ask" })],
    ["erica research.web", caps("freedom/erica", { "research.web": "allow" })],
    ["mcp name", caps("freedom/kira", { "mcp.read": "deny" })],
    ["wildcard capability", caps("freedom/kira", { "*": "deny" })],
    ["wildcard agent", caps("*", { "filesystem.edit": "deny" })],
    ["unknown agent", caps("freedom/nobody", { "filesystem.edit": "deny" })],
    ["unknown effect", caps("freedom/kira", { "filesystem.edit": "maybe" })],
    ["non-string effect", caps("freedom/kira", { "filesystem.edit": true })],
    ["null", null],
    ["array", []],
    ["string", "x"],
    ["agents array", { agents: [] }],
    ["agents null", { agents: null }],
    ["agent null", { agents: { "freedom/kira": null } }],
    ["capabilities missing", { agents: { "freedom/kira": {} } }],
    ["capabilities array", { agents: { "freedom/kira": { capabilities: [] } } }],
    ["unknown key", { agents: {}, extra: 1 }],
    ["unknown agent key", { agents: { "freedom/kira": { capabilities: {}, role: "x" } } }],
    ["observe non-boolean", { observe: "yes" }],
    ["observe number", { observe: 1 }],
    ["constructor key", JSON.parse('{"constructor":{}}')],
    ["__proto__ key", JSON.parse('{"__proto__":{"agents":{}}}')],
    ["prototype key", { prototype: {} }],
    ["nested __proto__", { agents: JSON.parse('{"__proto__":{}}') }],
    ["accessor", Object.defineProperty({}, "agents", { enumerable: true, get: () => ({}) })],
    ["accessor observe", Object.defineProperty({}, "observe", { enumerable: true, get: () => false })],
    ["inherited key", Object.create({ observe: true })],
    ["non-plain", new Map()],
    ["class instance", new (class X {})()],
    ["symbol key", { [Symbol("s")]: 1 }],
    ["non-enumerable", Object.defineProperty({}, "observe", { enumerable: false, value: false })],
  ];
  it.each(bad)("rejects escalation and unsupported capabilities: %s", (_n, raw) => {
    const r = parsePermissionPolicy(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toMatch(/nobody|research|maybe|extra|mcp/);
  });

  it("accepts null-prototype objects", () => {
    const raw = Object.assign(Object.create(null) as object, { observe: true });
    expect(ok(raw).observe).toBe(true);
  });

  it("snapshot cannot be changed by caller", () => {
    const raw = caps("freedom/kira", { "filesystem.edit": "ask" }) as {
      agents: { "freedom/kira": { capabilities: Record<string, string> } };
    };
    const p = ok(raw);
    raw.agents["freedom/kira"].capabilities["filesystem.edit"] = "deny";
    raw.agents["freedom/kira"].capabilities["filesystem.read"] = "deny";
    expect(ownerEffect(p, spec("freedom/kira"), "filesystem.edit")).toBe("ask");
    expect(ownerEffect(p, spec("freedom/kira"), "filesystem.read")).toBe("allow");
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.agents)).toBe(true);
    expect(Object.isFrozen(p.agents["freedom/kira"])).toBe(true);
    expect(Object.isFrozen(DEFAULT_PERMISSION_POLICY)).toBe(true);
    expect(Object.isFrozen(DEFAULT_PERMISSION_POLICY.agents)).toBe(true);
  });
});

describe("research.fetch enable contract", () => {
  const A = "https://docs.freedom.test/";
  const B = "https://repo.freedom.test/org/repo/";
  const en = (allow: unknown, extra: Record<string, unknown> = {}) => ({ enable: { "freedom/erica": { "research.fetch": { allow, ...extra } } } });

  it("enable absent or empty is the v0.5.0 policy", () => {
    for (const raw of [undefined, {}, { enable: {} }]) {
      const p = ok(raw);
      expect(p.ericaFetch).toEqual([]);
      for (const s of AGENT_SPECS) expect(rulesForAgent(s, p)).toEqual(rulesFor(s.role));
    }
    expect(DEFAULT_PERMISSION_POLICY.ericaFetch).toEqual([]);
  });

  it("accepts nested prefixes and projects only for Erica, after the baseline and owner restrictions", () => {
    const p = ok({ ...en([A, B, "https://repo.freedom.test/org/"]), agents: { "freedom/erica": { capabilities: { "skill.load": "deny" } } } });
    expect(fetchAllowFor(p, spec("freedom/erica"))).toEqual([A, B, "https://repo.freedom.test/org/"]);
    expect(rulesForAgent(spec("freedom/erica"), p)).toEqual([
      ...rulesFor("read-only"),
      { action: "skill", resource: "*", effect: "deny" },
      ...nativeFetchRules([A, B, "https://repo.freedom.test/org/"]),
    ]);
    for (const s of AGENT_SPECS.filter((x) => x.id !== "freedom/erica")) {
      expect(fetchAllowFor(p, s)).toEqual([]);
      expect(rulesForAgent(s, p)).toEqual(rulesFor(s.role));
    }
  });

  const sparse: string[] = [];
  sparse[1] = A;
  const withExtra = Object.assign([A], { extra: 1 });
  const withSymbol = Object.assign([A], { [Symbol("s")]: 1 });
  let getterCalls = 0;
  const withGetter: string[] = [A];
  Object.defineProperty(withGetter, "0", { enumerable: true, get: () => (getterCalls++, A) });
  const bad: [string, unknown][] = [
    ["restrict-only research.fetch", caps("freedom/erica", { "research.fetch": "deny" })],
    ["other agent", { enable: { "freedom/kira": { "research.fetch": { allow: [A] } } } }],
    ["other capability", { enable: { "freedom/erica": { "research.search": { allow: [A] } } } }],
    ["erica without capability", { enable: { "freedom/erica": {} } }],
    ["extra key under research.fetch", en([A], { effect: "ask" })],
    ["extra key under erica", { enable: { "freedom/erica": { "research.fetch": { allow: [A] }, other: 1 } } }],
    ["allow missing", { enable: { "freedom/erica": { "research.fetch": {} } } }],
    ["empty allow", en([])],
    ["33 entries", en(Array.from({ length: 33 }, (_, i) => `https://h${i}.freedom.test/`))],
    ["duplicate", en([A, A])],
    ["invalid entry", en(["http://docs.freedom.test/"])],
    ["non-string element", en([A, 1])],
    ["non-array object", en({ 0: A, length: 1 })],
    ["string", en(A)],
    ["sparse array", en(sparse)],
    ["array with own property", en(withExtra)],
    ["array with symbol key", en(withSymbol)],
    ["accessor element", en(withGetter)],
    ["enable array", { enable: [] }],
    ["enable null", { enable: null }],
    ["__proto__ under enable", { enable: JSON.parse('{"__proto__":{}}') }],
    ["accessor enable", Object.defineProperty({}, "enable", { enumerable: true, get: () => ({}) })],
  ];
  it.each(bad)("rejects %s without echoing input", (_n, raw) => {
    const r = parsePermissionPolicy(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toMatch(/freedom\.test|https?:|extra|kira/);
  });

  it("never runs an accessor element", () => {
    getterCalls = 0;
    expect(parsePermissionPolicy(en(withGetter)).ok).toBe(false);
    expect(getterCalls).toBe(0);
  });

  it("snapshot is a frozen copy independent of the raw array", () => {
    const raw = [A, B];
    const p = ok(en(raw));
    raw.push("https://evil.test/");
    raw[0] = "https://evil.test/";
    expect(p.ericaFetch).toEqual([A, B]);
    expect(Object.isFrozen(p.ericaFetch)).toBe(true);
    expect(p.ericaFetch).not.toBe(raw);
  });
});
