import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitRunner } from "../../src/guard/git-check.js";
import { installGuard, onExecuteBefore, type GuardDeps } from "../../src/guard/guard.js";
import { WorktreeGuard, type WorktreeFs } from "../../src/guard/worktree.js";
import { createWorktreePort, type ExecuteAfterEvent, type ExecuteBeforeEvent, type SessionPlace, type WorktreePort } from "../../src/native.js";
import type { Rule } from "../../src/policy/match.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";

const ID = "freedom/murrue";
const P = "/p", DIR = "/p/.wt", WT = "/p/.wt/work", SELF = "ses_self";
const CREATE = "opencode_worktree_create", LIST = "opencode_worktree_list", MOVE = "opencode_session_move";
const agentPolicy = (recovered: string[] = []) => {
  const r = parsePolicyV3({ version: 3, agents: { [ID]: { worktree: { projects: [{ root: P, directory: ".wt" }], plugins: [{ type: "local", path: "/obs" }, { type: "package", target: "a", version: "1" }], recovered } } } });
  if (!r.ok) throw new Error(r.error);
  return r.policy.agents[ID]!;
};
const rule = (action: string, effect: Rule["effect"], resource = "*"): Rule => ({ action, resource, effect });
const updated = (data: object = {}) => ({ type: "project.updated", data: { id: "prj", canonical: P, ...data } });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** One machine: storage, sessions, file system and registrations shared by every plugin instance opened on it. */
function world() {
  const w = {
    store: new Map<string, unknown>(),
    dirs: new Set(["/", P, DIR]),
    links: new Map<string, string>(),
    git: [P] as string[],
    host: [{ directory: P }] as { directory: string; strategy?: string }[],
    sessions: new Map<string, SessionPlace & { parentID?: string }>(),
    plugins: [
      { source: { type: "builtin" as const }, active: true, updating: false },
      { source: { type: "local" as const, path: "/obs" }, active: true, updating: false },
      { source: { type: "package" as const, target: "a", version: "1" }, active: true, updating: false },
    ] as Awaited<ReturnType<WorktreePort["plugins"]>>,
    hostRules: [] as Rule[],
    wait: async (_id: string, _s: AbortSignal): Promise<void> => {},
    waited: [] as string[],
    config: ["user.name"],
    hooks: new Set<string>(),
  };
  const session = (id: string, directory = P, parentID?: string) => w.sessions.set(id, { id, projectID: "prj", directory, permissions: [], ...(parentID ? { parentID } : {}) });
  session(SELF);
  /** What the host does for a successful create. */
  const addWorktree = (directory = WT, strategy = "git") => {
    w.dirs.add(directory); w.git.push(directory); w.host.unshift({ directory, strategy });
  };
  const removeWorktree = (directory: string) => {
    w.dirs.delete(directory); w.git = w.git.filter((x) => x !== directory); w.host = w.host.filter((x) => x.directory !== directory);
  };
  const place = (id: string, directory: string) => { w.sessions.get(id)!.directory = directory; };
  return Object.assign(w, { session, addWorktree, removeWorktree, place });
}
type World = ReturnType<typeof world>;

async function open(w: World, o: { directory?: string; port?: Partial<WorktreePort>; events?: unknown[] | "lost" | "throws"; recovered?: string[]; version?: string; project?: string; platform?: NodeJS.Platform; git?: GitRunner } = {}) {
  const policy = agentPolicy(o.recovered);
  const real = (p: string): string | undefined => {
    for (const [from, to] of w.links) if (p === from || p.startsWith(`${from}/`)) return real(to + p.slice(from.length));
    return w.dirs.has(p) ? p : undefined;
  };
  const fs: WorktreeFs = { realpath: real, isDirectory: (p) => real(p) !== undefined, exists: (p) => w.dirs.has(p) || w.links.has(p) || w.hooks.has(p) };
  const port: WorktreePort = {
    host: { version: o.version ?? "2.5.1", directory: o.directory ?? P, projectID: "prj", canonical: P },
    plugins: async () => w.plugins,
    worktrees: async () => w.host,
    session: async (id) => w.sessions.get(id),
    children: async (parent, directory) => [...w.sessions.values()].filter((s) => s.parentID === parent && s.directory === directory).map((s) => s.id),
    waitIdle: (id, signal) => { w.waited.push(id); return w.wait(id, signal); },
    async *projectUpdates() {
      if (o.events === "throws") throw new Error("x");
      if (o.events === "lost") { yield updated(); return; }
      for (const e of o.events ?? [updated()]) yield e;
      await new Promise(() => {});
    },
    hostRules: async () => [...policy.rules, ...w.hostRules],
    afterHook: async () => ({ dispose: async () => {} }),
    storage: {
      set: async (k, v) => { w.store.set(k, structuredClone(v)); },
      remove: async (k) => { w.store.delete(k); },
      scan: async (prefix) => [...w.store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
    },
    ...o.port,
  };
  const git: GitRunner = o.git ?? (async (_r, args) => {
    if (args[0] === "config") return { code: 0, stdout: w.config.join("\0") };
    if (args[0] === "rev-parse") return { code: 0, stdout: ".git/hooks\n" };
    if (args[0] === "worktree") return { code: 0, stdout: w.git.map((d) => `worktree ${d}\0\0`).join("") };
    return { code: 0, stdout: "" };
  });
  const guard = new WorktreeGuard(port, policy, { fs, git, platform: o.platform ?? "linux" });
  guard.start();
  await tick();
  return guard;
}
const NS: Record<string, string> = { [CREATE]: "opencode", [LIST]: "opencode", [MOVE]: "opencode.session", subagent: "x" };
let seq = 0;
const call = (tool: string, input: unknown = {}, over: object = {}) => {
  const n = ++seq;
  return { tool, codemode: false, sessionID: SELF, agent: ID, messageID: `msg_${n}`, id: `call_${n}`, input, info: { options: { namespace: NS[tool] } }, ...over } as ExecuteBeforeEvent;
};
const create = (name: unknown = "work") => call(CREATE, { name });
const move = (directory: unknown = WT, over: object = {}) => call(MOVE, { directory, ...over });
const done = (b: ExecuteBeforeEvent, output: unknown): ExecuteAfterEvent & { result: any } =>
  ({ ...b, status: "completed", result: { output, content: "ok" } }) as never;
const failed = (b: ExecuteBeforeEvent): ExecuteAfterEvent => ({ ...b, status: "error", error: new Error("x") }) as never;
const text = (e: { result: any }) => String(e.result.content);
const recordID = (reason: string | undefined) => /\[(.+)\]/.exec(reason ?? "")?.[1] ?? "none";

afterEach(() => { vi.useRealTimers(); });

describe("common checks", () => {
  it("allows the three tools when everything is confirmed", async () => {
    const w = world();
    const g = await open(w);
    expect(await g.before(call(LIST))).toBeUndefined();
    const c = create();
    expect(await g.before(c)).toBeUndefined();
    w.addWorktree();
    await g.after(done(c, { directory: WT }));
    expect(await g.before(move())).toBeUndefined();
  });
  it.each(["darwin", "win32", "freebsd"] as const)("refuses every tool on the unverified platform %s before touching anything", async (platform) => {
    const w = world();
    w.addWorktree();
    const touched: string[] = [];
    const spy = (name: string) => async (): Promise<never> => { touched.push(name); throw new Error(name); };
    const g = await open(w, {
      platform, git: spy("git"),
      port: {
        plugins: spy("plugins"), worktrees: spy("worktrees"), session: spy("session"), children: spy("children"), hostRules: spy("rules"),
        storage: { set: spy("set"), remove: spy("remove"), scan: spy("scan") },
      },
    });
    for (const c of [call(LIST), create("new"), move()]) expect(await g.before(c)).toBe("HOST_UNSUPPORTED");
    expect(touched).toEqual([]);
  });
  const cases: [string, string, (w: World) => Parameters<typeof open>[1] | void, object?][] = [
    ["another host version", "HOST_UNSUPPORTED", () => ({ version: "2.5.2" })],
    ["no host version", "HOST_UNSUPPORTED", () => ({ version: "" })],
    ["a Code Mode call", "TOOL_UNVERIFIED", () => {}, { codemode: true }],
    ["no tool info", "TOOL_UNVERIFIED", () => {}, { info: undefined }],
    ["another namespace", "TOOL_UNVERIFIED", () => {}, { info: { options: { namespace: "other" } } }],
    ["another permission", "TOOL_UNVERIFIED", () => {}, { info: { options: { namespace: "opencode", permission: "edit" } } }],
    ["a host deny", "NATIVE_DENY", (w) => { w.hostRules = [rule("opencode_*", "deny")]; }],
    ["a narrow host deny", "NATIVE_DENY", (w) => { w.hostRules = [rule("*", "ask"), rule(LIST, "deny", "x/*")]; }],
    ["a session deny", "NATIVE_DENY", (w) => { w.sessions.set(SELF, { ...w.sessions.get(SELF)!, permissions: [rule("*", "deny")] }); }],
    ["another project's session", "CONTEXT_MISMATCH", (w) => { w.sessions.set(SELF, { ...w.sessions.get(SELF)!, projectID: "other" }); }],
    ["a session elsewhere", "CONTEXT_MISMATCH", (w) => w.place(SELF, "/q")],
    ["a workspace session", "CONTEXT_MISMATCH", (w) => { w.sessions.set(SELF, { ...w.sessions.get(SELF)!, workspaceID: "ws" }); }],
    ["no session", "CONTEXT_MISMATCH", (w) => { w.sessions.clear(); }],
    ["a symlinked root", "PROJECT_NOT_ALLOWED", (w) => { w.links.set(P, "/q"); w.dirs.add("/q"); }],
    ["a missing plugin", "PLUGINS_UNVERIFIED", (w) => { w.plugins = w.plugins.slice(0, 2); }],
    ["an extra plugin", "PLUGINS_UNVERIFIED", (w) => { w.plugins = [...w.plugins, { source: { type: "local", path: "/evil" }, active: true, updating: false }]; }],
    ["an sdk plugin", "PLUGINS_UNVERIFIED", (w) => { w.plugins = [...w.plugins, { source: { type: "sdk" }, active: true, updating: false }]; }],
    ["another plugin version", "PLUGINS_UNVERIFIED", (w) => { w.plugins = [...w.plugins.slice(0, 2), { source: { type: "package", target: "a", version: "2" }, active: true, updating: false }]; }],
    ["an unknown plugin version", "PLUGINS_UNVERIFIED", (w) => { w.plugins = [...w.plugins.slice(0, 2), { source: { type: "package", target: "a" }, active: true, updating: false }]; }],
    ["a failed plugin", "PLUGINS_UNVERIFIED", (w) => { w.plugins = w.plugins.map((p) => ({ ...p, active: p.source.type !== "local" })); }],
    ["an updating plugin", "PLUGINS_UNVERIFIED", (w) => { w.plugins = w.plugins.map((p) => ({ ...p, updating: p.source.type === "package" })); }],
    ["a failing host call", "CHECK_FAILED", () => ({ port: { plugins: async () => { throw new Error("x"); } } })],
    ["host rules that do not start with Freedom's", "CHECK_FAILED", () => ({ port: { hostRules: async () => [rule("*", "allow")] } })],
  ];
  it.each(cases)("refuses %s", async (_n, reason, setup, over) => {
    const w = world();
    const g = await open(w, setup(w) ?? {});
    expect(await g.before(call(LIST, {}, over))).toBe(reason);
  });
  it("a host-wide ask is not a deny, and a later ask replaces a deny", async () => {
    for (const rules of [[rule("*", "ask")], [rule("*", "deny"), rule("*", "ask")]]) {
      const w = world();
      w.hostRules = rules;
      expect(await (await open(w)).before(call(LIST))).toBeUndefined();
    }
  });
  it("a project that is not listed is refused", async () => {
    const w = world();
    w.dirs.add("/other"); w.place(SELF, "/other");
    const g = await open(w, { port: { host: { version: "2.5.1", directory: "/other", projectID: "prj", canonical: "/other" } } });
    expect(await g.before(call(LIST))).toBe("PROJECT_NOT_ALLOWED");
  });
});

describe("create", () => {
  it.each(["../x", "a/b", ".x", "x.lock", "x.", "a..b", "X", "a".repeat(65), " x", "", 1, null])("refuses the name %s", async (name) => {
    expect(await (await open(world())).before(create(name))).toBe("NAME_INVALID");
  });
  it("refuses extra input", async () => {
    expect(await (await open(world())).before(call(CREATE, { name: "a", directory: "/x" }))).toBe("NAME_INVALID");
  });
  const cases: [string, string, (w: World) => Parameters<typeof open>[1] | void][] = [
    ["from a linked worktree", "NOT_CANONICAL", (w) => { w.addWorktree("/p/.wt/other"); w.place(SELF, "/p/.wt/other"); return { directory: "/p/.wt/other" }; }],
    ["a symlinked placement", "PLACEMENT_INVALID", (w) => { w.links.set(DIR, "/q"); w.dirs.add("/q"); }],
    ["a dangling placement link", "PLACEMENT_INVALID", (w) => { w.dirs.delete(DIR); w.links.set(DIR, "/gone"); }],
    ["an existing path", "WORKTREE_EXISTS", (w) => { w.dirs.add(WT); }],
    ["a registered name", "WORKTREE_EXISTS", (w) => { w.git.push(WT); }],
    ["another strategy", "STRATEGY_UNVERIFIED", (w) => { w.host.push({ directory: "/z", strategy: "evil" }); }],
    ["no project event", "START_COMMAND_UNVERIFIED", () => ({ events: [] })],
    ["another project's event only", "START_COMMAND_UNVERIFIED", () => ({ events: [updated({ id: "other" })] })],
    ["a start command", "START_COMMAND_UNVERIFIED", () => ({ events: [updated(), updated({ commands: { start: "x" } })] })],
    ["another clone as the source", "START_COMMAND_UNVERIFIED", () => ({ events: [updated({ canonical: "/clone" })] })],
    ["a malformed event", "START_COMMAND_UNVERIFIED", () => ({ events: [updated(), { type: "project.updated" }] })],
    ["malformed commands", "START_COMMAND_UNVERIFIED", () => ({ events: [updated({ commands: "x" })] })],
    ["an ended stream", "START_COMMAND_UNVERIFIED", () => ({ events: "lost" as const })],
    ["a failed stream", "START_COMMAND_UNVERIFIED", () => ({ events: "throws" as const })],
    ["a Git hook", "GIT_UNSAFE", (w) => { w.hooks.add("/p/.git/hooks/post-checkout"); }],
    ["a busy child", "SESSIONS_NOT_IDLE", (w) => { w.session("kid", P, SELF); w.wait = async () => { throw new Error("busy"); }; }],
  ];
  it.each(cases)("refuses %s, and leaves no record", async (_n, reason, setup) => {
    const w = world();
    const g = await open(w, setup(w) ?? {});
    expect(await g.before(create())).toBe(reason);
    expect(w.store.size).toBe(0);
  });
  it("accepts a start command that was removed again, and a placement that does not exist yet", async () => {
    const w = world();
    w.dirs.delete(DIR);
    const g = await open(w, { events: [updated({ commands: { start: "x" } }), updated({ commands: {} })] });
    expect(await g.before(create())).toBeUndefined();
  });
  it("time alone never makes an unknown start command acceptable", async () => {
    const w = world();
    const g = await open(w, { events: [] });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 86_400_000);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(await g.before(create())).toBe("START_COMMAND_UNVERIFIED");
  });
});

describe("unverified creations", () => {
  it("records before the tool runs, and clears only after verification", async () => {
    const w = world();
    const g = await open(w);
    const c = create();
    expect(await g.before(c)).toBeUndefined();
    expect(w.store.size).toBe(1);
    w.addWorktree();
    const e = done(c, { directory: WT });
    await g.after(e);
    expect(w.store.size).toBe(0);
    expect(text(e)).toBe("ok");
  });
  const bad: [string, (w: World) => unknown][] = [
    ["an unexpected place", (w) => { w.addWorktree("/p/.wt/work-2"); return { directory: "/p/.wt/work-2" }; }],
    ["another strategy", (w) => { w.addWorktree(WT, "evil"); return { directory: WT }; }],
    ["no registration", (w) => { w.dirs.add(WT); return { directory: WT }; }],
    ["no directory", () => ({ directory: WT })],
    ["a malformed result", (w) => { w.addWorktree(); return {}; }],
  ];
  it.each(bad)("blocks later moves and creations after %s", async (_n, act) => {
    const w = world();
    const g = await open(w);
    const c = create();
    await g.before(c);
    const output = act(w) as { directory?: string };
    const e = done(c, output);
    await g.after(e);
    expect(text(e)).toContain("NOT VERIFIED");
    if (output.directory) expect(text(e)).toContain(output.directory);
    // A separate, otherwise valid worktree: every move condition holds on its own.
    w.addWorktree("/p/.wt/fine");
    for (const target of [WT, output.directory ?? WT, "/p/.wt/fine"]) expect(await g.before(move(target)), target).toMatch(/^CREATION_UNVERIFIED \[/);
    expect(await g.before(create("next"))).toMatch(/^CREATION_UNVERIFIED/);
    expect(await g.before(call(LIST))).toBeUndefined();
  });
  it.each(["set", "scan"] as const)("refuses a start command that is announced during the record's %s, and drops the record", async (step) => {
    const w = world();
    let announce = () => {};
    const announced = new Promise<void>((r) => { announce = r; });
    const during = async (name: string) => { if (name === step) { announce(); await tick(); } };
    const g = await open(w, { port: {
      async *projectUpdates() {
        yield updated();
        await announced;
        yield updated({ commands: { start: "x" } });
        await new Promise(() => {});
      },
      storage: {
        set: async (k, v) => { w.store.set(k, v); await during("set"); },
        remove: async (k) => { w.store.delete(k); },
        scan: async (prefix) => {
          const found = [...w.store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
          if (found.length > 0) await during("scan");
          return found;
        },
      },
    } });
    expect(await g.before(create())).toBe("START_COMMAND_UNVERIFIED");
    expect(w.store.size, "nothing ran for it").toBe(0);
  });
  it("a creation in flight blocks a parallel one and a move, in any plugin instance", async () => {
    const w = world();
    w.addWorktree("/p/.wt/fine");
    const [a, b] = [await open(w), await open(w)];
    expect(await a.before(create())).toBeUndefined();
    expect(await a.before(create("b"))).toMatch(/^CREATION_UNVERIFIED/);
    expect(await b.before(create("c"))).toMatch(/^CREATION_UNVERIFIED/);
    expect(await b.before(move("/p/.wt/fine"))).toMatch(/^CREATION_UNVERIFIED/);
    expect(w.store.size).toBe(1);
  });
  it("two instances racing never both create, and a refused one leaves the other's record alone", async () => {
    const w = world();
    const [a, b] = [await open(w), await open(w)];
    const results = await Promise.all([a.before(create("a")), b.before(create("b"))]);
    expect(results.filter((r) => r === undefined).length).toBeLessThanOrEqual(1);
    expect(w.store.size).toBe(results.filter((r) => r === undefined).length);
  });
  it.each(["host crash", "tool error"])("%s: an absent directory alone never clears the record", async (kind) => {
    const w = world();
    const g = await open(w);
    const c = create();
    await g.before(c);
    if (kind === "tool error") await g.after(failed(c));
    const again = await open(w);
    const reason = await again.before(create());
    expect(reason).toMatch(/^CREATION_UNVERIFIED \[/);
    // A wrong acknowledgement does not help; the right one does, once the registrations agree.
    expect(await (await open(w, { recovered: ["other"] })).before(create())).toBe(reason);
    expect(await (await open(w, { recovered: [recordID(reason)] })).before(create())).toBeUndefined();
  });
  it("an acknowledged record stays while anything of the creation is left", async () => {
    const actual = "/elsewhere/work";
    const left: ((w: World) => void)[] = [
      (w) => { w.dirs.add(actual); },
      (w) => { w.git.push(actual); },
      (w) => { w.host.push({ directory: actual, strategy: "git" }); },
      (w) => { w.dirs.add(WT); },
    ];
    for (const leave of left) {
      const w = world();
      const g = await open(w);
      const c = create();
      await g.before(c);
      w.addWorktree(actual);
      await g.after(done(c, { directory: actual }));
      const reason = await g.before(create());
      w.removeWorktree(actual);
      leave(w);
      const g2 = await open(w, { recovered: [recordID(reason)] });
      expect(await g2.before(create("n"))).toBe(reason);
      expect(w.store.size).toBe(1);
    }
  });
  // The host stopped before the result was seen, so the record knows only the expected path.
  it.each(["/elsewhere/work", "/p/.wt/work-2", "/elsewhere/work-10"])("an unseen result left at %s keeps the record", async (actual) => {
    for (const part of ["all", "git", "host"]) {
      const w = world();
      const g = await open(w);
      await g.before(create());
      const reason = await g.before(create());
      if (part !== "host") w.git.push(actual);
      if (part !== "git") w.host.push({ directory: actual, strategy: "git" });
      if (part === "all") w.dirs.add(actual);
      const acknowledged = await open(w, { recovered: [recordID(reason)] });
      expect(await acknowledged.before(create("n")), part).toBe(reason);
      w.removeWorktree(actual);
      expect(await acknowledged.before(create("n")), part).toBeUndefined();
    }
  });
  it("another clone of the project, and its worktrees, do not block recovery", async () => {
    const w = world();
    const g = await open(w);
    await g.before(create());
    const reason = await g.before(create());
    w.host.push({ directory: "/clone" }, { directory: "/clone/.wt/other", strategy: "git" });
    expect(await (await open(w, { recovered: [recordID(reason)] })).before(create("n"))).toBeUndefined();
  });
  it("a worktree the Owner added meanwhile does not block recovery", async () => {
    const w = world();
    const g = await open(w);
    await g.before(create());
    const reason = await g.before(create());
    w.addWorktree("/p/.wt/owners");
    const g2 = await open(w, { recovered: [recordID(reason)] });
    expect(await g2.before(move("/p/.wt/owners"))).toBeUndefined();
  });
  it("a malformed record and a failing storage refuse", async () => {
    const w = world();
    const g = await open(w);
    await g.before(create());
    const [key] = [...w.store.keys()];
    w.store.set(key!, { broken: true });
    const id = key!.split("/").pop()!;
    expect(await (await open(w, { recovered: [id] })).before(create("n"))).toBe(`CREATION_UNVERIFIED [${id}]`);
    for (const broken of ["set", "scan"] as const) {
      const f = world();
      const base = { set: async () => {}, remove: async () => {}, scan: async () => [] };
      const g2 = await open(f, { port: { storage: { ...base, [broken]: async () => { throw new Error("x"); } } } });
      expect(await g2.before(create()), broken).toBe("CHECK_FAILED");
    }
  });
});

describe("move", () => {
  const ready = () => { const w = world(); w.addWorktree(); return w; };
  it("accepts its own session id and refuses another's", async () => {
    expect(await (await open(ready())).before(move(WT, { sessionID: SELF }))).toBeUndefined();
    for (const sessionID of ["ses_other", 1, null]) expect(await (await open(ready())).before(move(WT, { sessionID }))).toBe("OTHER_SESSION");
  });
  it.each([".wt/work", "~/x", `${WT}/`, "/p/.wt/../.wt/work", P, `${WT}/sub`, "/p/.wt/unlisted", "/p/.wt/nostrategy", "/p/.wt/link", "/p/.wt/missing", "/elsewhere/x", ` ${WT}`, 1, null])(
    "refuses the target %s", async (target) => {
      const w = ready();
      for (const d of [`${WT}/sub`, "/p/.wt/unlisted"]) w.dirs.add(d);
      w.host.push({ directory: "/p/.wt/nostrategy" }, { directory: "/p/.wt/link", strategy: "git" }, { directory: "/p/.wt/missing", strategy: "git" }, { directory: `${WT}/sub`, strategy: "git" });
      w.dirs.add("/p/.wt/nostrategy");
      w.links.set("/p/.wt/link", WT);
      w.addWorktree("/elsewhere/x");
      const g = await open(w);
      expect(await g.before(move(target))).toBe("TARGET_INVALID");
      expect(w.store.size).toBe(0);
    });
  it("refuses extra input", async () => {
    expect(await (await open(ready())).before(move(WT, { force: true }))).toBe("TARGET_INVALID");
  });
  it("waits for every descendant that would move", async () => {
    const w = ready();
    for (let i = 0; i < 60; i++) w.session(`kid${i}`, P, SELF);
    w.session("grandkid", P, "kid59");
    w.session("away", "/p/.wt/other", SELF);
    expect(await (await open(w)).before(move())).toBeUndefined();
    expect(w.waited).toHaveLength(61);
    expect(w.waited).toContain("grandkid");
    expect(w.waited).not.toContain("away");
  });
  it("refuses more than 200 descendants", async () => {
    const w = ready();
    for (let i = 0; i < 201; i++) w.session(`kid${i}`, P, SELF);
    expect(await (await open(w)).before(move())).toBe("SESSIONS_NOT_IDLE");
  });
  it("gives a busy descendant one second, then aborts every wait", async () => {
    const w = ready();
    w.session("a", P, SELF); w.session("b", P, SELF);
    const signals: AbortSignal[] = [];
    w.wait = (_id, signal) => { signals.push(signal); return new Promise(() => {}); };
    const g = await open(w);
    vi.useFakeTimers();
    const result = g.before(move());
    await vi.advanceTimersByTimeAsync(999);
    expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("SESSIONS_NOT_IDLE");
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(w.store.size).toBe(0);
  });
});

describe("unconfirmed moves and delegation", () => {
  const sub = (over: object = {}) => call("subagent", {}, over);
  const moving = async (kids: string[] = []) => {
    const w = world();
    w.addWorktree(); w.addWorktree("/p/.wt/second");
    for (const k of kids) w.session(k, P, SELF);
    const g = await open(w);
    const m = move();
    expect(await g.before(m)).toBeUndefined();
    return { w, g, m };
  };
  it("does nothing without a move", async () => {
    expect(await (await open(world())).delegation(sub())).toBeUndefined();
  });
  it("resumes only once self, Location and every descendant arrived", async () => {
    const { w, g } = await moving(["a", "b"]);
    expect(await g.delegation(sub())).toBe("MOVE_UNCONFIRMED");
    const there = await open(w, { directory: WT });
    expect(await there.delegation(sub())).toBe("MOVE_UNCONFIRMED");
    w.place(SELF, WT);
    expect(await there.delegation(sub())).toBe("MOVE_UNCONFIRMED");
    w.place("a", WT);
    expect(await there.delegation(sub())).toBe("MOVE_UNCONFIRMED");
    w.place("b", WT);
    expect(await g.delegation(sub()), "the old Location never confirms").toBe("MOVE_UNCONFIRMED");
    expect(await there.delegation(sub())).toBeUndefined();
    expect(w.store.size).toBe(0);
  });
  it("a child left behind that was not recorded also blocks", async () => {
    const { w } = await moving();
    w.place(SELF, WT); w.session("late", P, SELF);
    expect(await (await open(w, { directory: WT })).delegation(sub())).toBe("MOVE_UNCONFIRMED");
  });
  it("a deleted descendant is ignored; an unreadable one is not", async () => {
    const { w } = await moving(["a"]);
    w.place(SELF, WT); w.sessions.delete("a");
    const broken = await open(w, { directory: WT, port: { session: async (id) => { if (id === "a") throw new Error("x"); return w.sessions.get(id); } } });
    expect(await broken.delegation(sub())).toBe("CHECK_FAILED");
    expect(await (await open(w, { directory: WT })).delegation(sub())).toBeUndefined();
  });
  it("reports a partial failure in the move's result", async () => {
    const { w, g, m } = await moving(["a", "b"]);
    w.place("a", WT);
    const e = done(m, { directory: WT });
    await g.after(e);
    expect(text(e)).toMatch(/PARTIAL.*1 of 2/s);
    const ok = await moving(["a"]);
    ok.w.place("a", WT);
    const fine = done(ok.m, { directory: WT });
    await ok.g.after(fine);
    expect(text(fine)).toBe("ok");
  });
  it("a child that appeared after the check and stayed behind makes the result partial", async () => {
    const { w, g, m } = await moving(["a"]);
    w.session("late", P, SELF);
    w.place("a", WT); w.place(SELF, WT);
    const e = done(m, { directory: WT });
    await g.after(e);
    expect(text(e)).toMatch(/PARTIAL: 1 of 2 /);
    const there = await open(w, { directory: WT });
    expect(await there.delegation(sub())).toBe("MOVE_UNCONFIRMED");
    w.place("late", WT);
    const again = move();
    expect(await there.before(again)).toBeUndefined();
    const fine = done(again, { directory: WT });
    await there.after(fine);
    expect(text(fine), "children at the target are not left behind").toBe("ok");
  });
  it("a retry that cannot bring a left child along is not shown as a success", async () => {
    const { w, g, m } = await moving(["a", "b"]);
    w.place(SELF, WT); w.place("b", WT);
    await g.after(done(m, { directory: WT }));
    const there = await open(w, { directory: WT });
    for (let i = 0; i < 2; i++) { // the host moves only the children at the session's own place: "a" stays
      const again = move();
      expect(await there.before(again)).toBeUndefined();
      const e = done(again, { directory: WT });
      await there.after(e);
      expect(text(e)).toMatch(/PARTIAL: 1 of 2 .*repeating.*does not.*Human Owner/s);
      expect(text(e)).not.toContain("ok");
      expect(await there.delegation(sub())).toBe("MOVE_UNCONFIRMED");
    }
    expect(w.store.size, "every record is kept").toBe(3);
    w.place("a", WT);
    const last = move();
    expect(await there.before(last)).toBeUndefined();
    const fine = done(last, { directory: WT });
    await there.after(fine);
    expect(text(fine)).toBe("ok");
    expect(await there.delegation(sub())).toBeUndefined();
  });
  it("a retry before the session moved still works, and an unreadable earlier record is no success", async () => {
    const { w, g, m } = await moving(["a"]);
    await g.after(failed(m));
    const again = move();
    expect(await g.before(again)).toBeUndefined();
    w.place("a", WT);
    const e = done(again, { directory: WT });
    await g.after(e);
    expect(text(e)).toBe("ok");
    const third = move();
    expect(await g.before(third)).toBeUndefined();
    w.store.set([...w.store.keys()][0]!, { broken: true });
    const broken = done(third, { directory: WT });
    await g.after(broken);
    expect(text(broken)).toMatch(/PARTIAL.*could not be confirmed/s);
  });
  it("only the same target can be retried, and earlier descendants stay recorded", async () => {
    const { w, g, m } = await moving(["a"]);
    await g.after(failed(m));
    expect(await g.delegation(sub()), "an error does not prove that nothing moves").toBe("MOVE_UNCONFIRMED");
    expect(await g.before(move("/p/.wt/second"))).toBe("MOVE_UNCONFIRMED");
    w.place("a", "/p/.wt/second");
    expect(await g.before(move())).toBeUndefined();
    w.place(SELF, WT);
    const there = await open(w, { directory: WT });
    expect(await there.delegation(sub())).toBe("MOVE_UNCONFIRMED");
    w.place("a", WT);
    expect(await there.delegation(sub())).toBeUndefined();
    expect(await there.before(move("/p/.wt/second")), "confirmed: a new target is fine").toBeUndefined();
  });
  it("two moves in one response cannot both be accepted for different targets", async () => {
    const w = world();
    w.addWorktree(); w.addWorktree("/p/.wt/second");
    const [a, b] = [await open(w), await open(w)];
    const r = await Promise.all([a.before(move()), b.before(move("/p/.wt/second"))]);
    expect(r.filter((x) => x === undefined).length).toBeLessThanOrEqual(1);
  });
  it("a delegation started in the same response blocks the move until it settled", async () => {
    const w = world();
    w.addWorktree();
    const g = await open(w);
    const s = sub({ messageID: "m" });
    expect(await g.delegation(s)).toBeUndefined();
    expect(await g.before(call(MOVE, { directory: WT }, { messageID: "m" }))).toBe("SESSIONS_NOT_IDLE");
    await g.after(done(s, {}));
    expect(await g.before(call(MOVE, { directory: WT }, { messageID: "m" }))).toBeUndefined();
  });
  it("a storage failure or a malformed record refuses delegation", async () => {
    const w = world();
    w.store.set(`move/${SELF}/x`, { target: 1 });
    expect(await (await open(w)).delegation(sub())).toBe("MOVE_UNCONFIRMED");
    const g = await open(world(), { port: { storage: { set: async () => {}, remove: async () => {}, scan: async () => { throw new Error("x"); } } } });
    expect(await g.delegation(sub())).toBe("CHECK_FAILED");
  });
});

describe("guard wiring", () => {
  const resolved = (grant: boolean) => {
    const worktree = { projects: [{ root: P, directory: ".wt" }], plugins: [{ type: "local", path: "/obs" }] };
    const r = parsePolicyV3({ version: 3, agents: { [ID]: grant ? { worktree } : {} } });
    if (!r.ok) throw new Error(r.error);
    return r.policy;
  };
  const spy = (reason?: string) => ({ before: vi.fn(async () => reason as never), after: vi.fn(async () => {}), delegation: vi.fn(async () => reason as never) });
  const deps = (worktree: GuardDeps["worktree"], o: { grant?: boolean; state?: string } = {}): GuardDeps => ({
    state: () => (o.state ?? "VERIFIED") as never, status: async () => ({ state: (o.state ?? "VERIFIED") as never }),
    sessionAgent: async () => ({ ok: true, agent: undefined }), policy: resolved(o.grant ?? true), worktree,
  });
  const delegate = (agent = ID) => call("subagent", { agent: "freedom/kira" }, { agent, info: undefined });

  it("names the reason and asks only after the policy allowed the tool", async () => {
    const w = spy("NAME_INVALID");
    await expect(onExecuteBefore(create(), deps(w))).rejects.toThrow("FREEDOM_GUARD_BLOCKED: freedom/murrue may not use tool opencode_worktree_create: NAME_INVALID");
    const off = spy();
    await expect(onExecuteBefore(create(), deps(off, { grant: false }))).rejects.toThrow(/may not use tool/);
    for (const tool of ["opencode_worktree_remove", "opencode_session_rename", "shell", "edit", "write", "execute"]) {
      await expect(onExecuteBefore(call(tool), deps(off)), tool).rejects.toThrow(/may not use tool/);
    }
    expect(off.before).not.toHaveBeenCalled();
    const ok = spy();
    await expect(onExecuteBefore(create(), deps(ok))).resolves.toBeUndefined();
    expect(ok.before).toHaveBeenCalledTimes(1);
  });
  it("refuses an unverified Murrue, a missing checker, and a tool that borrows a worktree permission", async () => {
    for (const state of ["UNKNOWN", "MISSING", "UNRESOLVED", "COLLIDED_PENDING"]) {
      const w = spy();
      await expect(onExecuteBefore(create(), deps(w, { state }))).rejects.toThrow("AGENT_UNVERIFIED");
      expect(w.before).not.toHaveBeenCalled();
    }
    await expect(onExecuteBefore(create(), deps(undefined))).rejects.toThrow("CHECK_FAILED");
    const w = spy("TOOL_UNVERIFIED");
    await expect(onExecuteBefore(call("other", {}, { info: { options: { permission: CREATE } } }), deps(w))).rejects.toThrow("TOOL_UNVERIFIED");
  });
  it("gates Murrue's delegation and nobody else's calls", async () => {
    const w = spy("MOVE_UNCONFIRMED");
    await expect(onExecuteBefore(delegate(), deps(w))).rejects.toThrow("freedom/murrue may not use tool subagent: MOVE_UNCONFIRMED");
    await onExecuteBefore(call("glob", {}, { info: undefined }), deps(w));
    await onExecuteBefore(delegate("build"), deps(w));
    await onExecuteBefore(call(CREATE, {}, { agent: "build" }), deps(w));
    await expect(onExecuteBefore(call(CREATE, {}, { agent: "freedom/kira" }), deps(w))).rejects.toThrow();
    expect(w.delegation).toHaveBeenCalledTimes(1);
    expect(w.before).not.toHaveBeenCalled();
  });
  it("installs, starts and withdraws the after hook with the others", async () => {
    const order: string[] = [];
    const reg = (n: string) => async () => { order.push(n); return { dispose: async () => { order.push(`-${n}`); } }; };
    const port = { permissionHook: reg("evaluate"), toolHook: reg("before"), sessionAgent: async () => ({ ok: true as const, agent: undefined }) };
    const registry = { state: () => "VERIFIED" as const };
    const guard = { ...spy(), start: () => { order.push("start"); }, stop: () => { order.push("stop"); } };
    const ok = await installGuard(port, registry, resolved(true), undefined, undefined, { guard, port: { afterHook: reg("after") } });
    expect(order).toEqual(["evaluate", "before", "after", "start"]);
    if (!ok.ok) throw new Error();
    for (const r of ok.registrations) await r.dispose();
    expect([...order.slice(4)].sort()).toEqual(["-after", "-before", "-evaluate", "stop"]);
    order.length = 0;
    const bad = await installGuard(port, registry, resolved(true), undefined, undefined, { guard, port: { afterHook: async () => { throw new Error("no"); } } });
    expect(bad).toEqual({ ok: false, error: "no", residual: 0 });
    expect(order.sort()).toEqual(["-before", "-evaluate", "before", "evaluate"]);
  });
});

describe("createWorktreePort", () => {
  const ctx = (over: object) => createWorktreePort({ app: { version: "2.5.1" }, location: { directory: P, project: { id: "prj", directory: P, canonical: P } }, ...over } as never);
  const kid = (i: number, directory = P) => ({ id: `k${i}`, parentID: SELF, location: { directory } });
  it("reads every page of children and storage", async () => {
    const list = vi.fn(async (i: { cursor?: string }) => (i.cursor ? { data: [kid(3)], cursor: {} } : { data: [kid(1), kid(2)], cursor: { next: "c" } }));
    expect(await ctx({ session: { list } }).children(SELF, P)).toEqual(["k1", "k2", "k3"]);
    // The pinned host ends a listing with null, and gives a next cursor for every page that has an entry.
    const real = vi.fn(async (i: { cursor?: string }) => (i.cursor ? { data: [], cursor: { previous: null, next: null } } : { data: [kid(1)], cursor: { previous: "p", next: "n" } }));
    expect(await ctx({ session: { list: real } }).children(SELF, P)).toEqual(["k1"]);
    expect(real).toHaveBeenCalledTimes(2);
    const scan = vi.fn(async (i: { after?: string }) => (i.after ? { entries: [{ key: "a/2", value: 2 }] } : { entries: [{ key: "a/1", value: 1 }], next: "a/1" }));
    expect(await ctx({ storage: { scan } }).storage.scan("a/")).toEqual([{ key: "a/1", value: 1 }, { key: "a/2", value: 2 }]);
  });
  it("rejects a listing that ignored the filter, never ends, or is malformed", async () => {
    for (const out of [{ data: [kid(1, "/q")], cursor: {} }, { data: [kid(1)], cursor: { next: "again" } }, [], { data: [] }]) {
      await expect(ctx({ session: { list: async () => out } }).children(SELF, P)).rejects.toThrow();
    }
    await expect(ctx({ plugin: { list: async () => ({ data: [{ source: { type: "new" }, state: { status: "active" } }] }) } }).plugins()).rejects.toThrow();
  });
  it("tells an absent session from a failed read", async () => {
    await expect(ctx({ session: { get: async () => { throw new Error("x"); } } }).session("s")).rejects.toThrow();
    expect(await ctx({ session: { get: async () => { throw { _tag: "Session.NotFoundError" }; } } }).session("s")).toBeUndefined();
  });
});
