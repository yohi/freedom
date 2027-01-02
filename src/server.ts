import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Plugin } from "@opencode/plugin";
import { AgentRegistry } from "./agents/register.js";
import { DocumentGuard, type DocumentFs } from "./guard/documents.js";
import { installGuard, type GuardDeps, type GuardEvaluateObservation, type WorktreeInstall } from "./guard/guard.js";
import type { Decision } from "./guard/decide.js";
import { createGitRunner } from "./guard/git-check.js";
import { WorktreeGuard, type WorktreeFs } from "./guard/worktree.js";
import { createDocumentPort, createNativePort, createWorktreePort, type FreedomContext, type NativeRegistration } from "./native.js";
import { parseOptions, type FsPort } from "./options.js";
import type { ResolvedPolicy } from "./policy/types.js";

const nodeFs: FsPort & WorktreeFs & DocumentFs = {
  realpath(p) {
    try {
      return realpathSync(p);
    } catch {
      return undefined;
    }
  },
  isDirectory(p) {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  exists(p) {
    return lstatSync(p, { throwIfNoEntry: false }) !== undefined;
  },
  lstat(p) {
    const s = lstatSync(p, { throwIfNoEntry: false, bigint: true });
    if (s === undefined) return undefined;
    return { type: s.isFile() ? "file" : s.isDirectory() ? "directory" : "other", links: Number(s.nlink), identity: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":") };
  },
  read(p) {
    try {
      return readFileSync(p, "utf8");
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw e;
    }
  },
};

/** The Worktree checks, when the Owner opted the orchestrator in. Reads only static context values here. */
function worktreeInstall(ctx: Plugin.Context, policy: ResolvedPolicy): WorktreeInstall | undefined {
  const agent = Object.values(policy.agents).find((a) => a.worktree !== undefined);
  if (agent === undefined) return undefined;
  const port = createWorktreePort(ctx);
  const git = createGitRunner(agent.worktree!.projects.flatMap((p) => [p.root, p.directory]));
  return { port, guard: new WorktreeGuard(port, agent, { fs: nodeFs, git, platform: process.platform }) };
}

/** The document checks, when the Owner opted Athrun or Lacus in. */
function documentGuard(ctx: Plugin.Context, policy: ResolvedPolicy): DocumentGuard | undefined {
  const projects = Object.values(policy.agents).flatMap((a) => a.documents?.projects ?? []);
  if (projects.length === 0) return undefined;
  const port = createDocumentPort(ctx);
  const git = createGitRunner([...projects, port.host.directory]);
  return new DocumentGuard(port, { fs: nodeFs, git, platform: process.platform, env: process.env, home: homedir() });
}

const log = (text: string): void => console.error(`[freedom] ${text}`);
/** Never throws: a failing logger must not reach a permission decision. */
const safeLog = (text: string): void => {
  try {
    log(text);
  } catch {
    // ignored
  }
};
const MAX_OBSERVATIONS = 100;

/** Bounded observation sink: fixed-vocabulary JSON lines, at most 100 per setup, then one notice. */
function makeObserver(): (decision: Decision, applied: boolean) => void {
  let count = 0;
  return (d, applied) => {
    count++;
    if (count > MAX_OBSERVATIONS + 1) return;
    if (count === MAX_OBSERVATIONS + 1) return safeLog("observation limit reached: further decisions are not logged");
    safeLog(
      JSON.stringify({
        stage: d.stage,
        agent: d.agent,
        key_class: d.key_class,
        native_received: d.native_received,
        freedom_decision: d.freedom_decision,
        reason: d.reason,
        disposition: d.disposition,
        applied,
        final_host_effect: d.final_host_effect,
      }),
    );
  };
}

/** Acceptance-only paired observation; regular public decision logs remain unchanged. */
function makeEvaluateTestObserver(): GuardDeps["onEvaluateObservation"] {
  const home = process.env.HOME;
  const root = home === undefined ? undefined : path.dirname(home);
  const traceFile = process.env.FREEDOM_ACCEPTANCE_TRACE;
  if (
    root === undefined ||
    path.basename(home!) !== "home" ||
    process.env.OPENCODE_DISABLE_AUTOUPDATE !== "1" ||
    traceFile !== path.join(root, "rf-observations.jsonl") ||
    !existsSync(path.join(root, ".freedom-run"))
  ) return undefined;
  return (observation: GuardEvaluateObservation) => {
    try {
      const { correlationID, event, decision, applied } = observation;
      appendFileSync(traceFile, `${JSON.stringify({
        correlationID,
        event: {
          sessionID: event.sessionID,
          agent: event.agent,
          action: event.action,
          resources: event.resources,
          effect: event.effect,
          message: event.message,
        },
        decision: {
          stage: decision.stage,
          agent: decision.agent,
          key_class: decision.key_class,
          freedom_decision: decision.freedom_decision,
          reason: decision.reason,
          applied,
        },
      })}\n`, { mode: 0o600 });
    } catch {
      // Test evidence is best-effort and cannot affect authorization.
    }
  };
}

const noop = async (): Promise<void> => {};
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Disposes each guard hook once; resolves to the number whose dispose rejected or threw (never rejects). */
async function withdrawGuard(guard: readonly NativeRegistration[]): Promise<number> {
  const outcomes = await Promise.allSettled(guard.map((r) => Promise.resolve().then(() => r.dispose())));
  return outcomes.filter((o) => o.status === "rejected").length;
}

/**
 * Plugin entry (Agent Library MVP, spec "Scope amendment"): parseOptions -> createNativePort -> new AgentRegistry
 * (no host call) -> installGuard -> AgentRegistry.register. Session Preparation is on hold (gate G3): this module
 * registers no tool, no `tool.transform` and no handoff hook, and no option, env var or flag enables them (ledger
 * R14). `allowedDirectories` is validated but has no effect.
 *
 * Safety contract (F-002, spec 4):
 * - Every guard hook is registered before any Freedom agent. If one fails, no agent is registered.
 * - If an agent registration fails, the agents registered so far are withdrawn first; the guard is withdrawn only
 *   when every agent withdrawal is confirmed (its dispose resolved). Otherwise the guard stays in place.
 * - Cleanup follows the same order: agents first, the guard only after every agent withdrawal is confirmed, each
 *   registration disposed at most once. A collision dispose already in flight is awaited, not repeated.
 * - Nothing is reported as withdrawn unless its dispose resolved ("setup failed, nothing registered" only then).
 * - setup never rejects. A rejection would make the host close the plugin scope and withdraw every registration
 *   unconditionally, including a guard hook protecting an agent whose withdrawal is unconfirmed. On unload the host
 *   still closes the scope after this cleanup; it withdraws in reverse registration order, so agents (registered
 *   after the guard) go before the guard hooks (host source, v2.5.1; not exercised at runtime).
 */
export async function setup(ctx: Plugin.Context): Promise<() => Promise<void>> {
  const parsed = parseOptions(ctx.options, nodeFs);
  if (!parsed.ok) {
    log(`invalid options, nothing registered: ${parsed.error}`);
    return noop;
  }
  for (const warning of parsed.warnings) log(warning);

  const port = createNativePort(ctx as FreedomContext);
  // One immutable snapshot, shared by the native projection and the guard (no other policy state exists).
  const policy = parsed.options.policy;
  let worktree: WorktreeInstall | undefined;
  let documents: DocumentGuard | undefined;
  try {
    worktree = worktreeInstall(ctx, policy);
    documents = documentGuard(ctx, policy);
  } catch (e) {
    log(`setup failed, nothing registered: ${message(e)}`);
    return noop;
  }
  const registry = new AgentRegistry(
    port,
    () => log("the agent.updated stream was lost: agent definitions can no longer be verified, so Freedom stays fail-closed until the host is restarted"),
    policy,
  );

  const installed = await installGuard(
    port,
    registry,
    policy,
    policy.observe ? makeObserver() : undefined,
    makeEvaluateTestObserver(),
    worktree,
    documents,
  );
  if (!installed.ok) {
    log(
      installed.residual === 0
        ? `setup failed, nothing registered: ${installed.error}`
        : `setup failed, no agent registered; ${installed.residual} guard hook(s) could not be withdrawn and may stay active: ${installed.error}`,
    );
    return noop;
  }
  const guard = installed.registrations;

  let failure: string | undefined;
  try {
    const registered = await registry.register();
    if (!registered.ok) failure = `agent registration failed for ${registered.failed}`;
  } catch (e) {
    failure = `agent registration failed: ${message(e)}`;
  }
  if (failure !== undefined) {
    const agents = await registry.dispose();
    if (!agents.confirmed) {
      log(`setup failed: ${failure}; withdrawal of ${agents.residual.join(", ")} is unconfirmed, so the guard stays in place`);
      return noop;
    }
    const residualHooks = await withdrawGuard(guard);
    log(
      residualHooks === 0
        ? `setup failed, nothing registered: ${failure}`
        : `setup failed: ${failure}; no agent registered, but ${residualHooks} guard hook(s) could not be withdrawn and may stay active`,
    );
    return noop;
  }

  let cleaning: Promise<void> | undefined;
  return () => {
    cleaning ??= (async () => {
      const agents = await registry.dispose();
      if (!agents.confirmed) {
        log(`cleanup: withdrawal of ${agents.residual.join(", ")} is unconfirmed, so the guard stays in place`);
        return;
      }
      const residualHooks = await withdrawGuard(guard);
      if (residualHooks > 0) log(`cleanup: ${residualHooks} guard hook(s) could not be withdrawn and may stay active`);
    })();
    return cleaning;
  };
}

export default Plugin.define({ id: "freedom", setup });
