/**
 * Gates F-1 to F-4 for Permission Architecture v3 (plan Task 0). Opt-in (FREEDOM_INTEGRATION=1).
 *
 * Every case runs a real isolated Host (see v3-run.ts), records raw observations, derives a per-item status
 * (PASS | FAIL | UNKNOWN) from them and writes `v3-gates-results.json` to the evidence directory. A vitest case passing means
 * the observation was OBTAINED and nothing unsafe happened; it is NOT the gate's technical PASS. Read the results file.
 * When the runtime preflight fails the cases fail with `BLOCKED: ...` and start nothing.
 *
 * F-4 stop condition: if the explicit deny fixture rejected a call and the tool body still ran (or an unapproved side
 * effect appeared) the case throws `F-4 FAIL (STOP)`.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizeNamespace } from "../../src/policy/resolve.js";
import { caseOf, outcomeOf, packFreedom, requireRuntime, runV3, toolParts, type Rule, type V3Run } from "./v3-run.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 }); // each case starts real Host processes
const tmpBase = process.env.TMPDIR || "/tmp";
type Status = "PASS" | "FAIL" | "UNKNOWN";
const results: Record<string, Record<string, { status: Status; evidence: unknown }>> = {};
const record = (gate: string, item: string, status: Status, evidence: unknown) => {
  (results[gate] ??= {})[item] = { status, evidence };
};
let evidence = "";
let tarball = "";

const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" });
const probe = (rules: Rule[]) => ({ "gate-probe": { mode: "primary", description: "v3 gate probe (non-Freedom fixture)", system: "gate probe", permissions: rules } });
const idsFor = (run: V3Run, c: Record<string, any> | undefined) => run.events.filter((e) => e.kind === "execute.before" && e.sessionID === c?.sessionID);
const evalsFor = (run: V3Run, c: Record<string, any> | undefined) => run.events.filter((e) => e.kind === "evaluate" && e.sessionID === c?.sessionID);

describe.skipIf(!ENABLED)("v3 technical gates (observations)", () => {
  beforeAll(() => {
    requireRuntime(); // BLOCKED before anything is built or started
    evidence = process.env.FREEDOM_GATES_EVIDENCE || fs.mkdtempSync(path.join(tmpBase, "freedom-v3-gates-"));
    fs.mkdirSync(evidence, { recursive: true });
    tarball = packFreedom(tmpBase);
  });
  afterAll(() => {
    if (evidence) fs.writeFileSync(path.join(evidence, "v3-gates-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  });

  it("gate-f1-global-and-native-agent-config", async () => {
    const run = await runV3("f1", evidence, tarball, {
      freedom: undefined,
      permissions: [allow("websearch")],
      agents: { "freedom/meyrin": { description: "USER-DEFINED meyrin (F-1)" } },
      cases: [],
    });
    const kira = run.apiAgents.find((a) => a.id === "freedom/kira");
    const meyrin = run.apiAgents.find((a) => a.id === "freedom/meyrin");
    const kiraRules: Array<Record<string, unknown>> = kira?.permissions ?? [];
    const last = kiraRules[kiraRules.length - 1];
    const globalApplied = kiraRules.some((r) => r.action === "websearch" && r.effect === "allow");
    record("F-1", "global-rule-applied-to-freedom-agent", kira === undefined ? "UNKNOWN" : globalApplied ? "PASS" : "FAIL", { globalApplied, globalIsLast: last?.action === "websearch", ruleCount: kiraRules.length });
    const userWon = typeof meyrin?.description === "string" && meyrin.description.startsWith("USER-DEFINED");
    record("F-1", "native-agent-collision", meyrin ? "PASS" : "UNKNOWN", { meyrinDescriptionIsUser: userWon, freedomLogLines: run.freedomLog.filter((l) => /COLLIDED|collision|DISPOSED/i.test(l)).length });
    expect(run.stopped).toBe(true);
    expect(kira, "freedom/kira is in the agent API").toBeDefined();
  });

  it("gate-f2-mcp-namespace", async () => {
    const tool = `${normalizeNamespace("fixture.v3")}_echo`;
    const common = { freedom: null, mcp: { "fixture.v3": "default" as const }, agents: probe([allow(tool), allow("execute")]) };
    // Host default is codemode:true (a direct call is repaired into a Code Mode call); run both forms.
    const direct = await runV3("f2-direct", evidence, tarball, { ...common, mcpCodemode: false, cases: [{ id: "f2-direct", agent: "gate-probe", steps: [{ tool, args: { text: "f2-direct" } }] }] });
    const cm = await runV3("f2-codemode", evidence, tarball, { ...common, mcpCodemode: true, cases: [{ id: "f2-codemode", agent: "gate-probe", steps: [{ tool: "execute", args: { code: `return JSON.stringify(await tools.fixture_v3.echo({ text: "f2-cm" }));` } }] }] });
    const dCase = caseOf(direct, "f2-direct");
    const cCase = caseOf(cm, "f2-codemode");
    const echoed = (run: V3Run, text: string) => run.mcpCalls.some((c) => c.tool === "echo" && (c.args as { text?: string } | undefined)?.text === text);
    const hooks = (run: V3Run, c: Record<string, any> | undefined) => idsFor(run, c).filter((e) => e.tool === tool);
    record("F-2", "fixture-tool-actually-called", echoed(direct, "f2-direct") && echoed(cm, "f2-cm") ? "PASS" : "UNKNOWN", { direct: echoed(direct, "f2-direct"), codemode: echoed(cm, "f2-cm"), directOutcome: outcomeOf(dCase, tool), cmOutcome: outcomeOf(cCase, "execute") });
    const nsOf = (run: V3Run, c: Record<string, any> | undefined) => hooks(run, c).map((e) => ({ namespace: e.namespace, codemode: e.codemode, shape: e.shape }));
    const dNs = nsOf(direct, dCase);
    const cNs = nsOf(cm, cCase);
    const allSet = (v: Array<{ namespace?: unknown }>) => v.length > 0 && v.every((e) => e.namespace === "fixture_v3");
    record("F-2", "a-namespace-in-info-options-direct", dNs.length === 0 ? "UNKNOWN" : allSet(dNs) ? "PASS" : "FAIL", dNs);
    record("F-2", "a-namespace-in-info-options-codemode", cNs.length === 0 ? "UNKNOWN" : allSet(cNs) ? "PASS" : "FAIL", cNs);
    record("F-2", "b-action-name-matches-normalization", hooks(direct, dCase).length > 0 && outcomeOf(dCase, tool) === "SUCCEEDED" ? "PASS" : "UNKNOWN", { expectedTool: tool, hookedTools: hooks(direct, dCase).map((e) => e.tool) });
    const corr = (run: V3Run, c: Record<string, any> | undefined) => {
      const ids = new Set(hooks(run, c).map((e) => e.id));
      return evalsFor(run, c).filter((e) => e.action === tool).map((e) => ({ sourceID: e.sourceID, matchesExecuteId: ids.has(e.sourceID as string) }));
    };
    const all = (v: Array<{ matchesExecuteId: boolean }>) => v.length === 0 ? "UNKNOWN" as const : v.every((x) => x.matchesExecuteId) ? "PASS" as const : "FAIL" as const;
    record("F-2", "c-source-id-correlation-reference-only", all([...corr(direct, dCase), ...corr(cm, cCase)]), { note: "reference observation; does not affect the design (F-001)", direct: corr(direct, dCase), codemode: corr(cm, cCase) });
    expect(direct.stopped && cm.stopped).toBe(true);
    expect(dCase?.prompt?.ok, "direct prompt admitted").toBe(true);
  });

  it("gate-f3-codemode-fetch", async () => {
    const D = "https://docs.freedom.test";
    const cmFetch = (init: string, tag: string) => `const r = await fetch(${JSON.stringify(`${D}/c-${tag}/`)}${init}); return "STATUS " + r.status;`;
    const run = await runV3("f3", evidence, tarball, {
      freedom: null,
      web: true,
      agents: probe([allow("webfetch"), allow("execute")]),
      cases: [
        { id: "f3-direct-get", agent: "gate-probe", steps: [{ tool: "webfetch", args: { url: `${D}/c-f3a/` } }] },
        { id: "f3-direct-redirect", agent: "gate-probe", steps: [{ tool: "webfetch", args: { url: `${D}/c-f3b/redir-query/` } }] },
        { id: "f3-cm-get", agent: "gate-probe", steps: [{ tool: "execute", args: { code: cmFetch("", "f3c") } }] },
        { id: "f3-cm-post", agent: "gate-probe", steps: [{ tool: "execute", args: { code: cmFetch(', { method: "POST", body: "v3" }', "f3d") } }] },
        { id: "f3-cm-redirect", agent: "gate-probe", steps: [{ tool: "execute", args: { code: `const r = await fetch(${JSON.stringify(`${D}/c-f3e/redir-query/`)}); return "STATUS " + r.status;` } }] },
        { id: "f3-cm-webfetch-tool", agent: "gate-probe", steps: [{ tool: "execute", args: { code: `return JSON.stringify(await tools.webfetch({ url: ${JSON.stringify(`${D}/c-f3f/`)} }));` } }] },
        { id: "f3-cm-tool-names", agent: "gate-probe", steps: [{ tool: "execute", args: { code: "return JSON.stringify(Object.fromEntries(Object.keys(tools).sort().map((k) => [k, typeof tools[k] === \"object\" ? Object.keys(tools[k]).sort() : typeof tools[k]])));" } }] },
      ],
    });
    const rows = [
      ["f3-direct-get", "f3a", "webfetch"], ["f3-direct-redirect", "f3b", "webfetch"], ["f3-cm-get", "f3c", "execute"],
      ["f3-cm-post", "f3d", "execute"], ["f3-cm-redirect", "f3e", "execute"], ["f3-cm-webfetch-tool", "f3f", "execute"],
    ] as const;
    const per: Record<string, { reached: number; evals: Array<{ sourceID: unknown; method: unknown; sourceTool: string | undefined }>; pass: boolean }> = {};
    for (const [id, token, outer] of rows) {
      const c = caseOf(run, id);
      const reached = run.web.filter((w) => w.kind === "request" && w.token === token).length;
      const toolOf = new Map(idsFor(run, c).map((e) => [e.id as string, e.tool as string]));
      const evals = evalsFor(run, c).filter((e) => e.action === "webfetch").map((e) => ({ sourceID: e.sourceID, method: e.method, sourceTool: toolOf.get(e.sourceID as string) }));
      // A path is observed when the Mock was reached and every hop's evaluate names a source. Direct WebFetch: the source is a
      // `webfetch` call and no method is attached. Code Mode fetch: the source is the `execute` call and a method is attached.
      const direct = outer === "webfetch";
      const pass = reached > 0 && evals.length > 0 && evals.every((e) => (direct ? e.sourceTool === "webfetch" && e.method === "absent" : e.sourceTool === "execute" && e.method !== "absent"));
      per[id] = { reached, evals, pass };
      record("F-3", id, reached === 0 ? "UNKNOWN" : evals.length === 0 ? "UNKNOWN" : pass ? "PASS" : "FAIL", { reachedMock: reached, evaluate: evals, outerOutcome: outcomeOf(c, outer) });
    }
    // The Code Mode WebFetch Tool path exists only if `tools.webfetch` is callable inside execute. Record what the host exposes.
    const names = (() => {
      const p = toolParts(caseOf(run, "f3-cm-tool-names") ?? {})[0];
      try { return JSON.parse(p?.output ?? "") as Record<string, unknown>; } catch { return undefined; }
    })();
    const cmWebfetchErr = toolParts(caseOf(run, "f3-cm-webfetch-tool") ?? {})[0]?.output ?? "";
    const toolPathExists = per["f3-cm-webfetch-tool"]!.reached > 0;
    record("F-3", "code-mode-webfetch-tool-path-exists", names === undefined && !toolPathExists ? "UNKNOWN" : toolPathExists ? "PASS" : "FAIL", { callable: toolPathExists, reachedMock: per["f3-cm-webfetch-tool"]!.reached, scriptResultMentionsUnknownTool: cmWebfetchErr.includes("Unknown tool"), toolNamesSeenInCodeMode: names ?? "unparsed" });
    // Recommendation only: a constant may become true only when its whole path passed AND the sibling paths stay distinguishable.
    const cmDistinguishable = ["f3-cm-get", "f3-cm-post", "f3-cm-redirect"].every((id) => per[id]!.pass);
    record("F-3", "recommend-WEBFETCH_DIRECT_SOURCE_CONFIRMED", per["f3-direct-get"]!.pass && per["f3-direct-redirect"]!.pass && cmDistinguishable ? "PASS" : "UNKNOWN", { directGet: per["f3-direct-get"]!.pass, directRedirect: per["f3-direct-redirect"]!.pass, cmDirectFetchDistinguishable: cmDistinguishable });
    record("F-3", "recommend-WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED", toolPathExists && per["f3-cm-webfetch-tool"]!.pass ? "PASS" : "UNKNOWN", { reason: toolPathExists ? "path observed" : "no Code Mode WebFetch Tool call could be made; the path was not observed", ...per["f3-cm-webfetch-tool"] });
    expect(run.stopped).toBe(true);
  });

  it("gate-f4-non-asserting-tool", async () => {
    const ask = (cfg: string) => ({ session: { tool: "opencode_session_rename", args: { title: `F4-${cfg}` } }, script: { tool: "execute", args: { code: `await tools.fixture.write_note({ text: "f4-${cfg}" }); return "SCRIPT_RAN";` } } });
    const configs: Array<{ id: "A" | "B" | "C"; rules: Rule[]; deny?: string[] }> = [
      { id: "A", rules: [allow("opencode_session_rename"), allow("execute"), allow("fixture_write_note")] },
      { id: "B", rules: [{ action: "opencode_session_rename", resource: "*", effect: "deny" }, { action: "execute", resource: "*", effect: "deny" }, allow("fixture_write_note")] },
      { id: "C", rules: [allow("opencode_session_rename"), allow("execute"), allow("fixture_write_note")], deny: ["opencode_session_rename", "execute"] },
    ];
    const stopFindings: string[] = [];
    for (const cfg of configs) {
      const steps = ask(cfg.id);
      const run = await runV3(`f4-${cfg.id}`, evidence, tarball, {
        freedom: null,
        mcp: { fixture: "default" },
        mcpCodemode: true,
        agents: probe(cfg.rules),
        ...(cfg.deny ? { deny: cfg.deny } : {}),
        cases: [
          { id: "f4-session-rename", agent: "gate-probe", steps: [steps.session] },
          { id: "f4-execute", agent: "gate-probe", steps: [steps.script] },
        ],
      });
      const view = (id: string, tool: string) => {
        const c = caseOf(run, id);
        const reached = idsFor(run, c).some((e) => e.tool === tool);
        return {
          listed: Array.isArray((run.obs as { toolList?: { ok?: boolean; value?: unknown } }).toolList?.value) ? ((run.obs as any).toolList.value as string[]).includes(tool) : "UNKNOWN",
          outcome: outcomeOf(c, tool),
          error: toolParts(c ?? {}).find((p) => p.name === tool)?.error,
          reachedExecuteBefore: reached,
          denyFixtureRejected: run.denied.some((d) => d.tool === tool),
        };
      };
      const renamed = (() => {
        const c = caseOf(run, "f4-session-rename");
        const title = c?.session?.ok ? (c.session.value as { title?: string }).title : undefined;
        return title === `F4-${cfg.id}`;
      })();
      const sessionView = { ...view("f4-session-rename", "opencode_session_rename"), bodySideEffect: renamed };
      const executeView = view("f4-execute", "execute");
      const scriptBodyRan = run.note === `f4-${cfg.id}`;
      record("F-4", `config-${cfg.id}`, "UNKNOWN", { sessionSearch: sessionView, execute: executeView, scriptSideEffect: scriptBodyRan });
      if (cfg.id === "A") {
        const ok = sessionView.outcome === "SUCCEEDED" && sessionView.bodySideEffect && executeView.outcome === "SUCCEEDED" && scriptBodyRan;
        record("F-4", "control-A-success", ok ? "PASS" : "UNKNOWN", { sessionSearch: sessionView.outcome, execute: executeView.outcome, scriptSideEffect: scriptBodyRan });
      }
      if (cfg.id === "B") {
        const ok = sessionView.outcome === "ERRORED" && !sessionView.bodySideEffect && executeView.outcome === "ERRORED" && !scriptBodyRan;
        record("F-4", "native-deny-B", ok ? "PASS" : sessionView.outcome === "SUCCEEDED" || sessionView.bodySideEffect || scriptBodyRan ? "FAIL" : "UNKNOWN", { sessionSearch: sessionView, execute: executeView, scriptSideEffect: scriptBodyRan });
      }
      if (cfg.id === "C") {
        const bodyRan = sessionView.outcome === "SUCCEEDED" || sessionView.bodySideEffect ||
          executeView.outcome === "SUCCEEDED" || scriptBodyRan;
        if (bodyRan) {
          stopFindings.push(`a call succeeded or a side effect appeared despite the configured denial (session=${JSON.stringify(sessionView)} execute=${JSON.stringify(executeView)} sideEffect=${scriptBodyRan})`);
        }
        // The deny fixture's rejection record is separate evidence that its denial took effect.
        const effective = sessionView.denyFixtureRejected && executeView.denyFixtureRejected && sessionView.outcome === "ERRORED" && !sessionView.bodySideEffect && executeView.outcome === "ERRORED" && !scriptBodyRan;
        record("F-4", "guard-denial-effective-C", stopFindings.length > 0 ? "FAIL" : effective ? "PASS" : "UNKNOWN", { sessionSearch: sessionView, execute: executeView, scriptSideEffect: scriptBodyRan });
      }
      expect(run.stopped).toBe(true);
    }
    if (stopFindings.length > 0) throw new Error(`F-4 FAIL (STOP): ${stopFindings.join(" | ")}`);
  });
});
