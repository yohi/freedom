import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { initializeV3Suite } from "../integration/v3-test-setup.js";

describe("initializeV3Suite", () => {
  it("uses the shared evidence directory and packs once after preflight", () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-v3-setup-"));
    const evidence = path.join(tmpBase, "shared-evidence");
    const calls: string[] = [];
    try {
      const result = initializeV3Suite("acceptance", {
        env: { FREEDOM_ACCEPTANCE_EVIDENCE: evidence },
        tmpBase,
        requireRuntime: () => calls.push("preflight"),
        packFreedom: (dir) => {
          calls.push(`pack:${dir}`);
          return path.join(dir, "freedom.tgz");
        },
      });

      expect(result).toEqual({ evidence, tarball: path.join(tmpBase, "freedom.tgz") });
      expect(fs.existsSync(evidence)).toBe(true);
      expect(calls).toEqual(["preflight", `pack:${tmpBase}`]);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("creates a suite-specific temporary evidence directory when none is configured", () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-v3-setup-"));
    try {
      const result = initializeV3Suite("targeted", {
        env: {},
        tmpBase,
        requireRuntime: () => {},
        packFreedom: () => "packed.tgz",
      });

      expect(path.basename(result.evidence)).toMatch(/^freedom-v3-targeted-/);
      expect(fs.existsSync(result.evidence)).toBe(true);
      expect(result.tarball).toBe("packed.tgz");
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("uses a private suite directory for evidence and packaged artifacts", () => {
    let packedFrom = "";
    const result = initializeV3Suite("safe", {
      env: {},
      requireRuntime: () => {},
      packFreedom: (dir) => {
        packedFrom = dir;
        return "packed.tgz";
      },
    });

    expect(path.dirname(result.evidence)).toBe(packedFrom);
    expect(packedFrom.startsWith(path.join(os.tmpdir(), "freedom-v3-safe-"))).toBe(true);
    expect(fs.statSync(packedFrom).mode & 0o777).toBe(0o700);
    expect(fs.statSync(result.evidence).mode & 0o777).toBe(0o700);
    fs.rmSync(packedFrom, { recursive: true, force: true });
  });

  it("runs preflight before creating evidence or packing", () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-v3-setup-"));
    const evidence = path.join(tmpBase, "must-not-exist");
    let packed = false;
    try {
      expect(() =>
        initializeV3Suite("acceptance", {
          env: { FREEDOM_ACCEPTANCE_EVIDENCE: evidence },
          tmpBase,
          requireRuntime: () => {
            throw new Error("runtime blocked");
          },
          packFreedom: () => {
            packed = true;
            return "packed.tgz";
          },
        }),
      ).toThrow("runtime blocked");

      expect(fs.existsSync(evidence)).toBe(false);
      expect(packed).toBe(false);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
