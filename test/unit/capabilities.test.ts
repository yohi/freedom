import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  capabilityForAction,
  capabilityForTool,
  ceilingActions,
  invariantFor,
  isRestrictableCapabilityID,
  type CapabilityID,
} from "../support/v06-oracle/capabilities.js";
import { rulesFor, type Role } from "../../src/guard/matrix.js";

const IDS: CapabilityID[] = [
  "filesystem.read",
  "filesystem.search",
  "filesystem.edit",
  "shell.execute",
  "interaction.question",
  "skill.load",
];

describe("capabilities", () => {
  it("fixed capability registry and exact reverse lookup", () => {
    expect(CAPABILITIES.map((x) => x.id)).toEqual([...IDS, "research.fetch"]);
    expect(capabilityForTool("write")).toBe("filesystem.edit");
    expect(capabilityForTool("patch")).toBe("filesystem.edit");
    expect(capabilityForTool("edit")).toBe("filesystem.edit");
    expect(capabilityForAction("grep")).toBe("filesystem.search");
    expect(capabilityForAction("glob")).toBe("filesystem.search");
    expect(capabilityForTool("execute")).toBeUndefined();
    expect(capabilityForTool("bash")).toBeUndefined();
    expect(invariantFor("implementer", "shell.execute")).toBe("ask");
    expect(invariantFor("read-only", "filesystem.edit")).toBe("deny");
  });

  it("fixed table", () => {
    expect(CAPABILITIES.map((c) => [c.id, c.actions, c.tools])).toEqual([
      ["filesystem.read", ["read"], ["read"]],
      ["filesystem.search", ["glob", "grep"], ["glob", "grep"]],
      ["filesystem.edit", ["edit"], ["edit", "write", "patch"]],
      ["shell.execute", ["shell"], ["shell"]],
      ["interaction.question", ["question"], ["question"]],
      ["skill.load", ["skill"], ["skill"]],
      ["research.fetch", ["webfetch"], ["webfetch"]],
    ]);
    const table: Record<CapabilityID, [string, string]> = {
      "filesystem.read": ["allow", "allow"],
      "filesystem.search": ["allow", "allow"],
      "filesystem.edit": ["allow", "deny"],
      "shell.execute": ["ask", "deny"],
      "interaction.question": ["allow", "allow"],
      "skill.load": ["allow", "allow"],
      "research.fetch": ["deny", "deny"],
    };
    for (const id of [...IDS, "research.fetch" as CapabilityID]) {
      expect(invariantFor("implementer", id)).toBe(table[id][0]);
      expect(invariantFor("read-only", id)).toBe(table[id][1]);
    }
  });

  it("research.fetch maps webfetch, is deny for every role, and is not restrictable", () => {
    expect(capabilityForAction("webfetch")).toBe("research.fetch");
    expect(capabilityForTool("webfetch")).toBe("research.fetch");
    expect(invariantFor("implementer", "research.fetch")).toBe("deny");
    expect(invariantFor("read-only", "research.fetch")).toBe("deny");
    expect(isRestrictableCapabilityID("research.fetch")).toBe(false);
    for (const id of IDS) expect(isRestrictableCapabilityID(id)).toBe(true);
    expect(isRestrictableCapabilityID("constructor")).toBe(false);
  });

  it("no duplicate action or tool", () => {
    const actions = CAPABILITIES.flatMap((c) => c.actions);
    const tools = CAPABILITIES.flatMap((c) => c.tools);
    expect(new Set(actions).size).toBe(actions.length);
    expect(new Set(tools).size).toBe(tools.length);
  });

  it("unknown or inherited keys map to nothing", () => {
    for (const v of ["constructor", "__proto__", "toString", "", undefined, null, 1, {}, ["read"]]) {
      expect(capabilityForAction(v)).toBeUndefined();
      expect(capabilityForTool(v)).toBeUndefined();
    }
  });

  it("is deeply frozen", () => {
    expect(Object.isFrozen(CAPABILITIES)).toBe(true);
    for (const c of CAPABILITIES) {
      expect(Object.isFrozen(c)).toBe(true);
      expect(Object.isFrozen(c.actions)).toBe(true);
      expect(Object.isFrozen(c.tools)).toBe(true);
      expect(Object.isFrozen(c.ceilings)).toBe(true);
    }
  });

  it("ceilingActions equals non-deny actions per role", () => {
    expect([...ceilingActions("implementer")].sort()).toEqual(["edit", "glob", "grep", "question", "read", "shell", "skill"]);
    expect([...ceilingActions("read-only")].sort()).toEqual(["glob", "grep", "question", "read", "skill"]);
  });

  it("defaults are compatible with the baseline native rules", () => {
    for (const role of ["implementer", "read-only"] as Role[]) {
      const rules = rulesFor(role);
      for (const c of CAPABILITIES) {
        for (const action of c.actions) {
          const general = rules.filter((r) => r.action === action && r.resource === "*");
          expect(general.at(-1)?.effect).toBe(c.ceilings[role]);
        }
      }
    }
  });
});
