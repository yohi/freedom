/**
 * Host observations for Murrue's opt-in Worktree capability (OpenCode v2.5.1, scripted mock LLM). The mock issues the tool
 * calls: this shows that the native operations and Freedom's checks work together, never that a real model would choose them.
 * Opt-in (FREEDOM_INTEGRATION=1). Results: `v3-worktree-results.json` in the evidence directory.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { caseOf, runV3, toolParts, type Rule, type V3Options, type V3Run } from "./v3-run.js";
import { initializeV3Suite } from "./v3-test-setup.js";
import { allow, deny, LIST, CREATE, MOVE, TOOLS, git, ignorePlacement, announce, ID, PLACE, at, base, write, kira, settle, one, parts, statuses, errors, where, childDirs, summary } from "./v3-worktree-support.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });

describe.skipIf(!ENABLED)("v3 host: worktree capability", () => {
  let evidence = "";
  let tarball = "";
  const results: Record<string, unknown> = {};
  beforeAll(() => {
    ({ evidence, tarball } = initializeV3Suite("worktree"));
  });
  afterAll(() => {
    if (evidence) fs.writeFileSync(path.join(evidence, "v3-worktree-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  });

  it("host preconditions", async () => {
    const agent = (permissions: Rule[]) => ({ mode: "primary", description: "fixture", system: "fixture", permissions });
    const run = await runV3("worktree-host", evidence, tarball, {
      freedom: null,
      observeHost: true,
      worktreeDirectory: ".native-worktrees",
      prepare: ignorePlacement,
      beforeCases: announce,
      permissions: [{ action: "*", resource: "*", effect: "ask" }, allow("glob"), allow("write")],
      agents: { "wt-direct": agent([deny("execute")]), "wt-code": agent([]) },
      cases: (p) => [
        { id: "code", agent: "wt-code", steps: [{ tool: "glob", args: { pattern: "*" } }] },
        { id: "direct", agent: "wt-direct", steps: [LIST, CREATE(), MOVE(path.join(p.repo, ".native-worktrees/work")), { tool: "glob", args: { pattern: "*" } }] },
      ],
      restart: { cases: [{ id: "again", agent: "wt-direct", steps: [LIST] }] },
    });
    const host = run.obs.host;
    const direct = caseOf(run, "direct")!;
    const storage = run.events.filter((e) => e.kind.startsWith("storage."));
    results["host"] = { host, modelTools: run.modelTools, direct: toolParts(direct), session: direct.session, storage, after: run.events.filter((e) => e.kind === "execute.after"), worktrees: run.worktrees, second: run.second?.host };
    if (process.env.FREEDOM_DEBUG) console.log(JSON.stringify(host, null, 1));

    expect(host.appVersion).toBe("2.5.1");
    expect(host.tools).toEqual({
      opencode_worktree_list: ["opencode", null],
      opencode_worktree_create: ["opencode", null],
      opencode_session_move: ["opencode.session", null],
      opencode_worktree_remove: ["opencode", "edit"],
    });
    expect(host.waitIdle).toBe("RESOLVED");
    expect(host.waitBusyAborted).toBe("REJECTED");
    expect(host.plugins.filter((x: any) => x.source.type !== "builtin")).toEqual([{ source: { type: "local", path: run.paths.observerDir }, state: "active" }]);
    expect(host.projectUpdated).toHaveLength(1);
    expect(host.projectUpdated[0].data).toMatchObject({ id: host.location.project.id, canonical: run.paths.repo, name: "fixture" });
    expect(host.projectUpdated[0].data).not.toHaveProperty("commands");
    expect(run.modelTools.direct).toEqual(expect.arrayContaining(TOOLS));
    expect(run.modelTools.direct).not.toContain("execute");
    expect(run.modelTools.code).toContain("execute");
    for (const t of TOOLS) expect(run.modelTools.code).not.toContain(t);

    const wt = path.join(run.paths.repo, ".native-worktrees/work");
    expect(toolParts(direct).map((x) => x.status)).toEqual(["completed", "completed", "completed", "completed"]);
    expect(toolParts(direct)[0]!.output).toContain("REPLACED_BY_AFTER");
    expect(run.worktrees).toEqual([run.paths.repo, wt]);
    expect(direct.session.value.location.directory).toBe(wt);

    const seen = storage.filter((e) => e.kind === "storage.seen");
    expect(seen[0]).toMatchObject({ directory: run.paths.repo, value: null });
    expect(seen.find((e) => e.directory === wt), "shared across Locations").toMatchObject({ value: { from: run.paths.repo } });
    expect(seen.filter((e) => e.directory === run.paths.repo)[1]?.value, "kept across a restart").not.toBeNull();
  });

  const go = async (name: string, o: Partial<V3Options> & Pick<V3Options, "cases">): Promise<V3Run> => {
    const run = await runV3(`worktree-${name}`, evidence, tarball, base(o));
    results[name] = summary(run);
    if (process.env.FREEDOM_DEBUG) console.log(name, JSON.stringify(results[name], null, 1));
    return run;
  };

  it("lists, creates, moves itself and continues with Kira there, without a shell", async () => {
    let heads: string[] = [];
    const run = await go("flow", {
      cases: (p) => [
        one("flow", LIST, CREATE(), MOVE(at(p)), kira(write("kira.txt")), settle()),
        one("reuse", LIST, MOVE(at(p)), kira(write("reuse.txt")), settle()),
        one("child", kira(write("before.txt")), settle(), MOVE(at(p)), kira(write("after.txt")), settle()),
        one("same-response", { tools: [MOVE(at(p)), kira(write("early.txt"))] }, kira(write("late.txt")), settle()),
      ],
      afterCases: async (h) => { heads = [git(h.repo, "rev-parse", "HEAD"), git(path.join(h.repo, PLACE, "work"), "rev-parse", "HEAD")]; },
    });
    const wt = at(run.paths);
    const murrue = run.apiAgents.find((a) => a.id === ID)!;
    results["flow-identity"] = { heads, created: caseOf(run, "flow")!.created, session: caseOf(run, "flow")!.session.value };
    expect(murrue.mode).toBe("primary");
    expect(run.modelTools.flow).toEqual(expect.arrayContaining(TOOLS));
    // A host-wide `ask` keeps shell and edit tools listed; the guard refuses them (v3-worktree-refusals).
    expect(run.modelTools.flow).not.toContain("execute");

    expect(statuses(run, "flow")).toEqual(Array(5).fill("completed"));
    expect(run.worktrees).toEqual([run.paths.repo, wt]);
    expect(heads[1]).toBe(heads[0]);
    const flow = caseOf(run, "flow")!;
    expect(flow.created.location.directory).toBe(run.paths.repo);
    expect(flow.session.value.id).toBe(flow.created.id);
    expect(where(run, "flow")).toBe(wt);
    expect(childDirs(run, "flow")).toEqual([wt]);
    expect(run.files).toContain(`repo/${PLACE}/work/kira.txt`);
    expect(run.repoFiles).not.toContain("kira.txt");

    expect(statuses(run, "reuse")).toEqual(Array(4).fill("completed"));
    expect(run.files).toContain(`repo/${PLACE}/work/reuse.txt`);

    expect(statuses(run, "child")).toEqual(Array(5).fill("completed"));
    expect(run.repoFiles).toContain("before.txt");
    expect(run.files).toContain(`repo/${PLACE}/work/after.txt`);
    expect(childDirs(run, "child")).toEqual([wt, wt]); // the idle first child moved along

    const same = parts(run, "same-response");
    expect(same.map((p) => [p.name, p.status])).toEqual([["opencode_session_move", "completed"], ["subagent", "error"], ["subagent", "completed"], ["glob", "completed"]]);
    expect(same[1]!.error).toContain("MOVE_UNCONFIRMED");
    expect(run.files.filter((f) => /early\.txt$/.test(f))).toEqual([]);
    expect(run.files).toContain(`repo/${PLACE}/work/late.txt`);
  });

  it("accepts the host's own project event, and nothing before it", async () => {
    const run = await go("natural", { beforeCases: undefined, cases: () => [one("early", CREATE("early")), one("wait", settle(63)), one("later", settle(1), CREATE())] });
    expect(errors(run, "early")[0]).toContain("START_COMMAND_UNVERIFIED");
    expect(statuses(run, "later")).toEqual(["completed", "completed"]);
    expect(run.worktrees).toEqual([run.paths.repo, at(run.paths)]);
  });
});
