/**
 * Early gates G2 (collision disposal) and G3 (idleness semantics), spec 11.1. Opt-in: the whole suite is
 * skipped unless FREEDOM_INTEGRATION=1. Zero cost: the host talks only to the scripted mock LLM.
 *
 * Isolation (spec 11): the pinned host artifact (fetch-host.sh, SHA-256 checked on the tarball) runs under
 * `env -i` with a per-run HOME / XDG / TMPDIR (runner.sh). Freedom's real sources are compiled into the
 * per-run fixture plugin directory; the repo's own dist/ is not touched.
 *
 * Raw evidence goes to $FREEDOM_GATES_EVIDENCE (default ${TMPDIR:-/tmp}/freedom-gates-<timestamp>).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_SPECS, markerFor } from "../../src/agents/catalog.js";
import { hasFreedomTrace, type AgentView } from "../../src/agents/integrity.js";
import { rulesFor, type Rule } from "../../src/guard/matrix.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const harness = path.join(here, "harness");
const tmpBase = process.env.TMPDIR || "/tmp";
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const evidence = process.env.FREEDOM_GATES_EVIDENCE || path.join(tmpBase, `freedom-gates-${stamp}`);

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });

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
    fs.mkdirSync(evidence, { recursive: true });
    const log = (line: string) => fs.appendFileSync(path.join(evidence, "harness.log"), `${new Date().toISOString()} ${line}\n`);

    const host = sh(path.join(harness, "fetch-host.sh"), []);
    log(`host ${host}`);
    root = runner("init");
    log(`root ${root}`);
    const version = runner("exec", root, host, "--version");
    log(`version ${version}`);
    fs.writeFileSync(path.join(evidence, "host-version.txt"), `${version}\n`);

    // Freedom's real sources, compiled into the fixture plugin directory (not the repo's dist/).
    const pluginDir = path.join(root, "plugin");
    execFileSync(path.join(repo, "node_modules/.bin/tsc"), ["-p", path.join(repo, "tsconfig.build.json"), "--outDir", path.join(pluginDir, "freedom"), "--declaration", "false"], { cwd: repo, stdio: "pipe" });
    fs.copyFileSync(path.join(here, "fixtures/gates-plugin/server.js"), path.join(pluginDir, "server.js"));

    const serverPort = await freePort();
    const mockPort = await freePort();
    expect([18450, 18451]).not.toContain(serverPort);
    expect([18450, 18451]).not.toContain(mockPort);
    const outFile = path.join(root, "observations.json");
    const config = {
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
    };
    const configFile = path.join(root, "xdg/config/opencode/opencode.jsonc");
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
    fs.copyFileSync(configFile, path.join(evidence, "opencode.jsonc"));
    const password = randomBytes(24).toString("hex");
    fs.writeFileSync(path.join(root, "server.password"), password, { mode: 0o600 });

    const python = process.env.FREEDOM_PYTHON || "/usr/bin/python3";
    runner("start-mock", root, python, String(mockPort));
    runner("start-server", root, host, String(serverPort));
    log(`ports server=${serverPort} mock=${mockPort}`);

    const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    let listening = false;
    for (let i = 0; i < 150 && !listening; i++) {
      await sleep(200);
      listening = fs.existsSync(path.join(root, "server.log")) && fs.readFileSync(path.join(root, "server.log"), "utf8").includes("server listening");
    }
    if (!listening) throw new Error("host server did not start; see server.log");
    // The first request instantiates the location, which loads the fixture plugin.
    const res = await fetch(`http://127.0.0.1:${serverPort}/api/agent`, { headers: { authorization: auth } });
    log(`GET /api/agent -> ${res.status}`);
    fs.writeFileSync(path.join(evidence, "api-agent.json"), await res.text());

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
      for (const name of ["server.log", "mock.log", "observations.json"]) {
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

    it("evidence: kira and andrew are VERIFIED (full-system fingerprint matches at runtime)", () => {
      expect(obs.g2.statusSettled["freedom/kira"]?.state).toBe("VERIFIED");
      expect(obs.g2.statusSettled["freedom/andrew"]?.state).toBe("VERIFIED");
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
      // time AND context (no busy/idle, no user/assistant message).
      const indistinguishable = run.filter(
        (r) => r.at >= obs.g3.promptReturnedAt && r.timeRule === "not-busy" && r.conversation === false,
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
