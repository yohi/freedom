/**
 * Host artifact trust boundary (fetch-host.sh). Opt-in: skipped unless FREEDOM_INTEGRATION=1, because it needs the
 * pinned v2.5.1 tarball (downloaded once into the default cache, then reused) and extracts the 274 MB binary several
 * times. Every other fetch in this file runs against a scratch cache with a stub `curl` on PATH, so no network is used
 * after the first fetch. The stub either fails, serves the real pinned tarball from disk, or serves a harmless fake
 * tarball whose `opencode` only touches a marker file.
 *
 * Out of scope (as in the script): a malicious process running as the same OS user.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const harness = path.join(here, "harness");
const script = path.join(harness, "fetch-host.sh");
const tmpBase = process.env.TMPDIR || "/tmp";

const VERSION = "v2.5.1";
const ASSET = "opencode-linux-x64.tar.gz";
const PINNED = "44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def";

type Mode = "fail" | "real" | "fake";
type Result = { status: number | null; stdout: string; stderr: string };

/** Hashes the file through stdin, so the result never depends on how `sha256sum` prints the file name. */
const sha256 = (file: string): string => {
  const fd = fs.openSync(file, "r");
  try {
    return execFileSync("sha256sum", [], { encoding: "utf8", stdio: [fd, "pipe", "pipe"] }).split(" ")[0]!;
  } finally {
    fs.closeSync(fd);
  }
};
const runner = (...args: string[]): string =>
  execFileSync("/bin/sh", [path.join(harness, "runner.sh"), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

describe.skipIf(!ENABLED)("fetch-host trust boundary (FREEDOM_INTEGRATION=1)", { timeout: 60_000 }, () => {
  let scratch = "";
  let stubDir = "";
  let realTarball = "";
  let fakeTarball = "";
  let marker = "";
  let expectedBinary = "";
  let n = 0;

  const env = (cache: string, mode: Mode, home?: string): NodeJS.ProcessEnv => ({
    PATH: `${stubDir}:/usr/bin:/bin`,
    HOME: home ?? process.env.HOME ?? "",
    FREEDOM_HOST_CACHE: cache,
    STUB_MODE: mode,
    STUB_REAL: realTarball,
    STUB_FAKE: fakeTarball,
    STUB_LOG: path.join(scratch, "curl.log"),
  });
  const fetchSync = (cache: string, dest: string, mode: Mode, home?: string): Result => {
    const r = spawnSync("/bin/sh", [script, dest], { encoding: "utf8", env: env(cache, mode, home) });
    return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
  };
  const fetchAsync = (cache: string, dest: string, mode: Mode): Promise<Result> =>
    new Promise((resolve) => {
      const child = spawn("/bin/sh", [script, dest], { env: env(cache, mode) });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (status) => resolve({ status, stdout: stdout.trim(), stderr }));
    });
  const curlCalls = (): number => {
    const log = path.join(scratch, "curl.log");
    return fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
  };
  /** A fresh scratch cache (0700) with an optional tarball and a fresh, not-yet-existing DEST. */
  const fresh = (tarball?: "real" | "garbage") => {
    n++;
    fs.rmSync(path.join(scratch, "curl.log"), { force: true });
    const cache = path.join(scratch, `cache-${n}`);
    fs.mkdirSync(path.join(cache, VERSION), { recursive: true, mode: 0o700 });
    const cached = path.join(cache, VERSION, ASSET);
    if (tarball === "real") fs.copyFileSync(realTarball, cached);
    if (tarball === "garbage") fs.writeFileSync(cached, "not a tarball\n");
    return { cache, cached, dest: path.join(scratch, `dest-${n}`) };
  };
  const expectNothingExtracted = (r: Result, dest: string) => {
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(fs.existsSync(path.join(dest, "opencode"))).toBe(false);
    expect(fs.existsSync(marker)).toBe(false);
  };

  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(tmpBase, "freedom-fetch-test-"));
    // The real pinned tarball, through the script's default cache (network only when that cache is empty).
    const seed = path.join(scratch, "seed");
    const host = execFileSync("/bin/sh", [script, seed], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    expect(host).toBe(path.join(seed, "opencode"));
    const uid = execFileSync("id", ["-u"], { encoding: "utf8" }).trim();
    const defaultCache = process.env.FREEDOM_HOST_CACHE || path.join(tmpBase, `freedom-host-cache-${uid}`);
    realTarball = path.join(scratch, ASSET);
    fs.copyFileSync(path.join(defaultCache, VERSION, ASSET), realTarball);
    expect(sha256(realTarball)).toBe(PINNED);
    expectedBinary = sha256(host);
    // Independent check: the binary the script extracted is the tarball's `opencode` member.
    const independent = path.join(scratch, "independent");
    fs.mkdirSync(independent);
    execFileSync("tar", ["-xzf", realTarball, "-C", independent, "opencode"]);
    expect(sha256(path.join(independent, "opencode"))).toBe(expectedBinary);
    fs.rmSync(independent, { recursive: true, force: true });
    fs.rmSync(seed, { recursive: true, force: true });

    // Harmless fake artifact: its `opencode` only touches a marker file.
    marker = path.join(scratch, "fake-binary-ran");
    const fakeSrc = path.join(scratch, "fake-src");
    fs.mkdirSync(fakeSrc);
    fs.writeFileSync(path.join(fakeSrc, "opencode"), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    fakeTarball = path.join(scratch, "fake.tar.gz");
    execFileSync("tar", ["-czf", fakeTarball, "-C", fakeSrc, "opencode"]);

    stubDir = path.join(scratch, "stub");
    fs.mkdirSync(stubDir);
    fs.writeFileSync(
      path.join(stubDir, "curl"),
      [
        "#!/bin/sh",
        'out=""',
        'while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2 ;; *) shift ;; esac; done',
        'echo "curl $STUB_MODE" >> "$STUB_LOG"',
        'case "$STUB_MODE" in',
        '  real) cp "$STUB_REAL" "$out" ;;',
        '  fake) cp "$STUB_FAKE" "$out" ;;',
        "  *) exit 22 ;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
  }, 600_000);

  afterAll(() => {
    if (scratch && path.basename(scratch).startsWith("freedom-fetch-test-")) {
      // Scratch caches may have been made read-only or symlinked by a case; restore write access before removal.
      execFileSync("chmod", ["-R", "u+rwX", scratch]);
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("empty cache: the download is verified, published to the cache, and a fresh binary is extracted into DEST", () => {
    const { cache, cached, dest } = fresh();
    const r = fetchSync(cache, dest, "real");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(path.join(dest, "opencode"));
    expect(curlCalls()).toBe(1);
    expect(sha256(r.stdout)).toBe(expectedBinary);
    expect(sha256(cached)).toBe(PINNED);
    expect(fs.readdirSync(dest)).toEqual(["opencode"]); // the private tarball copy is not left behind
    expect(fs.statSync(dest).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(path.join(cache, VERSION))).toEqual([ASSET]); // no temp files left in the cache
  });

  it("the extracted host runs and reports v2.5.1 (isolated runner)", () => {
    const root = runner("init");
    try {
      const { cache } = fresh("real");
      const r = fetchSync(cache, path.join(root, "host"), "fail");
      expect(r.status, r.stderr).toBe(0);
      expect(sha256(r.stdout)).toBe(expectedBinary);
      expect(runner("exec", root, r.stdout, "--version")).toContain("2.5.1");
    } finally {
      runner("stop", root);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("cache reuse: no download, the cached tarball keeps the pinned identity, and the binary identity is the same", () => {
    const { cache, cached, dest } = fresh("real");
    const first = fetchSync(cache, dest, "fail");
    expect(first.status, first.stderr).toBe(0);
    const second = fetchSync(cache, `${dest}-again`, "fail");
    expect(second.status, second.stderr).toBe(0);
    expect(curlCalls()).toBe(0);
    expect(second.stdout).not.toBe(first.stdout);
    expect(sha256(first.stdout)).toBe(expectedBinary);
    expect(sha256(second.stdout)).toBe(expectedBinary);
    expect(sha256(cached)).toBe(PINNED);
  });

  it("a tampered extracted binary in the cache (the old bin/ location) is never returned or executed", () => {
    const { cache, dest } = fresh("real");
    const legacy = path.join(cache, VERSION, "bin", "opencode");
    fs.mkdirSync(path.dirname(legacy), { mode: 0o700 });
    fs.writeFileSync(legacy, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const r = fetchSync(cache, dest, "fail");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(path.join(dest, "opencode"));
    expect(sha256(r.stdout)).toBe(expectedBinary);
    expect(fs.readFileSync(legacy, "utf8")).toContain(marker); // left alone, never used
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("an existing DEST (for example a previous run's, possibly tampered, binary) is refused and left untouched", () => {
    const { cache, dest } = fresh("real");
    fs.mkdirSync(dest, { mode: 0o700 });
    const old = path.join(dest, "opencode");
    fs.writeFileSync(old, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const r = fetchSync(cache, dest, "fail");
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
    expect(fs.readFileSync(old, "utf8")).toContain(marker);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("a corrupted cached tarball is re-fetched, re-verified, and atomically replaced", () => {
    const { cache, cached, dest } = fresh("garbage");
    const r = fetchSync(cache, dest, "real");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain("fails the checksum");
    expect(curlCalls()).toBe(1);
    expect(sha256(cached)).toBe(PINNED);
    expect(sha256(r.stdout)).toBe(expectedBinary);
  });

  it("a corrupted cached tarball with a failing re-fetch fails closed", () => {
    const { cache, cached, dest } = fresh("garbage");
    const r = fetchSync(cache, dest, "fail");
    expectNothingExtracted(r, dest);
    expect(fs.readFileSync(cached, "utf8")).toBe("not a tarball\n");
  });

  it("a download that fails the checksum is refused: nothing extracted, nothing cached, fake binary never runs", () => {
    const { cache, cached, dest } = fresh();
    const r = fetchSync(cache, dest, "fake");
    expectNothingExtracted(r, dest);
    expect(r.stderr).toContain("SHA-256 mismatch");
    expect(fs.existsSync(cached)).toBe(false);
  });

  it("a cached fake tarball is refused even when the download also serves it", () => {
    const { cache, cached, dest } = fresh();
    fs.copyFileSync(fakeTarball, cached);
    const r = fetchSync(cache, dest, "fake");
    expectNothingExtracted(r, dest);
  });

  it("parallel fetches (empty shared cache) each extract their own verified binary without disturbing another run's", async () => {
    const { cache, cached, dest } = fresh("real");
    const a = fetchSync(cache, dest, "fail");
    expect(a.status, a.stderr).toBe(0);
    fs.rmSync(cached); // the parallel runs below race to download and publish into an empty cache
    const results = await Promise.all([1, 2, 3].map((i) => fetchAsync(cache, `${dest}-p${i}`, "real")));
    for (const r of results) expect(r.status, r.stderr).toBe(0);
    expect(new Set(results.map((r) => r.stdout)).size).toBe(3);
    for (const r of results) expect(sha256(r.stdout)).toBe(expectedBinary);
    expect(sha256(a.stdout)).toBe(expectedBinary); // the earlier run's binary is untouched
    expect(sha256(cached)).toBe(PINNED);
    expect(fs.readdirSync(path.join(cache, VERSION))).toEqual([ASSET]);
  });

  describe("unsafe cache states fail closed", () => {
    it("cache directory is a symlink", () => {
      const { cache, dest } = fresh("real");
      const link = `${cache}-link`;
      fs.symlinkSync(cache, link);
      expectNothingExtracted(fetchSync(link, dest, "real"), dest);
    });

    it("version directory is a symlink", () => {
      const { cache, dest } = fresh("real");
      const other = `${cache}-other`;
      fs.renameSync(path.join(cache, VERSION), other);
      fs.symlinkSync(other, path.join(cache, VERSION));
      expectNothingExtracted(fetchSync(cache, dest, "real"), dest);
    });

    it("cache directory is group- or world-writable", () => {
      const { cache, dest } = fresh("real");
      fs.chmodSync(cache, 0o777);
      expectNothingExtracted(fetchSync(cache, dest, "real"), dest);
      fs.chmodSync(cache, 0o770);
      expectNothingExtracted(fetchSync(cache, `${dest}-g`, "real"), `${dest}-g`);
    });

    it("cached tarball is a symlink (even to the genuine tarball)", () => {
      const { cache, cached, dest } = fresh();
      fs.symlinkSync(realTarball, cached);
      expectNothingExtracted(fetchSync(cache, dest, "real"), dest);
      expect(fs.lstatSync(cached).isSymbolicLink()).toBe(true); // not "repaired" by deleting
    });

    it("cached tarball path is a directory", () => {
      const { cache, cached, dest } = fresh();
      fs.mkdirSync(cached);
      expectNothingExtracted(fetchSync(cache, dest, "real"), dest);
    });

    it("a valid cache under $HOME is refused (also through `..` and a trailing slash); the same cache outside it is used", () => {
      n++;
      const home = path.join(scratch, `home-${n}`);
      const inside = path.join(home, "cache");
      fs.mkdirSync(path.join(inside, VERSION), { recursive: true, mode: 0o700 });
      fs.copyFileSync(realTarball, path.join(inside, VERSION, ASSET));
      // A real, valid, genuine cache: the only reason to refuse it is that it lies under HOME.
      const spellings = [inside, `${inside}/`, `${home}/../${path.basename(home)}/cache`, `${home}//cache`];
      spellings.forEach((cache, i) => {
        const dest = path.join(scratch, `dest-home-${n}-${i}`);
        const r = fetchSync(cache, dest, "fail", home);
        expectNothingExtracted(r, dest);
        expect(r.stderr, cache).toContain("refusing a cache under $HOME");
      });
      // The same content outside that HOME is accepted.
      const outside = fresh("real");
      const ok = fetchSync(outside.cache, outside.dest, "fail", home);
      expect(ok.status, ok.stderr).toBe(0);
      expect(sha256(ok.stdout)).toBe(expectedBinary);
      // A cache whose path merely starts with HOME's characters (`<scratch>/cache` vs `<scratch>/cache-N`) is not
      // under HOME: the comparison is on path components.
      const sibling = fresh("real");
      const sib = fetchSync(sibling.cache, sibling.dest, "fail", path.join(scratch, "cache"));
      expect(sib.status, sib.stderr).toBe(0);
    });

    it("relative cache path, missing or relative DEST", () => {
      const { dest } = fresh();
      expectNothingExtracted(fetchSync("relative/cache", dest, "real"), dest);
      const { cache } = fresh("real");
      const noDest = spawnSync("/bin/sh", [script], { encoding: "utf8", env: env(cache, "fail") });
      expect(noDest.status).not.toBe(0);
      const rel = spawnSync("/bin/sh", [script, "relative-dest"], { encoding: "utf8", env: env(cache, "fail"), cwd: scratch });
      expect(rel.status).not.toBe(0);
      expect(fs.existsSync(path.join(scratch, "relative-dest"))).toBe(false);
    });
  });
});
