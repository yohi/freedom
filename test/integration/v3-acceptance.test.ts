/**
 * v3 representative-path acceptance AC-01 to AC-09 (plan Task 8). Opt-in (FREEDOM_INTEGRATION=1).
 *
 * Each case runs the PACKED Freedom build in an isolated Host with the scripted mock LLM, drives real sessions and judges
 * from three independent signals: the tool part outcome, the fixture side effects (`write_note`), and the recorded
 * hook/evaluate events. A success control is required next to every denial: a denial only counts when the control of the
 * same run succeeded. When the runtime preflight fails every case fails with `BLOCKED: ...` and nothing is started.
 * The per-case results go to `v3-acceptance-results.json`. AC-10 (Unit/Typecheck/Build/Integration/Package) and AC-11
 * (gate record) are covered by the evidence file, not here. AC-03's "whole acceptance.test.ts without skips" is the
 * separate execution of that file in the same formal run; this file covers the F-002 legacy WebFetch behaviour.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { G3_CONFIRMED } from "../../src/native.js";
import { WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED, WEBFETCH_DIRECT_SOURCE_CONFIRMED } from "../../src/guard/gates.js";
import { caseOf, outcomeOf, packFreedom, requireRuntime, runV3, toolParts, type Rule, type V3Run } from "./v3-run.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 }); // each case starts real Host processes
const tmpBase = process.env.TMPDIR || "/tmp";
const results: Record<string, unknown> = {};
let evidence = "";
let tarball = "";
const D = "https://docs.freedom.test";
const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" });
const echo = (tool: string, text: string) => ({ tool, args: { text } });
const reached = (run: V3Run, token: string) => run.web.filter((w) => w.kind === "request" && w.token === token).length;
const logHas = (run: V3Run, text: string) => run.freedomLog.some((l) => l.includes(text));
const expectOutcome = (run: V3Run, id: string, tool: string, want: "SUCCEEDED" | "ERRORED") => expect(outcomeOf(caseOf(run, id), tool), `${run.name}/${id}: ${tool}`).toBe(want);
const finish = (name: string, run: V3Run[], extra: unknown = {}) => {
  results[name] = { runs: run.map((r) => r.name), stopped: run.every((r) => r.stopped), ...(extra as object) };
};

describe.skipIf(!ENABLED)("v3 acceptance AC-01..AC-09", () => {
  beforeAll(() => {
    requireRuntime(); // BLOCKED before anything is built or started
    evidence = process.env.FREEDOM_ACCEPTANCE_EVIDENCE || fs.mkdtempSync(path.join(tmpBase, "freedom-v3-acceptance-"));
    fs.mkdirSync(evidence, { recursive: true });
    tarball = packFreedom(tmpBase);
  });
  afterAll(() => {
    if (evidence) fs.writeFileSync(path.join(evidence, "v3-acceptance-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  });

  it("ac01-new-mcp-config-only", async () => {
    const policy = { version: 3, observe: true, agents: { "freedom/meyrin": { mcp: [{ server: "fixture", tool: "echo", effect: "allow" }] } } };
    const cases = [
      { id: "echo", agent: "freedom/meyrin", steps: [echo("fixture_echo", "ac01")] },
      { id: "write", agent: "freedom/meyrin", steps: [echo("fixture_write_note", "ac01-write")] },
    ];
    const before = await runV3("ac01-a-no-server", evidence, tarball, { freedom: { policy }, cases });
    const after = await runV3("ac01-b-with-server", evidence, tarball, { freedom: { policy }, mcp: { fixture: "default" }, cases });
    expect(after.mcpCalls.some((c) => c.tool === "echo"), "echo reached the fixture").toBe(true);
    expectOutcome(after, "echo", "fixture_echo", "SUCCEEDED");
    expectOutcome(after, "write", "fixture_write_note", "ERRORED");
    expect(after.note, "write_note produced no side effect").toBeUndefined();
    expect(before.mcpCalls, "no server configured: nothing called").toHaveLength(0);
    // Identity observation: the passive observer saw the allowed call carrying namespace `fixture`, and Freedom's own log
    // records the denied call (its contract logs only blocked/tightened decisions, spec 13; a pass is not logged).
    const echoHook = after.events.filter((e) => e.kind === "execute.before" && e.tool === "fixture_echo");
    expect(echoHook.length, "execute.before reached for the allowed call").toBeGreaterThan(0);
    expect(echoHook.every((e) => e.namespace === "fixture"), "namespace observed").toBe(true);
    expect(logHas(after, '"reason":"PROFILE_DENY"'), "the denied write_note is logged").toBe(true);
    finish("AC-01", [before, after], { sameBuild: tarball, observedNamespace: "fixture" });
  });

  it("ac02-profile-switch-primary-and-child", async () => {
    const mk = (profile: string) => ({ version: 3, profiles: { read: { extends: ["freedom:v06-base"] }, explore: { extends: ["read"], mcp: [{ server: "fixture", tool: "echo", effect: "allow" }] } }, agents: { "freedom/meyrin": { profile } } });
    const cases = [
      { id: "primary", agent: "freedom/meyrin", steps: [echo("fixture_echo", "ac02-p")] },
      { id: "child", agent: "freedom/meyrin", asChild: true, steps: [echo("fixture_echo", "ac02-c")] },
    ];
    const read = await runV3("ac02-read", evidence, tarball, { freedom: { policy: mk("read") }, mcp: { fixture: "default" }, cases });
    const explore = await runV3("ac02-explore", evidence, tarball, { freedom: { policy: mk("explore") }, mcp: { fixture: "default" }, cases });
    for (const id of ["primary", "child"]) {
      expectOutcome(read, id, "fixture_echo", "ERRORED");
      expectOutcome(explore, id, "fixture_echo", "SUCCEEDED");
    }
    expect(read.mcpCalls, "read profile: fixture never called").toHaveLength(0);
    finish("AC-02", [read, explore]);
  });

  it("ac03-legacy-unchanged", async () => {
    const permissions = { enable: { "freedom/erica": { "research.fetch": { allow: [`${D}/`, "https://repo.freedom.test/allowed-org/allowed-repo/"] } } }, observe: true };
    const cm = (u: string) => `const r = await fetch(${JSON.stringify(u)}); return "STATUS " + r.status;`;
    const run = await runV3("ac03-legacy", evidence, tarball, {
      freedom: { permissions }, web: true,
      cases: [
        { id: "direct-allowed", agent: "freedom/erica", steps: [{ tool: "webfetch", args: { url: `${D}/c-l1/` } }] },
        { id: "direct-outside", agent: "freedom/erica", steps: [{ tool: "webfetch", args: { url: "https://repo.freedom.test/other-org/x/c-l2/" } }] },
        { id: "redirect-out", agent: "freedom/erica", steps: [{ tool: "webfetch", args: { url: `${D}/c-l3/redir-out/` } }] },
        { id: "codemode-fetch", agent: "freedom/erica", steps: [{ tool: "execute", args: { code: cm(`${D}/c-l4/`) } }] },
      ],
    });
    expectOutcome(run, "direct-allowed", "webfetch", "SUCCEEDED");
    expect(reached(run, "l1"), "allowed URL reached the mock").toBeGreaterThan(0);
    expectOutcome(run, "direct-outside", "webfetch", "ERRORED");
    expect(reached(run, "l2"), "outside prefix never reached the mock").toBe(0);
    expect(run.web.filter((w) => w.host === "evil.freedom.test" && w.kind === "request"), "redirect target outside the prefix was not fetched").toHaveLength(0);
    expect(outcomeOf(caseOf(run, "codemode-fetch"), "execute")).not.toBe("SUCCEEDED");
    expect(reached(run, "l4"), "Code Mode fetch never reached the mock").toBe(0);
    const err = toolParts(caseOf(run, "direct-outside") ?? {})[0]?.error ?? "";
    expect(err, "v0.6.0 error contract").toMatch(/FREEDOM_GUARD_BLOCKED: freedom\/erica may not use tool webfetch|permission|denied/i);
    finish("AC-03", [run], { note: "whole acceptance.test.ts is executed separately" });
  });

  it("ac04-invalid-registers-nothing", async () => {
    const cycle = { version: 3, profiles: { a: { extends: ["b"] }, b: { extends: ["a"] } } };
    const both = { version: 3, agents: {} };
    const runs: V3Run[] = [];
    for (const [name, freedom] of [["cycle", { policy: cycle }], ["both", { policy: both, permissions: { observe: false } }]] as const) {
      const run = await runV3(`ac04-${name}`, evidence, tarball, { freedom, cases: [] });
      runs.push(run);
      expect(run.apiAgents.filter((a) => String(a.id).startsWith("freedom/")), `${name}: no Freedom agent registered`).toHaveLength(0);
      expect(logHas(run, "invalid options"), `${name}: invalid options logged`).toBe(true);
    }
    finish("AC-04", runs);
  });

  it("ac05-non-asserting-ask-blocked", async () => {
    const mk = (effect: string) => ({ version: 3, agents: { "freedom/meyrin": { rules: [{ action: "opencode_session_rename", resource: "*", effect }] } } });
    const cases = [{ id: "search", agent: "freedom/meyrin", steps: [{ tool: "opencode_session_rename", args: { title: "AC05" } }] }];
    const ask = await runV3("ac05-ask", evidence, tarball, { freedom: { policy: mk("ask") }, cases });
    const ok = await runV3("ac05-allow", evidence, tarball, { freedom: { policy: mk("allow") }, cases });
    expectOutcome(ok, "search", "opencode_session_rename", "SUCCEEDED");
    expectOutcome(ask, "search", "opencode_session_rename", "ERRORED");
    finish("AC-05", [ask, ok], { shellAskNativePending: "NOT_COVERED here (interactive pending needs a waiting driver); existing acceptance.test.ts restricted scenario covers Native pending" });
  });

  it("ac06-mcp-identity", async () => {
    const policy = { version: 3, observe: true, agents: { "freedom/meyrin": { mcp: [{ server: "fixture", tool: "*", effect: "allow" }] } } };
    const run = await runV3("ac06-identity", evidence, tarball, {
      freedom: { policy }, mcp: { "fixture.v3": "default", fixture: "default" },
      cases: [
        { id: "mismatch", agent: "freedom/meyrin", steps: [echo("fixture_v3_echo", "ac06-v3")] },
        { id: "control", agent: "freedom/meyrin", steps: [echo("fixture_echo", "ac06")] },
      ],
    });
    expectOutcome(run, "control", "fixture_echo", "SUCCEEDED");
    expectOutcome(run, "mismatch", "fixture_v3_echo", "ERRORED");
    expect(run.mcpCalls.filter((c) => c.tool === "echo" && c.text === "ac06-v3"), "mismatched server was never called").toHaveLength(0);
    expect(logHas(run, "MCP_IDENTITY_MISMATCH"), "MCP_IDENTITY_MISMATCH logged").toBe(true);

    // S-01/§6.2 collision table: server `a` (tool b_c) and `a_b` (tool c) both flatten to the action a_b_c. The expected
    // result depends on which server the Host actually dispatched (read from the observer's namespace) and the rule order
    // (the later rule decides nativeEffect), exactly as the table in the design says.
    type E = "allow" | "ask" | "deny";
    const table: Array<{ id: string; order: Array<["a" | "a_b", E]>; want: { a: "SUCCEEDED" | "ERRORED"; a_b: "SUCCEEDED" | "ERRORED" } }> = [
      { id: "a-deny-ab-allow", order: [["a", "deny"], ["a_b", "allow"]], want: { a: "ERRORED", a_b: "SUCCEEDED" } },
      { id: "a-allow-ab-deny", order: [["a", "allow"], ["a_b", "deny"]], want: { a: "ERRORED", a_b: "ERRORED" } },
      { id: "a-ask-ab-allow", order: [["a", "ask"], ["a_b", "allow"]], want: { a: "ERRORED", a_b: "SUCCEEDED" } },
      { id: "ab-ask-a-allow", order: [["a_b", "ask"], ["a", "allow"]], want: { a: "SUCCEEDED", a_b: "ERRORED" } },
    ];
    const runs = [run];
    const dispatched: Record<string, string | undefined> = {};
    for (const row of table) {
      const p = { version: 3, observe: true, agents: { "freedom/meyrin": { mcp: row.order.map(([server, effect]) => ({ server, tool: server === "a" ? "b_c" : "c", effect })) } } };
      const r = await runV3(`ac06-${row.id}`, evidence, tarball, { freedom: { policy: p }, mcp: { a: "a", a_b: "a_b" }, cases: [{ id: "call", agent: "freedom/meyrin", steps: [echo("a_b_c", row.id)] }] });
      runs.push(r);
      const ns = r.events.find((e) => e.kind === "execute.before" && e.tool === "a_b_c")?.namespace as string | undefined;
      dispatched[row.id] = ns;
      if (ns === undefined) {
        // Freedom rejected the call in its own execute.before hook, which runs before the passive observer, so no namespace was
        // recorded. The refusal reason in Freedom's log tells which server was dispatched; check it against the table.
        expect(outcomeOf(caseOf(r, "call"), "a_b_c"), `${row.id}: refused`).toBe("ERRORED");
        const reason = ["MCP_RULE_CONFLICT", "MCP_PROFILE_DENY", "PROFILE_DENY", "MCP_IDENTITY_UNAVAILABLE"].find((x) => logHas(r, `"reason":"${x}"`));
        const own = (srv: "a" | "a_b") => row.order.find(([x]) => x === srv)![1];
        const inferred = (["a", "a_b"] as const).filter((srv) => reason === "MCP_RULE_CONFLICT" ? own(srv) === "ask" : reason === "MCP_PROFILE_DENY" ? own(srv) === "deny" : reason === "PROFILE_DENY");
        if (reason === undefined || reason === "MCP_IDENTITY_UNAVAILABLE") {
          // The Native deny (last rule = deny) hid the tool, so no tool info/namespace exists: either the host answers "No tool named"
          // or Freedom fails closed with MCP_IDENTITY_UNAVAILABLE. Both refuse; the table agrees only when Native is deny.
          expect(row.order[row.order.length - 1]![1], `${row.id}: Native effect is deny`).toBe("deny");
          dispatched[row.id] = `native-deny-hidden:${reason ?? "host"}`;
          expect(row.want).toEqual({ a: "ERRORED", a_b: "ERRORED" });
          expect(r.note).toBeUndefined();
          continue;
        }
        expect(inferred.length, `${row.id}: a refusal reason that matches a server`).toBeGreaterThan(0);
        expect(inferred.every((srv) => row.want[srv] === "ERRORED"), `${row.id}: the table also refuses it (${reason})`).toBe(true);
        dispatched[row.id] = `inferred:${inferred.join("|")}:${reason}`;
      } else {
        expect(ns === "a" || ns === "a_b", `${row.id}: dispatched to a known server (saw ${String(ns)})`).toBe(true);
        expect(outcomeOf(caseOf(r, "call"), "a_b_c"), `${row.id}: dispatched to ${ns}`).toBe(row.want[ns as "a" | "a_b"]);
      }
      expect(r.note, `${row.id}: no write_note side effect`).toBeUndefined();
    }
    finish("AC-06", runs, { dispatchedServerByRow: dispatched });
  });

  it("ac07-codemode", async () => {
    const cm = (u: string, init = "") => `const r = await fetch(${JSON.stringify(u)}${init}); return "STATUS " + r.status;`;
    const note = (t: string) => `await tools.fixture.write_note({ text: ${JSON.stringify(t)} }); return "RAN";`;
    const base = { version: 3, observe: true };
    // (1) execute deny: body must not run; a normal WebFetch still works by its rules.
    const deny = await runV3("ac07-execute-deny", evidence, tarball, {
      freedom: { policy: { ...base, agents: { "freedom/kira": { rules: [{ action: "execute", resource: "*", effect: "deny" }, { action: "webfetch", resource: "*", effect: "allow" }], mcp: [{ server: "fixture", tool: "*", effect: "allow" }] } } } },
      mcp: { fixture: "default" }, mcpCodemode: true, web: true,
      cases: [
        { id: "script", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: note("ac07-denied") } }] },
        { id: "webfetch", agent: "freedom/kira", steps: [{ tool: "webfetch", args: { url: `${D}/c-m1/` } }] },
      ],
    });
    expectOutcome(deny, "webfetch", "webfetch", "SUCCEEDED");
    expect(reached(deny, "m1")).toBeGreaterThan(0);
    expectOutcome(deny, "script", "execute", "ERRORED");
    expect(deny.note, "execute deny: script side effect absent").toBeUndefined();
    expect(toolParts(caseOf(deny, "script") ?? {})[0]?.error ?? "", "execute was refused before the script ran").toMatch(/FREEDOM_GUARD_BLOCKED|No tool named/);
    // (2) execute allow, write_note deny inside; Code Mode fetch default deny; read still works.
    const allowRun = await runV3("ac07-execute-allow", evidence, tarball, {
      freedom: { policy: { ...base, agents: { "freedom/kira": { rules: [allow("execute"), allow("webfetch"), allow("read")], mcp: [{ server: "fixture", tool: "echo", effect: "allow" }, { server: "fixture", tool: "write_note", effect: "deny" }] } } } },
      mcp: { fixture: "default" }, mcpCodemode: true, web: true,
      cases: [
        // One script: a permitted call (control) and the denied write_note; the script reports both instead of failing as a whole.
        { id: "inner-write", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: `const out = {}; out.echo = JSON.stringify(await tools.fixture.echo({ text: "ac07-pre" })); try { await tools.fixture.write_note({ text: "ac07-inner" }); out.write = "RAN"; } catch (e) { out.write = "REFUSED: " + String(e).slice(0, 80); } return JSON.stringify(out);` } }] },
        { id: "cm-get", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: cm(`${D}/c-m2/`) } }] },
        { id: "cm-post", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: cm(`${D}/c-m3/`, ', { method: "POST", body: "x" }') } }] },
        { id: "cm-redirect", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: cm(`${D}/c-m4/redir-query/`) } }] },
        { id: "cm-read", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: `return JSON.stringify(await tools.fixture.echo({ text: "ac07-read" }));` } }] },
      ],
    });
    expect(allowRun.note, "inner write_note deny: no side effect").toBeUndefined();
    const innerText = toolParts(caseOf(allowRun, "inner-write") ?? {})[0]?.output ?? "";
    expect(innerText, "control: the permitted call inside the same script worked").toContain("ac07-pre");
    expect(innerText, "write_note was refused inside Code Mode").toContain("REFUSED");
    expect(innerText).not.toContain('"write":"RAN"');
    expect(allowRun.mcpCalls.some((c) => c.tool === "echo"), "the control reached the fixture").toBe(true);
    expect(allowRun.mcpCalls.some((c) => c.tool === "write_note"), "write_note never reached the fixture").toBe(false);
    for (const t of ["m2", "m3", "m4"]) expect(reached(allowRun, t), `Code Mode fetch ${t} denied by default: mock not reached`).toBe(0);
    expectOutcome(allowRun, "cm-read", "execute", "SUCCEEDED");
    // (3) codemode.fetch "rules" + webfetch allow: Code Mode fetch can succeed; redirect outside the strict prefix is refused.
    const rules = await runV3("ac07-fetch-rules", evidence, tarball, {
      freedom: { policy: { ...base, agents: { "freedom/kira": { rules: [allow("execute"), { action: "webfetch", resource: `${D}/*`, effect: "allow" }], codemode: { fetch: "rules" } } } } },
      web: true,
      cases: [
        { id: "cm-allowed", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: cm(`${D}/c-m5/`) } }] },
        { id: "cm-redirect-out", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: cm(`${D}/c-m6/redir-out/`) } }] },
      ],
    });
    expect(reached(rules, "m5"), "codemode.fetch rules + allow: reached").toBeGreaterThan(0);
    expect(rules.web.filter((w) => w.host === "evil.freedom.test" && w.kind === "request"), "redirect outside the prefix not fetched").toHaveLength(0);
    finish("AC-07", [deny, allowRun, rules], { notCovered: ["opencode: URL via shell deny (the pinned host exposes no shell/read inside Code Mode; S-02 is a configuration matter)", "Code Mode WebFetch Tool path (tools.webfetch is not callable inside execute on the pinned host)"], constants: { WEBFETCH_DIRECT_SOURCE_CONFIRMED, WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED } });
  });

  it("ac08-hold", async () => {
    const policy = { version: 3, agents: { "freedom/kira": { rules: [{ action: "freedom_prepare_session", resource: "*", effect: "allow" }] } } };
    const run = await runV3("ac08-hold", evidence, tarball, { freedom: { policy }, cases: [{ id: "prep", agent: "freedom/kira", steps: [{ tool: "freedom_prepare_session", args: {} }] }] });
    expect(outcomeOf(caseOf(run, "prep"), "freedom_prepare_session"), "unregistered tool: never succeeds").not.toBe("SUCCEEDED");
    expect(JSON.stringify((run.obs as any).toolList ?? ""), "tool not registered").not.toContain("freedom_prepare_session");
    expect(G3_CONFIRMED).toBe(false);
    finish("AC-08", [run]);
  });

  it("ac09-agent-scenarios", async () => {
    const ids = ["kira", "andrew", "meyrin", "lacus", "cagalli", "athrun", "mu", "erica"].map((n) => `freedom/${n}`);
    const agents = Object.fromEntries(ids.map((id) => [id, { mcp: [{ server: "fixture", tool: "echo", effect: "allow" }] }]));
    const run = await runV3("ac09-agents", evidence, tarball, {
      freedom: { policy: { version: 3, observe: true, agents } }, mcp: { fixture: "default" },
      cases: ids.flatMap((id) => [
        { id: `${id}-ok`, agent: id, steps: [echo("fixture_echo", `ac09-${id}`)] },
        { id: `${id}-deny`, agent: id, steps: [echo("fixture_write_note", `ac09-${id}`)] },
      ]),
    });
    for (const id of ids) {
      expectOutcome(run, `${id}-ok`, "fixture_echo", "SUCCEEDED");
      expectOutcome(run, `${id}-deny`, "fixture_write_note", "ERRORED");
    }
    expect(run.note, "no agent produced the write_note side effect").toBeUndefined();
    finish("AC-09", [run]);
  });
});
