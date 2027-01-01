import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Read-only Git checks of the Worktree guard. `git worktree add` runs hooks, filters and the fsmonitor, so a worktree is
 * created only where none of them is configured. The commands are fixed, run without a shell, and read names, never values.
 */
export type GitRunner = (root: string, args: readonly string[]) => Promise<{ code: number; stdout: string } | undefined>;

const inside = (dir: string, p: string): boolean => p === dir || p.startsWith(`${dir}/`);

/**
 * The `git` that the host starts: it has the same environment and takes the first one in PATH too. Undefined when the
 * lookup could reach a file inside `untrusted`, where agents may write: PATH has a relative or empty entry, or one of
 * those directories, before it. On macOS the host replaces the system stub by another Git, which is not reproduced here.
 */
function hostGit(untrusted: readonly string[]): string | undefined {
  const bad = (p: string): boolean => untrusted.some((dir) => inside(dir, p));
  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(entry) || bad(path.normalize(entry))) return undefined;
    const file = path.join(entry, "git");
    try {
      if (bad(realpathSync(entry))) return undefined;
      accessSync(file, constants.X_OK);
      if (!statSync(file).isFile()) continue;
      if (bad(realpathSync(file)) || (process.platform === "darwin" && file === "/usr/bin/git")) return undefined;
      return file;
    } catch {
      // no usable git here
    }
  }
  return undefined;
}

/**
 * `undefined` = no trusted Git, or it could not start, timed out, or printed too much. The environment is the host's, so
 * the effective config is too. `untrusted` holds real paths.
 */
export const createGitRunner = (untrusted: readonly string[]): GitRunner => (root, args) =>
  new Promise((resolve) => {
    const git = hostGit(untrusted);
    if (git === undefined) return resolve(undefined);
    execFile(
      git,
      [...args],
      { cwd: root, shell: false, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } },
      (error, stdout) => {
        if (error === null) return resolve({ code: 0, stdout });
        resolve(typeof error.code === "number" && !error.killed ? { code: error.code, stdout } : undefined);
      },
    );
  });

/** Settings that can run a program during `git worktree add`, or change what it reads in the new worktree. */
const UNSAFE_CONFIG = /^(core\.(hookspath|fsmonitor)|hook\..*|filter\..*\.(smudge|process)|includeif\..*|remote\..*\.promisor|extensions\.partialclone)$/is;
const HOOKS = ["post-checkout", "reference-transaction", "post-index-change"] as const;

export async function checkGit(
  root: string,
  candidate: string,
  run: GitRunner,
  exists: (p: string) => boolean,
): Promise<"GIT_UNSAFE" | "NOT_IGNORED" | undefined> {
  const config = await run(root, ["config", "--list", "--includes", "--name-only", "-z"]);
  if (config?.code !== 0 || config.stdout.split("\0").some((name) => UNSAFE_CONFIG.test(name))) return "GIT_UNSAFE";
  const hooks = await run(root, ["rev-parse", "--git-path", "hooks"]);
  const dir = hooks?.code === 0 ? hooks.stdout.replace(/\r?\n$/, "") : "";
  if (dir === "" || HOOKS.some((h) => exists(path.join(path.resolve(root, dir), h)))) return "GIT_UNSAFE";
  if (!inside(root, candidate)) return undefined;
  const ignored = await run(root, ["check-ignore", "-q", "--", candidate]);
  if (ignored?.code === 1) return "NOT_IGNORED";
  return ignored?.code === 0 ? undefined : "GIT_UNSAFE";
}

/** Paths of every worktree Git has registered (the main checkout first); undefined when they cannot be read. */
export async function gitWorktrees(root: string, run: GitRunner): Promise<readonly string[] | undefined> {
  const out = await run(root, ["worktree", "list", "--porcelain", "-z"]);
  if (out?.code !== 0) return undefined;
  const paths = out.stdout.split("\0").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length));
  return paths.length === 0 ? undefined : paths;
}
