import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const runner = path.resolve("test/integration/harness/runner.sh");

describe("acceptance runner init", () => {
  it("returns the same normalized root path when TMPDIR ends in a slash", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-runner-test-"));
    try {
      const root = execFileSync("/bin/sh", [runner, "init"], {
        encoding: "utf8",
        env: { ...process.env, TMPDIR: `${base}/` },
      }).trim();
      expect(root).toBe(path.join(base, path.basename(root)));
      expect(fs.existsSync(path.join(root, ".freedom-run"))).toBe(true);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
