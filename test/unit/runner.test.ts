import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const runner = path.resolve("test/integration/harness/runner.sh");

const waitForFile = async (file: string, timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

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

  it("does not add a second leading slash when TMPDIR is the filesystem root", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-runner-root-test-"));
    const bin = path.join(base, "bin");
    const patternFile = path.join(base, "mktemp-pattern");
    fs.mkdirSync(bin);
    const realMktemp = execFileSync("/bin/sh", ["-c", "command -v mktemp"], { encoding: "utf8" }).trim();
    const shim = path.join(bin, "mktemp");
    fs.writeFileSync(
      shim,
      `#!/bin/sh
printf '%s\\n' "$2" > "$FREEDOM_TEST_PATTERN_FILE"
exec "$FREEDOM_REAL_MKTEMP" -d "$FREEDOM_TEST_ROOT/freedom-run.XXXXXX"
`,
      { mode: 0o700 },
    );
    try {
      const root = execFileSync("/bin/sh", [runner, "init"], {
        encoding: "utf8",
        env: {
          ...process.env,
          TMPDIR: "/",
          PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          FREEDOM_REAL_MKTEMP: realMktemp,
          FREEDOM_TEST_PATTERN_FILE: patternFile,
          FREEDOM_TEST_ROOT: base,
        },
      }).trim();
      expect(fs.readFileSync(patternFile, "utf8").trim()).toBe("/freedom-run.XXXXXX");
      expect(root.startsWith(`${base}${path.sep}`)).toBe(true);
      expect(fs.existsSync(path.join(root, ".freedom-run"))).toBe(true);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("passes only the run-root acceptance trace path to the isolated server", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-runner-trace-test-"));
    let root = "";
    try {
      root = execFileSync("/bin/sh", [runner, "init"], {
        encoding: "utf8",
        env: { ...process.env, TMPDIR: base },
      }).trim();
      fs.mkdirSync(path.join(root, "certs"));
      fs.writeFileSync(path.join(root, "certs/ca.crt"), "test-ca");
      fs.writeFileSync(path.join(root, "server.password"), "test-password", { mode: 0o600 });
      const traceFile = path.join(root, "rf-observations.jsonl");
      fs.writeFileSync(
        path.join(root, "server.env"),
        `HTTPS_PROXY=http://127.0.0.1:43123\nNO_PROXY=127.0.0.1,localhost\nNODE_EXTRA_CA_CERTS=${path.join(root, "certs/ca.crt")}\nFREEDOM_ACCEPTANCE_TRACE=${traceFile}\n`,
        { mode: 0o600 },
      );
      const fakeHost = path.join(base, "fake-host");
      fs.writeFileSync(
        fakeHost,
        '#!/bin/sh\nsleep 1\nprintf "%s\\n" "$FREEDOM_ACCEPTANCE_TRACE" > "$HOME/trace-env"\nexec /bin/sleep 30\n',
        { mode: 0o700 },
      );
      execFileSync("/bin/sh", [runner, "start-server", root, fakeHost, "43124"], {
        env: process.env,
        stdio: "pipe",
      });
      const traceEnvFile = path.join(root, "home/trace-env");
      await waitForFile(traceEnvFile, 5_000);
      expect(fs.readFileSync(traceEnvFile, "utf8").trim()).toBe(traceFile);
    } finally {
      if (root !== "" && fs.existsSync(path.join(root, ".freedom-run"))) {
        execFileSync("/bin/sh", [runner, "stop", root], { stdio: "pipe" });
      }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
