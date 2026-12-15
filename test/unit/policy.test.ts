import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { rulesFor } from "../../src/guard/matrix.js";
import { DEFAULT_PERMISSION_POLICY, ownerEffect, parsePermissionPolicy, rulesForAgent } from "../../src/guard/policy.js";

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
