/**
 * Shared runner for the v3 Host observations (plan Task 0 gates and Task 8 acceptance). One call = one isolated run
 * root, one Host process, one scripted mock LLM (and optionally the loopback web Mock), one driver plugin that creates
 * sessions and records raw observations, then a clean stop. It reports observations only; judging is done by the callers.
 *
 * Refuses to start unless the preflight passes (fixed Bun, fixed Host tarball SHA-256, declared isolated network,
 * writable storage). It never downloads the Host: `fetch-host.sh` is fed from the cache directory FREEDOM_HOST_CACHE,
 * which the operator seeds with the pinned tarball.
 */
import { execFileSync } from "node:child_process";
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

export interface V3Step { tool: string; args: Record<string, unknown> }
export interface V3Case { id: string; agent: string; steps: V3Step[]; switchTo?: string; asChild?: boolean; children?: boolean; pending?: { marker: string }; waitMs?: number }
export type Rule = { action: string; resource: string; effect: "allow" | "ask" | "deny" };
export interface V3Options {
  /** Freedom plugin options. `undefined` = no Freedom entry options (v0.6.0 defaults). `null` = Freedom not loaded. */
  freedom?: Record<string, unknown> | null;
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
  cases: V3Case[];
  /** Tools the explicit deny fixture rejects (F-4 (C) only). */
  deny?: string[];
  web?: boolean;
}
export interface JsonlRecord { at: number; kind: string; [k: string]: unknown }
export interface V3Run {
  name: string;
  dir: string;
  obs: { done: boolean; errors: unknown[]; cases: Array<Record<string, any>>; agents?: unknown };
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

    const writeConfig = ({ mockPort }: { serverPort: number; mockPort: number; webPort?: number }) => {
      const servers: Record<string, unknown> = {};
      for (const [server, mode] of Object.entries(o.mcp ?? {})) {
        servers[server] = { type: "local", command: [python, path.join(here, "fixtures/mcp_fixture.py"), root, mode], codemode: o.mcpCodemode ?? false };
      }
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
        permissions: o.permissions ?? [],
        ...(o.agents ? { agents: o.agents } : {}),
        ...(o.experimental ? { experimental: o.experimental } : {}),
        ...(Object.keys(servers).length > 0 ? { mcp: { servers } } : {}),
        plugins: [
          ...(o.freedom === null ? [] : [o.freedom === undefined ? { package: pkgDir } : { package: pkgDir, options: o.freedom }]),
          { package: observerDir, options: { outFile, jsonlFile: eventsFile, repoDir: path.join(root, "repo"), cases: o.cases } },
          ...(o.deny ? [{ package: denyDir, options: { jsonlFile: denyFile, deny: o.deny } }] : []),
        ],
      };
      fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
      fs.copyFileSync(configFile, path.join(dir, "opencode.jsonc"));
    };

    const started = await startHost({ root, host, python, ...(o.web ? { web: { python } } : {}), writeConfig, log });
    const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const first = await fetch(`http://127.0.0.1:${started.serverPort}/api/agent`, { headers: { authorization: auth } });
    await first.text();
    if (!first.ok) throw new Error(`${name}: GET /api/agent returned HTTP ${first.status}`);

    let obs: V3Run["obs"] | undefined;
    for (let i = 0; i < 2400 && !obs; i++) {
      await sleep(250);
      if (!fs.existsSync(outFile)) continue;
      const current = JSON.parse(fs.readFileSync(outFile, "utf8")) as V3Run["obs"];
      if (current.done) obs = current;
    }
    if (!obs) throw new Error(`${name}: the driver did not finish`);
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
      name, dir, obs,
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
      "mock.log",
      "web.log",
      "v3-observations.json",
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
