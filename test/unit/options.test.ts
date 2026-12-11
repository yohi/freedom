import { describe, expect, it } from "vitest";
import { FREEDOM_CODES, FreedomError } from "../../src/errors.js";
import { parseOptions, type FsPort } from "../../src/options.js";

const identityFs: FsPort = { realpath: (p) => p, isDirectory: () => true };

describe("parseOptions", () => {
  it("accepts empty object", () => {
    expect(parseOptions({}, identityFs)).toEqual({
      ok: true,
      options: { allowedDirectories: [] },
      warnings: [],
    });
  });
  it("accepts undefined", () => {
    expect(parseOptions(undefined, identityFs)).toEqual({
      ok: true,
      options: { allowedDirectories: [] },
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
    expect(r).toEqual({ ok: true, options: { allowedDirectories: ["/a/target"] }, warnings: [] });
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
