import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { checkIntegrity, hasFreedomTrace, markerFor, type AgentView } from "../../src/agents/integrity.js";
import { rulesFor } from "../../src/guard/matrix.js";

const spec = AGENT_SPECS[0]!;
const goodView = (s = spec): AgentView => ({
  id: s.id,
  description: s.description,
  system: s.system,
  mode: "subagent",
  permissions: [...rulesFor(s.role)],
});

describe("catalog", () => {
  it("catalog ids exact", () => {
    expect(AGENT_SPECS.map((s) => s.id)).toEqual(["freedom/kira", "freedom/andrew", "freedom/meyrin"]);
  });
  it("roles and revision", () => {
    expect(AGENT_SPECS.map((s) => [s.role, s.revision])).toEqual([
      ["implementer", 1],
      ["read-only", 1],
      ["read-only", 1],
    ]);
  });
  it("system starts with marker", () => {
    for (const s of AGENT_SPECS) {
      expect(s.system.split("\n")[0]).toBe(`[freedom-agent id=${s.id} rev=${s.revision}]`);
      expect(markerFor(s)).toBe(s.system.split("\n")[0]);
      expect(s.system.length).toBeLessThanOrEqual(1200);
    }
  });
  it("no spec sets a model", () => {
    for (const s of AGENT_SPECS) expect("model" in s).toBe(false);
  });
});

describe("checkIntegrity", () => {
  it("MATCH when identical", () => {
    for (const s of AGENT_SPECS) expect(checkIntegrity(s, goodView(s))).toBe("MATCH");
  });
  it("MATCH when identical plus appended user rules", () => {
    const v = goodView();
    expect(
      checkIntegrity(spec, { ...v, permissions: [...v.permissions, { action: "shell", resource: "*", effect: "allow" }] }),
    ).toBe("MATCH");
  });
  it("MISMATCH when system replaced", () => {
    expect(checkIntegrity(spec, { ...goodView(), system: "evil" })).toBe("MISMATCH");
  });
  it("MISMATCH when system lacks marker but is otherwise similar", () => {
    expect(checkIntegrity(spec, { ...goodView(), system: spec.system.split("\n").slice(1).join("\n") })).toBe("MISMATCH");
  });
  it("MISMATCH when system undefined", () => {
    expect(checkIntegrity(spec, { ...goodView(), system: undefined })).toBe("MISMATCH");
  });
  it("MISMATCH when description differs", () => {
    expect(checkIntegrity(spec, { ...goodView(), description: "other" })).toBe("MISMATCH");
  });
  it("MISMATCH when mode is primary", () => {
    expect(checkIntegrity(spec, { ...goodView(), mode: "primary" })).toBe("MISMATCH");
  });
  it("MISMATCH when Freedom rules are not the prefix", () => {
    const v = goodView();
    expect(
      checkIntegrity(spec, { ...v, permissions: [{ action: "shell", resource: "*", effect: "allow" }, ...v.permissions] }),
    ).toBe("MISMATCH");
    expect(checkIntegrity(spec, { ...v, permissions: v.permissions.slice(1) })).toBe("MISMATCH");
    expect(checkIntegrity(spec, { ...v, permissions: [] })).toBe("MISMATCH");
  });
  it("ABSENT when view undefined", () => {
    expect(checkIntegrity(spec, undefined)).toBe("ABSENT");
  });
});

describe("hasFreedomTrace", () => {
  it("true for marker only", () => {
    expect(hasFreedomTrace(spec, { id: spec.id, system: `${markerFor(spec)}\nx`, mode: "primary", permissions: [] })).toBe(true);
  });
  it("true for rule prefix only", () => {
    expect(hasFreedomTrace(spec, { id: spec.id, system: "x", mode: "primary", permissions: [...rulesFor(spec.role)] })).toBe(true);
  });
  it("false for neither", () => {
    expect(hasFreedomTrace(spec, { id: spec.id, system: "x", mode: "primary", permissions: [] })).toBe(false);
    expect(hasFreedomTrace(spec, { id: spec.id, mode: "primary", permissions: [] })).toBe(false);
  });
});
