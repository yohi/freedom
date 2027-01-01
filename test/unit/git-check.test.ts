import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkGit, createGitRunner, gitWorktrees, type GitRunner } from "../../src/guard/git-check.js";

const CONFIG = ["config", "--list", "--includes", "--name-only", "-z"];
const HOOKS = ["rev-parse", "--git-path", "hooks"];
const fake = (o: { config?: string[]; configCode?: number; hooks?: string; ignored?: number; fail?: string } = {}) => {
  const calls: (readonly string[])[] = [];
  const run: GitRunner = async (_root, args) => {
    calls.push(args);
    if (o.fail === args[0]) return undefined;
    if (args[0] === "config") return { code: o.configCode ?? 0, stdout: (o.config ?? ["user.name"]).map((k) => `${k}\0`).join("") };
    if (args[0] === "rev-parse") return { code: 0, stdout: `${o.hooks ?? ".git/hooks"}\n` };
    return { code: o.ignored ?? 0, stdout: "" };
  };
  return { run, calls };
};
const none = () => false;

describe("checkGit", () => {
  it("passes a plain repository with exactly three fixed commands", async () => {
    const f = fake({ config: ["user.name", "filter.lfs.clean", "remote.origin.url"] });
    expect(await checkGit("/p", "/p/.w/a", f.run, none)).toBeUndefined();
    expect(f.calls).toEqual([CONFIG, HOOKS, ["check-ignore", "-q", "--", "/p/.w/a"]]);
  });
  it.each(["core.hookspath", "core.hooksPath", "core.fsmonitor", "hook.x.command", "filter.lfs.smudge", "filter.lfs.process", "includeif.gitdir:x.path", "remote.origin.promisor", "extensions.partialclone"])(
    "refuses %s and stops", async (key) => {
      const f = fake({ config: ["user.name", key] });
      expect(await checkGit("/p", "/p/.w/a", f.run, none)).toBe("GIT_UNSAFE");
      expect(f.calls).toHaveLength(1);
    });
  it.each(["post-checkout", "reference-transaction", "post-index-change"])("refuses the %s hook", async (hook) => {
    for (const [hooks, dir] of [[".git/hooks", "/p/.git/hooks"], ["/h", "/h"]] as const) {
      expect(await checkGit("/p", "/p/.w/a", fake({ hooks }).run, (p) => p === path.join(dir, hook))).toBe("GIT_UNSAFE");
    }
    expect(await checkGit("/p", "/p/.w/a", fake().run, (p) => p.endsWith(`${hook}.sample`))).toBeUndefined();
  });
  it("needs an ignored placement inside the root, and none outside it", async () => {
    expect(await checkGit("/p", "/p/.w/a", fake({ ignored: 1 }).run, none)).toBe("NOT_IGNORED");
    expect(await checkGit("/p", "/p/.w/a", fake({ ignored: 128 }).run, none)).toBe("GIT_UNSAFE");
    const f = fake();
    expect(await checkGit("/p", "/out/a", f.run, none)).toBeUndefined();
    expect(f.calls).toHaveLength(2);
  });
  it.each(["config", "rev-parse", "check-ignore"])("refuses when %s cannot run", async (fail) => {
    expect(await checkGit("/p", "/p/.w/a", fake({ fail }).run, none)).toBe("GIT_UNSAFE");
  });
  it("refuses a failed listing and an empty hooks path", async () => {
    expect(await checkGit("/p", "/p/.w/a", fake({ configCode: 1 }).run, none)).toBe("GIT_UNSAFE");
    expect(await checkGit("/p", "/p/.w/a", fake({ hooks: "" }).run, none)).toBe("GIT_UNSAFE");
  });
});

describe("with a real repository", () => {
  const saved = { ...process.env };
  const dirs: string[] = [];
  afterEach(() => {
    process.env = { ...saved };
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const repo = (): string => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "freedom-git-")));
    dirs.push(dir);
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@invalid.example", ...a], { cwd: dir, stdio: "pipe" });
    git("init", "-q");
    fs.writeFileSync(path.join(dir, ".gitignore"), ".w/\n");
    git("add", ".");
    git("commit", "-q", "-m", "x");
    return dir;
  };
  it("runs only the git the host would, and none that an agent could have put there", async () => {
    const dir = repo();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "freedom-path-")));
    dirs.push(outside);
    const mark = path.join(outside, "mark");
    const put = (folder: string, name = "git") => {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, name), `#!/bin/sh\necho x >> ${mark}\n`, { mode: 0o755 });
      return folder;
    };
    const bin = put(path.join(dir, "node_modules/.bin"));
    const linkedDir = path.join(outside, "linked-dir");
    fs.symlinkSync(bin, linkedDir);
    const linkedFile = path.join(outside, "linked-file");
    fs.mkdirSync(linkedFile);
    fs.symlinkSync(path.join(bin, "git"), path.join(linkedFile, "git"));
    const empty = path.join(dir, "empty"); // nothing there yet
    fs.mkdirSync(empty);
    const placement = put(path.join(outside, "worktrees/work/bin"));
    const sys = process.env.PATH!;
    const run = createGitRunner([dir, path.join(outside, "worktrees")]);
    for (const first of ["", ".", "node_modules/.bin", "./node_modules/.bin", bin, `${dir}/x/../node_modules/.bin`, linkedDir, linkedFile, empty, placement]) {
      process.env.PATH = `${first}:${sys}`;
      expect(await run(dir, ["--version"]), first).toBeUndefined();
      expect(await checkGit(dir, path.join(dir, ".w/a"), run, fs.existsSync), first).toBe("GIT_UNSAFE");
      expect(await gitWorktrees(dir, run), first).toBeUndefined();
    }
    for (const none of [undefined, "", outside]) {
      if (none === undefined) delete process.env.PATH;
      else process.env.PATH = none;
      expect(await run(dir, ["--version"]), String(none)).toBeUndefined();
    }
    expect(fs.existsSync(mark)).toBe(false);
    // Entries after the chosen git do not matter, and the first usable one is chosen, as the host does.
    process.env.PATH = `${sys}:./node_modules/.bin:${bin}`;
    expect((await run(dir, ["--version"]))?.stdout).toMatch(/^git version/);
    const own = put(path.join(outside, "own"));
    fs.mkdirSync(path.join(outside, "folder/git"), { recursive: true });
    fs.writeFileSync(path.join(put(path.join(outside, "plain"), "other"), "git"), "", { mode: 0o644 });
    process.env.PATH = [path.join(outside, "missing"), path.join(outside, "folder"), path.join(outside, "plain"), own, sys].join(":");
    expect((await run(dir, ["--version"]))?.code).toBe(0);
    expect(fs.readFileSync(mark, "utf8")).toBe("x\n");
  });
  it("accepts a plain repository and lists its worktrees", async () => {
    const dir = repo();
    expect(await checkGit(dir, path.join(dir, ".w/a"), createGitRunner([dir]), fs.existsSync)).toBeUndefined();
    expect(await checkGit(dir, path.join(dir, "other/a"), createGitRunner([dir]), fs.existsSync)).toBe("NOT_IGNORED");
    expect(await gitWorktrees(dir, createGitRunner([dir]))).toEqual([dir]);
    expect(await gitWorktrees(os.tmpdir(), createGitRunner([dir]))).toBeUndefined();
  });
  it("refuses hooks and fsmonitor without running them or changing the config", async () => {
    const dir = repo();
    const mark = path.join(dir, "mark");
    const script = path.join(dir, "s.sh");
    fs.writeFileSync(script, `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
    const hook = path.join(dir, ".git/hooks/post-checkout");
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.copyFileSync(script, hook);
    const config = path.join(dir, ".git/config");
    const before = fs.readFileSync(config, "utf8");
    expect(await checkGit(dir, path.join(dir, ".w/a"), createGitRunner([dir]), fs.existsSync)).toBe("GIT_UNSAFE");
    expect(fs.readFileSync(config, "utf8")).toBe(before);
    fs.rmSync(hook);
    fs.writeFileSync(config, `${before}[core]\n\tfsmonitor = ${script}\n`);
    expect(await checkGit(dir, path.join(dir, ".w/a"), createGitRunner([dir]), fs.existsSync)).toBe("GIT_UNSAFE");
    expect(fs.existsSync(mark)).toBe(false);
  });
});
