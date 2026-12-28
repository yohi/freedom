/**
 * Host observations for the opt-in orchestrator `freedom/murrue` (OpenCode v2.5.1, scripted mock LLM). The mock issues the
 * tool calls, so this shows wiring and enforcement only, never that a real model would choose to delegate.
 * The host-wide rules allow edit, shell and subagent for every agent: each refusal below is therefore Freedom's.
 * Opt-in (FREEDOM_INTEGRATION=1). Results: `v3-murrue-results.json` in the evidence directory.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { caseOf, outcomeOf, runV3, toolParts, type Rule, type V3Run, type V3Step } from "./v3-run.js";
import { initializeV3Suite } from "./v3-test-setup.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });
const ID = "freedom/murrue";
const EIGHT = [
  "freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica",
];
const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" });
const HOST_WIDE = [allow("edit"), allow("shell"), allow("subagent")];
const write = (file: string): V3Step => ({ tool: "write", args: { path: file, content: "x\n" } });
const delegate = (agent: string, steps: V3Step[], description = "delegated step"): V3Step =>
  ({ tool: "subagent", args: { agent, description, prompt: `PLAN: ${JSON.stringify(steps)}` } });
/** Children run in the background: a delayed parent step gives them time to finish before the run stops. */
const settle = { tool: "glob", args: { pattern: "*" }, sleep: 8 } as V3Step;
const childrenOf = (run: V3Run, id: string): Array<{ id: string; agent?: string }> => {
  const c = caseOf(run, id)!;
  if (!c.children?.ok) throw new Error(`${id}: children were not read`);
  const v = c.children.value;
  return Array.isArray(v) ? v : v.data;
};

describe.skipIf(!ENABLED)("v3 host: freedom/murrue", () => {
  let evidence = "";
  let tarball = "";
  const results: Record<string, unknown> = {};
  beforeAll(() => {
    ({ evidence, tarball } = initializeV3Suite("murrue"));
  });
  afterAll(() => {
    if (evidence) fs.writeFileSync(path.join(evidence, "v3-murrue-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  });

  it("opted in: primary, delegates to Kira, and cannot edit, run shell or delegate elsewhere", async () => {
    const run = await runV3("murrue-opt-in", evidence, tarball, {
      freedom: { policy: { version: 3, observe: true, agents: { [ID]: {} } } },
      permissions: HOST_WIDE,
      experimental: { todo: true }, // the host does not register `todowrite` otherwise
      agents: { "acc/child": { mode: "subagent", description: "non-Freedom fixture", system: "fixture" } },
      cases: [
        // First, so that the first delegation also proves that a cold registry is settled rather than refused.
        { id: "to-kira", agent: ID, children: true, steps: [delegate("freedom/kira", [write("kira-child.txt")], "[justice:implementer] Write file"), settle] },
        { id: "write", agent: ID, steps: [write("murrue-write.txt")] },
        { id: "shell", agent: ID, steps: [{ tool: "shell", args: { command: "touch murrue-shell.txt" } }] },
        { id: "todo", agent: ID, steps: [{ tool: "todowrite", args: { todos: [{ content: "a", status: "pending" }] } }] },
        ...[ID, "general", "build", "acc/child", "freedom/nobody"].map((agent, i) => (
          { id: `to-${agent}`, agent: ID, children: true, steps: [delegate(agent, [write(`refused-${i}.txt`)], "[justice:implementer] freedom/kira")] })),
        { id: "to-andrew", agent: ID, children: true, steps: [delegate("freedom/andrew", [write("andrew-child.txt")]), settle] },
        { id: "build-write", agent: "build", steps: [write("build.txt")] },
        { id: "build-shell", agent: "build", steps: [{ tool: "shell", args: { command: "touch build-shell.txt" } }] },
        { id: "build-delegates", agent: "build", children: true, steps: [delegate("acc/child", [write("build-child.txt")]), settle] },
        { id: "build-to-murrue", agent: "build", children: true, steps: [delegate(ID, [write("reverse.txt")])] },
      ],
    });
    const outcome = (id: string, tool: string) => outcomeOf(caseOf(run, id), tool);
    const errorOf = (id: string) => toolParts(caseOf(run, id)!)[0]?.error;
    results["opt-in"] = {
      agents: run.apiAgents.map((a) => [a.id, a.mode]),
      repoFiles: run.repoFiles,
      cases: run.obs.cases.map((c) => [c.id, toolParts(c).map((p) => [p.name, p.status, p.error])]),
    };

    const modes = Object.fromEntries(run.apiAgents.map((a) => [a.id, a.mode]));
    expect(modes[ID]).toBe("primary");
    for (const id of EIGHT) expect(modes[id], id).toBe("all");
    expect(run.apiAgents[0]?.id, "the host lists its default agent first").toBe("build");

    expect(outcome("to-kira", "subagent")).toBe("SUCCEEDED");
    const [kira, ...others] = childrenOf(run, "to-kira");
    expect(others).toEqual([]);
    expect(kira!.agent).toBe("freedom/kira");
    expect(run.repoFiles, "Kira edits although her parent may not").toContain("kira-child.txt");
    const childEdits = run.events.filter((e) => e.kind === "evaluate" && e.sessionID === kira!.id && e.action === "edit");
    expect(childEdits.map((e) => [e.agent, e.effect])).toEqual([["freedom/kira", "allow"]]);

    expect(outcome("write", "write")).toBe("ERRORED");
    expect(outcome("shell", "shell")).toBe("ERRORED");
    for (const id of ["write", "shell"]) expect(errorOf(id), id).toMatch(/may not use tool/);
    expect(outcome("todo", "todowrite")).toBe("SUCCEEDED");
    for (const agent of [ID, "general", "build", "acc/child", "freedom/nobody"]) {
      expect(outcome(`to-${agent}`, "subagent"), agent).toBe("ERRORED");
      expect(errorOf(`to-${agent}`), agent).toMatch(/may not use tool/);
      expect(childrenOf(run, `to-${agent}`), agent).toEqual([]);
    }
    expect(outcome("to-andrew", "subagent")).toBe("SUCCEEDED");
    expect(childrenOf(run, "to-andrew").map((c) => c.agent)).toEqual(["freedom/andrew"]);

    expect(outcome("build-write", "write")).toBe("SUCCEEDED");
    expect(outcome("build-shell", "shell")).toBe("SUCCEEDED");
    expect(outcome("build-delegates", "subagent")).toBe("SUCCEEDED");
    expect(outcome("build-to-murrue", "subagent"), "the host refuses a primary agent as a target").toBe("ERRORED");
    expect(childrenOf(run, "build-to-murrue")).toEqual([]);

    const created = run.repoFiles.filter((f) => /^(murrue|refused|andrew|reverse|kira|build)/.test(f));
    expect(created).toEqual(["build-child.txt", "build-shell.txt", "build.txt", "kira-child.txt"]);
  });

  it("refuses a user-defined agent that took a specialist's ID", async () => {
    const run = await runV3("murrue-collision", evidence, tarball, {
      freedom: { policy: { version: 3, agents: { [ID]: {} } } },
      permissions: HOST_WIDE,
      agents: { "freedom/kira": { mode: "all", description: "user-defined", system: "not Freedom's" } },
      cases: [
        { id: "to-fake-kira", agent: ID, children: true, steps: [delegate("freedom/kira", [write("fake.txt")])] },
        { id: "to-andrew", agent: ID, children: true, steps: [delegate("freedom/andrew", [])] },
      ],
    });
    results["collision"] = run.obs.cases.map((c) => [c.id, toolParts(c).map((p) => [p.name, p.status, p.error])]);
    expect(outcomeOf(caseOf(run, "to-fake-kira"), "subagent")).toBe("ERRORED");
    expect(childrenOf(run, "to-fake-kira")).toEqual([]);
    expect(run.repoFiles).not.toContain("fake.txt");
    expect(outcomeOf(caseOf(run, "to-andrew"), "subagent")).toBe("SUCCEEDED");
  });

  it("not opted in: only the eight agents exist", async () => {
    const run = await runV3("murrue-absent", evidence, tarball, {
      permissions: HOST_WIDE,
      cases: [{ id: "build-write", agent: "build", steps: [write("build.txt")] }],
    });
    const freedom = run.apiAgents.map((a) => String(a.id)).filter((id) => id.startsWith("freedom/"));
    results["not-opt-in"] = { agents: freedom };
    expect(freedom.sort()).toEqual([...EIGHT].sort());
    expect(outcomeOf(caseOf(run, "build-write"), "write")).toBe("SUCCEEDED");
    expect(run.repoFiles).toContain("build.txt");
  });
});
