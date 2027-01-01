import { execFile } from "node:child_process";
import path from "node:path";

/**
 * Read-only Git checks of the Worktree guard. `git worktree add` runs hooks, filters and the fsmonitor, so a worktree is
 * created only where none of them is configured. The commands are fixed, run without a shell, and read names, never values.
 */
export type GitRunner = (root: string, args: readonly string[]) => Promise<{ code: number; stdout: string } | undefined>;

/** `undefined` = could not start, timed out, or printed too much. The environment is the host's, so the effective config is too. */
export const nodeGitRunner: GitRunner = (root, args) =>
  new Promise((resolve) => {
    execFile(
      "git",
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

const inside = (root: string, p: string): boolean => p.startsWith(`${root}/`);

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
