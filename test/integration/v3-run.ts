/**
 * Shared runner for the v3 Host observations (plan Task 0 gates and Task 8 acceptance). One call = one isolated run
 * root, one Host process, one scripted mock LLM (and optionally the loopback web Mock), one driver plugin that creates
 * sessions and records raw observations, then a clean stop. It reports observations only; judging is done by the callers.
 *
 * Refuses to start unless the preflight passes (fixed Bun, fixed Host tarball SHA-256, declared isolated network,
 * writable storage). It never downloads the Host: `fetch-host.sh` is fed from the cache directory FREEDOM_HOST_CACHE,
 * which the operator seeds with the pinned tarball.
 */
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHost } from "./harness/start.js";
import { blockers, preflight } from "./v3-preflight.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.resolve(here, "../..");
const harness = path.join(here, "harness");
const sh = (file: string, args: string[]): string =>
  execFileSync("/bin/sh", [file, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const runner = (...args: string[]) => sh(path.join(harness, "runner.sh"), args);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bunExecutable = process.env.FREEDOM_BUN_BIN ?? "bun";
const tarExecutable = "/usr/bin/tar";

export interface V3Call { tool: string; args: Record<string, unknown>; sleep?: number }
/** `tools` = several calls in one model response. */
export type V3Step = V3Call | { tools: V3Call[]; sleep?: number };
/** Paths of one run root, for options that must mention them. `repo` is the realpath the host reports. */
export interface RunPaths { root: string; repo: string; pkgDir: string; observerDir: string; denyDir: string }
type FromPaths<T> = T | ((p: RunPaths) => T);
export interface HostApi {
  repo: string;
  root: string;
  api(method: string, path: string, body?: unknown): Promise<unknown>;
  /** The host's own command line, against the running server. Returns its exit code and output. */
  cli(...args: string[]): Promise<{ code: number; output: string }>;
}
/** Answers one native request. `marker`: a file (relative to the repo) that must not appear while it is open. `link`: replaced by a symbolic link before the answer. */
export interface Pending { marker: string; decision?: "once" | "always" | "reject"; link?: { path: string; target: string } }
export interface V3Case { id: string; agent: string; steps: V3Step[]; switchTo?: string; asChild?: boolean; children?: boolean; pending?: Pending; waitMs?: number;
  /** Session permissions set before the prompt. */ permissions?: Rule[];
  /** A background result does not end the scripted plan. */ keepPlan?: boolean }
export type Rule = { action: string; resource: string; effect: "allow" | "ask" | "deny" };
export interface V3Options {
  /** Freedom plugin options. `undefined` = no Freedom entry options (v0.6.0 defaults). `null` = Freedom not loaded. */
  freedom?: FromPaths<Record<string, unknown>> | null;
  /** Config `agents` (non-Freedom fixture agents such as `gate-probe`, or a user-defined `freedom/*`). */
  agents?: Record<string, unknown>;
  /** Global `permissions`. */
  permissions?: Rule[];
  /** MCP fixture servers by configured name -> fixture mode. */
  mcp?: Record<string, "default" | "a" | "a_b">;
  /** MCP server `codemode` flag. Host default is true (a direct call is then repaired into a Code Mode call); false = direct tools. Default here: false. */
  mcpCodemode?: boolean;
  /** Host `experimental` config, such as the off-by-default `todo` tool. */
  experimental?: Record<string, unknown>;
  cases: FromPaths<V3Case[]>;
  /** The host's `worktree.directory`. */
  worktreeDirectory?: string;
  /** Model id. The host picks the file tools it offers by it. Default: `scripted`. */
  modelID?: string;
  /** The host's `formatter` config. */
  formatter?: unknown;
  /** Extra plugin config entries, after the observer. */
  plugins?: FromPaths<unknown[]>;
  /** Record the host facts of the worktree gate in `obs.host`. */
  observeHost?: boolean;
  /** Runs before the host starts (fixture repo preparation). */
  prepare?: (p: RunPaths) => void;
  /** Runs against the started host before the first case. */
  beforeCases?: (h: HostApi) => Promise<void>;
  /** Runs after the last case, before the host stops. */
  afterCases?: (h: HostApi) => Promise<void>;
  /** Stop the host, start it again on the same data, and run these cases. */
  restart?: { freedom?: FromPaths<Record<string, unknown>>; prepare?: (p: RunPaths) => void; beforeCases?: (h: HostApi) => Promise<void>; cases: FromPaths<V3Case[]> };
  /** Tools the explicit deny fixture rejects (F-4 (C) only). */
  deny?: string[];
  web?: boolean;
}
export interface JsonlRecord { at: number; kind: string; [k: string]: unknown }
export interface V3Run {
  name: string;
  dir: string;
  obs: { done: boolean; errors: unknown[]; cases: Array<Record<string, any>>; agents?: unknown; host?: any };
  /** Observations after `restart`. */
  second?: V3Run["obs"];
  /** Case id -> tool names the model was offered in that case's first request. */
  modelTools: Record<string, string[]>;
  /** `git worktree list` paths of the repo at the end (first = main checkout). */
  worktrees: string[];
  paths: RunPaths;
  /** Selected files at the end: paths relative to the run root. */
  files: string[];
  events: JsonlRecord[];
  denied: JsonlRecord[];
  mcpCalls: Array<Record<string, unknown>>;
  /** Content of the fixture's side-effect file (ROOT/tmp/note), or undefined when no `write_note` body ran. */
  note: string | undefined;
  /** File names in the run's repo directory at the end (side effects of scripted commands). */
  repoFiles: string[];
  web: Array<{ n: number; kind: string; host: string; path: string; token: string }>;
  freedomLog: string[];
  apiAgents: Array<Record<string, any>>;
  stopped: boolean;
}

const jsonl = (file: string): JsonlRecord[] =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as JsonlRecord) : [];

/** Tool names offered in the first request of each case, from the mock's request log. */
function offeredTools(dir: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const { body } = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { body: { tools?: Array<{ function?: { name?: string } }>; messages?: unknown } };
    const id = /CASE:([^:"]+):/.exec(JSON.stringify(body.messages ?? []))?.[1];
    if (id === undefined || id in out || !body.tools) continue;
    out[id] = body.tools.map((t) => String(t.function?.name));
  }
  return out;
}

/** Every path under the run root except host, package, data and `.git` internals. */
function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.name === ".git" || ["host", "pkg", "xdg", "plugins", "mock-requests", "mock-requests.first"].includes(rel)) continue;
      out.push(rel);
      if (e.isDirectory()) walk(rel);
    }
  };
  walk("");
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

type CleanupFailure = { error: unknown };
export function teardownOutcome(
  stopped: boolean,
  keepRunRoot: boolean,
  runFailure?: CleanupFailure,
  stopFailure?: CleanupFailure,
  evidenceCopied = true,
): { removeRoot: boolean; failure: CleanupFailure | undefined } {
  return { removeRoot: stopped && !keepRunRoot && evidenceCopied, failure: runFailure ?? stopFailure };
}

let packed = "";
/** Builds the repo once and packs it into a directory outside the repo; the tarball is extracted into each run root. */
export function packFreedom(parent: string): string {
  if (packed) return packed;
  // A prebuilt tarball (FREEDOM_PACKED_TARBALL) skips `bun run build` / `bun pm pack`: no Bun is invoked at all.
  if (process.env.FREEDOM_PACKED_TARBALL) {
    packed = process.env.FREEDOM_PACKED_TARBALL;
    return packed;
  }
  execFileSync(bunExecutable, ["run", "build"], { cwd: repo, stdio: "pipe" });
  const dir = fs.mkdtempSync(path.join(parent, "freedom-pack-"));
  execFileSync(bunExecutable, ["pm", "pack", "--destination", dir], { cwd: repo, stdio: "pipe" });
  const tgz = fs.readdirSync(dir).filter((f) => f.endsWith(".tgz"));
  if (tgz.length !== 1) throw new Error(`expected one tarball in ${dir}`);
  packed = path.join(dir, tgz[0]!);
  return packed;
}

/** Throws `BLOCKED: ...` unless every required runtime condition holds. Nothing is started in that case. */
export function requireRuntime(): void {
  const stop = blockers(preflight());
  if (stop.length > 0) throw new Error(`BLOCKED: ${stop.map((c) => `${c.id} (${c.detail})`).join("; ")}`);
}

export async function runV3(name: string, evidence: string, tarball: string, o: V3Options): Promise<V3Run> {
  requireRuntime();
  const dir = path.join(evidence, name);
  fs.mkdirSync(dir, { recursive: true });
  const log = (line: string) => fs.appendFileSync(path.join(dir, "harness.log"), `${new Date().toISOString()} ${line}\n`);
  const root = runner("init");
  log(`root ${root}`);
  let stopped = false;
  let result: V3Run | undefined;
  let runFailure: CleanupFailure | undefined;
  let stopFailure: CleanupFailure | undefined;
  let evidenceCopied = true;
  try {
    const host = sh(path.join(harness, "fetch-host.sh"), [path.join(root, "host")]);
    fs.writeFileSync(path.join(dir, "host-version.txt"), `${runner("exec", root, host, "--version")}\n`);

    const pluginRoot = path.join(root, "plugins");
    const observerDir = path.join(pluginRoot, "observer");
    const denyDir = path.join(pluginRoot, "deny");
    fs.mkdirSync(observerDir, { recursive: true });
    fs.mkdirSync(denyDir, { recursive: true });
    fs.copyFileSync(path.join(here, "fixtures/gates-v3-observer/server.js"), path.join(observerDir, "server.js"));
    fs.copyFileSync(path.join(here, "fixtures/gates-v3-deny/server.js"), path.join(denyDir, "server.js"));
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
    let pkgDir = "";
    if (o.freedom !== null) {
      const parent = path.join(root, "pkg");
      fs.mkdirSync(parent);
      execFileSync(tarExecutable, ["-xzf", tarball, "-C", parent], { stdio: "pipe" });
      pkgDir = path.join(parent, "package");
    }

    const python = process.env.FREEDOM_PYTHON || "/usr/bin/python3";
    const outFile = path.join(root, "v3-observations.json");
    const eventsFile = path.join(root, "v3-gates.jsonl");
    const denyFile = path.join(root, "v3-deny.jsonl");
    const passwordFile = path.join(root, "server.password");
    const password = randomBytes(24).toString("hex");
    fs.writeFileSync(passwordFile, password, { mode: 0o600 });
    const configFile = path.join(root, "xdg/config/opencode/opencode.jsonc");

    const paths: RunPaths = { root, repo: fs.realpathSync(path.join(root, "repo")), pkgDir, observerDir, denyDir };
    const at = <T>(v: FromPaths<T>): T => (typeof v === "function" ? (v as (p: RunPaths) => T)(paths) : v);
    let phase = { out: outFile, gate: path.join(root, "gate-1"), cases: at(o.cases), freedom: o.freedom };
    o.prepare?.(paths);

    const writeConfig = ({ mockPort }: { serverPort: number; mockPort: number; webPort?: number }) => {
      const modelID = o.modelID ?? "scripted";
      const servers: Record<string, unknown> = {};
      for (const [server, mode] of Object.entries(o.mcp ?? {})) {
        servers[server] = { type: "local", command: [python, path.join(here, "fixtures/mcp_fixture.py"), root, mode], codemode: o.mcpCodemode ?? false };
      }
      const config = {
        $schema: "https://opencode.ai/config.json",
        model: `mock/${modelID}`,
        providers: {
          mock: {
            name: "Mock (scripted, no inference)",
            env: ["MOCK_API_KEY"],
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: `http://127.0.0.1:${mockPort}/v1` },
            models: { [modelID]: { name: "Scripted" } },
          },
        },
        permissions: o.permissions ?? [],
        ...(o.agents ? { agents: o.agents } : {}),
        ...(o.experimental ? { experimental: o.experimental } : {}),
        ...(o.formatter !== undefined ? { formatter: o.formatter } : {}),
        ...(o.worktreeDirectory ? { worktree: { directory: o.worktreeDirectory } } : {}),
        ...(Object.keys(servers).length > 0 ? { mcp: { servers } } : {}),
        plugins: [
          ...(phase.freedom === null ? [] : [phase.freedom === undefined ? { package: pkgDir } : { package: pkgDir, options: at(phase.freedom) }]),
          { package: observerDir, options: { outFile: phase.out, jsonlFile: eventsFile, repoDir: paths.repo, cases: phase.cases, gateFile: phase.gate, observeHost: o.observeHost ?? false } },
          ...(o.plugins ? at(o.plugins) : []),
          ...(o.deny ? [{ package: denyDir, options: { jsonlFile: denyFile, deny: o.deny } }] : []),
        ],
      };
      fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
      fs.copyFileSync(configFile, path.join(dir, "opencode.jsonc"));
    };

    const start = () => startHost({ root, host, python, ...(o.web ? { web: { python } } : {}), writeConfig, log });
    let started = await start();
    const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const h: HostApi = {
      root, repo: paths.repo,
      async api(method, route, body) {
        const res = await fetch(`http://127.0.0.1:${started.serverPort}${route}`, {
          method, headers: { authorization: auth, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`${name}: ${method} ${route} returned HTTP ${res.status}: ${text.slice(0, 300)}`);
        return text === "" ? undefined : JSON.parse(text);
      },
      // Asynchronous: this process may have to serve the run meanwhile. The password is read inside, never an argument.
      cli: (...args) => new Promise((resolve) => {
        const script = 'OPENCODE_PASSWORD=$(cat "$1/server.password"); export OPENCODE_PASSWORD; shift; exec "$@"';
        execFile("/bin/sh", [path.join(harness, "runner.sh"), "exec", root, "/bin/sh", "-c", script, "sh", root, host, ...args, "--server", `http://127.0.0.1:${started.serverPort}`],
          { encoding: "utf8", timeout: 60_000 }, (error, stdout, stderr) => resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, output: `${stdout}\n${stderr}` })).stdin?.end();
      }),
    };
    const drive = async (before?: (x: HostApi) => Promise<void>): Promise<V3Run["obs"]> => {
      await h.api("GET", "/api/agent");
      await before?.(h);
      fs.writeFileSync(phase.gate, "");
      for (let i = 0; i < 2400; i++) {
        await sleep(250);
        if (!fs.existsSync(phase.out)) continue;
        const current = JSON.parse(fs.readFileSync(phase.out, "utf8")) as V3Run["obs"];
        if (current.done) return current;
      }
      throw new Error(`${name}: the driver did not finish`);
    };
    const obs = await drive(o.beforeCases);
    await o.afterCases?.(h);
    const modelTools = offeredTools(path.join(root, "mock-requests"));
    let second: V3Run["obs"] | undefined;
    if (o.restart) {
      runner("stop", root);
      for (const f of ["server.log", "mock.log", "mock-requests"]) fs.renameSync(path.join(root, f), path.join(root, `${f}.first`));
      o.restart.prepare?.(paths);
      phase = { out: path.join(root, "v3-observations-2.json"), gate: path.join(root, "gate-2"), cases: at(o.restart.cases), freedom: o.restart.freedom ?? o.freedom };
      started = await start();
      second = await drive(o.restart.beforeCases);
      Object.assign(modelTools, offeredTools(path.join(root, "mock-requests")));
    }
    const agentsRes = await fetch(`http://127.0.0.1:${started.serverPort}/api/agent`, { headers: { authorization: auth } });
    const apiAgents = ((JSON.parse(await agentsRes.text()) as { data?: Array<Record<string, any>> }).data ?? []);

    const note = path.join(root, "tmp", "note");
    const webDir = path.join(root, "mock-web");
    const web = o.web && fs.existsSync(webDir)
      ? fs.readdirSync(webDir).filter((f) => /^web-\d+\.json$/.test(f)).sort().map((f) => JSON.parse(fs.readFileSync(path.join(webDir, f), "utf8")))
      : [];
    const serverLog = path.join(root, "server.log");
    const freedomLog = fs.existsSync(serverLog) ? fs.readFileSync(serverLog, "utf8").split("\n").filter((l) => l.includes("freedom")) : [];
    const completed: V3Run = {
      name, dir, obs, modelTools, paths, ...(second ? { second } : {}),
      worktrees: runner("exec", root, "/usr/bin/git", "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)),
      files: listFiles(root),
      events: jsonl(eventsFile), denied: jsonl(denyFile),
      mcpCalls: jsonl(path.join(root, "fixture-calls.jsonl")),
      repoFiles: fs.existsSync(path.join(root, "repo")) ? fs.readdirSync(path.join(root, "repo")).sort() : [], note: fs.existsSync(note) ? fs.readFileSync(note, "utf8") : undefined, web, freedomLog, apiAgents, stopped: false,
    };
    fs.writeFileSync(path.join(dir, "stop.txt"), runner("stop", root));
    stopped = true;
    completed.stopped = true;
    // Keep the result until teardown has completed so failures can be reported after `finally`.
    result = completed;
  } catch (e) {
    runFailure = { error: e };
  } finally {
    if (!stopped) {
      try {
        runner("stop", root);
        stopped = true;
      } catch (e) {
        log(`STOP FAILED: ${e instanceof Error ? e.message : String(e)}`);
        stopFailure = { error: e };
      }
    }
    for (const file of [
      "server.log",
      "server.log.first",
      "mock.log",
      "web.log",
      "v3-observations.json",
      "v3-observations-2.json",
      "v3-gates.jsonl",
      "v3-deny.jsonl",
      "fixture-calls.jsonl",
    ]) {
      try {
        const source = path.join(root, file);
        if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, file));
      } catch (e) {
        evidenceCopied = false;
        log(`EVIDENCE COPY FAILED (${file}): ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  if (!evidenceCopied && runFailure === undefined) {
    runFailure = { error: new Error(`${name}: failed to copy run evidence; root retained`) };
  }
  const outcome = teardownOutcome(stopped, process.env.FREEDOM_KEEP_RUN_ROOT === "1", runFailure, stopFailure, evidenceCopied);
  // A stopped, marked run root is removed only when its evidence was copied successfully.
  if (outcome.removeRoot && fs.existsSync(path.join(root, ".freedom-run"))) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (e) {
      log(`ROOT REMOVE FAILED: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (outcome.failure) throw outcome.failure.error;
  if (!result) throw new Error(`${name}: run completed without a result`);
  return result;
}

/** Tool parts of a case, in order, normalized: executed flag, status and the error message. */
export function toolParts(c: Record<string, any>): Array<{ name: string; executed: boolean | undefined; status: string | undefined; error: string | undefined; output: string }> {
  const ctx = c.context;
  if (!ctx?.ok || !Array.isArray(ctx.value)) return [];
  return (ctx.value as Array<{ type?: string; content?: any[] }>)
    .filter((m) => m.type === "assistant" && Array.isArray(m.content))
    .flatMap((m) => m.content!.filter((p) => p.type === "tool"))
    .map((p) => ({ name: String(p.name), executed: p.executed, status: p.state?.status, error: p.state?.error?.message, output: Array.isArray(p.state?.content) ? p.state.content.map((x: { text?: string }) => x.text ?? "").join("\n") : "" }));
}

export type Outcome = "SUCCEEDED" | "ERRORED" | "NOT_RUN" | "UNKNOWN";
/**
 * SUCCEEDED = the tool part completed; ERRORED = it ended in an error (the message says who rejected it; whether the body
 * ran is decided from side effects, never from `executed`, which is provider metadata); NOT_RUN = no such tool part.
 */
export function outcomeOf(c: Record<string, any> | undefined, tool: string, index = 0): Outcome {
  if (!c || c.error || !c.prompt?.ok) return "NOT_RUN";
  const parts = toolParts(c).filter((p) => p.name === tool);
  const part = parts[index];
  if (!part) return "NOT_RUN";
  if (part.status === "completed") return "SUCCEEDED";
  if (part.status === "error") return "ERRORED";
  return "UNKNOWN";
}
export const caseOf = (run: V3Run, id: string) => run.obs.cases.find((c) => c.id === id);
