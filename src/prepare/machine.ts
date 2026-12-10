import { FreedomError, type FreedomCode } from "../errors.js";
import type { FsPort } from "../options.js";
import { checkDirectory, type BoundaryInput } from "./boundary.js";

export type AgentState =
  | "UNKNOWN"
  | "VERIFIED"
  | "MISSING"
  | "COLLIDED_PENDING"
  | "COLLIDED_DISPOSED"
  | "UNRESOLVED";

export type Idleness = "IDLE" | "ACTIVE" | "UNKNOWN";

export interface SessionView {
  id: string;
  parentID?: string;
  agent?: string;
  directory: string;
  idleness: Idleness;
}

/** `session: undefined` means the read succeeded and the session is absent. */
export type SessionRead = { ok: true; session: SessionView | undefined } | { ok: false; reason: string };

export interface PrepareResult {
  sessionID: string;
  agent: string;
  directory: string;
  parentID: string;
}

export interface PreparePorts {
  getSession(id: string): Promise<SessionRead>;
  createChild(i: { parentID: string; agent: string; title: string }): Promise<{ id: string }>;
  move(id: string, dir: string): Promise<void>;
  remove(id: string): Promise<void>;
  record(r: PrepareResult & { createdAt: number }): Promise<void>;
  boundaryInput(callerID: string, directory: string): Promise<BoundaryInput>;
  agentStatus(agent: string): Promise<{ state: AgentState; mode?: string }>;
  isCatalogAgent(id: string): boolean;
  fs: FsPort;
  now(): number;
}

export interface PrepareInput {
  callerID: string;
  callerAgent: string | undefined;
  agent: string;
  directory: string;
  title?: string;
}

type Cleanup = "none" | "removed" | "residual";

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function reject(code: FreedomCode, text: string, reason: string, extra: Record<string, unknown> = {}): FreedomError {
  return new FreedomError(code, text, { cleanup: "none", reason, ...extra });
}

/**
 * Session preparation state machine (spec 8.4). Returns only from READY; every other exit throws a
 * FreedomError carrying `details.cleanup`. No retries, no locks, no atomicity claim.
 */
export async function runPreparation(input: PrepareInput, ports: PreparePorts): Promise<PrepareResult> {
  const { callerID, callerAgent, agent } = input;

  // VALIDATING
  const catalog = (id: string, onThrow: boolean): boolean => {
    try {
      return ports.isCatalogAgent(id);
    } catch {
      return onThrow;
    }
  };
  // A throwing isCatalogAgent fails closed: caller treated as forbidden, requested agent as unknown.
  if (callerAgent === undefined || catalog(callerAgent, true)) {
    throw reject("CALLER_FORBIDDEN", "caller is not allowed to prepare sessions", "caller is a Freedom agent or unidentified", {
      callerAgent,
    });
  }
  if (!catalog(agent, false)) {
    throw reject("AGENT_UNKNOWN", `unknown agent: ${agent}`, "agent is not in the catalog", { agent });
  }
  let status: { state: AgentState; mode?: string };
  try {
    status = await ports.agentStatus(agent);
  } catch (e) {
    throw reject("AGENT_UNAVAILABLE", `agent status unavailable: ${agent}`, msg(e), { agent });
  }
  if (status.state === "MISSING") {
    throw reject("AGENT_UNKNOWN", `agent is not registered: ${agent}`, "agent state MISSING", { agent });
  }
  if (status.state !== "VERIFIED") {
    throw reject("AGENT_UNAVAILABLE", `agent is not verified: ${agent}`, `agent state ${status.state}`, {
      agent,
      state: status.state,
    });
  }
  if (status.mode !== "subagent") {
    throw reject("AGENT_NOT_SUBAGENT", `agent is not a subagent: ${agent}`, `agent mode ${String(status.mode)}`, { agent });
  }

  let boundary;
  try {
    boundary = checkDirectory(await ports.boundaryInput(callerID, input.directory), ports.fs);
  } catch (e) {
    throw reject("DIR_NOT_ALLOWED", "directory boundary could not be determined", `boundary input failed: ${msg(e)}`, {
      directory: input.directory,
    });
  }
  if (!boundary.ok) {
    throw new FreedomError(boundary.code, "directory rejected", { ...boundary.details, cleanup: "none" });
  }
  const directory = boundary.directory;

  // CREATING
  let childID: string;
  try {
    const created = await ports.createChild({ parentID: callerID, agent, title: input.title ?? `freedom: ${agent}` });
    const id: unknown = created?.id;
    if (typeof id !== "string" || id === "") throw new Error("createChild returned an invalid session id");
    childID = id;
  } catch (e) {
    throw reject("CREATE_FAILED", "session creation failed", msg(e));
  }

  const failAfterCreate = async (code: FreedomCode, text: string, reason: string): Promise<never> => {
    const cleanup = await cleanupChild(ports, childID, callerID, agent);
    throw new FreedomError(code, text, { cleanup, sessionID: childID, reason });
  };

  // MOVING
  try {
    await ports.move(childID, directory);
  } catch (e) {
    return failAfterCreate("MOVE_FAILED", "session move failed", msg(e));
  }

  // VERIFYING
  const read = await safeRead(ports, childID);
  if (!read.ok) return failAfterCreate("VERIFY_FAILED", "session verification failed", `read failed: ${read.reason}`);
  const s = read.session;
  if (s === undefined) return failAfterCreate("VERIFY_FAILED", "session verification failed", "session is absent");
  if (s.parentID !== callerID) return failAfterCreate("VERIFY_FAILED", "session verification failed", "parentID mismatch");
  if (s.agent !== agent) return failAfterCreate("VERIFY_FAILED", "session verification failed", "agent mismatch");
  const real = ports.fs.realpath(s.directory);
  if (real === undefined || real !== directory) {
    return failAfterCreate("VERIFY_FAILED", "session verification failed", "directory mismatch");
  }
  if (s.idleness !== "IDLE") {
    return failAfterCreate("VERIFY_FAILED", "session verification failed", `idleness is ${s.idleness}`);
  }

  // RECORDING
  const result: PrepareResult = { sessionID: childID, agent, directory, parentID: callerID };
  try {
    await ports.record({ ...result, createdAt: ports.now() });
  } catch (e) {
    return failAfterCreate("REGISTRY_FAILED", "registry write failed", msg(e));
  }

  return result;
}

async function safeRead(ports: PreparePorts, id: string): Promise<SessionRead> {
  try {
    return await ports.getSession(id);
  } catch (e) {
    return { ok: false, reason: msg(e) };
  }
}

/** CLEANUP (spec 8.4). Targets only `childID`. Any doubt yields "residual". */
async function cleanupChild(ports: PreparePorts, childID: string, callerID: string, agent: string): Promise<Cleanup> {
  const before = await safeRead(ports, childID);
  if (!before.ok || before.session === undefined) return "residual";
  const s = before.session;
  if (s.parentID !== callerID || s.agent !== agent || s.idleness !== "IDLE") return "residual";
  try {
    await ports.remove(childID);
  } catch {
    // Residual without a re-read: deletion cannot be confirmed safely after a throw.
    return "residual";
  }
  const after = await safeRead(ports, childID);
  return after.ok && after.session === undefined ? "removed" : "residual";
}
