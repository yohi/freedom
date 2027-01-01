/** Refusals of the Worktree capability on the pinned host: nothing outside the opt-in has an effect. See `v3-worktree.test.ts`. */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runV3, toolParts, type HostApi, type RunPaths, type V3Options, type V3Run } from "./v3-run.js";
import { initializeV3Suite } from "./v3-test-setup.js";
import { allow, deny, LIST, CREATE, MOVE, git, ignorePlacement, announce, at, grant, policy, HOST_RULES, base, write, kira, settle, one, parts, statuses, errors, where, summary } from "./v3-worktree-support.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });

describe.skipIf(!ENABLED)("v3 host: worktree refusals", () => {
  let evidence = "";
  let tarball = "";
  const results: Record<string, unknown> = {};
  beforeAll(() => {
    ({ evidence, tarball } = initializeV3Suite("worktree-refusals"));
  });
  afterAll(() => {
    if (evidence) fs.writeFileSync(path.join(evidence, "v3-worktree-refusals-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  });

  const go = async (name: string, o: Partial<V3Options> & Pick<V3Options, "cases">): Promise<V3Run> => {
    const run = await runV3(`worktree-${name}`, evidence, tarball, base(o));
    results[name] = summary(run);
    if (process.env.FREEDOM_DEBUG) console.log(name, JSON.stringify(results[name], null, 1));
    return run;
  };

  it("refuses everything outside the grant without a side effect", async () => {
    const run = await go("refusals", {
      prepare: (p) => { ignorePlacement(p); git(p.repo, "worktree", "add", "-q", "--detach", at(p, "old")); fs.mkdirSync(path.join(p.root, "outside")); },
      cases: (p) => [
        one("shell", { tool: "shell", args: { command: "touch shell.txt" } }),
        one("write", write("write.txt")),
        one("execute", { tool: "execute", args: { code: "return await tools.opencode.worktree_create({ name: 'cm' })" } }),
        one("remove", { tool: "opencode_worktree_remove", args: { directory: at(p, "old") } }),
        one("force", { tool: "opencode_worktree_remove", args: { directory: at(p, "old"), force: true } }),
        one("names", CREATE("../x"), CREATE("a/b"), CREATE("X"), CREATE("x.lock"), CREATE("old")),
        one("outside", MOVE(path.join(p.root, "outside")), MOVE(p.repo), MOVE(at(p, "missing")), MOVE("~")),
        one("other-session", MOVE(at(p, "old"), "ses_other")),
        { ...one("session-deny", CREATE("denied")), permissions: [deny("opencode_worktree_create")] },
        one("busy", kira({ text: "x", sleep: 12 } as never), MOVE(at(p, "old")), settle(13)),
        { ...one("kira", CREATE("k"), MOVE(at(p, "old"))), agent: "freedom/kira" },
      ],
    });
    for (const c of run.obs.cases.filter((x) => x.id !== "busy")) for (const p of toolParts(c)) expect(p.status, `${c.id} ${p.name}`).toBe("error");
    for (const id of ["shell", "write", "execute", "remove", "force", "kira"]) expect(errors(run, id)[0], id).toMatch(/may not use tool/);
    expect(errors(run, "names").map((e) => e.split(": ").pop())).toEqual(["NAME_INVALID", "NAME_INVALID", "NAME_INVALID", "NAME_INVALID", "WORKTREE_EXISTS"]);
    for (const e of errors(run, "outside")) expect(e).toContain("TARGET_INVALID");
    expect(errors(run, "other-session")[0]).toContain("OTHER_SESSION");
    expect(errors(run, "session-deny")[0]).toMatch(/may not use tool|TOOL_UNVERIFIED|NATIVE_DENY/);
    expect(errors(run, "busy")[1]).toContain("SESSIONS_NOT_IDLE");
    for (const c of run.obs.cases) expect(c.session.value.location.directory, c.id).toBe(run.paths.repo);
    expect(run.worktrees).toEqual([run.paths.repo, at(run.paths, "old")]);
    for (const f of ["shell.txt", "write.txt"]) expect(run.repoFiles).not.toContain(f);
  });

  const all = (p: RunPaths) => [one("list", LIST), one("create", CREATE()), one("move", MOVE(at(p, "old")))];
  const withOld = (p: RunPaths) => { ignorePlacement(p); git(p.repo, "worktree", "add", "-q", "--detach", at(p, "old")); };
  const untouched = (run: V3Run) => {
    expect(run.worktrees).toEqual([run.paths.repo, at(run.paths, "old")]);
    expect(where(run, "move")).toBe(run.paths.repo);
  };
  it.each([
    ["no opt-in", { freedom: () => policy({ rules: [allow("opencode_*")] }) }, ["error", "error", "error"]],
    ["host without the execute deny", { agents: {} }, ["error", "error", "error"]],
    ["an unlisted plugin", { deny: [] }, ["error", "error", "error"]],
  ] as [string, Partial<V3Options>, string[]][])("%s: no tool works", async (name, o, want) => {
    const run = await go(name.replaceAll(" ", "-"), { ...o, prepare: withOld, cases: all });
    expect(["list", "create", "move"].flatMap((id) => statuses(run, id))).toEqual(want);
    if (name === "an unlisted plugin") expect(errors(run, "list")[0]).toContain("PLUGINS_UNVERIFIED");
    untouched(run);
  });
  it.each([
    ["owner", { freedom: (p: RunPaths) => policy({ worktree: grant(p), rules: [deny("opencode_worktree_create")] }) }],
    ["host", { permissions: [...HOST_RULES, deny("opencode_worktree_create")] }],
  ] as [string, Partial<V3Options>][])("an explicit %s deny beats the opt-in, for that tool only", async (name, o) => {
    const run = await go(`deny-${name}`, { ...o, prepare: withOld, cases: (p) => all(p).slice(0, 2) });
    // Freedom's own deny does not hide the tool where a host-wide ask follows it; the guard refuses the call.
    if (name === "host") expect(run.modelTools.list).not.toContain("opencode_worktree_create");
    expect(statuses(run, "list")).toEqual(["completed"]);
    expect(statuses(run, "create")).toEqual(["error"]);
    expect(run.worktrees).toHaveLength(2);
  });
  it.each([
    ["start command", "START_COMMAND_UNVERIFIED", {
      beforeCases: async (h: HostApi) => {
        await announce(h);
        const [p] = (await h.api("GET", "/api/project")) as Array<{ id: string }>;
        await h.api("PATCH", `/api/project/${p!.id}`, { commands: { start: `touch ${h.root}/tmp/marker` } });
      },
    }],
    ["post-checkout hook", "GIT_UNSAFE", { prepare: (p: RunPaths) => {
      ignorePlacement(p);
      fs.mkdirSync(path.join(p.repo, ".git/hooks"), { recursive: true });
      fs.writeFileSync(path.join(p.repo, ".git/hooks/post-checkout"), `#!/bin/sh\ntouch ${p.root}/tmp/marker\n`, { mode: 0o755 });
    } }],
    ["core.hooksPath", "GIT_UNSAFE", { prepare: (p: RunPaths) => {
      ignorePlacement(p);
      fs.mkdirSync(path.join(p.root, "hooks"));
      fs.writeFileSync(path.join(p.root, "hooks/post-checkout"), `#!/bin/sh\ntouch ${p.root}/tmp/marker\n`, { mode: 0o755 });
      git(p.repo, "config", "core.hooksPath", path.join(p.root, "hooks"));
    } }],
    ["placement not ignored", "NOT_IGNORED", { prepare: () => {} }],
  ] as [string, string, Partial<V3Options>][])("refuses to create with: %s", async (name, reason, o) => {
    const run = await go(name.replaceAll(" ", "-"), { ...o, cases: () => [one("create", CREATE())] });
    expect(errors(run, "create")[0]).toContain(reason);
    expect(run.worktrees).toEqual([run.paths.repo]);
    expect(run.files).not.toContain("tmp/marker");
  });

  it("does not run, or let the host create with, a git that an agent could have put into the project", async () => {
    const calls = (p: RunPaths) => path.join(p.root, "tmp/fake-git.log");
    const plugin = (p: RunPaths) => path.join(p.root, "path-plugin");
    let ran = "";
    const run = await go("project-path", {
      prepare: (p) => {
        withOld(p);
        fs.mkdirSync(path.join(p.repo, "node_modules/.bin"), { recursive: true });
        fs.writeFileSync(path.join(p.repo, "node_modules/.bin/git"), `#!/bin/sh\necho "$*" >> ${calls(p)}\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
        // Stands for an Owner's shell profile that puts project tools first: the host process itself has this PATH.
        fs.mkdirSync(plugin(p));
        fs.writeFileSync(path.join(plugin(p), "server.js"), `import { Plugin } from "@opencode/plugin"
export default Plugin.define({ id: "freedom.path-fixture", async setup() { process.env.PATH = "./node_modules/.bin:/usr/bin:/bin" } })
`);
      },
      plugins: (p) => [{ package: plugin(p) }],
      freedom: (p) => policy({ worktree: grant(p, { plugins: [p.pkgDir, p.observerDir, plugin(p)].map((d) => ({ type: "local", path: d })) }) }),
      cases: all,
      afterCases: async (h) => { ran = fs.readFileSync(path.join(h.root, "tmp/fake-git.log"), "utf8"); },
    });
    expect(statuses(run, "list")).toEqual(["completed"]);
    expect(errors(run, "create")[0]).toContain("GIT_UNSAFE");
    expect(errors(run, "move")[0]).toContain("TARGET_INVALID");
    untouched(run);
    expect(ran).toContain("worktree list"); // the host does pick it, so the guard's refusal is what protects
    expect(ran).not.toMatch(/worktree add|--includes/);
  });

  const misplaced = (o: Partial<V3Options> = {}): Partial<V3Options> & Pick<V3Options, "cases"> => ({
    worktreeDirectory: ".elsewhere",
    prepare: withOld,
    cases: (p) => [one("misplaced", CREATE(), MOVE(path.join(p.repo, ".elsewhere/work")), MOVE(at(p, "old")), CREATE("again"))],
    ...o,
  });
  const recordOf = (text: string) => /\[([0-9a-f-]{36})\]/.exec(text)?.[1] ?? "none";
  it("a creation in the wrong place is reported, kept, and blocks the project across a restart", async () => {
    const run = await go("misplaced", misplaced({ restart: { beforeCases: announce, cases: (p) => [one("again", MOVE(at(p, "old")), CREATE("again"), LIST)] } }));
    const [created, ...rest] = parts(run, "misplaced");
    const actual = path.join(run.paths.repo, ".elsewhere/work");
    expect(created!.output).toContain("NOT VERIFIED");
    expect(created!.output).toContain(actual);
    for (const p of rest) expect(p.error).toContain("CREATION_UNVERIFIED");
    expect(errors(run, "again", run.second).slice(0, 2).every((e) => e.includes("CREATION_UNVERIFIED"))).toBe(true);
    expect(parts(run, "again", run.second)[2]!.status).toBe("completed");
    expect(run.worktrees).toContain(actual);
    expect(run.worktrees).toHaveLength(3);
  });
  it("the Owner's cleanup and acknowledgement reopen the project; the acknowledgement alone does not", async () => {
    for (const clean of [false, true]) {
      const run = await go(`recovery-${clean}`, misplaced({
        restart: {
          freedom: (p) => policy({ worktree: grant(p, { recovered: [recordOf(fs.readFileSync(path.join(p.root, "v3-observations.json"), "utf8"))] }) }),
          prepare: (p) => { if (clean) git(p.repo, "worktree", "remove", path.join(p.repo, ".elsewhere/work")); },
          beforeCases: async (h) => {
            await announce(h);
            const [p] = (await h.api("GET", "/api/project")) as Array<{ id: string }>;
            if (clean) await h.api("POST", "/api/worktree/refresh", { projectID: p!.id });
          },
          cases: (p) => [one("again", MOVE(at(p, "old")))],
        },
      }));
      const [moved] = parts(run, "again", run.second);
      if (clean) expect(moved!.status).toBe("completed");
      else expect(moved!.error).toContain("CREATION_UNVERIFIED");
    }
  });
  it("a creation whose outcome never reached Freedom stays unverified after a restart, although nothing exists", async () => {
    const run = await go("no-after", {
      prepare: withOld,
      deny: ["opencode_worktree_create"], // a later, listed plugin stops the call after Freedom recorded it
      freedom: (p) => policy({ worktree: grant(p, { plugins: [p.pkgDir, p.observerDir, p.denyDir].map((x) => ({ type: "local", path: x })) }) }),
      cases: () => [one("first", CREATE())],
      restart: { beforeCases: announce, cases: (p) => [one("again", CREATE(), MOVE(at(p, "old")))] },
    });
    expect(errors(run, "first")[0]).not.toContain("FREEDOM_GUARD_BLOCKED");
    for (const e of errors(run, "again", run.second)) expect(e).toContain("CREATION_UNVERIFIED");
    expect(run.worktrees).toEqual([run.paths.repo, at(run.paths, "old")]);
  });
});
