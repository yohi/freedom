import { describe, expect, it } from "vitest";
import { DocumentGuard, type DocumentFs, type Entry } from "../../src/guard/documents.js";
import { installGuard, onEvaluate, onExecuteBefore, type GuardDeps } from "../../src/guard/guard.js";
import type { DocumentPort, EvaluateEvent, ExecuteBeforeEvent } from "../../src/native.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";

const A = "freedom/athrun", L = "freedom/lacus";
const P = "/p", WT = "/p/.wt/work", SPECS = "docs/superpowers/specs", PLANS = "docs/superpowers/plans";
const NEW = `${SPECS}/2027-01-02-new-design.md`, OLD = `${SPECS}/2027-01-01-old-design.md`;
const GRANT = { projects: [P], plugins: [{ type: "local" as const, path: "/obs" }] };
const policy = (() => {
  const documents = { projects: [P], plugins: [{ type: "local", path: "/obs" }] };
  const r = parsePolicyV3({ version: 3, agents: { [A]: { documents }, [L]: { documents }, "freedom/murrue": {} } });
  if (!r.ok) throw new Error(r.error);
  return r.policy;
})();
const dir = (): Entry => ({ type: "directory", links: 2, identity: "d" });
const file = (identity = "f", links = 1): Entry => ({ type: "file", links, identity });

function world(o: { directory?: string; platform?: NodeJS.Platform } = {}) {
  const at = o.directory ?? P;
  const w = {
    at,
    host: { version: "2.5.1", directory: at, projectDirectory: at, projectID: "prj", canonical: P } as DocumentPort["host"] & Record<string, unknown>,
    session: { id: "s", projectID: "prj", directory: at, permissions: [] } as Awaited<ReturnType<DocumentPort["session"]>>,
    plugins: [{ source: { type: "builtin" as const }, active: true, updating: false }, { source: { type: "local" as const, path: "/obs" }, active: true, updating: false }] as Awaited<ReturnType<DocumentPort["plugins"]>>,
    tools: ["read", "write"], integrations: ["anthropic"], git: [P, WT] as string[] | undefined,
    entries: new Map<string, Entry>([["docs", dir()], ["docs/superpowers", dir()], [SPECS, dir()], [OLD, file()]].map(([p, e]) => [`${at}/${p as string}`, e as Entry])),
    config: {} as Record<string, string>, links: new Map<string, string>(),
    asked: [] as Parameters<DocumentPort["approve"]>[0][], saved: [] as unknown[], verified: true, statted: [] as string[],
    /** What the user does while the request is open. */
    answer: async (): Promise<void> => {},
  };
  const fs: DocumentFs = { realpath: (p) => w.links.get(p) ?? p, lstat: (p) => { w.statted.push(p); return w.entries.get(p); }, read: (p) => w.config[p] };
  const port: DocumentPort = {
    get host() { return w.host; },
    session: async () => w.session, plugins: async () => w.plugins, toolNames: async () => w.tools, integrations: async () => w.integrations,
    // The host evaluates the inner request with the same hooks, and prompts only on `ask`.
    approve: async (input) => {
      w.asked.push(input);
      const inner = { ...input, effect: "allow" } as EvaluateEvent;
      await onEvaluate(inner, deps);
      if (inner.effect === "deny") throw new Error(inner.message);
      if (inner.effect === "ask") await w.answer();
    },
  };
  const guard = new DocumentGuard(port, { fs, git: async () => (w.git === undefined ? undefined : { code: 0, stdout: w.git.map((d) => `worktree ${d}\0\0`).join("") }), platform: o.platform ?? "linux", env: {}, home: "/h" });
  const deps: GuardDeps = {
    state: () => "VERIFIED", status: async () => ({ state: w.verified ? "VERIFIED" : "MISMATCH" }) as never,
    sessionAgent: async () => ({ ok: true, agent: undefined }), policy, documents: guard,
  };
  return Object.assign(w, { deps, guard });
}
type World = ReturnType<typeof world>;
let n = 0;
/** What the model sends: `patch` names its file in the patch text only. */
const inputFor = (tool: string, p: string) => (tool === "patch" ? { patchText: `*** Begin Patch\n*** Update File: ${p}\n@@\n-a\n+b\n*** End Patch` } : { path: p });
const before = (tool = "write", over: object = {}): ExecuteBeforeEvent =>
  ({ tool, codemode: false, sessionID: "s", agent: A, messageID: "m", id: `c${++n}`, input: {}, info: { options: tool === "edit" ? {} : { permission: "edit" } }, ...over }) as never;
const evaluation = (call: ExecuteBeforeEvent, resources: string[], over: object = {}): EvaluateEvent => ({
  sessionID: call.sessionID, agent: call.agent, action: "edit", resources, effect: "allow",
  metadata: { files: resources.map((f) => ({ file: f, status: "modified" })) }, source: { type: "tool", messageID: call.messageID, id: call.id }, ...over,
});
/** One whole call as the host runs it. Returns the final effect, or the refusal before the tool ran. */
const save = async (w: World, resource: string | string[], o: { before?: object; evaluate?: object; tool?: string; during?: () => void } = {}): Promise<{ effect: string; message: string }> => {
  const call = before(o.tool, { input: inputFor(o.tool ?? "write", [resource].flat()[0] ?? ""), ...o.before });
  try {
    await onExecuteBefore(call, w.deps);
  } catch (e) {
    return { effect: "blocked", message: (e as Error).message };
  }
  // As the host does: what it reads here decides the status, unless the case says otherwise.
  const files = [resource].flat().map((f) => ({ file: f, status: w.entries.has(`${w.at}/${f}`) ? "modified" : "added" }));
  o.during?.();
  const e = evaluation(call, [resource].flat(), { metadata: { files }, ...o.evaluate });
  await onEvaluate(e, w.deps);
  return { effect: e.effect, message: e.message ?? "" };
};

describe("documents: a new document", () => {
  it.each(["write", "edit", "patch"])("%s is allowed without a prompt, in the main checkout and in a linked worktree", async (tool) => {
    for (const directory of [P, WT]) {
      const w = world({ directory });
      expect(await save(w, NEW, { tool })).toEqual({ effect: "allow", message: "" });
      expect(w.asked).toEqual([]);
    }
  });
  it("its directory may not exist yet", async () => {
    const w = world();
    w.entries.clear();
    expect((await save(w, NEW)).effect).toBe("allow");
  });
  it("Lacus saves plans, and neither agent saves the other's documents", async () => {
    const w = world(), lacus = { before: { agent: L } };
    expect((await save(w, `${PLANS}/2027-01-02-new.md`, lacus)).effect).toBe("allow");
    expect((await save(w, NEW, lacus)).message).toContain("PATH_NOT_ALLOWED");
    expect((await save(w, `${PLANS}/2027-01-02-new-design.md`)).message).toContain("PATH_NOT_ALLOWED");
  });
});

describe("documents: refused targets", () => {
  it.each([
    "src/a.ts", "opencode.json", ".git/hooks/x.md", "AGENTS.md", `${SPECS}/notes.md`, `${SPECS}/2027-01-02-new.md`, `${SPECS}/2027-01-02-New-design.md`,
    `${SPECS}/sub/2027-01-02-new-design.md`, `${SPECS}/../plans/2027-01-02-new-design.md`, `../q/${NEW}`, `/p/${NEW}`, `/etc/x.md`, `./${NEW}`, `${NEW}\n`, "*", "",
  ])("%j", async (resource) => {
    const r = await save(world(), resource);
    expect([r.effect, r.message.includes("PATH_NOT_ALLOWED")]).toEqual(["deny", true]);
  });
  it.each([
    ["two documents", [NEW, `${SPECS}/2027-01-02-other-design.md`], {}], ["a document and a product file", [NEW, "src/a.ts"], {}], ["none", [], {}],
    ["a deletion", [OLD], { metadata: { files: [{ file: OLD, status: "deleted" }] } }],     ["a second target without file data", [NEW, "src/a.ts"], { metadata: { files: [{ file: NEW, status: "added" }] } }],
    ["a second file that is not a target", [NEW], { metadata: { files: [{ file: NEW, status: "added" }, { file: "src/a.ts", status: "added" }] } }],
    ["other file data", [NEW], { metadata: { files: [{ file: "src/a.ts", status: "added" }] } }],
  ])("%s", async (_n, resources, evaluate) => {
    const w = world();
    expect(await save(w, resources as string[], { evaluate })).toMatchObject({ effect: "deny", message: expect.stringContaining("CHANGE_NOT_ALLOWED") });
    expect(w.asked).toEqual([]);
  });
  it.each([
    ["a symbolic link", OLD, { type: "other", links: 1, identity: "l" }], ["a hard link", OLD, file("f", 2)], ["a directory", OLD, dir()],
    ["a linked directory", SPECS, { type: "other", links: 1, identity: "l" }], ["a linked parent", "docs", { type: "other", links: 1, identity: "l" }],
  ] as [string, string, Entry][])("%s", async (_n, at, entry) => {
    const w = world();
    w.entries.set(`${P}/${at}`, entry);
    expect(await save(w, OLD)).toMatchObject({ effect: "deny", message: expect.stringContaining("TARGET_NOT_REGULAR") });
    expect(w.asked).toEqual([]);
  });
});

describe("documents: an existing document", () => {
  it("needs a native approval that offers nothing to save, each time", async () => {
    const w = world();
    for (let i = 1; i <= 2; i++) {
      expect((await save(w, OLD)).effect).toBe("allow");
      expect(w.asked).toHaveLength(i);
    }
    expect(w.asked[0]).toMatchObject({ sessionID: "s", agent: A, action: "edit", resources: [OLD], metadata: { files: [{ file: OLD }] } });
    expect("save" in w.asked[0]!).toBe(false);
  });
  it("asks for an answer no client may give by itself", async () => {
    const w = world();
    await save(w, OLD);
    expect(w.asked[0]!.metadata).toMatchObject({ required: true });
  });
  it("is not overwritten as a new one: the prompt would not show what is lost", async () => {
    const w = world();
    const r = await save(w, OLD, { tool: "patch", evaluate: { metadata: { files: [{ file: OLD, status: "added" }] } } });
    expect(r).toMatchObject({ effect: "deny", message: expect.stringContaining("CHANGE_NOT_ALLOWED") });
    expect(w.asked).toEqual([]);
  });
  it("an edit whose text does not match is refused with a hint to correct it", async () => {
    const r = await save(world(), OLD, { tool: "edit", evaluate: { metadata: undefined } });
    expect(r).toMatchObject({ effect: "deny", message: expect.stringContaining("CHANGE_UNKNOWN") });
    expect(r.message).toContain("correct the call");
    expect(r.message).not.toContain("Do not retry");
  });
  it("is refused when it was not approved, with the user's feedback", async () => {
    const w = world();
    w.answer = async () => { throw Object.assign(new Error("keep section 2"), { name: "Tool.Error" }); };
    const r = await save(w, OLD);
    expect(r.effect).toBe("deny");
    expect(r.message).toContain("NOT_APPROVED");
    expect(r.message).toContain("keep section 2");
  });
  it.each([
    ["swapped for a link", (w: World) => w.entries.set(`${P}/${OLD}`, { type: "other", links: 1, identity: "l" }), "TARGET_NOT_REGULAR"],
    ["its directory swapped for a link", (w: World) => w.entries.set(`${P}/${SPECS}`, { type: "other", links: 1, identity: "l" }), "TARGET_NOT_REGULAR"],
    ["changed by someone else", (w: World) => w.entries.set(`${P}/${OLD}`, file("g")), "TARGET_CHANGED"],
    ["removed", (w: World) => w.entries.delete(`${P}/${OLD}`), "TARGET_CHANGED"],
    ["session moved", (w: World) => { w.session = { ...w.session!, directory: WT }; }, "CONTEXT_MISMATCH"],
    ["agent redefined", (w: World) => { w.verified = false; }, "AGENT_UNVERIFIED"],
    ["formatter added", (w: World) => { w.config[`${P}/opencode.json`] = '{"formatter":true}'; }, "FORMATTER_POSSIBLE"],
  ] as const)("is checked again after the approval: %s", async (_n, change, reason) => {
    const w = world();
    w.answer = async () => { change(w); };
    expect(await save(w, OLD)).toMatchObject({ effect: "deny", message: expect.stringContaining(reason) });
  });
  // F-030-01: the host reads the file, builds the preview, and only then asks.
  const status = (s: string) => ({ metadata: { files: [{ file: OLD, status: s }] } });
  const replace = (w: World) => () => { w.entries.set(`${P}/${OLD}`, file("g")); };
  it.each(["write", "edit", "patch"])("%s: is not approved on a preview of another state", async (tool) => {
    const changed = world();
    expect(await save(changed, OLD, { tool, during: replace(changed) })).toMatchObject({ effect: "deny", message: expect.stringContaining("TARGET_CHANGED") });
    const removed = world();
    expect(await save(removed, OLD, { tool, during: () => { removed.entries.delete(`${P}/${OLD}`); } })).toMatchObject({ effect: "deny", message: expect.stringContaining("TARGET_CHANGED") });
    const appeared = world();
    appeared.entries.delete(`${P}/${OLD}`);
    expect(await save(appeared, OLD, { tool, during: replace(appeared) })).toMatchObject({ effect: "deny", message: expect.stringContaining("CHANGE_NOT_ALLOWED") });
    const appearedEarlier = world(); // after `before`, yet seen by the host
    appearedEarlier.entries.delete(`${P}/${OLD}`);
    expect(await save(appearedEarlier, OLD, { tool, during: replace(appearedEarlier), evaluate: status("modified") })).toMatchObject({ effect: "deny", message: expect.stringContaining("TARGET_CHANGED") });
    for (const w of [changed, removed, appeared, appearedEarlier]) expect(w.asked).toEqual([]);
  });
  // F-030-02: the file system may be a slow or remote one, and the host has not refused the path yet.
  const calling = async (agent: string, tool: string, input: unknown) => {
    const w = world();
    await onExecuteBefore(before(tool, { agent, input }), w.deps);
    return w.statted;
  };
  it.each([
    ["a product file", "src/a.ts"], ["an external path", "/mnt/x/secret"], ["another project", `/q/${OLD}`], ["a path out of the project", `../q/${OLD}`], ["the other agent's document", `${PLANS}/2027-01-01-old.md`],
    ["another name", `${SPECS}/notes.md`], ["a subdirectory", `${SPECS}/sub/2027-01-01-old-design.md`], ["a path that leaves its directory", `${SPECS}/../../../src/a.ts`], ["the directory", SPECS], ["nothing", ""], ["a NUL", `${OLD}\0`],
  ])("the file system is not asked about what the agent may not save: %s", async (_n, p) => {
    for (const tool of ["write", "edit", "patch"]) expect(await calling(A, tool, inputFor(tool, p)), tool).toEqual([]);
  });
  it("its own document is looked up before the host reads it", async () => {
    const own = (file: string) => file.split("/").map((_, i, all) => `${P}/${all.slice(0, i + 1).join("/")}`);
    for (const tool of ["write", "edit", "patch"]) for (const p of [OLD, `${P}/${OLD}`, `./docs/../${OLD}`]) expect(await calling(A, tool, inputFor(tool, p)), `${tool} ${p}`).toEqual(own(OLD));
    const plan = `${PLANS}/2027-01-01-old.md`;
    expect(await calling(L, "write", { path: plan })).toEqual(own(PLANS).slice(0, 3)); // stops at the missing directory
    expect(await calling(L, "write", { path: OLD })).toEqual([]);
  });
  it("says how to go on when the preview is of another state", async () => {
    const w = world();
    expect((await save(w, OLD, { during: replace(w) })).message).toContain("Read it again");
    expect((await save(w, OLD)).effect).toBe("allow");
  });
  it.each([
    ["an absolute path", "write", { path: `${P}/${OLD}` }], ["a path with dots", "edit", { path: `./docs/../${OLD}` }],
  ])("%s names the same document", async (_n, tool, input) => expect((await save(world(), OLD, { tool, before: { input } })).effect).toBe("allow"));
  it.each([
    ["no path", "write", {}], ["another document", "write", { path: NEW }], ["no patch text", "patch", { path: OLD }], ["no input", "edit", undefined],
    ["two files in the patch", "patch", { patchText: `*** Update File: ${OLD}\n*** Update File: ${NEW}` }],
  ])("is refused when the call does not name it: %s", async (_n, tool, input) => {
    const w = world();
    expect(await save(w, OLD, { tool, before: { input } })).toMatchObject({ effect: "deny", message: expect.stringContaining("TARGET_CHANGED") });
    expect(w.asked).toEqual([]);
  });
  it("is refused if the approval request never reached the guard", async () => {
    const w = world();
    const call = before("write", { input: { path: OLD } });
    await onExecuteBefore(call, w.deps);
    w.deps = { ...w.deps, policy: { ...policy } };
    const silent = new DocumentGuard({ ...portOf(w), approve: async () => {} }, ioOf(w));
    await silent.before(call, GRANT, async () => true);
    expect(await silent.evaluate(evaluation(call, [OLD]), A, GRANT, async () => true)).toMatchObject({ effect: "deny", reason: "NOT_APPROVED" });
  });
});
const portOf = (w: World): DocumentPort => (w.guard as unknown as { port: DocumentPort }).port;
const ioOf = (w: World) => (w.guard as unknown as { io: ConstructorParameters<typeof DocumentGuard>[1] }).io;

describe("documents: context", () => {
  it.each([
    ["host version", (w: World) => { w.host = { ...w.host, version: "2.5.2" }; }, "HOST_UNSUPPORTED"],
    ["unknown session", (w: World) => { w.session = undefined; }, "CONTEXT_MISMATCH"],
    ["session elsewhere", (w: World) => { w.session = { ...w.session!, directory: "/q" }; }, "CONTEXT_MISMATCH"],
    ["session of another project", (w: World) => { w.session = { ...w.session!, projectID: "x" }; }, "CONTEXT_MISMATCH"],
    ["remote workspace", (w: World) => { w.host = { ...w.host, workspaceID: "w" }; }, "CONTEXT_MISMATCH"],
    ["started in a subdirectory", (w: World) => { w.host = { ...w.host, projectDirectory: "/" }; }, "CONTEXT_MISMATCH"],
    ["linked checkout path", (w: World) => { w.links.set(P, "/real"); }, "CONTEXT_MISMATCH"],
    ["cd tool", (w: World) => { w.tools.push("cd"); }, "CONTEXT_MISMATCH"],
    ["another project", (w: World) => { w.host = { ...w.host, canonical: "/q" }; }, "PROJECT_NOT_ALLOWED"],
    ["a clone Git does not list", (w: World) => { w.git = ["/p2"]; }, "PROJECT_NOT_ALLOWED"],
    ["Git unavailable", (w: World) => { w.git = undefined; }, "PROJECT_NOT_ALLOWED"],
    ["extra plugin", (w: World) => { w.plugins = [...w.plugins, { source: { type: "local", path: "/late" }, active: true, updating: false }]; }, "PLUGINS_UNVERIFIED"],
    ["formatter", (w: World) => { w.config["/h/.config/opencode/opencode.json"] = '{"formatter":{}}'; }, "FORMATTER_POSSIBLE"],
    ["remote configuration", (w: World) => { w.integrations.push("https://example.com"); }, "FORMATTER_POSSIBLE"],
    ["agent definition", (w: World) => { w.verified = false; }, "AGENT_UNVERIFIED"],
  ] as const)("refuses before the tool runs: %s", async (_n, change, reason) => {
    const w = world();
    change(w);
    expect(await save(w, NEW)).toMatchObject({ effect: "blocked", message: expect.stringContaining(reason) });
  });
  it("refuses another platform", async () => {
    expect(await save(world({ platform: "darwin" }), NEW)).toMatchObject({ effect: "blocked", message: expect.stringContaining("HOST_UNSUPPORTED") });
  });
  it("a formatter seen once stays a refusal", async () => {
    const w = world();
    w.config["/opencode.json"] = '{"formatter":true}';
    await save(w, NEW);
    w.config = {};
    expect((await save(w, NEW)).message).toContain("FORMATTER_POSSIBLE");
  });
  it("a failing host read is a refusal", async () => {
    const w = world();
    Object.defineProperty(w, "plugins", { get: () => { throw new Error("secret detail"); } });
    const r = await save(w, NEW);
    expect(r.effect).toBe("blocked");
    expect(r.message).toContain("CHECK_FAILED");
    expect(r.message).not.toContain("secret");
  });
});

describe("documents: tools and calls", () => {
  it.each([
    ["Code Mode", { before: { codemode: true } }], ["a plugin's write", { before: { info: { options: { permission: "edit", namespace: "x" } } } }],
    ["image_generate", { tool: "image_generate" }], ["opencode_worktree_remove", { tool: "opencode_worktree_remove" }],
    ["shell", { tool: "shell", before: { info: { options: {} } } }], ["execute", { tool: "execute", before: { info: { options: {} } } }],
  ])("blocks %s", async (_n, o) => expect((await save(world(), NEW, o)).effect).toBe("blocked"));
  it("an evaluation needs its own call, once", async () => {
    const w = world();
    const call = before();
    const evaluate = async (e: EvaluateEvent) => { await onEvaluate(e, w.deps); return e.message ?? e.effect; };
    expect(await evaluate(evaluation(call, [NEW]))).toContain("CALL_UNVERIFIED");
    await onExecuteBefore(call, w.deps);
    expect(await evaluate(evaluation(call, [NEW], { agent: L }))).toContain("CALL_UNVERIFIED");
    expect(await evaluate(evaluation(call, [NEW], { source: undefined }))).toContain("CALL_UNVERIFIED");
    expect(await evaluate(evaluation(call, [NEW], { metadata: { files: [{ file: NEW, status: "added" }] } }))).toBe("allow");
    expect(await evaluate(evaluation(call, [NEW]))).toContain("CALL_UNVERIFIED");
  });
  it("never loosens: a received ask or deny does not become allow", async () => {
    for (const effect of ["ask", "deny"]) expect((await save(world(), NEW, { evaluate: { effect } })).effect).toBe("deny");
  });
  it("is refused when the checks are not installed", async () => {
    const w = world();
    w.deps = { ...w.deps, documents: undefined } as never;
    expect((await save(w, NEW)).message).toContain("CHECK_FAILED");
    const e = evaluation(before(), [NEW]);
    await onEvaluate(e, w.deps);
    expect(e.effect).toBe("deny");
  });
  it("leaves the other agents alone", async () => {
    const w = world();
    expect((await save(w, "src/a.ts", { before: { agent: "freedom/kira" } })).effect).toBe("allow");
    for (const agent of ["freedom/andrew", "freedom/murrue"]) expect((await save(w, NEW, { before: { agent } })).effect).toBe("blocked");
    expect((await save(w, "src/a.ts", { before: { agent: "build" } })).effect).toBe("allow");
  });
  it("installGuard hands the checks to both hooks", async () => {
    const w = world();
    let evaluate!: (e: EvaluateEvent) => Promise<void>, execute!: (e: ExecuteBeforeEvent) => Promise<void>;
    const reg = { dispose: async () => {} };
    await installGuard(
      { permissionHook: async (cb) => { evaluate = cb; return reg; }, toolHook: async (cb) => { execute = cb; return reg; }, sessionAgent: w.deps.sessionAgent },
      w.deps, policy, undefined, undefined, undefined, w.guard,
    );
    const call = before();
    await execute(call);
    const e = evaluation(call, ["src/a.ts"]);
    await evaluate(e);
    expect(e.effect).toBe("deny");
  });
});
