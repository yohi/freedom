/**
 * Host observations for the `documents` opt-in of Athrun and Lacus (OpenCode v2.5.1, scripted mock LLM). The mock issues the
 * tool calls: this shows what the host and Freedom let happen, never that a real model would choose them.
 * Opt-in (FREEDOM_INTEGRATION=1). Results: `v3-documents-results.json` in the evidence directory.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { caseOf, runV3, type HostApi, type Pending, type RunPaths, type V3Call, type V3Case, type V3Options, type V3Run } from "./v3-run.js";
import { initializeV3Suite } from "./v3-test-setup.js";
import { announce, at, CREATE, DIRECT, errors, git, grant, HOST_RULES, ID, ignorePlacement, LIST, MOVE, one, parts, PLACE, settle, statuses, summary, where } from "./v3-worktree-support.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });

const A = "freedom/athrun", L = "freedom/lacus", KIRA = "freedom/kira";
const S = "docs/superpowers/specs", P = "docs/superpowers/plans";
const OLD = `${S}/2027-01-01-old-design.md`, SWAP = `${S}/2027-01-01-swap-design.md`;
const write = (file: string): V3Call => ({ tool: "write", args: { path: file, content: "WRITTEN\n" } });
const patch = (body: string): V3Call => ({ tool: "patch", args: { patchText: `*** Begin Patch\n${body}\n*** End Patch` } });
const c = (id: string, agent: string, step: V3Call, pending?: Pending): V3Case => ({ id, agent, steps: [step], waitMs: 20_000, ...(pending ? { pending } : {}) });
const ask = (decision: Pending["decision"], link?: Pending["link"]): Pending => ({ marker: "never", decision, ...(link ? { link } : {}) });
const documents = (p: RunPaths, over: object = {}) => ({ projects: [p.repo], plugins: grant(p).plugins, ...over });
const policy = (agents: object) => ({ policy: { version: 3, agents } });
const both = (p: RunPaths) => policy({ [A]: { documents: documents(p) }, [L]: { documents: documents(p) }, [ID]: {} });

const prepare = (p: RunPaths): void => {
  const file = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(p.repo, name)), { recursive: true });
    fs.writeFileSync(path.join(p.repo, name), text);
  };
  for (const f of ["src/app.md", "src/hard.md"]) file(f, "PRODUCT\n");
  for (const f of [OLD, SWAP, `${S}/2027-01-01-gone-design.md`]) file(f, "OLD\n");
  fs.mkdirSync(path.join(p.root, "tmp/outside"), { recursive: true });
  fs.symlinkSync("../../../src/app.md", path.join(p.repo, S, "2027-01-01-link-design.md"));
  fs.symlinkSync(path.join(p.root, "tmp/outside"), path.join(p.repo, S, "out"));
  fs.linkSync(path.join(p.repo, "src/hard.md"), path.join(p.repo, S, "2027-01-01-hard-design.md"));
  git(p.repo, "add", "-A");
  git(p.repo, "commit", "-q", "-m", "fixture");
};

describe.skipIf(!ENABLED)("v3 host: specialist documents", () => {
  let evidence = "";
  let tarball = "";
  const results: Record<string, unknown> = {};
  beforeAll(() => {
    ({ evidence, tarball } = initializeV3Suite("documents"));
  });
  afterAll(() => {
    if (evidence) fs.writeFileSync(path.join(evidence, "v3-documents-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  });

  /** Runs the cases, and returns what Git sees as changed, with contents, next to the run. */
  const go = async (name: string, o: Partial<V3Options> & Pick<V3Options, "cases">): Promise<V3Run & { changed: Record<string, string>; outside: string[]; saved: unknown }> => {
    const changed: Record<string, string> = {};
    let outside: string[] = [];
    let saved: unknown;
    const run = await runV3(`documents-${name}`, evidence, tarball, {
      freedom: both, permissions: HOST_RULES, agents: DIRECT, prepare, ...o,
      afterCases: async (h: HostApi) => {
        for (const line of git(h.repo, "status", "--porcelain=v1", "-uall", "--ignored").split("\n").filter(Boolean)) {
          const file = line.trim().replace(/^\S+\s+/, "");
          const full = path.join(h.repo, file);
          const stat = fs.lstatSync(full, { throwIfNoEntry: false });
          changed[file] = stat === undefined ? "MISSING" : stat.isSymbolicLink() ? "LINK" : stat.isFile() ? fs.readFileSync(full, "utf8").trim() : "DIRECTORY";
        }
        outside = [...fs.readdirSync(path.join(h.root, "tmp/outside")), ...fs.readdirSync(h.root).filter((f) => f.endsWith(".md")), ...fs.readdirSync(path.join(h.repo, ".git/hooks")).filter((f) => f.endsWith(".md"))];
        await o.afterCases?.(h);
        saved = await h.api("GET", "/api/permission/saved"); // last: `afterCases` may answer requests too
      },
    });
    results[name] = { ...summary(run), changed, outside, saved, offered: run.modelTools, pending: run.obs.cases.filter((x) => x.pending !== undefined || x.pendingView !== undefined).map((x) => [x.id, x.pendingView, x.reply]) };
    if (process.env.FREEDOM_DEBUG) console.log(name, JSON.stringify(results[name], null, 1));
    return Object.assign(run, { changed, outside, saved });
  };
  const nothingSaved = (saved: unknown) => expect(saved).toMatchObject({ data: [] });

  it("write: own new documents, approved amendments, and nothing else", async () => {
    const run = await go("write", {
      cases: (p) => [
        c("design", A, write(`${S}/2027-01-02-new-design.md`)),
        c("design-absolute", A, write(`${p.repo}/${S}/2027-01-02-abs-design.md`)),
        c("plan", L, write(`${P}/2027-01-02-new.md`)),
        c("reject", A, write(OLD), ask("reject")),
        c("always", A, write(OLD), ask("always")),
        c("asks-again", A, { tool: "edit", args: { path: OLD, oldString: "WRITTEN", newString: "EDITED" } }, ask("once")),
        c("no-match", A, { tool: "edit", args: { path: OLD, oldString: "ABSENT", newString: "x" } }),
        c("swapped", A, write(SWAP), ask("once", { path: SWAP, target: "../../../src/app.md" })),
        c("others-document", L, write(`${S}/2027-01-02-lacus-design.md`)),
        c("product", A, write("src/new.md")), c("config", A, write("opencode.json")), c("git", A, write(".git/hooks/x.md")),
        c("traversal", A, write(`${S}/../../../src/trav.md`)), c("outside", A, write(`${p.root}/abs.md`)),
        c("link", A, write(`${S}/2027-01-01-link-design.md`)), c("link-directory", A, write(`${S}/out/2027-01-02-x-design.md`)), c("hard-link", A, write(`${S}/2027-01-01-hard-design.md`)),
        c("shell", A, { tool: "shell", args: { command: "echo x > src/shell.md" } }),
        c("murrue", ID, write(`${S}/2027-01-02-murrue-design.md`)), c("murrue-shell", ID, { tool: "shell", args: { command: "echo x > src/shell.md" } }),
        c("andrew", "freedom/andrew", write(`${S}/2027-01-02-andrew-design.md`)),
        c("kira", KIRA, write("src/kira.md")),
      ],
    });
    for (const id of ["design", "design-absolute", "plan", "always", "asks-again", "kira"]) expect(statuses(run, id), id).toEqual(["completed"]);
    for (const id of ["design", "design-absolute", "plan", "kira"]) expect(caseOf(run, id)!.pendingView, id).toBeUndefined();
    for (const id of ["reject", "always", "asks-again", "swapped"]) {
      const view = caseOf(run, id)!;
      expect(view.pendingView, id).toMatchObject({ action: "edit", save: null, files: ["modified"], required: true });
      expect(view.reply.ok, id).toBe(true);
    }
    const refused: Record<string, string> = {
      reject: "NOT_APPROVED", "no-match": "CHANGE_UNKNOWN", swapped: "TARGET_NOT_REGULAR", "others-document": "PATH_NOT_ALLOWED", product: "PATH_NOT_ALLOWED", config: "PATH_NOT_ALLOWED",
      git: "PATH_NOT_ALLOWED", traversal: "PATH_NOT_ALLOWED", outside: "", link: "TARGET_NOT_REGULAR", "link-directory": "PATH_NOT_ALLOWED", "hard-link": "TARGET_NOT_REGULAR",
      shell: "may not use tool shell", murrue: "may not use tool write", "murrue-shell": "may not use tool shell", andrew: "may not use tool write",
    };
    for (const [id, reason] of Object.entries(refused)) {
      expect(statuses(run, id), id).toEqual(["error"]);
      expect(errors(run, id)[0], id).toContain(reason);
    }
    expect(errors(run, "reject")[0]).toContain("v3 targeted test: rejected");
    expect(run.changed).toEqual({
      [`${S}/2027-01-02-new-design.md`]: "WRITTEN", [`${S}/2027-01-02-abs-design.md`]: "WRITTEN", [`${P}/2027-01-02-new.md`]: "WRITTEN",
      [OLD]: "EDITED", [SWAP]: "LINK", "src/kira.md": "WRITTEN",
    });
    expect(run.outside).toEqual([]);
    nothingSaved(run.saved);
  });

  it("patch, as offered to GPT models: one own document at a time", async () => {
    const add = (f: string) => `*** Add File: ${f}\n+WRITTEN`;
    const update = (f: string, text = "OLD") => `*** Update File: ${f}\n@@\n-${text}\n+WRITTEN`;
    const run = await go("patch", {
      modelID: "gpt-6-scripted",
      cases: () => [
        c("add", A, patch(add(`${S}/2027-01-02-p-design.md`))), c("plan", L, patch(add(`${P}/2027-01-02-p.md`))),
        c("update", A, patch(update(OLD)), ask("once")), c("update-rejected", A, patch(update(SWAP)), ask("reject")),
        c("add-over", A, patch(add(SWAP))),
        c("two", A, patch(`${add(`${S}/2027-01-02-q-design.md`)}\n${add(`${S}/2027-01-02-r-design.md`)}`)),
        c("with-product", A, patch(`${add(`${S}/2027-01-02-m-design.md`)}\n${add("src/multi.md")}`)),
        c("delete", A, patch(`*** Delete File: ${S}/2027-01-01-gone-design.md`)),
        c("move-in", A, patch(`*** Update File: src/app.md\n*** Move to: ${S}/2027-01-02-moved-design.md\n@@\n-PRODUCT\n+WRITTEN`)),
        c("move-out", A, patch(`*** Update File: ${OLD}\n*** Move to: src/out.md\n@@\n-WRITTEN\n+MOVED`)),
        c("product", A, patch(update("src/app.md", "PRODUCT"))),
      ],
    });
    expect(run.modelTools.add).toContain("patch");
    expect(run.modelTools.add).not.toContain("write");
    for (const id of ["add", "plan", "update"]) expect(statuses(run, id), id).toEqual(["completed"]);
    for (const id of ["update", "update-rejected"]) expect(caseOf(run, id)!.pendingView, id).toMatchObject({ action: "edit", save: null });
    for (const id of ["update-rejected", "add-over", "two", "with-product", "delete", "move-in", "move-out", "product"]) {
      expect(statuses(run, id), id).toEqual(["error"]);
      expect(errors(run, id)[0], id).toMatch(/NOT_APPROVED|CHANGE_NOT_ALLOWED|PATH_NOT_ALLOWED/);
    }
    expect(run.changed).toEqual({ [`${S}/2027-01-02-p-design.md`]: "WRITTEN", [`${P}/2027-01-02-p.md`]: "WRITTEN", [OLD]: "WRITTEN" });
    nothingSaved(run.saved);
  });

  it("in a worktree Murrue made: the authors save there, without Kira", async () => {
    const delegate = (agent: string, ...steps: V3Call[]): V3Call => ({ tool: "subagent", args: { agent, description: "step", prompt: `PLAN: ${JSON.stringify(steps)}` } });
    const run = await go("worktree", {
      freedom: (p) => policy({ [A]: { documents: documents(p) }, [L]: { documents: documents(p) }, [ID]: { worktree: grant(p) } }),
      worktreeDirectory: PLACE,
      prepare: (p) => { prepare(p); ignorePlacement(p); },
      beforeCases: announce,
      cases: (p) => [one("flow", LIST, CREATE(), MOVE(at(p)),
        delegate(A, write(`${S}/2027-01-02-wt-design.md`), write("src/wt.md"), write(`${p.repo}/${S}/2027-01-02-main-design.md`)), settle(),
        delegate(L, write(`${P}/2027-01-02-wt.md`), write(`${S}/2027-01-02-wt-design.md`)), settle())],
    });
    expect(statuses(run, "flow")).toEqual(Array(7).fill("completed"));
    expect(where(run, "flow")).toBe(at(run.paths));
    const wt = `${PLACE}/work`;
    expect(fs.existsSync(run.paths.repo)).toBe(false); // the run root is gone: judge the recorded files
    for (const f of [`${S}/2027-01-02-wt-design.md`, `${P}/2027-01-02-wt.md`]) expect(run.files).toContain(`repo/${wt}/${f}`);
    expect(run.files.filter((f) => /src\/wt\.md|main-design/.test(f))).toEqual([]);
    expect(Object.keys(run.changed)).toEqual([`${wt}/`]);
    expect(parts(run, "flow").filter((x) => x.name === "subagent")).toHaveLength(2);
  });

  // F-030-01. The host evaluates `edit` after it read the file and built the preview. A test plugin ahead of Freedom changes
  // the file right then, once per document, as another process could.
  it.each([["write and edit", "scripted"], ["patch", "gpt-6-scripted"]])("a document that changed after the host read it is not overwritten: %s", async (name, modelID) => {
    const doc = (topic: string) => `${S}/2027-01-01-${topic}-design.md`;
    const [replaced, edited, removed, appeared, twice] = ["replaced", "edited", "removed", "appeared", "twice"].map(doc) as [string, string, string, string, string];
    const NEW = `${S}/2027-01-02-new-design.md`;
    const edit = (file: string, from: string, to: string): V3Call =>
      modelID === "scripted" ? { tool: "edit", args: { path: file, oldString: from, newString: to } } : patch(`*** Update File: ${file}\n@@\n-${from}\n+${to}`);
    const save = (file: string, exists: boolean): V3Call => (modelID === "scripted" ? write(file) : exists ? edit(file, "OLD", "WRITTEN") : patch(`*** Add File: ${file}\n+WRITTEN`));
    const racer = (p: RunPaths) => path.join(p.root, "plugins/racer");
    const listed = (p: RunPaths) => ({ projects: [p.repo], plugins: [p.observerDir, racer(p), path.join(p.root, "pkg/package")].map((at) => ({ type: "local", path: at })) });
    const run = await go(`race-${modelID}`, {
      modelID, freedom: null,
      prepare: (p) => {
        for (const file of [replaced, edited, removed, twice]) {
          fs.mkdirSync(path.dirname(path.join(p.repo, file)), { recursive: true });
          fs.writeFileSync(path.join(p.repo, file), file === twice ? "ONE\nTWO\n" : "OLD\n");
        }
        prepare(p);
        fs.mkdirSync(path.join(p.root, "pkg"));
        execFileSync("/usr/bin/tar", ["-xzf", tarball, "-C", path.join(p.root, "pkg")]);
        fs.mkdirSync(racer(p), { recursive: true });
        fs.writeFileSync(path.join(racer(p), "server.js"), `import fs from "node:fs"
export default { id: "freedom.racer", async setup(ctx) {
  const changes = { ...ctx.options.changes }
  await ctx.permission.hook("evaluate", (event) => {
    const change = event.action === "edit" ? changes[event.resources[0]] : undefined
    if (change === undefined) return
    delete changes[event.resources[0]]
    const file = ctx.options.repo + "/" + event.resources[0]
    if (change === "remove") fs.rmSync(file)
    else fs.writeFileSync(file, "CONCURRENT\\n")
  })
} }
`);
      },
      plugins: (p) => [
        { package: racer(p), options: { repo: p.repo, changes: { [replaced]: "replace", [edited]: "replace", [removed]: "remove", [appeared]: "replace" } } },
        { package: path.join(p.root, "pkg/package"), options: policy({ [A]: { documents: listed(p) }, [L]: {}, [ID]: {} }) },
      ],
      cases: () => [
        c("replaced", A, save(replaced, true), ask("once")), c("edited", A, edit(edited, "OLD", "WRITTEN"), ask("once")), c("removed", A, save(removed, true)),
        c("appeared", A, save(appeared, false)), c("new", A, save(NEW, false)), c("amend", A, save(OLD, true), ask("once")),
        { ...c("twice", A, write("")), steps: [{ tools: [edit(twice, "ONE", "1"), edit(twice, "TWO", "2")] }], pending: ask("once") },
      ],
    });
    for (const id of ["new", "amend"]) expect(statuses(run, id), id).toEqual(["completed"]);
    for (const id of ["replaced", "edited", "removed", "appeared"]) {
      expect(statuses(run, id), id).toEqual(["error"]);
      expect(errors(run, id)[0], id).toContain(id === "appeared" ? "CHANGE_NOT_ALLOWED" : "TARGET_CHANGED");
      expect(caseOf(run, id)!.pendingView, id).toBeUndefined(); // nobody is asked about a preview that is not true
    }
    expect(statuses(run, "twice").filter((s) => s === "completed")).toHaveLength(1); // the second was made from the same state as the first
    expect(errors(run, "twice").join("")).toContain("TARGET_CHANGED");
    expect(["1\nTWO", "ONE\n2"]).toContain(run.changed[twice]);
    expect({ ...run.changed, [twice]: "" }).toEqual({
      [replaced]: "CONCURRENT", [edited]: "CONCURRENT", [appeared]: "CONCURRENT", [removed]: "MISSING", [NEW]: "WRITTEN", [OLD]: "WRITTEN", [twice]: "",
    });
    nothingSaved(run.saved);
  });

  it("with a formatter: refused, and its command never runs for them", async () => {
    const run = await go("formatter", {
      formatter: { mark: { command: ["/bin/sh", "-c", "echo ran >> formatted.log"], extensions: [".md"] } },
      cases: () => [c("design", A, write(`${S}/2027-01-02-new-design.md`)), c("amend", A, write(OLD)), c("control", KIRA, write("src/kira.md"))],
    });
    for (const id of ["design", "amend"]) expect(errors(run, id)[0], id).toContain("FORMATTER_POSSIBLE");
    expect(statuses(run, "control")).toEqual(["completed"]);
    expect(run.changed).toEqual({ "formatted.log": "ran", "src/kira.md": "WRITTEN" }); // once, for Kira
  });

  it("automatic approval (`opencode run --auto`) does not approve a change to an existing document", async () => {
    const plan = (step: V3Call) => `PLAN: ${JSON.stringify([step])}`;
    const after: Record<string, string> = {};
    const out: Record<string, { code: number; output: string }> = {};
    const auto = (h: HostApi, agent: string, step: V3Call) => h.cli("run", "--auto", "--agent", agent, "--model", "mock/scripted", plan(step));
    const run = await go("auto", {
      permissions: HOST_RULES.filter((r) => r.action !== "shell"), // `* ask`: Kira's shell asks
      cases: () => [c("ready", KIRA, settle(0))],
      afterCases: async (h) => {
        out.control = await auto(h, KIRA, { tool: "shell", args: { command: "echo approved > src/auto.txt" } });
        out.amend = await auto(h, A, write(OLD));
        out.amendPlan = await auto(h, L, write(`${P}/2027-01-01-old.md`));
        out.create = await auto(h, A, write(`${S}/2027-01-02-new-design.md`));
        for (const line of git(h.repo, "status", "--porcelain=v1", "-uall").split("\n").filter(Boolean)) after[line.trim().replace(/^\S+\s+/, "")] = fs.readFileSync(path.join(h.repo, line.trim().replace(/^\S+\s+/, "")), "utf8").trim();
      },
      prepare: (p) => {
        fs.mkdirSync(path.join(p.repo, P), { recursive: true });
        fs.writeFileSync(path.join(p.repo, P, "2027-01-01-old.md"), "OLD\n");
        prepare(p);
      },
    });
    results["auto"] = { ...(results["auto"] as object), out, after };
    expect(out.control!.output).not.toContain("auto-rejecting");
    for (const id of ["amend", "amendPlan"]) expect(out[id]!.output, id).toMatch(/permission requested: edit .*auto-rejecting/);
    expect(after).toEqual({ "src/auto.txt": "approved", [`${S}/2027-01-02-new-design.md`]: "WRITTEN" });
    nothingSaved(run.saved);
  });

  it("keeps the host's deny and ask: global, agent and session rules", async () => {
    const rules = (effect: "ask" | "deny") => [{ action: "edit", resource: "*", effect }];
    const asking = { permissions: [{ action: "*", resource: "*", effect: "ask" as const }, { action: "glob", resource: "*", effect: "allow" as const }] };
    const NEW = `${S}/2027-01-02-new-design.md`;
    const run = await go("host-rules", {
      ...asking, agents: { ...DIRECT, [L]: { permissions: rules("deny") } },
      cases: () => [
        c("global-ask", A, write(NEW)), c("global-ask-existing", A, write(OLD)),
        { ...c("session-deny", A, write(NEW)), permissions: rules("deny") }, c("agent-deny", L, write(`${P}/2027-01-02-new.md`)),
      ],
    });
    for (const id of ["global-ask", "global-ask-existing"]) expect(errors(run, id)[0], id).toContain("ASK_NOT_SUPPORTED");
    for (const id of ["session-deny", "agent-deny"]) {
      expect(statuses(run, id), id).toEqual(["error"]);
      expect(errors(run, id)[0], id).not.toContain("Freedom:"); // the host itself denied it, before any plugin was asked
    }
    expect(run.changed).toEqual({});
    nothingSaved(run.saved);
  });

  it("keeps the Owner's deny and ask in the policy, though the host allows every edit", async () => {
    const run = await go("owner-rules", {
      freedom: (p) => policy({
        [A]: { documents: documents(p), rules: [{ action: "edit", resource: "*", effect: "ask" }] },
        [L]: { documents: documents(p), rules: [{ action: "edit", resource: "*", effect: "deny" }] },
      }),
      cases: () => [c("ask", A, write(`${S}/2027-01-02-new-design.md`)), c("ask-existing", A, write(OLD)), c("deny", L, write(`${P}/2027-01-02-new.md`))],
    });
    for (const id of ["ask", "ask-existing", "deny"]) expect(errors(run, id)[0], id).toContain("may not use tool write");
    expect(run.changed).toEqual({});
  });

  it("without the opt-in, or with a plugin the Owner did not list: read-only", async () => {
    const run = await go("off", {
      freedom: (p) => policy({ [A]: {}, [L]: { documents: documents(p, { plugins: [{ type: "local", path: p.pkgDir }] }) } }),
      cases: () => [c("off", A, write(`${S}/2027-01-02-new-design.md`)), c("unlisted", L, write(`${P}/2027-01-02-new.md`))],
    });
    expect(errors(run, "off")[0]).toContain("may not use tool write");
    expect(errors(run, "unlisted")[0]).toContain("PLUGINS_UNVERIFIED");
    expect(run.changed).toEqual({});
  });
});
