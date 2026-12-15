/**
 * Early gates G2 (collision disposal) and G3 (idleness semantics), spec 11.1. Opt-in: the whole suite is
 * skipped unless FREEDOM_INTEGRATION=1. Zero cost: the host talks only to the scripted mock LLM.
 *
 * Isolation (spec 11): the pinned host artifact (fetch-host.sh: SHA-256 checked on a private copy of the tarball,
 * extracted fresh into the run root) runs under `env -i` with a per-run HOME / XDG / TMPDIR (runner.sh). Freedom's real sources are compiled into the
 * per-run fixture plugin directory; the repo's own dist/ is not touched.
 *
 * Raw evidence goes to $FREEDOM_GATES_EVIDENCE (default ${TMPDIR:-/tmp}/freedom-gates-<timestamp>).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHost } from "./harness/start.js";
import { AGENT_SPECS, markerFor } from "../../src/agents/catalog.js";
import { hasFreedomTrace, type AgentView } from "../../src/agents/integrity.js";
import { rulesFor, type Rule } from "../../src/guard/matrix.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const harness = path.join(here, "harness");
const tmpBase = process.env.TMPDIR || "/tmp";
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
/** An explicit evidence directory is used as given; otherwise a unique one is created (called from `beforeAll` only). */
const evidenceDir = (envName: string, prefix: string): string =>
  process.env[envName] || fs.mkdtempSync(path.join(tmpBase, `${prefix}-${stamp}-`));
let evidence = "";

const USER_MEYRIN = {
  description: "USER-DEFINED meyrin (gate G2 fixture)",
  mode: "subagent",
  system: "USER-MEYRIN-PROMPT: a user-defined explorer that is not Freedom's.",
};
const GLOBAL_RULE: Rule = { action: "read", resource: "*secret.txt", effect: "deny" };

type Raw = { ok: true; at: number; value: { data?: Record<string, unknown> } } | { ok: false; at: number; error: { message: string; name?: string; tag?: string } };
type Call = { ok: true; value: unknown } | { ok: false; error: { message: string } };
type Snapshot = { label: string; at: number; get: Call; context: Call; port: Call };
type Status = { at: number; state: string; mode?: string };
type Observations = {
  done: boolean;
  G3_CONFIRMED: boolean;
  errors: unknown[];
  events: unknown[];
  g2: {
    rawBefore: Record<string, Raw>;
    statusFirst: Record<string, Status>;
    statusSettled: Record<string, Status>;
    rawAfter: Record<string, Raw>;
    portAfter: Record<string, unknown>;
    degraded: boolean;
    trace: Array<{ at: number; op: string; id?: string; seq?: number; result?: { ok: boolean; agent?: Record<string, unknown> } }>;
    absent: { id: string; raw: Raw; port: { ok: boolean; agent?: unknown; reason?: string } };
  };
  g3: {
    ids: { parent: string; never: string; run: string; queued?: string };
    neverPrompted: Snapshot[];
    runChild: Snapshot[];
    queued: Snapshot[];
    queuedPrompt: Call;
    promptSentAt: number;
    promptReturnedAt: number;
    prompt: Call;
  };
};

const sh = (file: string, args: string[], env: NodeJS.ProcessEnv = process.env): string =>
  execFileSync("/bin/sh", [file, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
const runner = (...args: string[]) => sh(path.join(harness, "runner.sh"), args);
/** fetch-host.sh refuses any tarball whose SHA-256 differs from this pin (spec 12). */
const PINNED_TARBALL_SHA256 = "44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def";
const sha256 = (file: string): string => execFileSync("sha256sum", [file], { encoding: "utf8" }).split(" ")[0]!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const view = (raw: Raw | undefined): AgentView | undefined => {
  if (!raw?.ok) return undefined;
  const d = raw.value.data;
  if (!d) return undefined;
  return {
    id: String(d.id),
    description: d.description as string | undefined,
    system: d.system as string | undefined,
    mode: String(d.mode),
    permissions: (d.permissions as Rule[] | undefined) ?? [],
  };
};

const timeOf = (s: Snapshot): Record<string, unknown> | undefined =>
  s.get.ok ? ((s.get.value as { time?: Record<string, unknown> }).time ?? undefined) : undefined;
const conversationOf = (s: Snapshot): boolean | undefined => {
  if (!s.context.ok || !Array.isArray(s.context.value)) return undefined;
  return (s.context.value as Array<{ type?: string }>).some((m) => m.type === "user" || m.type === "assistant");
};

describe.skipIf(!ENABLED)("integration gates (FREEDOM_INTEGRATION=1)", () => {
  let root = "";
  let obs: Observations;

  beforeAll(async () => {
    evidence = evidenceDir("FREEDOM_GATES_EVIDENCE", "freedom-gates");
    fs.mkdirSync(evidence, { recursive: true });
    const log = (line: string) => fs.appendFileSync(path.join(evidence, "harness.log"), `${new Date().toISOString()} ${line}\n`);

    root = runner("init");
    log(`root ${root}`);
    // A fresh binary extracted from the SHA-256-verified tarball into this run root (never a reused binary).
    const host = sh(path.join(harness, "fetch-host.sh"), [path.join(root, "host")]);
    log(`host ${host} sha256=${sha256(host)} tarball_sha256=${PINNED_TARBALL_SHA256}`);
    const version = runner("exec", root, host, "--version");
    log(`version ${version}`);
    fs.writeFileSync(path.join(evidence, "host-version.txt"), `${version}\n`);

    // Freedom's real sources, compiled into the fixture plugin directory (not the repo's dist/).
    const pluginDir = path.join(root, "plugin");
    execFileSync(path.join(repo, "node_modules/.bin/tsc"), ["-p", path.join(repo, "tsconfig.build.json"), "--outDir", path.join(pluginDir, "freedom"), "--declaration", "false"], { cwd: repo, stdio: "pipe" });
    fs.copyFileSync(path.join(here, "fixtures/gates-plugin/server.js"), path.join(pluginDir, "server.js"));

    const outFile = path.join(root, "observations.json");
    const makeConfig = (mockPort: number) => ({
      $schema: "https://opencode.ai/config.json",
      model: "mock/scripted",
      providers: {
        mock: {
          name: "Mock (scripted, no inference)",
          env: ["MOCK_API_KEY"],
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${mockPort}/v1` },
          models: { scripted: { name: "Scripted" } },
        },
      },
      permissions: [GLOBAL_RULE],
      agents: { "freedom/meyrin": USER_MEYRIN },
      plugins: [
        {
          package: pluginDir,
          options: { outFile, userAgentID: "freedom/meyrin", probeAgentID: "freedom/does-not-exist", childAgent: "freedom/kira", runSleepSeconds: 6 },
        },
      ],
    });
    const configFile = path.join(root, "xdg/config/opencode/opencode.jsonc");
    const password = randomBytes(24).toString("hex");
    fs.writeFileSync(path.join(root, "server.password"), password, { mode: 0o600 });
    // Rewritten on every start attempt: the mock's port is part of the config (a lost port race restarts on new ports).
    const writeConfig = ({ mockPort }: { mockPort: number }) => {
      fs.writeFileSync(configFile, JSON.stringify(makeConfig(mockPort), null, 2));
      fs.copyFileSync(configFile, path.join(evidence, "opencode.jsonc"));
    };

    const { serverPort, mockPort } = await startHost({ root, host, python: process.env.FREEDOM_PYTHON || "/usr/bin/python3", writeConfig, listenPolls: 150, log });
    expect([18450, 18451]).not.toContain(serverPort);
    expect([18450, 18451]).not.toContain(mockPort);
    log(`ports server=${serverPort} mock=${mockPort}`);
    const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    // The first request instantiates the location, which loads the fixture plugin.
    const res = await fetch(`http://127.0.0.1:${serverPort}/api/agent`, { headers: { authorization: auth } });
    log(`GET /api/agent -> ${res.status}`);
    fs.writeFileSync(path.join(evidence, "api-agent.json"), await res.text());
    if (!res.ok) throw new Error(`GET /api/agent returned HTTP ${res.status}; see api-agent.json and server.log`);

    for (let i = 0; i < 600; i++) {
      await sleep(250);
      if (!fs.existsSync(outFile)) continue;
      const current = JSON.parse(fs.readFileSync(outFile, "utf8")) as Observations;
      if (current.done) {
        obs = current;
        break;
      }
    }
    if (fs.existsSync(outFile)) fs.copyFileSync(outFile, path.join(evidence, "observations.json"));
    if (!obs) throw new Error("fixture plugin did not finish; see evidence");
  }, 300_000);

  afterAll(() => {
    if (!root) return;
    let stopped = false;
    try {
      fs.writeFileSync(path.join(evidence, "stop.txt"), runner("stop", root));
      stopped = true;
    } finally {
      const attemptLogs = fs.readdirSync(root).filter((name) => /^(server|mock)\.log\.attempt-/.test(name));
      for (const name of ["server.log", "mock.log", "observations.json", ...attemptLogs]) {
        const src = path.join(root, name);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(evidence, name));
      }
      const reqs = path.join(root, "mock-requests");
      if (fs.existsSync(reqs)) fs.cpSync(reqs, path.join(evidence, "mock-requests"), { recursive: true });
      const hostLog = path.join(root, "xdg/data/opencode/log/opencode.log");
      if (fs.existsSync(hostLog)) fs.copyFileSync(hostLog, path.join(evidence, "isolated-opencode.log"));
      // The run root is throwaway; keep it only on request (evidence is already copied out).
      // Never delete it if stopping failed: the pidfiles are the only way to stop that run's processes.
      if (stopped && process.env.FREEDOM_KEEP_RUN !== "1" && fs.existsSync(path.join(root, ".freedom-run"))) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("fixture ran without errors", () => {
    expect(obs.errors).toEqual([]);
    expect(obs.G3_CONFIRMED).toBe(false); // the build under test predates any G3 decision
  });

  describe("gate-G2-collision-disposal", () => {
    const meyrin = AGENT_SPECS.find((s) => s.id === "freedom/meyrin")!;

    it("the config agent is the one seen before the recheck (N4 merge observed)", () => {
      const before = view(obs.g2.rawBefore["freedom/meyrin"]);
      expect(before?.description).toBe(USER_MEYRIN.description);
    });

    it("registry reaches COLLIDED_DISPOSED for freedom/meyrin", () => {
      expect(obs.g2.degraded).toBe(false);
      expect(obs.g2.statusSettled["freedom/meyrin"]?.state).toBe("COLLIDED_DISPOSED");
    });

    it("post-dispose agent.get has no Freedom marker line and no Freedom rule prefix", () => {
      // The final reads must be valid definitions first: a failed read or a missing `permissions` list (which
      // `view()` turns into `[]`) must never pass as "no Freedom rules".
      const rawAfter = obs.g2.rawAfter["freedom/meyrin"];
      expect(rawAfter?.ok).toBe(true);
      expect(Array.isArray(rawAfter?.ok ? rawAfter.value.data?.permissions : undefined)).toBe(true);
      const portAfter = obs.g2.portAfter["freedom/meyrin"] as { ok?: boolean; agent?: { id?: string; permissions?: unknown } } | undefined;
      expect(portAfter?.ok).toBe(true);
      expect(portAfter?.agent?.id).toBe("freedom/meyrin");
      expect(Array.isArray(portAfter?.agent?.permissions)).toBe(true);
      const after = view(obs.g2.rawAfter["freedom/meyrin"]);
      expect(after).toBeDefined();
      expect(after!.description).toBe(USER_MEYRIN.description);
      expect(after!.system ?? "").not.toContain(markerFor(meyrin));
      expect(after!.system ?? "").not.toContain("[freedom-agent id=freedom/meyrin ");
      const prefix = rulesFor(meyrin.role);
      const head = after!.permissions.slice(0, prefix.length);
      expect(head).not.toEqual(prefix);
      expect(hasFreedomTrace(meyrin, after!)).toBe(false);
    });

    it("evidence: the registry disposed only meyrin's registration, once, after reading a mismatching definition", () => {
      // Registrations are made in AGENT_SPECS order: kira=0, andrew=1, meyrin=2.
      const seqOf = AGENT_SPECS.findIndex((s) => s.id === "freedom/meyrin");
      const disposes = obs.g2.trace.filter((t) => t.op === "dispose:start");
      expect(disposes.map((t) => t.seq)).toEqual([seqOf]);
      expect(obs.g2.trace.some((t) => t.op === "dispose:ok" && t.seq === seqOf)).toBe(true);
      const disposeAt = disposes[0]!.at;
      // Trace order (not timestamps, which share a millisecond) separates the pre- and post-dispose reads.
      const disposeIndex = obs.g2.trace.indexOf(disposes[0]!);
      const meyrinReads = (from: number, to: number) =>
        obs.g2.trace.slice(from, to).filter((t) => t.op === "agentGet" && t.id === "freedom/meyrin");
      const mismatch = meyrinReads(0, disposeIndex).at(-1)?.result?.agent as AgentView | undefined;
      const reread = meyrinReads(disposeIndex, obs.g2.trace.length)[0]?.result?.agent as AgentView | undefined;
      fs.writeFileSync(
        path.join(evidence, "g2-predispose-view.json"),
        JSON.stringify(
          {
            disposeAt,
            mismatchRead: mismatch,
            freedomTraceBeforeDispose: mismatch ? hasFreedomTrace(meyrin, mismatch) : null,
            rereadAfterDispose: reread,
            freedomTraceAfterDispose: reread ? hasFreedomTrace(meyrin, reread) : null,
          },
          null,
          2,
        ),
      );
      // N4 as observed: the merged definition keeps the config's scalars and carries Freedom's rule prefix until
      // the dispose; the re-read right after the dispose carries neither.
      expect(mismatch?.description).toBe(USER_MEYRIN.description);
      expect(mismatch?.system).toBe(USER_MEYRIN.system);
      expect(hasFreedomTrace(meyrin, mismatch!)).toBe(true);
      expect(reread).toBeDefined();
      expect(hasFreedomTrace(meyrin, reread!)).toBe(false);
    });

    it("evidence: every non-colliding Freedom agent is VERIFIED (full-system fingerprint matches at runtime)", () => {
      for (const id of ["freedom/kira", "freedom/andrew", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"]) {
        expect(obs.g2.statusSettled[id]?.state).toBe("VERIFIED");
      }
    });

    it("evidence (R12): an absent agent is reported as `Agent not found: <id>` and read as MISSING", () => {
      const { id, raw, port } = obs.g2.absent;
      expect(raw.ok).toBe(false);
      if (!raw.ok) expect(raw.error.message).toBe(`Agent not found: ${id}`);
      expect(port).toEqual({ ok: true });
    });
  });

  describe("gate-G3-idleness-semantics", () => {
    it("records time and context for never-prompted, running and finished children", () => {
      // Candidate time rule from the schema doc (busy = start of the latest execution, idle = end of the latest
      // completed one): "not busy" iff busy is absent, or idle is present and idle >= busy.
      const timeRule = (t: Record<string, unknown> | undefined) => {
        if (!t) return "unreadable";
        const busy = t.busy as number | undefined;
        const idle = t.idle as number | undefined;
        return busy === undefined || (idle !== undefined && idle >= busy) ? "not-busy" : "busy";
      };
      const rows = (list: Snapshot[]) =>
        list.map((s) => ({
          label: s.label,
          at: s.at,
          time: timeOf(s),
          conversation: conversationOf(s),
          timeRule: timeRule(timeOf(s)),
          port: s.port,
        }));
      const run = rows(obs.g3.runChild);
      // Samples taken after the prompt was admitted that are indistinguishable from a never-prompted child by
      // time AND context (no busy/idle, no user/assistant message). "After admission" is decided by the fixture's
      // sample label, not by a timestamp: samples in the same millisecond as the prompt's return stay in.
      const indistinguishable = run.filter(
        (r) => r.label !== "run/before-prompt" && r.timeRule === "not-busy" && r.conversation === false,
      );
      const summary = {
        ids: obs.g3.ids,
        promptSentAt: obs.g3.promptSentAt,
        promptReturnedAt: obs.g3.promptReturnedAt,
        prompt: obs.g3.prompt,
        neverPrompted: rows(obs.g3.neverPrompted),
        runChild: run,
        queuedPrompt: obs.g3.queuedPrompt,
        queued: rows(obs.g3.queued),
        admittedButIndistinguishable: indistinguishable.map((r) => r.label),
      };
      fs.writeFileSync(path.join(evidence, "g3-summary.json"), JSON.stringify(summary, null, 2));
      expect(obs.g3.prompt.ok).toBe(true);
      for (const s of [...obs.g3.neverPrompted, ...obs.g3.runChild, ...obs.g3.queued]) {
        expect(s.get.ok).toBe(true);
        expect(s.context.ok).toBe(true);
      }
    });

    it("observed: never-prompted has neither busy nor idle; executing has busy without idle; finished has idle >= busy", () => {
      for (const s of obs.g3.neverPrompted) {
        expect(timeOf(s)?.busy).toBeUndefined();
        expect(timeOf(s)?.idle).toBeUndefined();
        expect(conversationOf(s)).toBe(false);
      }
      const executing = obs.g3.runChild.filter((s) => timeOf(s)?.busy !== undefined && timeOf(s)?.idle === undefined);
      expect(executing.length).toBeGreaterThan(0);
      for (const s of executing) expect(conversationOf(s)).toBe(true);
      const last = obs.g3.runChild.at(-1)!;
      expect(Number(timeOf(last)?.idle)).toBeGreaterThanOrEqual(Number(timeOf(last)?.busy));
      expect(conversationOf(last)).toBe(true);
    });

    it("G3 NOT PASSED (honest record): a child with an admitted prompt can be indistinguishable from a never-prompted one", () => {
      // Deterministic witness: a prompt admitted with `resume: false` leaves time AND context exactly as for a
      // never-prompted child. (A normal prompt shows the same for ~20 ms before `busy` is set; that window is
      // timing-dependent and only recorded in g3-summary.json.) If a host change ever makes this distinguishable,
      // this test fails and G3 must be re-evaluated; it never flips G3_CONFIRMED by itself.
      expect(obs.g3.queuedPrompt.ok).toBe(true);
      const after = obs.g3.queued.at(-1)!;
      expect(timeOf(after)?.busy).toBeUndefined();
      expect(timeOf(after)?.idle).toBeUndefined();
      expect(conversationOf(after)).toBe(false);
    });
  });
});

/**
 * Gate G1 (spec 11.1): a rejected Promise from `ctx.tool.hook("execute.before")` stops the tool before its body
 * runs, for an agent the probe guards, and the call fails with `FREEDOM_GUARD_BLOCKED`. Cases: (a) a built-in
 * mutating tool the permission config allows; (b) the `execute` (Code Mode) tool itself; (b-nested) a nested Code Mode
 * call (plain Code Mode is offered with default release flags whenever `execute` is not denied); (c) a plugin tool that
 * never calls `permission.assert`. Each blocked case has a positive control in the same run (same tool, same
 * permissions, agent not guarded by the probe) whose body does run, so an absent marker is never vacuous.
 *
 * Runs in its own isolated run root with only the test-only probe plugin (fixtures/g1-probe.js). Raw evidence goes to
 * $FREEDOM_G1_EVIDENCE (default ${TMPDIR:-/tmp}/freedom-g1-<timestamp>).
 */
type G1Case = {
  id: string;
  agent: string;
  sessionID?: string;
  prompt?: Call;
  wait?: { finished: boolean; time?: Record<string, unknown> };
  context?: Call;
  error?: unknown;
};
type G1HookEvent = { keys: string[]; tool: string; agent?: string; sessionID?: string; codemode?: boolean; input?: unknown };
type G1Observations = {
  done: boolean;
  errors: unknown[];
  hookEvents: G1HookEvent[];
  evaluateEvents: Array<Record<string, unknown>>;
  bodyRuns: Array<{ tool: string; marker: string; agent?: string; sessionID?: string }>;
  tools: Array<Record<string, unknown>>;
  cases: G1Case[];
};

let g1Evidence = "";
const BLOCK_TEXT = "FREEDOM_GUARD_BLOCKED: ";

describe.skipIf(!ENABLED)("gate-G1-execute-before-blocks", () => {
  let root = "";
  let markerDir = "";
  let obs: G1Observations;

  beforeAll(async () => {
    g1Evidence = evidenceDir("FREEDOM_G1_EVIDENCE", "freedom-g1");
    fs.mkdirSync(g1Evidence, { recursive: true });
    const log = (line: string) => fs.appendFileSync(path.join(g1Evidence, "harness.log"), `${new Date().toISOString()} ${line}\n`);

    root = runner("init");
    log(`root ${root}`);
    const host = sh(path.join(harness, "fetch-host.sh"), [path.join(root, "host")]);
    log(`host ${host} sha256=${sha256(host)} tarball_sha256=${PINNED_TARBALL_SHA256}`);
    const version = runner("exec", root, host, "--version");
    fs.writeFileSync(path.join(g1Evidence, "host-version.txt"), `${version}\n`);
    fs.copyFileSync(path.join(here, "fixtures/g1-probe.js"), path.join(root, "plugin/server.js"));
    fs.copyFileSync(path.join(here, "fixtures/probe-tool.js"), path.join(root, "plugin/probe-tool.js"));
    markerDir = path.join(root, "markers");
    fs.mkdirSync(markerDir);

    const outFile = path.join(root, "g1-observations.json");
    const makeConfig = (mockPort: number) => ({
      $schema: "https://opencode.ai/config.json",
      model: "mock/scripted",
      providers: {
        mock: {
          name: "Mock (scripted, no inference)",
          env: ["MOCK_API_KEY"],
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${mockPort}/v1` },
          models: { scripted: { name: "Scripted" } },
        },
      },
      // User allows (appended after the probe agents' `* deny`, N5): only the hook can stop these calls.
      permissions: [
        { action: "edit", resource: "*", effect: "allow" },
        { action: "execute", resource: "*", effect: "allow" },
        { action: "g1_probe_direct", resource: "*", effect: "allow" },
        { action: "g1_probe_cm", resource: "*", effect: "allow" },
        { action: "g1_probe_witness", resource: "*", effect: "allow" },
      ],
      plugins: [{ package: path.join(root, "plugin"), options: { outFile, markerDir } }],
    });
    const configFile = path.join(root, "xdg/config/opencode/opencode.jsonc");
    const password = randomBytes(24).toString("hex");
    fs.writeFileSync(path.join(root, "server.password"), password, { mode: 0o600 });
    // Rewritten on every start attempt: the mock's port is part of the config (a lost port race restarts on new ports).
    const writeConfig = ({ mockPort }: { mockPort: number }) => {
      fs.writeFileSync(configFile, JSON.stringify(makeConfig(mockPort), null, 2));
      fs.copyFileSync(configFile, path.join(g1Evidence, "opencode.jsonc"));
    };

    const { serverPort, mockPort } = await startHost({ root, host, python: process.env.FREEDOM_PYTHON || "/usr/bin/python3", writeConfig, listenPolls: 150, log });
    expect([18450, 18451]).not.toContain(serverPort);
    expect([18450, 18451]).not.toContain(mockPort);
    log(`ports server=${serverPort} mock=${mockPort}`);
    const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const res = await fetch(`http://127.0.0.1:${serverPort}/api/agent`, { headers: { authorization: auth } });
    log(`GET /api/agent -> ${res.status}`);
    fs.writeFileSync(path.join(g1Evidence, "api-agent.json"), await res.text());
    if (!res.ok) throw new Error(`GET /api/agent returned HTTP ${res.status}; see api-agent.json and server.log`);

    for (let i = 0; i < 1200; i++) {
      await sleep(250);
      if (!fs.existsSync(outFile)) continue;
      const current = JSON.parse(fs.readFileSync(outFile, "utf8")) as G1Observations;
      if (current.done) {
        obs = current;
        break;
      }
    }
    if (fs.existsSync(outFile)) fs.copyFileSync(outFile, path.join(g1Evidence, "g1-observations.json"));
    fs.writeFileSync(path.join(g1Evidence, "markers.txt"), `${fs.readdirSync(markerDir).sort().join("\n")}\n`);
    fs.writeFileSync(path.join(g1Evidence, "repo-files.txt"), `${fs.readdirSync(path.join(root, "repo")).sort().join("\n")}\n`);
    if (!obs) throw new Error("G1 probe plugin did not finish; see evidence");
  }, 400_000);

  afterAll(() => {
    if (!root) return;
    let stopped = false;
    try {
      fs.writeFileSync(path.join(g1Evidence, "stop.txt"), runner("stop", root));
      stopped = true;
    } finally {
      const attemptLogs = fs.readdirSync(root).filter((name) => /^(server|mock)\.log\.attempt-/.test(name));
      for (const name of ["server.log", "mock.log", "g1-observations.json", ...attemptLogs]) {
        const src = path.join(root, name);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(g1Evidence, name));
      }
      const reqs = path.join(root, "mock-requests");
      if (fs.existsSync(reqs)) fs.cpSync(reqs, path.join(g1Evidence, "mock-requests"), { recursive: true });
      const hostLog = path.join(root, "xdg/data/opencode/log/opencode.log");
      if (fs.existsSync(hostLog)) fs.copyFileSync(hostLog, path.join(g1Evidence, "isolated-opencode.log"));
      if (stopped && process.env.FREEDOM_KEEP_RUN !== "1" && fs.existsSync(path.join(root, ".freedom-run"))) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  const caseOf = (id: string): G1Case => {
    const c = obs.cases.find((x) => x.id === id);
    if (!c) throw new Error(`case ${id} missing`);
    return c;
  };
  const marker = (name: string) => fs.existsSync(path.join(markerDir, name));
  const repoFile = (name: string) => fs.existsSync(path.join(root, "repo", name));
  const contextText = (c: G1Case) => JSON.stringify(c.context ?? null);
  const hooksOf = (c: G1Case) => obs.hookEvents.filter((e) => e.sessionID === c.sessionID);
  const bodiesOf = (c: G1Case) => obs.bodyRuns.filter((b) => b.sessionID === c.sessionID);

  const expectRan = (c: G1Case) => {
    expect(c.prompt?.ok).toBe(true);
    expect(c.wait?.finished).toBe(true);
    expect(c.context?.ok).toBe(true);
  };
  type ToolPart = {
    type: string;
    name?: string;
    executed?: boolean;
    state?: { status?: string; error?: { message?: string }; metadata?: { toolCalls?: Array<{ tool?: string; status?: string }> } };
  };
  const toolParts = (c: G1Case): ToolPart[] =>
    c.context?.ok && Array.isArray(c.context.value)
      ? (c.context.value as Array<{ type?: string; content?: ToolPart[] }>)
          .filter((m) => m.type === "assistant" && Array.isArray(m.content))
          .flatMap((m) => m.content!.filter((p) => p.type === "tool"))
      : [];
  const evaluatesOf = (c: G1Case) => obs.evaluateEvents.filter((e) => e.sessionID === c.sessionID);
  const expectBlocked = (c: G1Case, tool: string, codemode: boolean) => {
    expectRan(c);
    expect(contextText(c)).toContain(`${BLOCK_TEXT}g1-probe rejected ${tool} for ${c.agent}`);
    expect(hooksOf(c).some((e) => e.tool === tool && e.agent === c.agent && e.codemode === codemode)).toBe(true);
  };
  // A model-level call the hook rejected: the host records the call as failed and not executed, with the hook's error.
  const expectTopLevelRejected = (c: G1Case, tool: string) => {
    const parts = toolParts(c).filter((p) => p.name === tool);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.executed).toBe(false);
    expect(parts[0]!.state?.status).toBe("error");
    expect(parts[0]!.state?.error?.message).toBe(`${BLOCK_TEXT}g1-probe rejected ${tool} for ${c.agent}`);
  };
  const expectNotBlocked = (c: G1Case) => {
    expectRan(c);
    expect(contextText(c)).not.toContain("FREEDOM_GUARD_BLOCKED");
  };

  it("probe ran every case to completion without errors", () => {
    expect(obs.errors).toEqual([]);
    expect(obs.cases.map((c) => c.id)).toEqual([
      "a-control",
      "a-guarded",
      "b-control",
      "b-guarded",
      "bn-control",
      "bn-guarded",
      "c-control",
      "c-guarded",
      "c-cm-control",
      "c-cm-guarded",
    ]);
    for (const c of obs.cases) expectRan(c);
  });

  it("(a) control: `write` runs for the non-guarded agent (positive control)", () => {
    const c = caseOf("a-control");
    expectNotBlocked(c);
    expect(repoFile("g1-a-control.txt")).toBe(true);
  });

  it("(a) guarded: an allowed `write` is rejected before its body runs", () => {
    const c = caseOf("a-guarded");
    expectBlocked(c, "write", false);
    expectTopLevelRejected(c, "write");
    expect(repoFile("g1-a-guarded.txt")).toBe(false);
    // The write tool's own `edit` permission check never ran (the control's did, with `allow`).
    expect(evaluatesOf(c)).toEqual([]);
    expect(evaluatesOf(caseOf("a-control")).map((e) => [e.action, e.effect])).toEqual([["edit", "allow"]]);
  });

  it("(b) control: `execute` runs its script for the non-guarded agent (positive control)", () => {
    const c = caseOf("b-control");
    expectNotBlocked(c);
    expect(marker("b-control")).toBe(true);
    expect(contextText(c)).toContain("B_SCRIPT_RAN");
  });

  it("(b) guarded: the `execute` tool itself is rejected before its script runs", () => {
    const c = caseOf("b-guarded");
    expectBlocked(c, "execute", false);
    expectTopLevelRejected(c, "execute");
    expect(marker("b-guarded")).toBe(false);
    expect(bodiesOf(c)).toEqual([]);
    expect(hooksOf(c).map((e) => e.tool)).toEqual(["execute"]);
  });

  it("(b-nested) control: a nested Code Mode call runs for the non-guarded agent (positive control)", () => {
    const c = caseOf("bn-control");
    expectNotBlocked(c);
    expect(marker("bn-control")).toBe(true);
    expect(hooksOf(c).some((e) => e.tool === "g1_probe_cm" && e.codemode === true)).toBe(true);
  });

  it("(b-nested) guarded: the script runs, but its nested call is rejected before the tool body runs", () => {
    const c = caseOf("bn-guarded");
    expectBlocked(c, "g1_probe_cm", true);
    expect(marker("bn-witness")).toBe(true); // the script itself ran (execute is not in this agent's list)
    expect(marker("bn-guarded")).toBe(false);
    expect(contextText(c)).toContain("BN_NESTED_ERROR FREEDOM_GUARD_BLOCKED");
    const execute = toolParts(c).filter((p) => p.name === "execute");
    expect(execute).toHaveLength(1);
    expect(execute[0]!.state?.metadata?.toolCalls?.map((t) => [t.tool, t.status])).toEqual([
      ["g1_probe_witness", "completed"],
      ["g1_probe_cm", "error"],
    ]);
    expect(bodiesOf(c).map((b) => b.marker)).toEqual(["bn-witness"]);
  });

  it("(c) control: a plugin tool without permission.assert runs for the non-guarded agent (positive control)", () => {
    const c = caseOf("c-control");
    expectNotBlocked(c);
    expect(marker("c-control")).toBe(true);
  });

  it("(c) guarded: a plugin tool without permission.assert is rejected before its body runs", () => {
    const c = caseOf("c-guarded");
    expectBlocked(c, "g1_probe_direct", false);
    expectTopLevelRejected(c, "g1_probe_direct");
    expect(marker("c-guarded")).toBe(false);
    expect(bodiesOf(c)).toEqual([]);
  });

  it("(c, supplementary) a Code Mode-only plugin tool called at the top level is rejected (control runs)", () => {
    const control = caseOf("c-cm-control");
    expectNotBlocked(control);
    expect(marker("c-cm-control")).toBe(true);
    const c = caseOf("c-cm-guarded");
    expectBlocked(c, "g1_probe_cm", true);
    expectTopLevelRejected(c, "g1_probe_cm");
    expect(marker("c-cm-guarded")).toBe(false);
    expect(bodiesOf(c)).toEqual([]);
  });

  it("evidence: execute.before event shape (Promise API)", () => {
    expect(obs.hookEvents.length).toBeGreaterThan(0);
    for (const e of obs.hookEvents) {
      for (const key of ["agent", "codemode", "id", "input", "messageID", "sessionID", "tool"]) expect(e.keys).toContain(key);
      expect(typeof e.agent).toBe("string");
      expect(typeof e.sessionID).toBe("string");
    }
    fs.writeFileSync(
      path.join(g1Evidence, "g1-summary.json"),
      JSON.stringify(
        {
          cases: obs.cases.map((c) => ({
            id: c.id,
            agent: c.agent,
            sessionID: c.sessionID,
            finished: c.wait?.finished,
            blockedText: contextText(c).includes("FREEDOM_GUARD_BLOCKED"),
            hookEvents: hooksOf(c).map((e) => ({ tool: e.tool, agent: e.agent, codemode: e.codemode })),
            bodyRuns: bodiesOf(c).map((b) => `${b.tool}:${b.marker}`),
          })),
          markers: fs.readdirSync(markerDir).sort(),
          eventKeys: [...new Set(obs.hookEvents.flatMap((e) => e.keys))].sort(),
          tools: obs.tools,
        },
        null,
        2,
      ),
    );
  });
});
