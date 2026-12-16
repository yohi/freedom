import { describe, expect, it } from "vitest";
import { FREEDOM_CODES, FreedomError } from "../../src/errors.js";
import { DEFAULT_RESOLVED_POLICY as DEFAULT_PERMISSION_POLICY } from "../../src/policy/legacy.js";
import { parseOptions, type FsPort } from "../../src/options.js";

const identityFs: FsPort = { realpath: (p) => p, isDirectory: () => true };

describe("parseOptions", () => {
  it("accepts empty object", () => {
    expect(parseOptions({}, identityFs)).toEqual({
      ok: true,
      options: { allowedDirectories: [], policy: DEFAULT_PERMISSION_POLICY },
      warnings: [],
    });
  });
  it("accepts undefined", () => {
    expect(parseOptions(undefined, identityFs)).toEqual({
      ok: true,
      options: { allowedDirectories: [], policy: DEFAULT_PERMISSION_POLICY },
      warnings: [],
    });
  });
  it("rejects unknown key", () => {
    expect(parseOptions({ allowParent: true }, identityFs).ok).toBe(false);
  });
  it("rejects relative allowlist entry", () => {
    expect(parseOptions({ allowedDirectories: ["rel/x"] }, identityFs).ok).toBe(false);
  });
  it("rejects non-array / non-string allowlist", () => {
    expect(parseOptions({ allowedDirectories: "/a" }, identityFs).ok).toBe(false);
    expect(parseOptions({ allowedDirectories: [1] }, identityFs).ok).toBe(false);
  });
  it("drops missing allowlist entries", () => {
    const fs: FsPort = { realpath: () => undefined, isDirectory: () => false };
    const r = parseOptions({ allowedDirectories: ["/missing"] }, fs);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.options.allowedDirectories).toEqual([]);
      expect(r.warnings).toHaveLength(1);
    }
  });
  it("allowlist resolved via realpath", () => {
    const fs: FsPort = {
      realpath: (p) => (p === "/a/link" ? "/a/target" : undefined),
      isDirectory: () => true,
    };
    const r = parseOptions({ allowedDirectories: ["/a/link"] }, fs);
    expect(r).toEqual({ ok: true, options: { allowedDirectories: ["/a/target"], policy: DEFAULT_PERMISSION_POLICY }, warnings: [] });
  });
});

describe("FreedomError", () => {
  it("formats message", () => {
    const e = new FreedomError("DIR_NOT_FOUND", "x");
    expect(e.message).toBe("FREEDOM_DIR_NOT_FOUND: x");
    expect(e.code).toBe("DIR_NOT_FOUND");
    expect(e.details).toEqual({});
  });
  it("code list matches spec", () => {
    expect([...FREEDOM_CODES].sort()).toEqual(
      [
        "INVALID_INPUT", "DIR_NOT_FOUND", "NOT_A_DIRECTORY", "DIR_PARENT_CHECKOUT",
        "DIR_NOT_ALLOWED", "AGENT_UNKNOWN", "AGENT_NOT_SUBAGENT", "AGENT_UNAVAILABLE",
        "CALLER_FORBIDDEN", "CREATE_FAILED", "MOVE_FAILED", "VERIFY_FAILED",
        "REGISTRY_FAILED", "REGISTRY_UNAVAILABLE", "HANDOFF_MISMATCH", "GUARD_BLOCKED",
      ].sort(),
    );
    expect(FREEDOM_CODES).toHaveLength(16);
  });
});

describe("parseOptions permissions", () => {
  it("defaults permissions", () => {
    const r = parseOptions({}, identityFs);
    expect(r.ok && r.options.policy).toBe(DEFAULT_PERMISSION_POLICY);
  });
  it("parses permissions alongside allowedDirectories", () => {
    const r = parseOptions(
      { allowedDirectories: ["/a"], permissions: { agents: { "freedom/kira": { capabilities: { "filesystem.edit": "ask" } } }, observe: true } },
      identityFs,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.options.allowedDirectories).toEqual(["/a"]);
      expect(r.options.policy.observe).toBe(true);
      expect(r.options.policy.agents["freedom/kira"]!.rules.at(-1)).toEqual({ action: "edit", resource: "*", effect: "ask" });
    }
  });
  it("permissions without allowedDirectories is kept", () => {
    const r = parseOptions({ permissions: { observe: true } }, identityFs);
    expect(r.ok && r.options.policy.observe).toBe(true);
  });
  it("invalid permissions fail even with valid allowedDirectories", () => {
    const r = parseOptions(
      { allowedDirectories: ["/a"], permissions: { agents: { "freedom/kira": { capabilities: { "shell.execute": "allow" } } } } },
      identityFs,
    );
    expect(r.ok).toBe(false);
  });
  it("invalid allowedDirectories still fail with valid permissions", () => {
    expect(parseOptions({ allowedDirectories: [1], permissions: {} }, identityFs).ok).toBe(false);
  });
  it("does not evaluate an accessor permissions property", () => {
    let hit = false;
    const raw = Object.defineProperty({}, "permissions", { enumerable: true, get: () => ((hit = true), {}) });
    expect(parseOptions(raw, identityFs).ok).toBe(false);
    expect(hit).toBe(false);
  });
});

describe("parseOptions research.fetch enable", () => {
  const enable = { "freedom/erica": { "research.fetch": { allow: ["https://docs.freedom.test/"] } } };
  it("keeps a valid enable alongside allowedDirectories", () => {
    const r = parseOptions({ allowedDirectories: ["/a"], permissions: { enable } }, identityFs);
    expect(r.ok && r.options.policy.agents["freedom/erica"]!.fetchPrefixes).toEqual(["https://docs.freedom.test/"]);
  });
  it("rejects the whole options object for an invalid enable", () => {
    const bad = { "freedom/erica": { "research.fetch": { allow: ["http://docs.freedom.test/"] } } };
    expect(parseOptions({ allowedDirectories: ["/a"], permissions: { enable: bad } }, identityFs).ok).toBe(false);
  });
});

import { parsePolicyOptions } from "../../src/options.js";

describe("parsePolicyOptions (v3 selection)", () => {
  it("rejects policy together with permissions, with a fixed message", () => {
    const r = parsePolicyOptions({ policy: { version: 3 }, permissions: {} });
    expect(r).toEqual({ ok: false, error: "invalid options: permissions and policy cannot be combined" });
  });
  it("rejects an accessor policy without evaluating it", () => {
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, "policy", { enumerable: true, get: () => { throw new Error("evaluated"); } });
    expect(parsePolicyOptions(o).ok).toBe(false);
  });
  it("keeps warnings of a valid policy", () => {
    const r = parsePolicyOptions({ policy: { version: 3, profiles: { x: { extends: ["freedom:v06-implementer", "freedom:none"] } }, default: "x" } });
    expect(r.ok && r.policy.warnings.length).toBe(1);
    expect(r.ok && r.policy.source).toBe("v3");
  });
  it("neither option means the v0.6.0 default; permissions means legacy", () => {
    const d = parsePolicyOptions({});
    expect(d.ok && d.policy.source).toBe("default");
    const l = parsePolicyOptions({ permissions: { observe: true } });
    expect(l.ok && l.policy.source).toBe("legacy");
  });
  it("an invalid policy is not an invalid-looking default", () => expect(parsePolicyOptions({ policy: {} }).ok).toBe(false));
});
