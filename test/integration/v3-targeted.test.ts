/**
 * Targeted Host observations for the two acceptance items that were only partly covered (FINAL_RELEASE_READINESS):
 *  - AC-05: a v3 `policy` shell `ask` becomes a Native pending request that nothing answers unattended and that leaves no
 *    side effect (success control: a non-Freedom agent with a Native allow runs the same command);
 *  - AC-07: a Code Mode `fetch("opencode:...")` is evaluated as the `shell` action with an `opencode api <method> <path>`
 *    resource, and the Owner rule `shell opencode * deny` stops it (success control: the same script without the deny).
 * Opt-in (FREEDOM_INTEGRATION=1). With FREEDOM_PACKED_TARBALL + FREEDOM_BUN_NOT_USED=1 no Bun process is started.
 * Results: `v3-targeted-results.json` in the evidence directory.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { caseOf, outcomeOf, packFreedom, requireRuntime, runV3, toolParts, type Rule } from "./v3-run.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });
const tmpBase = process.env.TMPDIR || "/tmp";
const results: Record<string, unknown> = {};
let evidence = "";
let tarball = "";
const allow = (action: string): Rule => ({ action, resource: "*", effect: "allow" });

describe.skipIf(!ENABLED)("v3 targeted: AC-05 shell ask, AC-07 opencode: URL", () => {
  beforeAll(() => {
    requireRuntime();
    evidence = process.env.FREEDOM_ACCEPTANCE_EVIDENCE || fs.mkdtempSync(path.join(tmpBase, "freedom-v3-targeted-"));
    fs.mkdirSync(evidence, { recursive: true });
    tarball = packFreedom(tmpBase);
  });
  afterAll(() => {
    if (evidence) fs.writeFileSync(path.join(evidence, "v3-targeted-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  });

  it("ac05-v3-policy-shell-ask-is-native-pending", async () => {
    const policy = { version: 3, observe: true, agents: { "freedom/kira": { rules: [{ action: "shell", resource: "*", effect: "ask" }] } } };
    const run = await runV3("ac05-v3-shell-ask", evidence, tarball, {
      freedom: { policy },
      permissions: [allow("shell")], // Native global allow: Freedom must tighten it to ask for Kira only
      agents: { "gate-probe": { mode: "primary", description: "control (non-Freedom)", system: "control", permissions: [allow("shell")] } },
      cases: [
        { id: "kira-shell", agent: "freedom/kira", steps: [{ tool: "shell", args: { command: "touch kira-ask-marker" } }], pending: { marker: "kira-ask-marker" } },
        { id: "control-shell", agent: "gate-probe", steps: [{ tool: "shell", args: { command: "touch control-marker" } }] },
      ],
    });
    const kira = caseOf(run, "kira-shell")!;
    expect(kira.pendingView, "a pending Native request exists").toBeDefined();
    expect(kira.pendingView.action).toBe("shell");
    expect(kira.markerWhilePending, "no side effect while pending").toBe(false);
    expect(kira.stillPendingAfter3s, "nothing answered it unattended").toEqual([kira.pendingView.id]);
    expect(kira.markerAfter3s).toBe(false);
    expect(kira.reply?.ok).toBe(true);
    expect(run.repoFiles, "rejected: the command never ran").not.toContain("kira-ask-marker");
    expect(toolParts(kira)[0]?.status).toBe("error");
    expect(outcomeOf(caseOf(run, "control-shell"), "shell"), "control ran").toBe("SUCCEEDED");
    expect(run.repoFiles, "control side effect").toContain("control-marker");
    const tightened = run.events.filter((e) => e.kind === "evaluate" && e.sessionID === kira.sessionID && e.action === "shell").map((e) => e.effect);
    results["AC-05"] = { pending: kira.pendingView, stillPending: kira.stillPendingAfter3s, evaluateEffectsAfterFreedom: tightened, stopped: run.stopped };
    expect(tightened).toContain("ask");
  });

  it("ac07-opencode-url-is-shell-and-owner-deny-works", async () => {
    // Which URL form reaches the host is not documented for the pinned build: try several in one script and report each.
    const forms = ["opencode:///api/agent?v3probe=TAG"]; // the host rejects other forms: "use opencode:///api/..."
    const mk = (tag: string) => `const out = {}; for (const u of ${JSON.stringify(forms.map((f) => f.replace("TAG", tag)))}) { try { const r = await fetch(u); out[u] = "STATUS " + r.status; } catch (e) { out[u] = "ERR " + String(e).slice(0, 400); } } return JSON.stringify(out);`;
    const base = [allow("execute"), allow("shell")];
    const control = await runV3("ac07-opencode-control", evidence, tarball, {
      freedom: { policy: { version: 3, observe: true, agents: { "freedom/kira": { rules: base, codemode: { fetch: "rules" } } } } },
      cases: [{ id: "script", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: mk("ctl") } }] }],
    });
    const denyRule: Rule = { action: "shell", resource: "opencode *", effect: "deny" };
    const deny = await runV3("ac07-opencode-deny", evidence, tarball, {
      freedom: { policy: { version: 3, observe: true, agents: { "freedom/kira": { rules: [...base, denyRule], codemode: { fetch: "rules" } } } } },
      cases: [{ id: "script", agent: "freedom/kira", steps: [{ tool: "execute", args: { code: mk("deny") } }] }],
    });
    const shellEvals = (r: typeof control) => r.events.filter((e) => e.kind === "evaluate" && e.action === "shell").map((e) => ({ resources: e.resources, effect: e.effect, sourceID: e.sourceID, method: e.method }));
    const cText = toolParts(caseOf(control, "script") ?? {})[0]?.output ?? "";
    const dText = toolParts(caseOf(deny, "script") ?? {})[0]?.output ?? "";
    results["AC-07"] = { forms, controlOutput: cText, denyOutput: dText, controlShellEvaluates: shellEvals(control), denyShellEvaluates: shellEvals(deny) };
    // Path is available only if some form produced a shell evaluate with an `opencode api` resource in the control run.
    const reached = shellEvals(control).filter((e) => Array.isArray(e.resources) && e.resources.some((x) => String(x).startsWith("opencode api")));
    expect(reached.length, "the opencode: URL reached the shell action").toBeGreaterThan(0);
    expect(reached.every((e) => e.effect === "allow")).toBe(true);
    // Host v2.5.1 is a release build: its flag table makes opencode_api unavailable on release channels (flag and config are both ignored),
    // so the handler answers "URLs are off" and an API-success control cannot exist on this Host.
    expect(cText, "control: shell was allowed and the release Host reports the feature off").toMatch(/opencode:\/\/ URLs are off/);
    // Deny run: the Owner `shell opencode *` rule rejects the call before any handler runs.
    expect(dText, "deny: the Owner rule denied the shell action").toMatch(/Permission denied: shell/);
    expect(dText, "deny: no form reached the handler or returned a status").not.toMatch(/STATUS \d+|URLs are off/);
  });
});
