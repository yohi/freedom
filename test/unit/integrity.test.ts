import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { checkIntegrity, hasFreedomTrace, markerFor, type AgentView } from "../../src/agents/integrity.js";
import { rulesFor } from "../../src/guard/matrix.js";

const spec = AGENT_SPECS[0]!;
const goodView = (s = spec): AgentView => ({
  id: s.id,
  description: s.description,
  system: s.system,
  mode: s.mode,
  permissions: [...rulesFor(s.role)],
});

describe("catalog", () => {
  it("catalog ids exact", () => {
    expect(AGENT_SPECS.map((s) => s.id)).toEqual([
      "freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun",
    ]);
    expect(new Set(AGENT_SPECS.map((s) => s.id)).size).toBe(6);
  });
  it("roles and revision", () => {
    expect(AGENT_SPECS.map((s) => [s.id, s.role, s.mode, s.revision])).toEqual([
      ["freedom/kira", "implementer", "all", 4],
      ["freedom/andrew", "read-only", "all", 2],
      ["freedom/meyrin", "read-only", "all", 2],
      ["freedom/lacus", "read-only", "all", 1],
      ["freedom/cagalli", "read-only", "all", 1],
      ["freedom/athrun", "read-only", "all", 1],
    ]);
  });
  it("system starts with marker", () => {
    for (const s of AGENT_SPECS) {
      expect(s.system.split("\n")[0]).toBe(`[freedom-agent id=${s.id} rev=${s.revision}]`);
      expect(markerFor(s)).toBe(s.system.split("\n")[0]);
      expect(s.system.length).toBeLessThanOrEqual(1200);
    }
  });
  it("new specialist definitions are distinct, bounded, and have no fixed model or steps", () => {
    const specialists = [
      ["freedom/lacus", "Strategic advisor"],
      ["freedom/cagalli", "Requirements analyst"],
      ["freedom/athrun", "Architect"],
    ] as const;
    expect(new Set(AGENT_SPECS.map((s) => s.description)).size).toBe(6);
    for (const [id, description] of specialists) {
      const s = AGENT_SPECS.find((item) => item.id === id)!;
      expect(s).toBeDefined();
      expect(s.description).toContain(description);
      expect(s.system).toContain("use the network, delegate tasks");
      expect(s.system).toContain("Human Owner");
      expect(s.system).not.toMatch(/\b(?:primary|subagent)\b/i);
      expect("steps" in s).toBe(false);
      const v = goodView(s);
      expect(checkIntegrity(s, { ...v, mode: "primary" })).toBe("MISMATCH");
      expect(checkIntegrity(s, { ...v, description: "other" })).toBe("MISMATCH");
      expect(checkIntegrity(s, { ...v, system: "other" })).toBe("MISMATCH");
      expect(checkIntegrity(s, { ...v, permissions: [...v.permissions, { action: "edit", resource: "*", effect: "allow" }] })).toBe("MATCH");
    }
  });
  it("no spec sets a model", () => {
    for (const s of AGENT_SPECS) expect("model" in s).toBe(false);
  });
  it("role prompts are mode-neutral and keep each role's limits explicit", () => {
    for (const s of AGENT_SPECS) expect(s.system.toLowerCase()).not.toContain("subagent");

    expect(AGENT_SPECS[0]!.system).toContain("Work only inside the session working directory.");
    const kiraPrompt = AGENT_SPECS[0]!.system;
    expect(kiraPrompt).toContain("Every shell command needs the user's approval");
    expect(kiraPrompt).toContain("must not delegate tasks to other agents");
    expect(kiraPrompt).toContain("use the network");
    expect(kiraPrompt).toContain("host-level execute tools");
    expect(kiraPrompt).not.toMatch(/\b(?:primary|subagent)\b/i);
    for (const s of AGENT_SPECS.slice(1)) {
      expect(s.system).toContain("never modify files, run shell commands");
    }
  });
});

describe("checkIntegrity", () => {
  it("MATCH when identical", () => {
    for (const s of AGENT_SPECS) expect(checkIntegrity(s, goodView(s))).toBe("MATCH");
  });
  it("MATCH when the expected mode is all", () => {
    expect(checkIntegrity(spec, { ...goodView(), mode: "all" })).toBe("MATCH");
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
  it("MISMATCH when mode differs from the expected mode", () => {
    expect(checkIntegrity(spec, { ...goodView(), mode: "subagent" })).toBe("MISMATCH");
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
