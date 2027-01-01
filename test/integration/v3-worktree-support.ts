/** Shared fixtures of the Worktree host tests (`v3-worktree*.test.ts`). Not a test file. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { caseOf, toolParts, type HostApi, type Rule, type RunPaths, type V3Call, type V3Case, type V3Options, type V3Run, type V3Step } from "./v3-run.js";

export const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" });
export const deny = (action: string): Rule => ({ action, resource: "*", effect: "deny" });
export const LIST: V3Call = { tool: "opencode_worktree_list", args: {} };
export const CREATE = (name = "work"): V3Call => ({ tool: "opencode_worktree_create", args: { name } });
export const MOVE = (directory: string, sessionID?: string): V3Call => ({ tool: "opencode_session_move", args: { directory, ...(sessionID ? { sessionID } : {}) } });
export const TOOLS = ["opencode_session_move", "opencode_worktree_create", "opencode_worktree_list"];

export const git = (repo: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@invalid.example", ...args], {
    cwd: repo, encoding: "utf8", env: { PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).trim();
/** The placement directory is ignored, as the guard requires. */
export const ignorePlacement = (p: RunPaths): void => {
  fs.writeFileSync(path.join(p.repo, ".gitignore"), ".native-worktrees/\n");
  git(p.repo, "add", ".gitignore");
  git(p.repo, "commit", "-q", "-m", "ignore");
};
/** A metadata-only edit: the host then announces the project, including whether it has a start command. */
export const announce = async (h: HostApi): Promise<void> => {
  await new Promise((r) => setTimeout(r, 2000)); // plugins load after the first request; earlier events reach nobody
  const projects = (await h.api("GET", "/api/project")) as Array<{ id: string; canonical: string }>;
  const project = projects.find((p) => p.canonical === h.repo);
  if (!project) throw new Error("the fixture project is unknown to the host");
  await h.api("PATCH", `/api/project/${project.id}`, { name: "fixture" });
  await h.api("POST", "/api/worktree/refresh", { projectID: project.id }); // worktrees made with Git alone are unknown until then
};
export const ID = "freedom/murrue";
export const PLACE = ".native-worktrees";
export const at = (p: RunPaths, name = "work"): string => path.join(p.repo, PLACE, name);
export const grant = (p: RunPaths, over: object = {}): Record<string, unknown> => ({
  projects: [{ root: p.repo, directory: PLACE }],
  plugins: [{ type: "local", path: p.pkgDir }, { type: "local", path: p.observerDir }],
  ...over,
});
export const policy = (agent: object): Record<string, unknown> => ({ policy: { version: 3, agents: { [ID]: agent } } });
/** The Owner's normal host: everything else asks. Murrue gets direct tools only through the `execute` deny. */
export const HOST_RULES: Rule[] = [{ action: "*", resource: "*", effect: "ask" }, allow("edit"), allow("glob"), allow("subagent"), allow("shell")];
export const DIRECT = { [ID]: { permissions: [deny("execute")] } };
export const base = (o: Partial<V3Options> & Pick<V3Options, "cases">): V3Options => ({
  freedom: (p) => policy({ worktree: grant(p) }), permissions: HOST_RULES, agents: DIRECT, worktreeDirectory: PLACE,
  prepare: ignorePlacement, beforeCases: announce, ...o,
});
export const write = (file: string, sleep = 0): V3Call => ({ tool: "write", args: { path: file, content: "x\n" }, ...(sleep ? { sleep } : {}) });
export const kira = (...steps: V3Step[]): V3Call => ({ tool: "subagent", args: { agent: "freedom/kira", description: "step", prompt: `PLAN: ${JSON.stringify(steps)}` } });
export const settle = (sleep = 8): V3Call => ({ tool: "glob", args: { pattern: "*" }, sleep });
export const one = (id: string, ...steps: V3Step[]): V3Case => ({ id, agent: ID, steps, children: true, keepPlan: true });
export const parts = (run: V3Run, id: string, obs = run.obs) => toolParts(obs.cases.find((c) => c.id === id) ?? {});
export const statuses = (run: V3Run, id: string) => parts(run, id).map((p) => p.status);
export const errors = (run: V3Run, id: string, obs = run.obs) => parts(run, id, obs).map((p) => p.error ?? "");
export const where = (run: V3Run, id: string): string => caseOf(run, id)!.session.value.location.directory;
export const childDirs = (run: V3Run, id: string): string[] => {
  const v = caseOf(run, id)!.children.value;
  return (Array.isArray(v) ? v : v.data).map((s: any) => s.location.directory);
};
export const summary = (run: V3Run) => ({
  cases: [...run.obs.cases, ...(run.second?.cases ?? [])].map((c) => [c.id, toolParts(c).map((p) => [p.name, p.status, p.error ?? p.output.slice(0, 200)])]),
  worktrees: run.worktrees, repoFiles: run.repoFiles,
});
