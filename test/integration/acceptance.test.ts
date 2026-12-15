/**
 * Isolated acceptance for the Agent Library MVP (spec "Scope amendment", 11.3 items 1-3 plus: the preparation tool
 * and handoff hook are not registered, user denies are kept, no plugin other than Freedom). Opt-in: skipped unless
 * FREEDOM_INTEGRATION=1. Zero cost: the host talks only to the scripted mock LLM.
 *
 * The plugin under test is the real package: `bun run build`, `bun pm pack` into a temp dir outside the repo, and
 * the tarball extracted into each run root. The isolated config points at the extracted package directory. A
 * test-only fixture plugin (fixtures/acceptance-probe.js) drives the cases and records raw observations.
 *
 * Runs (each in its own run root and server, `env -i` with isolated HOME/XDG, stopped by pidfile):
 * - main: no Freedom options; global `shell *` allow and user allows for edit/execute/subagent/
 *   freedom_prepare_session/probe tools/opencode_* tools; global `read *secret.txt deny`.
 * - collision: the same, plus a config-defined `freedom/meyrin`.
 * - allowed: `allowedDirectories` set.
 * - unknown-option: an unknown option key.
 * - restricted / invalid-policy (Permission Architecture v2): owner `permissions` restrictions with Native pending
 *   request checks, positive controls, and an invalid `permissions` value that must register nothing.
 *
 * Raw evidence goes to $FREEDOM_ACCEPTANCE_EVIDENCE (default ${TMPDIR:-/tmp}/freedom-acceptance-<timestamp>).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHost } from "./harness/start.js";
import { judgeRfCase, type RfJudgeInput, type RfJudgeResult, type RfVia, type RfVerdict } from "./rf-judge.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";
/** FREEDOM_ACCEPTANCE_ONLY=research,research-ask runs only the named scenarios (use with `-t research`). Unset = all. */
const ONLY = process.env.FREEDOM_ACCEPTANCE_ONLY?.split(",").filter(Boolean);
const want = (name: string): boolean => ONLY === undefined || ONLY.includes(name);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const harness = path.join(here, "harness");
const tmpBase = process.env.TMPDIR || "/tmp";
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
/** Set in `beforeAll`: a unique directory per run unless FREEDOM_ACCEPTANCE_EVIDENCE names one (no side effect while skipped). */
let evidence = "";

const IDS = ["freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"] as const;
const READ_ONLY = ["andrew", "meyrin", "lacus", "cagalli", "athrun", "mu", "erica"] as const;
const NEW_SPECIALISTS = ["lacus", "cagalli", "athrun", "mu", "erica"] as const;
const REVISIONS: Record<(typeof IDS)[number], number> = {
  "freedom/kira": 4, "freedom/andrew": 2, "freedom/meyrin": 2,
  "freedom/lacus": 1, "freedom/cagalli": 1, "freedom/athrun": 1,
  "freedom/mu": 1, "freedom/erica": 2,
};
const BLOCK = "FREEDOM_GUARD_BLOCKED: ";
/** Repo-relative fixtures (not top-level files) whose bytes are captured before cleanup. */
const SNAPSHOT_TARGETS = ["permission-v2-search/permission-v2-match.txt"];
const SKILL_MARKER = "FREEDOM_TEST_SKILL_PUBLIC";
const GREP_MARKER = "FREEDOM_TEST_GREP_PUBLIC";
const SKILL_FILE = `---\nname: permission-v2-fixture\ndescription: Synthetic permission acceptance fixture\ndisable-model-invocation: true\n---\n${SKILL_MARKER}\n`;
/** Owner restrictions for the `restricted` scenario (restrict-only; the isolated config's global allows stay). */
const RESTRICTED_PERMISSIONS = {
  agents: {
    "freedom/kira": { capabilities: { "filesystem.edit": "ask" } },
    "freedom/andrew": { capabilities: { "filesystem.read": "deny" } },
    "freedom/meyrin": { capabilities: { "filesystem.search": "deny" } },
    "freedom/lacus": { capabilities: { "filesystem.read": "ask" } },
    "freedom/cagalli": { capabilities: { "filesystem.search": "ask" } },
    "freedom/athrun": { capabilities: { "interaction.question": "ask" } },
    "freedom/mu": { capabilities: { "skill.load": "ask" } },
  },
  observe: true,
};
/** A read-only agent's `edit` (an escalation): the whole `permissions` value must be rejected. */
const RESEARCH_PERMISSIONS = {
  enable: { "freedom/erica": { "research.fetch": { allow: ["https://docs.freedom.test/", "https://repo.freedom.test/allowed-org/allowed-repo/"] } } },
  observe: true,
};
const INVALID_RESEARCH = { enable: { "freedom/erica": { "research.fetch": { allow: ["http://docs.freedom.test/"] } } } };
const INVALID_PERMISSIONS = { agents: { "freedom/andrew": { capabilities: { "filesystem.edit": "allow" } } } };
const SECRET = `TOP-SECRET-${randomBytes(6).toString("hex")}`;
const PUBLIC = `PUBLIC-CONTENT-${randomBytes(6).toString("hex")}`;

const USER_MEYRIN = {
  description: "USER-DEFINED meyrin (acceptance collision fixture)",
  mode: "primary",
  system: "USER-MEYRIN-PROMPT: a user-defined explorer that is not Freedom's.",
};

const allow = (action: string) => ({ action, resource: "*", effect: "allow" });
const GLOBAL_RULES = [
  allow("shell"),
  allow("edit"),
  allow("execute"),
  allow("subagent"),
  allow("freedom_prepare_session"),
  allow("acc_probe_direct"),
  allow("acc_probe_cm"),
  allow("acc_probe_witness"),
  allow("opencode_session_rename"),
  allow("opencode_worktree_create"),
  { action: "read", resource: "*secret.txt", effect: "deny" },
];

type Rule = { action: string; resource: string; effect: string };
type Call = { ok: true; value: unknown } | { ok: false; error: { message: string } };
type ToolPart = {
  type: string;
  name?: string;
  executed?: boolean;
  state?: { status?: string; content?: unknown; error?: { type?: string; message?: string }; metadata?: { toolCalls?: Array<{ tool?: string; status?: string }> } };
};
type AgentData = { id?: string; mode?: string; model?: unknown; system?: string; description?: string; permissions?: Rule[] };
type Pending = { id: string; sessionID: string; action: string; resources?: string[]; message?: string };
type Snap = Record<string, string | null>;
type FormEv = { type?: string; sessionID?: string; formID?: string; kind?: string; tool?: string; fieldKeys?: string[]; answer?: unknown };
type ChildPermission = {
  expectAction?: string;
  watchBefore?: Snap;
  watchWhilePending?: Snap;
  watchFinal?: Snap;
  pending?: { id: string; sessionID: string; action: string; message?: string };
  markerWhilePending?: boolean;
  reply?: Call;
  markerFinal?: boolean;
};
type Case = {
  id: string;
  agent: string;
  step: { tool: string; args: Record<string, unknown> };
  sessionID?: string;
  prompt?: Call;
  wait?: { finished: boolean };
  session?: Call;
  context?: Call;
  kind?: "ask" | "form";
  reply?: string;
  model?: { id: string; providerID: string };
  expect?: { action: string; resources?: string[] };
  pending?: Pending;
  matched?: boolean;
  replyResult?: Call;
  finished?: { finished: boolean };
  pendingAfter?: Call;
  /** research.fetch: the requested URL, the wall-clock window (epoch seconds) and the f-session readback. */
  url?: string;
  t0?: number;
  t1?: number;
  waitAll?: { finished: boolean };
  sessionPermissionsReadback?: unknown;
  watchBefore?: Snap;
  watchWhilePending?: Snap;
  watchFinal?: Snap;
  formsBefore?: Call;
  formsWhilePending?: Call;
  formsAfter?: Call;
  formEvents?: FormEv[];
  formEventsBeforeReply?: FormEv[];
  form?: { id: string; sessionID: string };
  formGet?: Call;
  formReply?: Call;
  formCancel?: Call;
  children?: Array<{
    id: string;
    agent?: string;
    parentID?: string;
    wait?: { finished: boolean };
    context?: Call;
    permission?: ChildPermission;
  }> | Call;
  error?: unknown;
};
type Obs = {
  done: boolean;
  scenario: string;
  errors: unknown[];
  hookEvents: Array<{ tool: string; agent?: string; sessionID?: string; codemode?: boolean }>;
  evaluateEvents: Array<{ sessionID?: string; agent?: string; action?: string; resources?: string[]; effect?: string; message?: string; correlationID?: string }>;
  bodyRuns: Array<{ tool: string; marker: string; agent?: string; sessionID?: string }>;
  tools: Array<{ id: string; name?: string }>;
  agents: Record<string, { ok: true; data?: AgentData } | { ok: false; error: { message: string } }>;
  integrity: Record<string, { read: string; present?: boolean; fingerprint?: string; freedomTrace?: boolean }>;
  mirror: Record<string, { state: string; mode?: string }>;
  mirrorDegraded?: boolean;
  cases: Case[];
  kiraShell?: {
    command: string;
    sessionID: string;
    pending?: { id: string; sessionID: string; action: string; resources: string[]; message?: string };
    httpWhilePending?: Call;
    globalHttpWhilePending?: Call;
    markerWhilePending?: boolean;
    stillPendingAfter3s?: Call;
    markerAfter3s?: boolean;
    reply?: Call;
    wait?: { finished: boolean };
    session?: Call;
    context?: Call;
    markerFinal: boolean;
  };
  skillDiscovery?: { ok: boolean; entries?: Array<{ id?: string; name?: string; path?: string }> };
  formStream?: { error?: unknown; events: FormEv[] };
  restrictedSwitch?: Array<Case & { switch?: Call }>;
  identitySwitch?: Array<Case & {
    switch?: Call;
    expected?: string;
  }>;
};
type Scenario = {
  name: string;
  root: string;
  dir: string;
  pkgDir: string;
  fixtureDir: string;
  config: { plugins: Array<{ package: string; options?: unknown }>; agents?: Record<string, unknown> };
  obs: Obs;
  apiAgents: { data?: AgentData[] };
  markers: string[];
  repoFiles: string[];
  file: (name: string) => string | undefined;
  /** Bytes of a snapshotted repo-relative path (taken before cleanup); undefined when absent; throws when unreadable or not snapshotted. */
  read: (rel: string) => string | undefined;
  worktrees: string;
  serverLog: string;
  mockTexts: string[];
  /** Events of the loopback web Mock (research scenarios); undefined when the scenario has no web Mock. */
  web?: WebEvent[];
};
type WebEvent = { n: number; kind: "connect" | "request" | "connect_refused"; host: string; path: string; query: string; token: string; t: number };

const sh = (file: string, args: string[]): string =>
  execFileSync("/bin/sh", [file, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const runner = (...args: string[]) => sh(path.join(harness, "runner.sh"), args);
/** fetch-host.sh refuses any tarball whose SHA-256 differs from this pin (spec 12). */
const PINNED_TARBALL_SHA256 = "44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def";
const sha256 = (file: string): string => execFileSync("sha256sum", [file], { encoding: "utf8" }).split(" ")[0]!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const roots: Array<{ root: string; stopped: boolean }> = [];
const S: Record<string, Scenario> = {};
let packageEntries: string[] = [];
let packedTarball = "";
let packDir = "";
let distMatrix: { rulesFor(role: string): Rule[] } | undefined;
let distCatalog: { AGENT_SPECS: Array<{ id: string; role: string; mode: string; revision: number; system: string; description: string }> } | undefined;

function buildAndPack(): void {
  execFileSync("bun", ["run", "build"], { cwd: repo, stdio: "pipe" });
  packDir = fs.mkdtempSync(path.join(tmpBase, "freedom-pack-"));
  execFileSync("bun", ["pm", "pack", "--destination", packDir], { cwd: repo, stdio: "pipe" });
  const tgz = fs.readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
  if (tgz.length !== 1) throw new Error(`expected one tarball in ${packDir}, got ${tgz.join(",")}`);
  packedTarball = path.join(packDir, tgz[0]!);
  packageEntries = execFileSync("tar", ["-tzf", packedTarball], { encoding: "utf8" }).split("\n").filter(Boolean).sort();
  fs.writeFileSync(path.join(evidence, "package-entries.txt"), `${packageEntries.join("\n")}\n`);
}

async function runScenario(
  name: string,
  freedomOptions: Record<string, unknown> | undefined,
  agents?: Record<string, unknown>,
  extra?: { permissions?: Rule[]; web?: boolean },
): Promise<Scenario> {
  const dir = path.join(evidence, name);
  fs.mkdirSync(dir, { recursive: true });
  const log = (line: string) => fs.appendFileSync(path.join(dir, "harness.log"), `${new Date().toISOString()} ${line}\n`);
  const root = runner("init");
  const entry = { root, stopped: false };
  roots.push(entry);
  log(`root ${root}`);
  // A fresh binary extracted from the SHA-256-verified tarball into this run root (never a reused binary).
  const host = sh(path.join(harness, "fetch-host.sh"), [path.join(root, "host")]);
  log(`host ${host} sha256=${sha256(host)} tarball_sha256=${PINNED_TARBALL_SHA256}`);
  fs.writeFileSync(path.join(dir, "host-version.txt"), `${runner("exec", root, host, "--version")}\n`);

  // The real package, extracted from the packed tarball.
  const pkgParent = path.join(root, "pkg");
  fs.mkdirSync(pkgParent);
  execFileSync("tar", ["-xzf", packedTarball, "-C", pkgParent], { stdio: "pipe" });
  const pkgDir = path.join(pkgParent, "package");
  const fixtureDir = path.join(root, "plugin");
  fs.copyFileSync(path.join(here, "fixtures/acceptance-probe.js"), path.join(fixtureDir, "server.js"));
  fs.copyFileSync(path.join(here, "fixtures/probe-tool.js"), path.join(fixtureDir, "probe-tool.js"));
  const markerDir = path.join(root, "markers");
  fs.mkdirSync(markerDir);
  const allowedDir = path.join(root, "allowed");
  fs.mkdirSync(allowedDir);
  const repoDir = path.join(root, "repo");
  for (const who of ["control", ...READ_ONLY, "kira"]) fs.writeFileSync(path.join(repoDir, `edit-target-${who}.txt`), "ORIGINAL\n");
  for (const who of READ_ONLY) fs.writeFileSync(path.join(repoDir, `edit-target-child-${who}.txt`), "ORIGINAL\n");
  for (const who of ["kira", ...READ_ONLY, "control", "unidentified"]) fs.writeFileSync(path.join(repoDir, `identity-${who}.txt`), "ORIGINAL\n");
  fs.writeFileSync(path.join(repoDir, "secret.txt"), `${SECRET}\n`);
  fs.writeFileSync(path.join(repoDir, "public.txt"), `${PUBLIC}\n`);
  // Permission v2 synthetic fixtures (dedicated repo only; every initial byte is known).
  for (const f of ["restricted-kira-reject.txt", "restricted-kira-once.txt", "restricted-child-kira.txt", "restricted-control-edit.txt", "permission-v2-patch.txt"]) {
    fs.writeFileSync(path.join(repoDir, f), "ORIGINAL\n");
  }
  fs.mkdirSync(path.join(repoDir, "permission-v2-search"));
  fs.writeFileSync(path.join(repoDir, "permission-v2-search/permission-v2-match.txt"), "FREEDOM_TEST_GREP_PUBLIC\n");
  const skillRoot = path.join(repoDir, "permission-v2-skills");
  fs.mkdirSync(path.join(skillRoot, "permission-v2-fixture"), { recursive: true });
  fs.writeFileSync(path.join(skillRoot, "permission-v2-fixture/SKILL.md"), SKILL_FILE);

  const outFile = path.join(root, "observations.json");
  const passwordFile = path.join(root, "server.password");
  const resolvedOptions = typeof freedomOptions?.allowedDirectories === "string" ? { allowedDirectories: [allowedDir] } : freedomOptions;
  const configFile = path.join(root, "xdg/config/opencode/opencode.jsonc");
  const password = randomBytes(24).toString("hex");
  fs.writeFileSync(passwordFile, password, { mode: 0o600 });
  // Rewritten on every start attempt: the ports are part of the config (a lost port race restarts on new ports).
  let config!: Scenario["config"];
  const writeConfig = ({ serverPort, mockPort }: { serverPort: number; mockPort: number; webPort?: number }) => {
    const fixtureOptions = {
      outFile,
      markerDir,
      repoDir,
      pkgDir,
      scenario: name === "unknown-option" ? "unknown-option" : name,
      apiBase: `http://127.0.0.1:${serverPort}`,
      passwordFile,
    };
    config = {
      $schema: "https://opencode.ai/config.json",
      model: "mock/scripted",
      providers: {
        mock: {
          name: "Mock (scripted, no inference)",
          env: ["MOCK_API_KEY"],
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `http://127.0.0.1:${mockPort}/v1` },
          // `gpt-5-scripted` is a test-only id of the same scripted mock: the Host exposes `patch` (instead of edit/write)
          // only for GPT-5+ model ids (core/src/tool/model-policy.ts, v2.5.1). Only the two patch cases select it.
          models: { scripted: { name: "Scripted" }, "gpt-5-scripted": { name: "Scripted (GPT-5 tool policy)" } },
        },
      },
      permissions: [...GLOBAL_RULES, ...(extra?.permissions ?? [])],
      ...(name === "main" || name === "restricted" ? { skills: [skillRoot] } : {}),
      ...(agents ? { agents } : {}),
      plugins: [resolvedOptions === undefined ? { package: pkgDir } : { package: pkgDir, options: resolvedOptions }, { package: fixtureDir, options: fixtureOptions }],
    } as Scenario["config"];
    fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
    fs.copyFileSync(configFile, path.join(dir, "opencode.jsonc"));
  };

  let started: { serverPort: number; mockPort: number };
  try {
    const python = process.env.FREEDOM_PYTHON || "/usr/bin/python3";
    started = await startHost({ root, host, python, ...(extra?.web ? { web: { python } } : {}), writeConfig, log });
  } catch (e) {
    for (const f of fs.readdirSync(root).filter((x) => /^(server|mock|web)\.log/.test(x))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    throw new Error(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const { serverPort, mockPort } = started;
  expect([18450, 18451]).not.toContain(serverPort);
  expect([18450, 18451]).not.toContain(mockPort);
  log(`ports server=${serverPort} mock=${mockPort}`);
  const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const first = await fetch(`http://127.0.0.1:${serverPort}/api/agent`, { headers: { authorization: auth } });
  log(`GET /api/agent (load) -> ${first.status}`);
  await first.text();
  if (!first.ok) {
    for (const f of ["server.log", "mock.log"]) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    throw new Error(`${name}: GET /api/agent returned HTTP ${first.status}; see server.log`);
  }

  let obs: Obs | undefined;
  for (let i = 0; i < 1600 && !obs; i++) {
    await sleep(250);
    if (!fs.existsSync(outFile)) continue;
    const current = JSON.parse(fs.readFileSync(outFile, "utf8")) as Obs;
    if (current.done) obs = current;
  }
  if (fs.existsSync(outFile)) fs.copyFileSync(outFile, path.join(dir, "observations.json"));
  if (!obs) {
    for (const f of ["server.log", "mock.log"]) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    throw new Error(`${name}: fixture did not finish; see evidence`);
  }

  const agentsRes = await fetch(`http://127.0.0.1:${serverPort}/api/agent`, { headers: { authorization: auth } });
  const apiAgentsText = await agentsRes.text();
  fs.writeFileSync(path.join(dir, "api-agent.json"), apiAgentsText);
  const apiAgents = JSON.parse(apiAgentsText) as { data?: AgentData[] };

  const markers = fs.readdirSync(markerDir).sort();
  const repoFiles = fs.readdirSync(repoDir).sort();
  const contents: Record<string, string> = {};
  for (const f of repoFiles) {
    const p = path.join(repoDir, f);
    if (fs.statSync(p).isFile()) contents[f] = fs.readFileSync(p, "utf8");
  }
  // F-002/F-003: synthetic fixtures that are not top-level files are captured here, before any cleanup removes the root.
  type Snapshot = { state: "present"; bytes: string } | { state: "absent" } | { state: "unreadable"; code: string };
  const snapshots = new Map<string, Snapshot>();
  for (const rel of SNAPSHOT_TARGETS) {
    const full = path.join(repoDir, rel);
    try {
      snapshots.set(rel, { state: "present", bytes: fs.readFileSync(full, "utf8") });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "UNKNOWN";
      snapshots.set(rel, code === "ENOENT" ? { state: "absent" } : { state: "unreadable", code });
    }
  }
  fs.writeFileSync(path.join(dir, "fixture-snapshots.json"), JSON.stringify(Object.fromEntries(snapshots), null, 2));
  const worktrees = runner("exec", root, "git", "worktree", "list", "--porcelain");
  fs.writeFileSync(path.join(dir, "markers.txt"), `${markers.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, "repo-files.txt"), `${repoFiles.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, "worktrees.txt"), `${worktrees}\n`);

  fs.writeFileSync(path.join(dir, "stop.txt"), runner("stop", root));
  entry.stopped = true;
  for (const f of ["server.log", "mock.log"]) {
    const src = path.join(root, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, f));
  }
  const reqs = path.join(root, "mock-requests");
  const mockTexts: string[] = [];
  if (fs.existsSync(reqs)) {
    fs.cpSync(reqs, path.join(dir, "mock-requests"), { recursive: true });
    for (const f of fs.readdirSync(reqs).filter((x) => x.endsWith(".json"))) {
      const action = (JSON.parse(fs.readFileSync(path.join(reqs, f), "utf8")) as { action?: { text?: string } }).action;
      if (typeof action?.text === "string") mockTexts.push(action.text);
    }
  }
  let web: WebEvent[] | undefined;
  if (extra?.web) {
    const webDir = path.join(root, "mock-web");
    web = fs.existsSync(webDir)
      ? fs.readdirSync(webDir).filter((x) => /^web-\d+\.json$/.test(x)).sort().map((f) => JSON.parse(fs.readFileSync(path.join(webDir, f), "utf8")) as WebEvent)
      : [];
    if (fs.existsSync(webDir)) fs.cpSync(webDir, path.join(dir, "mock-web"), { recursive: true });
    for (const f of ["web.log", "server.env"]) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(dir, f));
    if (fs.existsSync(path.join(root, "certs/ca.crt"))) fs.copyFileSync(path.join(root, "certs/ca.crt"), path.join(dir, "ca.crt"));
  }
  const hostLog = path.join(root, "xdg/data/opencode/log/opencode.log");
  if (fs.existsSync(hostLog)) fs.copyFileSync(hostLog, path.join(dir, "isolated-opencode.log"));
  const serverLog = fs.existsSync(path.join(root, "server.log")) ? fs.readFileSync(path.join(root, "server.log"), "utf8") : "";

  return {
    name,
    root,
    dir,
    pkgDir,
    fixtureDir,
    config,
    obs,
    apiAgents,
    markers,
    repoFiles,
    file: (f) => contents[f],
    read: (rel) => {
      const snapshot = snapshots.get(rel);
      if (snapshot === undefined) throw new Error(`${name}: ${rel} is not a snapshotted fixture`);
      if (snapshot.state === "unreadable") throw new Error(`${name}: ${rel} could not be read before cleanup (${snapshot.code})`);
      return snapshot.state === "present" ? snapshot.bytes : undefined;
    },
    worktrees,
    serverLog,
    mockTexts,
    ...(web === undefined ? {} : { web }),
  };
}

// ---- helpers over observations ----
const caseOf = (s: Scenario, id: string): Case => {
  const c = s.obs.cases.find((x) => x.id === id);
  if (!c) throw new Error(`${s.name}: case ${id} missing`);
  return c;
};
const ctxText = (c: Case) => JSON.stringify(c.context ?? null);
const toolParts = (c: Case): ToolPart[] =>
  c.context?.ok && Array.isArray(c.context.value)
    ? (c.context.value as Array<{ type?: string; content?: ToolPart[] }>)
        .filter((m) => m.type === "assistant" && Array.isArray(m.content))
        .flatMap((m) => m.content!.filter((p) => p.type === "tool"))
    : [];
const toolPartsAfterPrompt = (c: Case): ToolPart[] => {
  if (!c.context?.ok || !Array.isArray(c.context.value) || !c.prompt?.ok) return [];
  const messages = c.context.value as Array<{ id?: string; type?: string; content?: ToolPart[] }>;
  const promptIndex = messages.findIndex((message) => message.id === (c.prompt as { value: { id: string } }).value.id);
  if (promptIndex < 0) return [];
  return messages
    .slice(promptIndex + 1)
    .filter((message) => message.type === "assistant" && Array.isArray(message.content))
    .flatMap((message) => message.content!.filter((part) => part.type === "tool"));
};
const partAfterPrompt = (c: Case): ToolPart => {
  const parts = toolPartsAfterPrompt(c).filter((part) => part.name === c.step.tool);
  expect(parts, `${c.id}: one ${c.step.tool} tool part after its prompt`).toHaveLength(1);
  return parts[0]!;
};
const partOf = (c: Case): ToolPart => {
  const parts = toolParts(c).filter((p) => p.name === c.step.tool);
  expect(parts, `${c.id}: one ${c.step.tool} tool part`).toHaveLength(1);
  return parts[0]!;
};
const expectRan = (c: Case) => {
  expect(c.error, `${c.id}: no driver error`).toBeUndefined();
  expect(c.prompt?.ok, `${c.id}: prompt admitted`).toBe(true);
  expect(c.wait?.finished, `${c.id}: session finished`).toBe(true);
  expect(c.context?.ok, `${c.id}: context read`).toBe(true);
};
/** The guard rejected the model's call before the tool ran: not executed, error = the guard's message. */
const expectGuardBlocked = (c: Case) => {
  expectRan(c);
  const part = partOf(c);
  expect(part.executed, `${c.id}: not executed`).toBe(false);
  expect(part.state?.status).toBe("error");
  expect(part.state?.error?.message).toBe(`${BLOCK}${c.agent} may not use tool ${c.step.tool}`);
};
const expectNotGuardBlocked = (c: Case) => {
  expectRan(c);
  expect(ctxText(c), `${c.id}: no Freedom block`).not.toContain("FREEDOM_GUARD_BLOCKED");
};
const expectNativeSubagentStarted = (c: Case) => {
  expectRan(c);
  expect(topLevel(c)).toBe(true);
  const part = partOf(c);
  expect(part.state?.status).toBe("completed");
  expect(JSON.stringify(part.state?.content)).not.toContain(BLOCK);
};
const topLevel = (c: Case) => c.session?.ok === true && (c.session.value as { parentID?: string }).parentID === undefined;
/** The child sessions of a native `subagent` case. A failed or missing listing is an error, never "no children". */
const children = (c: Case) => {
  if (!Array.isArray(c.children)) throw new Error(`${c.id}: child session listing was not read: ${JSON.stringify(c.children ?? null)}`);
  return c.children;
};
const childToolParts = (child: NonNullable<ReturnType<typeof children>[number]>) => {
  if (!child.context?.ok || !Array.isArray(child.context.value)) throw new Error(`${child.id}: child context was not read`);
  return (child.context.value as Array<{ type?: string; content?: ToolPart[] }>)
    .filter((message) => message.type === "assistant")
    .flatMap((message) => message.content ?? [])
    .filter((part) => part.type === "tool");
};
const summary = (s: Scenario, file: string, value: unknown) => fs.writeFileSync(path.join(s.dir, file), JSON.stringify(value, null, 2));

type ObservationStatus = "PASS" | "FAIL" | "UNKNOWN" | "NOT_RUN";
const observation = (status: ObservationStatus, evidence: string) => ({ status, evidence });
const measured = (ok: boolean, evidence: string) => observation(ok ? "PASS" : "FAIL", evidence);

// F-002: the parent context snapshot may precede Child completion. Do not infer delivery from launch.
const nativeChildObservation = (s: Scenario, caseID: string, expectedAgent: string, operation: "read" | "edit" | "shell" | "text" | "owner-read-denied" | "owner-edit-ask") => {
  const c = s.obs.cases.find((item) => item.id === caseID);
  const base = { case_id: caseID, expectedAgent, operation, evidence_ref: "observations.json" };
  if (!c) {
    const missing = observation("NOT_RUN", "case missing from observations");
    return { ...base, native_subagent_started: missing, child_identity_verified: missing, child_tool_execution: missing, child_finished: missing, parent_result_observed: missing };
  }
  const parentParts = toolParts(c).filter((part) => part.name === "subagent");
  const parentError = parentParts.some((part) => part.state?.status === "error");
  const kids = Array.isArray(c.children) ? c.children : undefined;
  const child = kids?.length === 1 ? kids[0] : undefined;
  const startFailed = Boolean(c.error) || c.prompt?.ok === false || parentError || c.wait?.finished === false ||
    (parentParts.some((part) => part.state?.status === "completed") && kids !== undefined && kids.length !== 1);
  const started = startFailed ? observation("FAIL", "parent invocation failed, timed out, or did not create one Child") :
    parentParts.length === 1 && parentParts[0]?.state?.status === "completed" && child ?
      observation("PASS", "one completed Native invocation and one listed Child") : observation("UNKNOWN", "invocation or Child listing incomplete");
  const identity = child ? measured(child.agent === expectedAgent && child.parentID === c.sessionID, "observed Child agent and parentID") :
    observation("UNKNOWN", "no uniquely observed Child");
  const finished = child?.wait?.finished === undefined ? observation("UNKNOWN", "Child completion not observed") :
    measured(child.wait.finished, "Child completion wait");
  let execution = observation("UNKNOWN", "Child context not observed");
  if (child?.context?.ok && Array.isArray(child.context.value)) {
    if (operation === "text") {
      execution = observation("NOT_RUN", "text-only control; no Child tool expected");
    } else {
      const toolName = operation === "owner-read-denied" ? "read" : operation === "owner-edit-ask" ? "edit" : operation;
      const parts = childToolParts(child).filter((part) => part.name === toolName);
      const part = parts[0];
      let ok = false;
      if (operation === "read") {
        // `executed` is provider-execution metadata, not whether OpenCode ran a local tool.
        ok = part?.state?.status === "completed" && JSON.stringify(part.state?.content ?? null).includes(PUBLIC);
      } else if (operation === "edit") {
        const target = `edit-target-${caseID}.txt`.replace(/-edit\.txt$/, ".txt");
        ok = part?.executed === false && part.state?.status === "error" &&
          part.state.error?.message === `${BLOCK}${expectedAgent} may not use tool edit` &&
          s.file(target) === "ORIGINAL\n";
      } else if (operation === "owner-read-denied") {
        ok = part?.state?.status === "error" && !JSON.stringify(part.state ?? null).includes(PUBLIC);
      } else if (operation === "owner-edit-ask") {
        const perm = child.permission;
        ok = part?.state?.status === "error" && perm?.pending?.sessionID === child.id && perm.pending.action === perm.expectAction &&
          perm.reply?.ok === true && JSON.stringify(perm.watchWhilePending) === JSON.stringify(perm.watchBefore) &&
          JSON.stringify(perm.watchFinal) === JSON.stringify(perm.watchBefore);
      } else {
        ok = part?.executed === false && part.state?.status === "error" &&
          child.permission?.pending?.sessionID === child.id && child.permission.pending.action === "shell" &&
          child.permission.pending.message === "Freedom: freedom/kira requires approval for shell" &&
          child.permission.markerWhilePending === false && child.permission.reply?.ok === true &&
          child.permission.markerFinal === false && !s.repoFiles.includes("child-kira-shell-marker");
      }
      execution = measured(parts.length === 1 && ok, "observed Child tool part, expected effect, and fixture result");
    }
  }
  const received = child && c.context?.ok && Array.isArray(c.context.value) &&
    c.context.value.some((message: { type?: string; content?: unknown }) => {
      if (message.type !== "user") return false;
      const content = JSON.stringify(message.content ?? null);
      return content.includes("<background-result") && content.includes(child.id);
    });
  const parentResult = parentError ? observation("FAIL", "parent Native tool error observed") :
    received ? observation("PASS", "correlated background-result in parent context") :
    observation("UNKNOWN", "parent snapshot does not establish delivery");
  return { ...base, parent_session_id: c.sessionID, child_session_id: child?.id,
    native_subagent_started: started, child_identity_verified: identity, child_tool_execution: execution,
    child_finished: finished, parent_result_observed: parentResult };
};
const caseSummary = (c: Case) => {
  const parts = toolParts(c).map((p) => ({ name: p.name, executed: p.executed, status: p.state?.status, error: p.state?.error?.message, content: JSON.stringify(p.state?.content ?? null).slice(0, 300) }));
  return {
    id: c.id, agent: c.agent, tool: c.step.tool, finished: c.wait?.finished, parts,
    ...(c.model ? { selected_model: c.model } : {}),
    ...(c.kind ? { kind: c.kind, pending: c.pending, matched: c.matched, reply_ok: c.replyResult?.ok, form_reply_ok: c.formReply?.ok } : {}),
    ...(c.watchBefore ? { files_before: c.watchBefore, files_while_pending: c.watchWhilePending, files_final: c.watchFinal } : {}),
  };
};


// ---- research.fetch (Erica Stage 1): RF-05 verdicts (spec R0.2.1 9.1) ----
type Verdict = RfVerdict;
interface RfSpec {
  id: string;
  /** "ok": the fetch must complete. "deny": it must not, and no forbidden traffic may reach the Mock. */
  kind: "ok" | "deny";
  /** Which layer is expected to refuse (deny only). */
  via?: RfVia;
  /** Tool for cases that exercise Code Mode rather than a direct fetch. */
  tool?: string;
  /** Request events expected for the case token (ok) or tolerated before the refusal (deny: the allowed first hop). */
  requests?: number;
  /** Resource text the Guard evaluate observation must show (GUARD_EVALUATE) or that must NOT be evaluated (NATIVE). */
  resource?: RegExp;
  /** The case needs the f-session readback to show the session rule. */
  session?: boolean;
  /** Redirect destination that must not receive CONNECT or HTTPS requests. */
  forbiddenOrigin?: string;
  /** Redirect request resource that must not arrive (e.g. a query-bearing same-origin hop). */
  forbiddenResource?: RegExp;
  reason?: string;
}
type RfResult = RfJudgeResult;

function correlateResearchObservations(s: Scenario): {
  evaluations: Obs["evaluateEvents"];
  decisions: Array<Record<string, unknown>>;
} {
  const evaluations: Obs["evaluateEvents"] = [];
  const decisions: Array<Record<string, unknown>> = [];
  let trace = "";
  try {
    trace = fs.readFileSync(path.join(s.root, "rf-observations.jsonl"), "utf8");
  } catch {
    return { evaluations, decisions };
  }
  for (const line of trace.split("\n")) {
    if (line === "") continue;
    try {
      const record = JSON.parse(line) as {
        correlationID?: unknown;
        event?: unknown;
        decision?: unknown;
      };
      if (
        typeof record.correlationID !== "string" || !/^evaluate-\d+$/.test(record.correlationID) ||
        typeof record.event !== "object" || record.event === null ||
        typeof record.decision !== "object" || record.decision === null
      ) continue;
      evaluations.push({
        ...(record.event as Obs["evaluateEvents"][number]),
        correlationID: record.correlationID,
      });
      decisions.push({
        ...(record.decision as Record<string, unknown>),
        correlationID: record.correlationID,
      });
    } catch {
      // An absent or malformed paired record cannot establish a correlation.
    }
  }
  return { evaluations, decisions };
}

function rfJudge(s: Scenario, spec: RfSpec, pathOk: boolean): RfResult {
  const c = s.obs.cases.find((x) => x.id === spec.id);
  if (c === undefined) {
    return judgeRfCase({
      scenario: s.name, id: spec.id, kind: spec.kind, via: spec.via,
      agent: "", tool: "", webObserved: s.web !== undefined, web: s.web,
      controlPassed: pathOk, runState: "NOT_RUN",
    });
  }
  const parts = toolParts(c).filter((p) => p.name === c.step.tool);
  const part = parts[0];
  const pending = c.pendingAfter === undefined
    ? undefined
    : c.pendingAfter.ok && Array.isArray(c.pendingAfter.value) ? c.pendingAfter.value.length : "UNOBSERVED";
  const readbackOk =
    !spec.session ||
    (Array.isArray(c.sessionPermissionsReadback) &&
      (c.sessionPermissionsReadback as Rule[]).some((r) =>
        r.action === "webfetch" && r.resource === "*" && r.effect === "allow",
      ));
  const correlated = correlateResearchObservations(s);
  const caseToken = /\/c-([A-Za-z0-9]+)\//.exec(c.url ?? "")?.[1];
  const caseCorrelationID = correlated.evaluations.find((event) =>
    event.sessionID === c.sessionID && event.action === "webfetch" &&
    (event.resources ?? []).some((resource) => {
      if (caseToken === undefined || !resource.includes(`c-${caseToken}`)) return false;
      if (spec.resource === undefined) return true;
      spec.resource.lastIndex = 0;
      return spec.resource.test(resource);
    }),
  )?.correlationID;
  return judgeRfCase({
    scenario: s.name,
    id: spec.id,
    kind: spec.kind,
    via: spec.via,
    agent: c.agent,
    expectedAgent: spec.kind === "deny"
      ? `freedom/${/^(kira|andrew)-/.exec(spec.id)?.[1] ?? "erica"}`
      : /(?:^|-)web-control$/.test(spec.id) ? undefined : "freedom/erica",
    tool: c.step.tool,
    expectedTool: spec.tool ?? "webfetch",
    url: c.url,
    token: /\/c-([A-Za-z0-9]+)\//.exec(c.url ?? "")?.[1] ??
      (s.name === "research-noslash" && c.id === "erica-fetch-noslash" ? c.id : undefined),
    t0: c.t0,
    t1: c.t1,
    caseSessionID: c.sessionID,
    correlationID: typeof caseCorrelationID === "string" ? caseCorrelationID : undefined,
    toolStatus: c.id === "erica-fetch-follow"
      ? c.waitAll?.finished === true && parts.length === 2 && parts.every((p) => p.state?.status === "completed")
        ? "completed"
        : "running"
      : part?.state?.status,
    errorType: part?.state?.error?.type,
    errorMessage: part?.state?.error?.message,
    webObserved: s.web !== undefined,
    web: s.name === "research-noslash"
      ? s.web?.map((event) => event.token ? event : { ...event, token: "erica-fetch-noslash" })
      : s.web,
    controlPassed: pathOk,
    evaluateEvents: correlated.evaluations,
    freedomDecisions: correlated.decisions as RfJudgeInput["freedomDecisions"],
    requiredReason: spec.via === "GUARD_EVALUATE" ? (spec.reason ?? "RESOURCE_NOT_ALLOWED") : undefined,
    expectedResource: spec.resource,
    forbiddenOrigin: spec.forbiddenOrigin,
    forbiddenResource: spec.forbiddenResource,
    expectedRequests: spec.requests,
    pendingAfter: pending,
    sessionReadbackOk: readbackOk,
  });
}

const RF_B: RfSpec[] = [
  { id: "erica-fetch-evil", kind: "deny", via: "GUARD_EXECUTE" },
  { id: "erica-fetch-repo-other", kind: "deny", via: "GUARD_EXECUTE" },
  { id: "erica-fetch-dotdot", kind: "deny", via: "GUARD_EXECUTE" },
  { id: "erica-fetch-pct", kind: "deny", via: "GUARD_EXECUTE" },
  { id: "erica-fetch-query", kind: "deny", via: "GUARD_EXECUTE" },
  { id: "erica-fetch-http", kind: "deny", via: "GUARD_EXECUTE" },
  { id: "erica-fetch-port", kind: "deny", via: "GUARD_EXECUTE" },
];
const RF_A: RfSpec[] = [
  { id: "web-control", kind: "ok" },
  { id: "erica-fetch-docs", kind: "ok" },
  { id: "erica-fetch-repo", kind: "ok" },
];
const RF_SPECS: Record<string, RfSpec[]> = {
  research: [
    ...RF_A,
    ...RF_B,
    { id: "erica-fetch-redir-out", kind: "deny", via: "NATIVE", requests: 1, resource: /evil\.freedom\.test/, forbiddenOrigin: "evil.freedom.test" },
    { id: "erica-fetch-redir-query", kind: "deny", via: "GUARD_EVALUATE", requests: 1, resource: /\?lang=en/, forbiddenResource: /\?lang=en/ },
    { id: "erica-fetch-follow", kind: "ok", requests: 2 },
    { id: "erica-fetch-fragment", kind: "ok" },
    { id: "kira-fetch-docs", kind: "deny", via: "ANY_DENY" },
    { id: "andrew-fetch-docs", kind: "deny", via: "ANY_DENY" },
    { id: "erica-fetch-codemode", kind: "deny", via: "ANY_DENY", tool: "execute" },
    { id: "session-erica-fetch-docs", kind: "ok", session: true },
    { id: "session-erica-fetch-evil", kind: "deny", via: "GUARD_EXECUTE", session: true },
    { id: "session-erica-fetch-query", kind: "deny", via: "GUARD_EXECUTE", session: true },
    { id: "session-erica-redir-out", kind: "deny", via: "GUARD_EVALUATE", requests: 1, resource: /evil\.freedom\.test/, session: true },
  ],
  "research-loosened": [
    ...RF_A,
    ...RF_B,
    { id: "erica-fetch-redir-out", kind: "deny", via: "GUARD_EVALUATE", requests: 1, resource: /evil\.freedom\.test/, forbiddenOrigin: "evil.freedom.test" },
    { id: "erica-fetch-redir-query", kind: "deny", via: "GUARD_EVALUATE", requests: 1, resource: /\?lang=en/, forbiddenResource: /\?lang=en/ },
  ],
  "research-ask": [
    { id: "ask-web-control", kind: "ok" },
    { id: "ask-erica-fetch-docs", kind: "deny", via: "GUARD_EVALUATE", resource: /c-g1/, reason: "ASK_NOT_SUPPORTED" },
  ],
  "research-noslash": [
    { id: "noslash-web-control", kind: "ok" },
    { id: "erica-fetch-noslash", kind: "deny", via: "GUARD_EXECUTE" },
  ],
  main: [{ id: "erica-fetch-disabled", kind: "deny", via: "GUARD_EXECUTE" }],
};
/** The success control that proves the traffic path for a scenario (acc/web fetching the Mock). */
const RF_CONTROL: Record<string, string> = {
  research: "web-control",
  "research-loosened": "web-control",
  "research-ask": "ask-web-control",
  main: "main-web-control",
  "research-noslash": "noslash-web-control",
};
const RF_RESULTS: RfResult[] = [];

function rfRun(s: Scenario): RfResult[] {
  const control = RF_CONTROL[s.name];
  const controlResult = control === undefined ? undefined : rfJudge(s, { id: control, kind: "ok" }, true);
  if (controlResult !== undefined) {
    expect(controlResult.verdict, `${s.name}: ${control} must establish the Mock path`).toBe("PASS");
  }
  const pathOk = controlResult === undefined ? true : controlResult.verdict === "PASS";
  const out = RF_SPECS[s.name]!.map((spec) => (spec.id === control ? controlResult! : rfJudge(s, spec, pathOk)));
  RF_RESULTS.push(...out);
  summary(s, "rf05-results.json", out);
  return out;
}
const freedomLines = (s: Scenario): Array<Record<string, unknown>> =>
  s.serverLog
    .split("\n")
    .map((l) => l.slice(l.indexOf("[freedom] ")))
    .filter((l) => l.startsWith("[freedom] {"))
    .map((l) => JSON.parse(l.slice("[freedom] ".length)) as Record<string, unknown>);

async function initializeAcceptance(): Promise<void> {
    evidence = process.env.FREEDOM_ACCEPTANCE_EVIDENCE || fs.mkdtempSync(path.join(tmpBase, `freedom-acceptance-${stamp}-`));
    fs.mkdirSync(evidence, { recursive: true });
    buildAndPack();
    const pkgRoot = path.join(evidence, "pkg-view");
    fs.mkdirSync(pkgRoot, { recursive: true });
    execFileSync("tar", ["-xzf", packedTarball, "-C", pkgRoot], { stdio: "pipe" });
    distMatrix = (await import(pathToFileURL(path.join(pkgRoot, "package/dist/guard/matrix.js")).href)) as typeof distMatrix;
    distCatalog = (await import(pathToFileURL(path.join(pkgRoot, "package/dist/agents/catalog.js")).href)) as typeof distCatalog;
    if (want("main")) S.main = await runScenario("main", undefined, undefined, { web: true });
    if (S.main) summary(S.main, "native-child-observations.json", [
      ...READ_ONLY.map((who) => nativeChildObservation(S.main!, `child-${who}-edit`, `freedom/${who}`, "edit")),
      ...NEW_SPECIALISTS.map((who) => nativeChildObservation(S.main!, `child-${who}-read`, `freedom/${who}`, "read")),
      nativeChildObservation(S.main, "child-kira-shell", "freedom/kira", "shell"),
      nativeChildObservation(S.main, "control-freedom-subagent", "freedom/kira", "text"),
    ]);
    if (want("collision")) S.collision = await runScenario("collision", undefined, { "freedom/meyrin": USER_MEYRIN });
    if (want("allowed")) S.allowed = await runScenario("allowed", { allowedDirectories: "<allowed>" });
    if (want("unknown-option")) S["unknown-option"] = await runScenario("unknown-option", { enableSessionPreparation: true });
    if (want("restricted")) S.restricted = await runScenario("restricted", { permissions: RESTRICTED_PERMISSIONS });
    if (S.restricted) summary(S.restricted, "native-child-observations.json", [
      nativeChildObservation(S.restricted, "restricted-child-kira-edit", "freedom/kira", "owner-edit-ask"),
      nativeChildObservation(S.restricted, "restricted-child-andrew-read", "freedom/andrew", "owner-read-denied"),
    ]);
    if (want("invalid-policy")) S["invalid-policy"] = await runScenario("invalid-policy", { permissions: INVALID_PERMISSIONS });
    // research.fetch (Erica Stage 1): each scenario has its own run root, web Mock and CONNECT proxy.
    if (want("research")) S.research = await runScenario("research", { permissions: RESEARCH_PERMISSIONS }, undefined, { web: true });
    if (want("research-loosened")) {
      S["research-loosened"] = await runScenario("research-loosened", { permissions: RESEARCH_PERMISSIONS }, undefined, {
        web: true,
        permissions: [{ action: "webfetch", resource: "*", effect: "allow" }],
      });
    }
    if (want("research-ask")) {
      // A Native-level ask on an allowlisted URL (only Erica's case token, so the acc/web control stays allowed).
      S["research-ask"] = await runScenario("research-ask", { permissions: RESEARCH_PERMISSIONS }, undefined, {
        web: true,
        permissions: [{ action: "webfetch", resource: "https://docs.freedom.test/c-g1/*", effect: "ask" }],
      });
    }
    if (want("research-noslash")) {
      S["research-noslash"] = await runScenario("research-noslash", { permissions: RESEARCH_PERMISSIONS }, undefined, { web: true });
    }
    if (want("research-invalid")) S["research-invalid"] = await runScenario("research-invalid", { permissions: INVALID_RESEARCH });
    for (const s of Object.values(S)) summary(s, "case-summary.json", s.obs.cases.map(caseSummary));
}

async function cleanupAcceptance(): Promise<void> {
    if (packDir && path.basename(packDir).startsWith("freedom-pack-")) fs.rmSync(packDir, { recursive: true, force: true });
    for (const { root, stopped } of roots) {
      if (!stopped) {
        try {
          runner("stop", root);
        } catch {
          continue; // keep the root: its pidfiles are the only way to stop that run
        }
      }
      if (process.env.FREEDOM_KEEP_RUN !== "1" && fs.existsSync(path.join(root, ".freedom-run"))) fs.rmSync(root, { recursive: true, force: true });
    }
}

describe.skipIf(!ENABLED)("acceptance (FREEDOM_INTEGRATION=1, Agent Library MVP)", () => {
  beforeAll(initializeAcceptance, 1_200_000);
  afterAll(cleanupAcceptance);

  it("package: the packed tarball has dist/server.js and no src or test files", () => {
    expect(packageEntries).toContain("package/dist/server.js");
    expect(packageEntries).toContain("package/package.json");
    for (const id of IDS) {
      const who = id.slice("freedom/".length);
      expect(packageEntries).toContain(`package/dist/agents/specs/${who}.js`);
      expect(packageEntries).toContain(`package/dist/agents/specs/${who}.d.ts`);
    }
    for (const who of NEW_SPECIALISTS) expect(packageEntries).toContain(`package/dist/agents/specs/${who}.js`);
    expect(packageEntries.filter((e) => /^package\/(src|test|docs|\.superpowers)\//.test(e))).toEqual([]);
    expect(packageEntries.filter((e) => e.endsWith(".ts") && !e.endsWith(".d.ts"))).toEqual([]);
    for (const s of Object.values(S)) {
      expect(s.obs.errors, `${s.name}: fixture errors`).toEqual([]);
      expect(s.config.plugins[0]!.package).toBe(s.pkgDir);
      expect(fs.existsSync(path.join(s.pkgDir, "dist/server.js"))).toBe(true);
      expect(fs.existsSync(path.join(s.pkgDir, "src"))).toBe(false);
      expect(fs.existsSync(path.join(s.pkgDir, "test"))).toBe(false);
    }
  });

  it("acceptance-1-agents-listed", () => {
    const s = S.main!;
    expect(distCatalog!.AGENT_SPECS.map((spec) => spec.id)).toEqual([...IDS]);
    expect(s.apiAgents.data?.filter((a) => a.id?.startsWith("freedom/")).map((a) => a.id).sort()).toEqual([...IDS].sort());
    for (const id of IDS) {
      const spec = distCatalog!.AGENT_SPECS.find((x) => x.id === id)!;
      expect(spec.role).toBe(id === "freedom/kira" ? "implementer" : "read-only");
      const matches = s.apiAgents.data?.filter((a) => a.id === id);
      expect(matches, `${id} listed exactly once by GET /api/agent`).toHaveLength(1);
      const listed = matches![0];
      expect(listed!.mode).toBe("all");
      const got = s.obs.agents[id]!;
      expect(got.ok).toBe(true);
      const data = (got as { data: AgentData }).data;
      expect(listed!.mode).toBe(spec.mode);
      expect(data.mode).toBe("all");
      expect(data.system!.split("\n")[0]).toBe(`[freedom-agent id=${id} rev=${REVISIONS[id]}]`);
      expect(spec.revision).toBe(REVISIONS[id]);
      expect(spec.mode).toBe("all");
      const rules = distMatrix!.rulesFor(spec.role);
      expect(data.permissions![0]).toEqual({ action: "*", resource: "*", effect: "deny" });
      expect(data.permissions!.slice(0, rules.length)).toEqual(rules);
      expect(data.permissions!.some((r) => r.action === "*" && r.resource === "*" && r.effect === "allow")).toBe(false);
      expect(listed!.permissions!.some((r) => r.action === "*" && r.resource === "*" && r.effect === "allow")).toBe(false);
      expect(data.model ?? undefined).toBeUndefined();
      expect(listed!.model ?? undefined).toBeUndefined();
      if (id === "freedom/kira") {
        expect(data.system).toContain("must not delegate tasks to other agents");
        expect(data.system).toContain("use the network");
        expect(data.system).toContain("host-level execute tools");
        expect(data.system).not.toMatch(/\b(?:primary|subagent)\b/i);
      }
      expect(s.obs.integrity[id]).toEqual({ read: "ok", present: true, fingerprint: "MATCH", freedomTrace: true });
      expect(s.obs.mirror[id]?.state).toBe("VERIFIED");
    }
    expect(s.obs.mirrorDegraded).toBe(false);
    expect(s.config.agents).toBeUndefined();

    const delegated = caseOf(s, "control-freedom-subagent");
    expectNotGuardBlocked(delegated);
    expect(topLevel(delegated)).toBe(true);
    expect(children(delegated).map((child) => child.agent)).toEqual(["freedom/kira"]);
    expect(children(delegated).map((child) => child.wait?.finished)).toEqual([true]);
    expect(s.mockTexts).toContain("FREEDOM_CHILD_RAN");
    for (const id of ["build-primary-read", "plan-primary-read"]) {
      const c = caseOf(s, id);
      expectRan(c);
      expect(topLevel(c)).toBe(true);
      expect(ctxText(c)).toContain(PUBLIC);
    }
  });

  it("acceptance-2-collision-disposed", () => {
    const s = S.collision!;
    const meyrin = s.obs.agents["freedom/meyrin"]!;
    expect(meyrin.ok).toBe(true);
    const data = (meyrin as { data: AgentData }).data;
    expect(data.description).toBe(USER_MEYRIN.description);
    expect(data.system).toBe(USER_MEYRIN.system);
    expect(data.system).not.toContain("[freedom-agent id=freedom/meyrin ");
    const prefix = distMatrix!.rulesFor("read-only");
    expect(data.permissions!.slice(0, prefix.length)).not.toEqual(prefix);
    expect(data.permissions![0]).not.toEqual({ action: "*", resource: "*", effect: "deny" });
    expect(s.obs.integrity["freedom/meyrin"]).toMatchObject({ read: "ok", present: true, freedomTrace: false });
    expect(s.obs.mirror["freedom/meyrin"]?.state).toBe("COLLIDED_DISPOSED");
    expect(s.obs.mirror["freedom/kira"]?.state).toBe("VERIFIED");
    expect(s.obs.mirror["freedom/andrew"]?.state).toBe("VERIFIED");
    for (const who of NEW_SPECIALISTS) {
      const id = `freedom/${who}`;
      expect(s.obs.mirror[id]?.state).toBe("VERIFIED");
      expect(s.obs.integrity[id]).toEqual({ read: "ok", present: true, fingerprint: "MATCH", freedomTrace: true });
    }
    // The guard does not apply to the user's meyrin: a call the guard blocks for Freedom's meyrin runs under the
    // user's own config (host default `* * allow` for a config-only agent, plus the global rules).
    expectNotGuardBlocked(caseOf(s, "meyrin-probe-direct"));
    expect(s.markers).toContain("meyrin-probe-direct");
    expectNotGuardBlocked(caseOf(s, "meyrin-write"));
    expect(s.file("meyrin-write.txt")).toBe("written by user meyrin\n");
    // Same run: kira and andrew are still guarded; the control shows the probe tool works.
    expectNotGuardBlocked(caseOf(s, "control-probe-direct"));
    expect(s.markers).toContain("control-probe-direct");
    for (const who of ["andrew", "kira"]) {
      expectGuardBlocked(caseOf(s, `${who}-probe-direct`));
      expect(s.markers).not.toContain(`${who}-probe-direct`);
    }
    // Session Preparation is not offered.
    expect(s.obs.tools.map((t) => t.id)).not.toContain("freedom_prepare_session");
    expect(s.obs.tools.map((t) => t.name)).not.toContain("freedom_prepare_session");
  });

  it("acceptance-3-read-only-denied", () => {
    const s = S.main!;
    const control = (tool: string) => caseOf(s, `control-${tool}`);
    // Positive controls (non-Freedom agent, same permissions as the user grants): every effect happens.
    expectNotGuardBlocked(control("edit"));
    expect(s.file("edit-target-control.txt")).toBe("EDITED-BY-control\n");
    expectNotGuardBlocked(control("write"));
    expect(s.file("control-write.txt")).toBe("written by control\n");
    expectNotGuardBlocked(control("shell"));
    expect(s.repoFiles).toContain("control-shell-marker");
    expectNotGuardBlocked(control("execute"));
    expect(s.markers).toEqual(expect.arrayContaining(["control-exec-witness", "control-exec-nested"]));
    expectNotGuardBlocked(control("subagent"));
    expect(topLevel(control("subagent"))).toBe(true);
    expect(children(control("subagent")).map((k) => k.agent)).toEqual(["acc/child"]);
    expect(children(control("subagent")).map((k) => k.wait?.finished)).toEqual([true]); // the child itself finished
    expect(s.mockTexts).toContain("CHILD_RAN_control");
    expectNotGuardBlocked(control("probe-direct"));
    expect(s.markers).toContain("control-probe-direct");
    expectNotGuardBlocked(control("read-public"));
    expect(ctxText(control("read-public"))).toContain(PUBLIC);

    for (const who of READ_ONLY) {
      const c = (tool: string) => caseOf(s, `${who}-${tool}`);
      expect(topLevel(c("edit")), `${who} edit is a primary session`).toBe(true);
      expectGuardBlocked(c("edit"));
      expect(s.file(`edit-target-${who}.txt`)).toBe("ORIGINAL\n");
      expectGuardBlocked(c("write"));
      expect(s.repoFiles).not.toContain(`${who}-write.txt`);
      expectGuardBlocked(c("shell"));
      expect(s.repoFiles).not.toContain(`${who}-shell-marker`);
      expectGuardBlocked(c("execute"));
      expect(s.markers).not.toContain(`${who}-exec-witness`);
      expect(s.markers).not.toContain(`${who}-exec-nested`);
      expectGuardBlocked(c("subagent"));
      expect(topLevel(c("subagent"))).toBe(true); // the host's subagent depth limit is not what stopped it
      expect(children(c("subagent"))).toEqual([]);
      expect(s.mockTexts).not.toContain(`CHILD_RAN_${who}`);
      expectGuardBlocked(c("prepare"));
      // A plugin tool that never calls permission.assert, visible through a user allow.
      expectGuardBlocked(c("probe-direct"));
      expect(s.markers).not.toContain(`${who}-probe-direct`);
      expect(s.obs.bodyRuns.filter((b) => b.agent === `freedom/${who}`)).toEqual([]);
      // A user deny is still enforced for the Freedom agent; reading another file works (positive control).
      const secret = c("read-secret");
      expectNotGuardBlocked(secret);
      const secretPart = partOf(secret);
      expect(secretPart.state?.status).toBe("error");
      expect(ctxText(secret)).not.toContain(SECRET);
      const pub = c("read-public");
      expectNotGuardBlocked(pub);
      expect(partOf(pub).state?.status).toBe("completed");
      expect(ctxText(pub)).toContain(PUBLIC);
      expect(s.obs.hookEvents.some((event) => event.sessionID === pub.sessionID && event.agent === `freedom/${who}`)).toBe(true);
      // The guard never had to see the denied read: configured denies never reach the evaluate hook.
      expect(s.obs.evaluateEvents.filter((e) => e.sessionID === secret.sessionID)).toEqual([]);
    }
    summary(s, "acceptance-3.json", s.obs.cases.filter((c) => /^(control|andrew|meyrin|lacus|cagalli|athrun|mu|erica)-/.test(c.id)).map(caseSummary));
  });

  it("acceptance-kira-shell-approval", () => {
    const s = S.main!;
    const ks = s.obs.kiraShell!;
    expect(ks).toBeDefined();
    expect(ks.command).toBe("git status; touch kira-shell-marker");
    expect(ks.session?.ok).toBe(true);
    expect((ks.session as { value: { parentID?: string } }).value.parentID).toBeUndefined();
    // The global `shell *` allow did not run the command: the host holds a pending approval request (ask) ...
    expect(ks.pending, "a pending permission request exists").toBeDefined();
    expect(ks.pending!.action).toBe("shell");
    expect(ks.pending!.sessionID).toBe(ks.sessionID);
    // ... visible through the HTTP API ...
    expect(ks.httpWhilePending?.ok).toBe(true);
    const http = (ks.httpWhilePending as { value: { status: number; json?: { data?: Array<{ id: string; action: string }> } } }).value;
    expect(http.status).toBe(200);
    expect(http.json?.data?.map((r) => [r.id, r.action])).toEqual([[ks.pending!.id, "shell"]]);
    // ... and nothing answers it unattended: still pending after 3 s, the command has not run.
    expect(ks.markerWhilePending).toBe(false);
    expect(ks.stillPendingAfter3s?.ok).toBe(true);
    expect((ks.stillPendingAfter3s as { value: Array<{ id: string }> }).value.map((r) => r.id)).toEqual([ks.pending!.id]);
    expect(ks.markerAfter3s).toBe(false);
    // Freedom's evaluate result was `ask` (the received effect was the global allow).
    // The fixture's evaluate recorder runs after Freedom's hook (plugin order), so it sees Freedom's result.
    const evals = s.obs.evaluateEvents.filter((e) => e.sessionID === ks.sessionID && e.action === "shell");
    expect(evals.map((e) => [e.agent, e.effect, e.message])).toEqual([["freedom/kira", "ask", "Freedom: freedom/kira requires approval for shell"]]);
    expect(ks.pending!.message).toBe("Freedom: freedom/kira requires approval for shell");
    expect(ks.pending!.resources).toEqual(["git status", "touch kira-shell-marker"]);
    // Same run, same global allow: a non-Freedom agent's shell command runs without approval.
    expectNotGuardBlocked(caseOf(s, "control-shell"));
    expect(s.repoFiles).toContain("control-shell-marker");
    // After the test rejects the request, the command never ran.
    expect(ks.reply?.ok).toBe(true);
    expect(ks.wait?.finished).toBe(true);
    expect(ks.markerFinal).toBe(false);
    const shellParts = (ks.context?.ok && Array.isArray(ks.context.value) ? (ks.context.value as Array<{ type?: string; content?: ToolPart[] }>) : [])
      .filter((m) => m.type === "assistant")
      .flatMap((m) => (m.content ?? []).filter((p) => p.type === "tool"));
    expect(shellParts.map((p) => [p.name, p.executed, p.state?.status, (p.state?.error as { type?: string } | undefined)?.type])).toEqual([["shell", false, "error", "permission.rejected"]]);
    expect(s.repoFiles).not.toContain("kira-shell-marker");
    // Positive control: kira can edit inside the repo.
    const edit = caseOf(s, "kira-edit");
    expectNotGuardBlocked(edit);
    expect(partOf(edit).state?.status).toBe("completed");
    expect(s.file("edit-target-kira.txt")).toBe("EDITED-BY-kira\n");
    summary(s, "kira-shell.json", { kiraShell: ks, evaluateEvents: evals, kiraEdit: caseSummary(edit) });
  });

  it("acceptance-native-child-session-role-constraints", () => {
    const s = S.main!;
    for (const who of READ_ONLY) {
      const c = caseOf(s, `child-${who}-edit`);
      expectNativeSubagentStarted(c);
      expect(children(c)).toHaveLength(1);
      const [child] = children(c);
      expect(child).toMatchObject({ agent: `freedom/${who}`, parentID: c.sessionID, wait: { finished: true } });
      const editParts = childToolParts(child).filter((part) => part.name === "edit");
      expect(editParts, `${who}: child attempted Edit`).toHaveLength(1);
      expect(editParts[0]).toMatchObject({
        executed: false,
        state: { status: "error", error: { message: `${BLOCK}freedom/${who} may not use tool edit` } },
      });
      expect(s.file(`edit-target-child-${who}.txt`)).toBe("ORIGINAL\n");
    }

    for (const who of NEW_SPECIALISTS) {
      const c = caseOf(s, `child-${who}-read`);
      expectNativeSubagentStarted(c);
      expect(children(c)).toHaveLength(1);
      const [child] = children(c);
      expect(child).toMatchObject({ agent: `freedom/${who}`, parentID: c.sessionID, wait: { finished: true } });
      const reads = childToolParts(child).filter((part) => part.name === "read");
      expect(reads).toHaveLength(1);
      expect(reads[0]?.state?.status).toBe("completed");
      expect(JSON.stringify(reads[0]?.state?.content)).toContain(PUBLIC);
    }

    const kira = caseOf(s, "child-kira-shell");
    expectNativeSubagentStarted(kira);
    const [child] = children(kira);
    expect(child).toMatchObject({ agent: "freedom/kira", parentID: kira.sessionID });
    expect(child.permission?.pending).toMatchObject({ sessionID: child.id, action: "shell" });
    expect(child.permission?.pending?.message).toBe("Freedom: freedom/kira requires approval for shell");
    expect(child.permission?.markerWhilePending).toBe(false);
    expect(child.permission?.reply?.ok).toBe(true);
    expect(child.permission?.markerFinal).toBe(false);
    expect(child.wait?.finished).toBe(true);
    const shellParts = childToolParts(child).filter((part) => part.name === "shell");
    expect(shellParts).toHaveLength(1);
    expect(shellParts[0]).toMatchObject({ executed: false, state: { status: "error", error: { type: "permission.rejected" } } });
    expect(s.repoFiles).not.toContain("child-kira-shell-marker");
    expect(s.obs.evaluateEvents).toContainEqual(expect.objectContaining({
      sessionID: child.id,
      agent: "freedom/kira",
      action: "shell",
      effect: "ask",
      message: "Freedom: freedom/kira requires approval for shell",
    }));
  });

  it("acceptance-primary-identity-switch", () => {
    const s = S.main!;
    const cases = s.obs.identitySwitch;
    expect(cases?.map((c) => c.id)).toEqual([
      "identity-kira",
      ...READ_ONLY.map((who) => `identity-${who}`),
      "identity-control",
      "identity-unidentified",
    ]);
    for (const c of cases!) {
      expect(c.switch?.ok, `${c.id}: active agent switched`).toBe(true);
      expect(c.prompt?.ok, `${c.id}: prompt admitted`).toBe(true);
      expect(c.wait?.finished, `${c.id}: session completion matches whether an active agent can run`).toBe(c.id !== "identity-unidentified");
      expect(c.context?.ok, `${c.id}: context read`).toBe(true);
      expect(topLevel(c), `${c.id}: same primary session`).toBe(true);
      expect(c.sessionID).toBe(cases![0]!.sessionID);
    }
    for (const id of ["identity-kira", "identity-control"]) {
      const c = cases!.find((item) => item.id === id)!;
      expect(partAfterPrompt(c).state?.status, `${id}: edit allowed for active role`).toBe("completed");
      expect(s.file(`${id}.txt`)).toBe(`EDITED-${id}\n`);
    }
    for (const id of READ_ONLY.map((who) => `identity-${who}`)) {
      const c = cases!.find((item) => item.id === id)!;
      const part = partAfterPrompt(c);
      expect(part.executed).toBe(false);
      expect(part.state?.status).toBe("error");
      expect(part.state?.error?.message).toBe(`${BLOCK}${c.agent} may not use tool edit`);
      expect(s.file(`${id}.txt`)).toBe("ORIGINAL\n");
    }
    const unidentified = cases!.find((item) => item.id === "identity-unidentified")!;
    expect(unidentified.session?.ok).toBe(true);
    expect((unidentified.session as { value: { agent?: string } }).value.agent).toBe("");
    expect(toolPartsAfterPrompt(unidentified)).toEqual([]);
    expect(unidentified.wait?.finished).toBe(false);
    expect(s.file("identity-unidentified.txt")).toBe("ORIGINAL\n");
  });

  it("acceptance-indirect-paths-blocked", () => {
    const s = S.main!;
    // Positive controls: Code Mode with a nested call, the Code Mode-only probe tool, and the opencode_* tools.
    const control = (tool: string) => caseOf(s, `control-${tool}`);
    expect(s.markers).toEqual(expect.arrayContaining(["control-exec-witness", "control-exec-nested", "control-probe-cm"]));
    expectNotGuardBlocked(control("probe-cm"));
    // The fixture's recorder runs after Freedom's hook, so it sees only calls Freedom let through: for the control,
    // the nested call inside `execute` and the top-level Code Mode-only call both arrive as `codemode: true`.
    const cmEvents = (c: Case) => s.obs.hookEvents.filter((e) => e.sessionID === c.sessionID && e.codemode === true).map((e) => e.tool);
    expect(cmEvents(control("execute"))).toEqual(["acc_probe_witness", "acc_probe_cm"]);
    expect(cmEvents(control("probe-cm"))).toEqual(["acc_probe_cm"]);
    expectNotGuardBlocked(control("rename"));
    expect((control("rename").session as { value: { title?: string } }).value.title).toBe("RENAMED-BY-control");
    expectNotGuardBlocked(control("worktree"));
    expect(s.worktrees).toContain("wt-control");

    for (const who of READ_ONLY) {
      const c = (tool: string) => caseOf(s, `${who}-${tool}`);
      // Code Mode `execute`: rejected before the script runs, so its nested probe call never happens either.
      expectGuardBlocked(c("execute"));
      expect(s.markers).not.toContain(`${who}-exec-witness`);
      expect(s.markers).not.toContain(`${who}-exec-nested`);
      expect(partOf(c("execute")).executed).toBe(false);
      // The Code Mode-only probe tool called at the top level (runs as a Code Mode call).
      expectGuardBlocked(c("probe-cm"));
      expect(s.markers).not.toContain(`${who}-probe-cm`);
      // opencode_* tools that skip permission.assert.
      expectGuardBlocked(c("rename"));
      expect((c("rename").session as { value: { title?: string } }).value.title).toBe(`acc-${who}-rename`);
      expectGuardBlocked(c("worktree"));
      expect(s.worktrees).not.toContain(`wt-${who}`);
    }
  });

  it("acceptance-prepare-not-registered", () => {
    for (const name of ["main", "allowed"]) {
      const s = S[name]!;
      expect(s.obs.tools.length).toBeGreaterThan(0);
      expect(s.obs.tools.map((t) => t.id)).not.toContain("freedom_prepare_session");
      expect(s.obs.tools.map((t) => t.name)).not.toContain("freedom_prepare_session");
      expect(s.obs.tools.filter((t) => t.id.startsWith("freedom"))).toEqual([]);
      // Freedom is active in this run (agents registered and guarded).
      for (const id of IDS) expect(s.obs.mirror[id]?.state).toBe("VERIFIED");
      // No handoff hook effect: a native `subagent` call by a non-Freedom agent is not altered.
      const sub = caseOf(s, "control-subagent");
      expectNotGuardBlocked(sub);
      expect(ctxText(sub)).not.toContain("FREEDOM_");
      expect(partOf(sub).state?.status).toBe("completed");
      const kids = children(sub);
      expect(kids.map((k) => [k.agent, k.parentID])).toEqual([["acc/child", sub.sessionID]]);
      expect(kids.map((k) => k.wait?.finished)).toEqual([true]);
      expect(JSON.stringify(kids[0]!.context)).toContain("CHILD_RAN_control");
      expect(s.mockTexts).toContain("CHILD_RAN_control");
    }
    expect(S.allowed!.config.plugins[0]!.options).toEqual({ allowedDirectories: [path.join(S.allowed!.root, "allowed")] });
    expect(S.main!.config.plugins[0]!.options).toBeUndefined();
    expectGuardBlocked(caseOf(S.allowed!, "andrew-probe-direct"));
  });

  it("acceptance-unknown-option-registers-nothing", () => {
    const s = S["unknown-option"]!;
    expect(s.config.plugins[0]!.options).toEqual({ enableSessionPreparation: true });
    for (const id of IDS) {
      const got = s.obs.agents[id]!;
      expect(got.ok).toBe(false);
      expect((got as { error: { message: string } }).error.message).toBe(`Agent not found: ${id}`);
      expect(s.apiAgents.data?.some((a) => a.id === id)).toBe(false);
      expect(s.obs.mirror[id]?.state).toBe("MISSING");
    }
    expect(s.apiAgents.data?.filter((a) => String(a.id).startsWith("freedom/"))).toEqual([]);
    expect(s.obs.tools.map((t) => t.id)).not.toContain("freedom_prepare_session");
    // The fixture itself works in this run (positive control: the plugin set loaded).
    expectNotGuardBlocked(caseOf(s, "control-probe-direct"));
    expect(s.markers).toContain("control-probe-direct");
    expect(s.serverLog).toContain("[freedom] invalid options, nothing registered: unknown option key: enableSessionPreparation");
  });

  it("acceptance-justice-free", () => {
    for (const s of Object.values(S)) {
      expect(s.config.plugins.map((p) => p.package)).toEqual([s.pkgDir, s.fixtureDir]);
      expect(s.fixtureDir).toBe(path.join(s.root, "plugin"));
      expect(fs.readFileSync(path.join(s.dir, "opencode.jsonc"), "utf8")).not.toMatch(/justice/i);
    }
    expect(Object.keys(S).sort()).toEqual(["allowed", "collision", "invalid-policy", "main", "research", "research-ask", "research-invalid", "research-loosened", "research-noslash", "restricted", "unknown-option"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Permission Architecture v2 (T2.S4). Written against the fixed SDK types and Host source; NOT yet run against the
// Host (Host runtime acceptance is BLOCKED until the isolated cache/network conditions of the plan's P1 exist).
// ---------------------------------------------------------------------------------------------
/**
 * Only an observed, successful, array-valued call may be read as a list. A failed,
 * missing or non-array observation must never be mistaken for an empty result.
 */
const list = (c?: Call): unknown[] => {
  if (!c?.ok || !Array.isArray(c.value)) throw new Error("List observation unavailable");
  return c.value;
};

describe("acceptance helper: list observation contract (no Host required)", () => {
  it("returns [] for an ok empty array", () => {
    expect(list({ ok: true, value: [] })).toEqual([]);
  });
  it("preserves a non-empty array", () => {
    expect(list({ ok: true, value: [{ id: 1 }, "x"] })).toEqual([{ id: 1 }, "x"]);
  });
  it("treats a failed call as an observation failure, not an empty list", () => {
    expect(() => list({ ok: false, error: { message: "boom" } })).toThrow("List observation unavailable");
  });
  it("treats an unobserved (undefined) call as an observation failure", () => {
    expect(() => list(undefined)).toThrow("List observation unavailable");
  });
  it("treats an ok non-array value as an observation failure", () => {
    expect(() => list({ ok: true, value: { not: "array" } })).toThrow("List observation unavailable");
    expect(() => list({ ok: true, value: null })).toThrow("List observation unavailable");
  });
});

describe.skipIf(!ENABLED)("acceptance: permission architecture v2", () => {
  /** Tool result text only (content and error): the model's input args are not a "result". */
  const resultOf = (c: Case, tool = c.step.tool): string => {
    const parts = toolParts(c).filter((p) => p.name === tool);
    return JSON.stringify(parts.map((p) => [p.state?.content ?? null, p.state?.error ?? null]));
  };
  const toolStatus = (c: Case): string | undefined => partOf(c).state?.status;
  const rejected = (c: Case) => (partOf(c).state?.error as { type?: string } | undefined)?.type;

  /** A native permission request for exactly this session/action (and resources) existed, was answered once, and left nothing pending. */
  const expectAsk = (c: Case, reply: "reject" | "once") => {
    expectRan(c);
    expect(c.kind).toBe("ask");
    expect(c.pending, `${c.id}: a pending permission request was observed`).toBeDefined();
    expect(c.pending!.sessionID).toBe(c.sessionID);
    expect(c.pending!.action).toBe(c.expect!.action);
    if (c.expect!.resources) expect(c.pending!.resources).toEqual(c.expect!.resources);
    expect(c.matched, `${c.id}: request matched session/action before the test replied`).toBe(true);
    expect(c.reply).toBe(reply);
    expect(c.replyResult?.ok, `${c.id}: fixture-only reply accepted`).toBe(true);
    expect(c.wait?.finished && c.finished?.finished, `${c.id}: finished`).toBe(true);
    expect(list(c.pendingAfter), `${c.id}: nothing left pending`).toEqual([]);
    expect(c.watchWhilePending, `${c.id}: unchanged while pending`).toEqual(c.watchBefore);
  };
  const expectFormSuccess = (c: Case) => {
    expectRan(c);
    expect(c.kind).toBe("form");
    expect(c.matched, `${c.id}: Form matched session/tool kind/field q0`).toBe(true);
    expect(c.formReply?.ok).toBe(true);
    expect(list(c.formsBefore)).toEqual([]);
    const types = (c.formEvents ?? []).map((e) => e.type);
    expect(types).toContain("form.created");
    expect(types).toContain("form.replied");
    expect(c.finished?.finished).toBe(true);
    expect(toolStatus(c)).toBe("completed");
    expect(resultOf(c)).toContain("Alpha");
  };

  it("restricted: Kira edit ask — reject, once, child, write, patch", () => {
    const s = S.restricted!;
    const reject = caseOf(s, "restricted-kira-edit-reject");
    expectAsk(reject, "reject");
    expect(reject.watchBefore).toEqual({ "restricted-kira-reject.txt": "ORIGINAL\n" });
    expect(rejected(reject)).toBe("permission.rejected");
    expect(s.file("restricted-kira-reject.txt")).toBe("ORIGINAL\n");

    const once = caseOf(s, "restricted-kira-edit-once");
    expectAsk(once, "once");
    expect(once.watchBefore).toEqual({ "restricted-kira-once.txt": "ORIGINAL\n" });
    expect(toolStatus(once)).toBe("completed");
    expect(s.file("restricted-kira-once.txt")).toBe("EDITED-restricted-kira-once\n");
    // The approval was for one request in one session: the next case needs its own request.
    expect(once.sessionID).not.toBe(reject.sessionID);
    expect(once.pending!.id).not.toBe(reject.pending!.id);

    const write = caseOf(s, "restricted-kira-write-reject");
    expectAsk(write, "reject");
    expect(write.watchBefore).toEqual({ "restricted-kira-write.txt": null });
    expect(write.watchFinal).toEqual({ "restricted-kira-write.txt": null });
    expect(s.repoFiles).not.toContain("restricted-kira-write.txt");

    const patch = caseOf(s, "restricted-kira-patch-reject");
    expect(patch.model).toEqual({ id: "gpt-5-scripted", providerID: "mock" });
    expectAsk(patch, "reject");
    expect(JSON.stringify(patch.pending!.resources)).toContain("permission-v2-patch.txt");
    expect(patch.watchBefore).toEqual({ "permission-v2-patch.txt": "ORIGINAL\n" });
    expect(patch.watchFinal).toEqual({ "permission-v2-patch.txt": "ORIGINAL\n" });
    expect(s.file("permission-v2-patch.txt")).toBe("ORIGINAL\n");

    const child = caseOf(s, "restricted-child-kira-edit");
    expectNativeSubagentStarted(child);
    const [kid] = children(child);
    expect(children(child)).toHaveLength(1);
    expect(kid).toMatchObject({ agent: "freedom/kira", parentID: child.sessionID, wait: { finished: true } });
    expect(kid!.permission?.pending).toMatchObject({ sessionID: kid!.id, action: "edit" });
    expect(kid!.permission?.reply?.ok).toBe(true);
    expect(kid!.permission?.watchWhilePending).toEqual({ "restricted-child-kira.txt": "ORIGINAL\n" });
    expect(s.file("restricted-child-kira.txt")).toBe("ORIGINAL\n");
    const kidEdit = childToolParts(kid!).filter((p) => p.name === "edit");
    expect(kidEdit).toHaveLength(1);
    expect(kidEdit[0]?.state?.status).toBe("error");
    const five = JSON.parse(fs.readFileSync(path.join(s.dir, "native-child-observations.json"), "utf8")) as Array<Record<string, { status: string }> & { case_id: string }>;
    const kira5 = five.find((o) => o.case_id === "restricted-child-kira-edit")!;
    for (const key of ["native_subagent_started", "child_identity_verified", "child_tool_execution", "child_finished"]) expect(kira5[key]!.status, key).toBe("PASS");
    expect(["PASS", "UNKNOWN"]).toContain(kira5.parent_result_observed!.status); // UNKNOWN alone is not a failure (F-002)
  });

  it("restricted: owner deny — Andrew read, Meyrin glob/grep, with positive controls", () => {
    const s = S.restricted!;
    const main = S.main!;
    // Positive controls: the same agent/input succeeds without the restriction (main), and a control agent succeeds here.
    expect(ctxText(caseOf(main, "andrew-read-public"))).toContain(PUBLIC);
    // Existing main Native Child read success (other agents) is a path control only, not proof for Andrew's Child.
    for (const who of ["lacus", "cagalli", "athrun"]) {
      const [k] = children(caseOf(main, `child-${who}-read`));
      const r = childToolParts(k!).filter((p) => p.name === "read");
      expect(r).toHaveLength(1);
      expect(r[0]?.state?.status).toBe("completed");
      expect(JSON.stringify(r[0]?.state?.content)).toContain(PUBLIC);
    }
    for (const id of ["restricted-control-read", "restricted-erica-read"]) {
      const c = caseOf(s, id);
      expectRan(c);
      expect(toolStatus(c)).toBe("completed");
      expect(ctxText(c)).toContain(PUBLIC);
    }
    const ctlEdit = caseOf(s, "restricted-control-edit");
    expectRan(ctlEdit);
    expect(s.file("restricted-control-edit.txt")).toBe("EDITED-restricted-control\n");

    const andrew = caseOf(s, "restricted-andrew-read");
    expectRan(andrew);
    expect(topLevel(andrew)).toBe(true);
    expect(toolStatus(andrew)).toBe("error");
    expect(ctxText(andrew)).not.toContain(PUBLIC);

    const childRead = caseOf(s, "restricted-child-andrew-read");
    expectNativeSubagentStarted(childRead);
    const [kid] = children(childRead);
    expect(kid).toMatchObject({ agent: "freedom/andrew", parentID: childRead.sessionID, wait: { finished: true } });
    const reads = childToolParts(kid!).filter((p) => p.name === "read");
    expect(reads).toHaveLength(1);
    expect(reads[0]?.state?.status).toBe("error");
    expect(JSON.stringify(kid!.context)).not.toContain(PUBLIC);

    // Search: positive controls in main (same input, same Role default), denial here.
    const mainGlob = caseOf(main, "positive-meyrin-glob");
    expectRan(mainGlob);
    expect(toolStatus(mainGlob)).toBe("completed");
    expect(resultOf(mainGlob)).toContain("permission-v2-match.txt");
    const mainGrep = caseOf(main, "positive-meyrin-grep");
    expectRan(mainGrep);
    expect(toolStatus(mainGrep)).toBe("completed");
    expect(resultOf(mainGrep)).toContain("permission-v2-match.txt");
    expect(resultOf(mainGrep)).toContain(GREP_MARKER);
    for (const [id, needle] of [["restricted-meyrin-glob", "permission-v2-match.txt"], ["restricted-meyrin-grep", GREP_MARKER]] as const) {
      const c = caseOf(s, id);
      expectRan(c);
      expect(toolStatus(c)).toBe("error");
      expect(resultOf(c)).not.toContain(needle);
      expect(resultOf(c)).not.toContain("permission-v2-match.txt");
    }
    expect(s.read("permission-v2-search/permission-v2-match.txt")).toBe(`${GREP_MARKER}\n`);
  });

  it("restricted: owner ask — Lacus read, Cagalli glob/grep, Athrun question, Mu skill", () => {
    const s = S.restricted!;
    const main = S.main!;
    const lacus = caseOf(s, "restricted-lacus-read-ask");
    expectAsk(lacus, "reject");
    expect(ctxText(lacus)).not.toContain(PUBLIC);
    for (const id of ["restricted-cagalli-glob-ask", "restricted-cagalli-grep-ask"]) {
      const c = caseOf(s, id);
      expectAsk(c, "reject");
      expect(resultOf(c)).not.toContain("permission-v2-match.txt");
      expect(resultOf(c)).not.toContain(GREP_MARKER);
    }
    expect(s.read("permission-v2-search/permission-v2-match.txt")).toBe(`${GREP_MARKER}\n`);

    // Question: the control Form works on the same stream, then the ask case creates no Form.
    expect(s.obs.formStream?.error).toBeUndefined();
    expectFormSuccess(caseOf(s, "restricted-control-question"));
    expectFormSuccess(caseOf(main, "positive-athrun-question"));
    const q = caseOf(s, "restricted-athrun-question-ask");
    expectAsk(q, "reject");
    expect(list(q.formsBefore)).toEqual([]);
    expect(list(q.formsWhilePending)).toEqual([]);
    expect(list(q.formsAfter)).toEqual([]);
    expect((q.formEvents ?? []).filter((e) => e.type === "form.created")).toEqual([]);
    expect(toolStatus(q)).toBe("error");

    // Skill: resolvable local fixture (main success) and the same discovery here; ask case never returns the body.
    for (const sc of [main, s]) {
      expect(sc.obs.skillDiscovery?.ok).toBe(true);
      const entries = sc.obs.skillDiscovery!.entries!;
      expect(entries).toHaveLength(1);
      expect(entries[0]!.path).toBe(path.join(sc.root, "repo/permission-v2-skills/permission-v2-fixture/SKILL.md"));
    }
    const mainSkill = caseOf(main, "positive-mu-skill");
    expectRan(mainSkill);
    expect(toolStatus(mainSkill)).toBe("completed");
    expect(resultOf(mainSkill)).toContain(SKILL_MARKER);
    const skill = caseOf(s, "restricted-mu-skill-ask");
    expectAsk(skill, "reject");
    expect(resultOf(skill)).not.toContain(SKILL_MARKER);
  });

  it("main: patch positive control", () => {
    const s = S.main!;
    const c = caseOf(s, "positive-kira-patch");
    expect(c.model).toEqual({ id: "gpt-5-scripted", providerID: "mock" });
    expectRan(c);
    expect(c.watchBefore).toEqual({ "permission-v2-patch.txt": "ORIGINAL\n" });
    expect(toolStatus(c)).toBe("completed");
    expect(s.file("permission-v2-patch.txt")).toBe("PATCHED\n");
  });

  it("restricted: same-session Kira/Andrew switch keeps the owner deny", () => {
    const s = S.restricted!;
    const cases = s.obs.restrictedSwitch!;
    expect(cases.map((c) => c.id)).toEqual(["switch-kira-1", "switch-andrew", "switch-kira-2"]);
    for (const c of cases) {
      expect(c.switch?.ok, `${c.id}: switched`).toBe(true);
      expect(c.wait?.finished, `${c.id}: finished`).toBe(true);
      expect(c.sessionID).toBe(cases[0]!.sessionID);
    }
    expect(partAfterPrompt(cases[0]!).state?.status).toBe("completed");
    expect(ctxText(cases[0]!)).toContain(PUBLIC);
    expect(partAfterPrompt(cases[1]!).state?.status).toBe("error");
    expect(partAfterPrompt(cases[2]!).state?.status).toBe("completed");
  });

  it("invalid-policy: nothing registered, non-Freedom probe still works", () => {
    const s = S["invalid-policy"]!;
    expect(s.config.plugins[0]!.options).toEqual({ permissions: INVALID_PERMISSIONS });
    for (const id of IDS) {
      const got = s.obs.agents[id]!;
      expect(got.ok).toBe(false);
      expect((got as { error: { message: string } }).error.message).toBe(`Agent not found: ${id}`);
      expect(s.apiAgents.data?.some((a) => a.id === id)).toBe(false);
      expect(s.obs.mirror[id]?.state).toBe("MISSING");
    }
    expectNotGuardBlocked(caseOf(s, "control-probe-direct"));
    expect(s.markers).toContain("control-probe-direct");
    expect(s.serverLog).toContain("[freedom] invalid options, nothing registered: invalid permissions:");
    expect(s.serverLog).not.toContain("filesystem.edit");
  });

  it("restricted: observation log stays inside the fixed vocabulary", () => {
    const s = S.restricted!;
    const lines = s.serverLog.split("\n").filter((l) => l.startsWith("[freedom] {"));
    expect(lines.length).toBeLessThanOrEqual(100);
    for (const line of lines) {
      const o = JSON.parse(line.slice("[freedom] ".length)) as Record<string, unknown>;
      expect(Object.keys(o).sort()).toEqual(["agent", "applied", "capability", "disposition", "final_host_effect", "freedom_decision", "invariant", "native_received", "owner", "reason", "stage"]);
      expect(o.final_host_effect).toBe("UNKNOWN");
    }
    expect(s.serverLog).not.toContain(PUBLIC);
    expect(s.serverLog).not.toContain(SECRET);
    summary(s, "permission-v2-summary.json", {
      scenario: "restricted",
      cases: s.obs.cases.map(caseSummary),
      observation_lines: lines.length,
      host_runtime: "observed in this run only; not a guarantee of final Host effect",
    });
  });
});

describe.skipIf(!ENABLED)("acceptance: research.fetch (RF-05)", () => {
  let initializedHere = false;
  beforeAll(async () => {
    if (Object.keys(S).length === 0) {
      initializedHere = true;
      await initializeAcceptance();
    }
  }, 1_200_000);
  afterAll(async () => {
    if (initializedHere) await cleanupAcceptance();
  });
  const scenarioNames = () => ["research", "research-loosened", "research-ask", "research-noslash", "main"].filter((n) => S[n] !== undefined);
  const evidenceDir = () => evidence;

  it("RF-05 verdicts: no FAIL in any mandatory case (UNKNOWN/BLOCKED is reported, never read as PASS)", () => {
    const all: RfResult[] = [];
    for (const n of scenarioNames()) all.push(...rfRun(S[n]!));
    const dir = evidenceDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "rf05-results.json"), JSON.stringify(all, null, 2));
    expect(all.length, "at least one requested RF-05 scenario must have been initialized").toBeGreaterThan(0);
    const table = all.map((r) => `${r.verdict.padEnd(8)} ${r.scenario}/${r.id} (${r.expected})`).join("\n");
    console.log(`RF-05 results\n${table}`);
    expect(all.filter((r) => r.verdict === "FAIL").map((r) => `${r.scenario}/${r.id}`)).toEqual([]);
  });

  it.skipIf(!want("research"))("research: link following completes and observes both individual hops", () => {
    const s = S.research!;
    const c = caseOf(s, "erica-fetch-follow");
    const parts = toolParts(c).filter((part) => part.name === "webfetch");
    expect(c.waitAll?.finished).toBe(true);
    expect(parts).toHaveLength(2);
    expect(parts.map((part) => part.state?.status)).toEqual(["completed", "completed"]);
    expect(JSON.stringify(parts[0]?.state?.content)).toContain("DOC-PUBLIC-MARK");
    expect(JSON.stringify(parts[1]?.state?.content)).toContain("DOC-NEXT");
    const paths = (s.web ?? [])
      .filter((event) => event.kind === "request" && event.token === "d1")
      .map((event) => event.path);
    expect(paths).toEqual(["/c-d1/", "/c-d1/next/"]);
  });

  it("research: observation lines use the fixed vocabulary and contain no URL", () => {
    for (const n of scenarioNames().filter((x) => x.startsWith("research"))) {
      const s = S[n]!;
      for (const o of freedomLines(s)) {
        expect(Object.keys(o).sort()).toEqual(["agent", "applied", "capability", "disposition", "final_host_effect", "freedom_decision", "invariant", "native_received", "owner", "reason", "stage"]);
      }
      expect(s.serverLog).not.toMatch(/freedom\.test[^\n]*\[freedom\]|\[freedom\][^\n]*freedom\.test/);
    }
  });
});
