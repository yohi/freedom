import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ExecuteAfterEvent, ExecuteBeforeEvent, SessionPlace, WorktreePort } from "../native.js";
import { actionMatches, type Rule } from "../policy/match.js";
import { plainEntries } from "../policy/plain.js";
import { WORKTREE_TOOLS } from "../policy/resolve.js";
import type { AgentPolicy, PluginRef, WorktreeGrant } from "../policy/types.js";
import { readToolInfo } from "./decide.js";
import { checkGit, gitWorktrees, type GitRunner } from "./git-check.js";

/**
 * Checks for the orchestrator's opt-in Worktree tools (design 2027-01-01). Two kinds of record in the plugin storage, which
 * every Location and every host restart shares, keep a refusal alive when the plugin instance that saw the call is gone:
 * - `create/<root>/<id>`: written before a creation, removed only when its result was verified. While one exists, the
 *   project accepts neither a creation nor a move. An unknown outcome is never read from a missing directory: the Owner
 *   acknowledges the id, and neither the file system, Git nor the host may then show anything the creation can have left.
 * - `move/<session>/<id>`: written before a move, removed only when the session, this Location and every recorded
 *   descendant were seen at the target. While one exists, the session does not delegate.
 * The storage has no compare-and-set: each record has its own key, and is written first and looked for second.
 */
export type WorktreeReason =
  | "HOST_UNSUPPORTED" | "TOOL_UNVERIFIED" | "NATIVE_DENY" | "CONTEXT_MISMATCH" | "PROJECT_NOT_ALLOWED" | "PLUGINS_UNVERIFIED"
  | "NOT_CANONICAL" | "NAME_INVALID" | "PLACEMENT_INVALID" | "WORKTREE_EXISTS" | "STRATEGY_UNVERIFIED"
  | "START_COMMAND_UNVERIFIED" | "GIT_UNSAFE" | "NOT_IGNORED" | "SESSIONS_NOT_IDLE" | "OTHER_SESSION" | "TARGET_INVALID"
  | `CREATION_UNVERIFIED [${string}]` | "MOVE_UNCONFIRMED" | "CHECK_FAILED";

export interface WorktreeFs {
  realpath(p: string): string | undefined;
  isDirectory(p: string): boolean;
  /** lstat: a dangling link exists. */
  exists(p: string): boolean;
}

/** The only host and platform whose tools, metadata and side effects were checked. */
export const WORKTREE_HOST_VERSION = "2.5.1";
export const WORKTREE_PLATFORM = "linux";
const [LIST, CREATE, MOVE] = WORKTREE_TOOLS;
const NAMESPACES: ReadonlyMap<string, string> = new Map([[LIST, "opencode"], [CREATE, "opencode"], [MOVE, "opencode.session"]]);
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_DESCENDANTS = 200;
const IDLE_MS = 1000;

type Project = WorktreeGrant["projects"][number];
interface CreateRecord { readonly paths: readonly string[]; readonly before: readonly string[] }
interface MoveRecord { readonly target: string; readonly origin: string; readonly descendants: readonly string[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const createRecord = (v: unknown): CreateRecord | undefined =>
  isObj(v) && strings(v.paths) && v.paths.length > 0 && strings(v.before) ? { paths: v.paths, before: v.before } : undefined;
const moveRecord = (v: unknown): MoveRecord | undefined =>
  isObj(v) && typeof v.target === "string" && typeof v.origin === "string" && strings(v.descendants)
    ? { target: v.target, origin: v.origin, descendants: v.descendants } : undefined;
const idOf = (key: string): string => key.slice(key.lastIndexOf("/") + 1);
const createPrefix = (root: string): string => `create/${encodeURIComponent(root)}/`;
const movePrefix = (sessionID: string): string => `move/${encodeURIComponent(sessionID)}/`;
const callKey = (e: { sessionID: string; id: string }): string => `${e.sessionID}\u0000${e.id}`;
const unverified = (key: string): WorktreeReason => `CREATION_UNVERIFIED [${idOf(key)}]`;

/** Whether rules added after Freedom's leave a deny for any resource of the tool. `ask` has no effect on these tools. */
function denied(rules: readonly Rule[], tool: string): boolean {
  let deny = false;
  for (const rule of rules) {
    if (!actionMatches(rule, tool)) continue;
    if (rule.effect === "deny") deny = true;
    else if (rule.resource === "*") deny = false;
  }
  return deny;
}

const refKey = (s: PluginRef): string =>
  s.type === "local" ? JSON.stringify(["local", s.path]) : JSON.stringify(["package", s.target, s.version ?? null]);

/** The host's non-builtin plugins are exactly the Owner's list, all loaded, none about to change. */
export async function pluginsListed(port: Pick<WorktreePort, "plugins">, expected: readonly PluginRef[]): Promise<boolean> {
  const seen: string[] = [];
  for (const { source, active, updating } of await port.plugins()) {
    if (source.type === "builtin") continue;
    if ((source.type !== "local" && source.type !== "package") || !active || updating) return false;
    seen.push(refKey(source));
  }
  return JSON.stringify(seen.sort()) === JSON.stringify(expected.map(refKey).sort());
}

export class WorktreeGuard {
  private readonly abort = new AbortController();
  /** From the latest `project.updated` of this project. Unknown until one arrives; a lost stream stays unknown. */
  private noStartCommand = false;
  private streamLost = false;
  private readonly creating = new Map<string, { key: string; record: CreateRecord; project: Project }>();
  private readonly moving = new Map<string, MoveRecord>();
  /** Delegations of the current model response that have not settled: call -> message. */
  private readonly delegating = new Map<string, { sessionID: string; messageID: string }>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly port: WorktreePort,
    private readonly policy: AgentPolicy,
    private readonly io: { fs: WorktreeFs; git: GitRunner; platform: NodeJS.Platform },
  ) {}

  start(): void {
    void (async () => {
      for await (const event of this.port.projectUpdates(this.abort.signal)) this.onProject(event);
    })().catch(() => {}).finally(() => {
      this.streamLost = true;
    });
  }

  stop(): void {
    this.abort.abort();
    this.streamLost = true;
  }

  /** `undefined` = allowed. Calls of one response are judged one at a time, so each sees the records of the others. */
  before(event: ExecuteBeforeEvent): Promise<WorktreeReason | undefined> {
    return this.exclusive(() => this.check(event));
  }

  /** For a delegation that passed every other check: may this session delegate now? */
  delegation(event: ExecuteBeforeEvent): Promise<WorktreeReason | undefined> {
    return this.exclusive(async () => {
      if (!(await this.confirmMoves(event.sessionID))) return "MOVE_UNCONFIRMED";
      for (const [k, v] of this.delegating) if (v.sessionID === event.sessionID && v.messageID !== event.messageID) this.delegating.delete(k);
      this.delegating.set(callKey(event), { sessionID: event.sessionID, messageID: event.messageID });
      return undefined;
    });
  }

  /** Never throws: a failure here leaves the record, and so the refusal, in place. */
  async after(event: ExecuteAfterEvent): Promise<void> {
    try {
      const key = callKey(event);
      this.delegating.delete(key);
      const created = this.creating.get(key);
      const moved = this.moving.get(key);
      this.creating.delete(key);
      this.moving.delete(key);
      if (event.status !== "completed") return;
      if (created !== undefined) await this.afterCreate(event, created);
      if (moved !== undefined) await this.afterMove(event, moved);
    } catch {
      // the record stays
    }
  }

  private exclusive(fn: () => Promise<WorktreeReason | undefined>): Promise<WorktreeReason | undefined> {
    const run = this.tail.then(fn).catch((): WorktreeReason => "CHECK_FAILED");
    this.tail = run;
    return run;
  }

  private onProject(event: unknown): void {
    const data = isObj(event) ? event.data : undefined;
    if (isObj(data) && typeof data.id === "string" && data.id !== this.port.host.projectID) return;
    this.noStartCommand = false;
    // A creation starts from the stored canonical checkout, which can be another clone of the same project.
    if (!isObj(data) || typeof data.id !== "string" || data.canonical !== this.port.host.canonical) return;
    if (data.commands === undefined) this.noStartCommand = true;
    else if (isObj(data.commands)) {
      const start = data.commands.start;
      this.noStartCommand = start === undefined || (typeof start === "string" && start.trim() === "");
    }
  }

  private async check(event: ExecuteBeforeEvent): Promise<WorktreeReason | undefined> {
    const { host } = this.port;
    const grant = this.policy.worktree;
    if (this.io.platform !== WORKTREE_PLATFORM || host.version !== WORKTREE_HOST_VERSION) return "HOST_UNSUPPORTED";
    const info = readToolInfo(event.info);
    if (event.codemode !== false || info.namespace === undefined || NAMESPACES.get(event.tool) !== info.namespace || info.permission !== undefined) return "TOOL_UNVERIFIED";
    const self = await this.port.session(event.sessionID);
    if (self === undefined || self.projectID !== host.projectID || self.directory !== host.directory || self.workspaceID !== undefined || host.workspaceID !== undefined) return "CONTEXT_MISMATCH";
    const project = grant?.projects.find((p) => p.root === host.canonical);
    if (grant === undefined || project === undefined || this.io.fs.realpath(project.root) !== project.root) return "PROJECT_NOT_ALLOWED";
    if (!(await pluginsListed(this.port, grant.plugins))) return "PLUGINS_UNVERIFIED";
    const rules = await this.port.hostRules(event.agent);
    const own = this.policy.rules;
    if (!own.every((r, i) => rules[i]?.action === r.action && rules[i]?.resource === r.resource && rules[i]?.effect === r.effect)) return "CHECK_FAILED";
    if (denied([...rules.slice(own.length), ...self.permissions], event.tool)) return "NATIVE_DENY";
    if (event.tool === LIST) return undefined;
    const input = new Map(plainEntries(event.input) ?? []);
    return event.tool === CREATE ? this.checkCreate(event, input, project) : this.checkMove(event, input, project, self);
  }

  private async checkCreate(event: ExecuteBeforeEvent, input: ReadonlyMap<string, unknown>, project: Project): Promise<WorktreeReason | undefined> {
    const { host } = this.port;
    const name = input.get("name");
    if (input.size !== 1 || typeof name !== "string" || !NAME_RE.test(name) || name.includes("..") || /\.(lock)?$/.test(name)) return "NAME_INVALID";
    if (host.directory !== project.root) return "NOT_CANONICAL";
    const pending = await this.unverifiedCreation(project);
    if (pending !== undefined) return pending;
    if (!this.placementReal(project.directory)) return "PLACEMENT_INVALID";
    const target = path.join(project.directory, name);
    const listed = await this.port.worktrees(host.projectID);
    const git = await gitWorktrees(project.root, this.io.git);
    if (git === undefined) return "GIT_UNSAFE";
    const before = [...new Set([...git, ...listed.map((w) => w.directory)])];
    if (this.io.fs.exists(target) || before.includes(target)) return "WORKTREE_EXISTS";
    if (listed.some((w) => w.strategy !== undefined && w.strategy !== "git")) return "STRATEGY_UNVERIFIED";
    if (!this.startVerified()) return "START_COMMAND_UNVERIFIED";
    if ((await this.idleDescendants(event.sessionID, host.directory)) === undefined) return "SESSIONS_NOT_IDLE";
    const unsafe = await checkGit(project.root, target, this.io.git, (p) => this.io.fs.exists(p));
    if (unsafe !== undefined) return unsafe;
    if (!this.startVerified()) return "START_COMMAND_UNVERIFIED"; // it may have changed during the checks above

    const prefix = createPrefix(project.root);
    const key = prefix + randomUUID();
    const record: CreateRecord = { paths: [target], before };
    await this.port.storage.set(key, { ...record });
    const others = (await this.port.storage.scan(prefix)).filter((r) => r.key !== key);
    if (others.length > 0) {
      await this.port.storage.remove(key); // nothing ran for it
      return unverified(others[0]!.key);
    }
    if (!this.startVerified()) { // or while the record was written
      await this.port.storage.remove(key);
      return "START_COMMAND_UNVERIFIED";
    }
    this.creating.set(callKey(event), { key, record, project });
    return undefined;
  }

  private startVerified(): boolean {
    return this.noStartCommand && !this.streamLost;
  }

  /** No link on the way to the placement directory, which may not exist yet. */
  private placementReal(directory: string): boolean {
    let p = directory;
    while (!this.io.fs.exists(p) && path.dirname(p) !== p) p = path.dirname(p);
    return this.io.fs.realpath(p) === p && this.io.fs.isDirectory(p);
  }

  private async afterCreate(event: ExecuteAfterEvent & { status: "completed" }, c: { key: string; record: CreateRecord; project: Project }): Promise<void> {
    const expected = c.record.paths[0]!;
    const output = event.result.output;
    const actual = isObj(output) && typeof output.directory === "string" ? output.directory : undefined;
    let verified = false;
    try {
      if (actual === expected && this.isRealDirectory(actual) && (await this.registered(c.project, actual))) {
        await this.port.storage.remove(c.key);
        verified = true;
      }
    } catch {
      verified = false;
    }
    if (verified) return;
    event.result = {
      ...(output === undefined ? {} : { output }),
      content: `Worktree creation NOT VERIFIED (record ${idOf(c.key)}). Reported directory: ${actual ?? "unknown"}; expected: ${expected}. ` +
        "Do not use it and do not retry. Nothing was deleted. Report this to the Human Owner, who has to clean it up before another worktree can be created or entered.",
    };
    if (actual !== undefined && actual !== expected) await this.port.storage.set(c.key, { ...c.record, paths: [expected, actual] });
  }

  private isRealDirectory(p: string): boolean {
    return this.io.fs.realpath(p) === p && this.io.fs.isDirectory(p);
  }

  /** Both the host and Git know this worktree, and the host made or found it with Git. */
  private async registered(project: Project, directory: string): Promise<boolean> {
    const listed = await this.port.worktrees(this.port.host.projectID);
    if (!listed.some((w) => w.directory === directory && w.strategy === "git")) return false;
    return (await gitWorktrees(project.root, this.io.git))?.includes(directory) === true;
  }

  /** Clears the records the Owner acknowledged and that reconcile; returns the refusal for the first one left. */
  private async unverifiedCreation(project: Project): Promise<WorktreeReason | undefined> {
    for (const { key, value } of await this.port.storage.scan(createPrefix(project.root))) {
      const record = createRecord(value);
      if (record === undefined || !this.policy.worktree!.recovered.includes(idOf(key)) || !(await this.reconciled(project, record))) return unverified(key);
      await this.port.storage.remove(key);
    }
    return undefined;
  }

  private async reconciled(project: Project, record: CreateRecord): Promise<boolean> {
    const git = await gitWorktrees(project.root, this.io.git);
    if (git === undefined) return false;
    const host = (await this.port.worktrees(this.port.host.projectID)).map((w) => w.directory);
    if (record.paths.some((p) => this.io.fs.exists(p) || git.includes(p) || host.includes(p))) return false;
    // When the result was never seen it may be anywhere, but the host names it `<name>` or `<name>-2` to `<name>-10`.
    // Other new entries are not from this creation: the host also lists other clones of the project.
    const name = path.basename(record.paths[0]!);
    const names = new Set([name, ...Array.from({ length: 9 }, (_, i) => `${name}-${i + 2}`)]);
    return ![...git, ...host].some((p) => !record.before.includes(p) && names.has(path.basename(p)));
  }

  private async checkMove(event: ExecuteBeforeEvent, input: ReadonlyMap<string, unknown>, project: Project, self: SessionPlace): Promise<WorktreeReason | undefined> {
    if (input.has("sessionID") && input.get("sessionID") !== undefined && input.get("sessionID") !== event.sessionID) return "OTHER_SESSION";
    const target = input.get("directory");
    if ([...input.keys()].some((k) => k !== "sessionID" && k !== "directory") || typeof target !== "string") return "TARGET_INVALID";
    const pending = await this.unverifiedCreation(project);
    if (pending !== undefined) return pending;
    if (path.normalize(target) !== target || path.dirname(target) !== project.directory || !this.isRealDirectory(target) || !(await this.registered(project, target))) return "TARGET_INVALID";
    const prefix = movePrefix(event.sessionID);
    const earlier = (await this.confirmMoves(event.sessionID)) ? [] : await this.otherMoves(prefix, undefined);
    if (earlier.some((r) => r?.target !== target)) return "MOVE_UNCONFIRMED";
    if ([...this.delegating.values()].some((d) => d.sessionID === event.sessionID && d.messageID === event.messageID)) return "SESSIONS_NOT_IDLE";
    const descendants = await this.idleDescendants(event.sessionID, self.directory);
    if (descendants === undefined) return "SESSIONS_NOT_IDLE";

    const key = prefix + randomUUID();
    const record: MoveRecord = { target, origin: self.directory, descendants };
    await this.port.storage.set(key, { ...record });
    if ((await this.otherMoves(prefix, key)).some((r) => r?.target !== target)) {
      await this.port.storage.remove(key); // nothing ran for it
      return "MOVE_UNCONFIRMED";
    }
    this.moving.set(callKey(event), record);
    return undefined;
  }

  private async otherMoves(prefix: string, own: string | undefined): Promise<readonly (MoveRecord | undefined)[]> {
    return (await this.port.storage.scan(prefix)).filter((r) => r.key !== own).map((r) => moveRecord(r.value));
  }

  /** True when no move of this session is open, after removing those that are seen to be complete. */
  private async confirmMoves(sessionID: string): Promise<boolean> {
    const records = await this.port.storage.scan(movePrefix(sessionID));
    if (records.length === 0) return true;
    const self = await this.port.session(sessionID);
    for (const { value } of records) {
      const r = moveRecord(value);
      if (r === undefined || self?.directory !== r.target || this.port.host.directory !== r.target) return false;
      if ((await this.leftBehind(sessionID, r)).length > 0) return false;
    }
    for (const { key } of records) await this.port.storage.remove(key);
    return true;
  }

  /** Recorded descendants that still exist somewhere else than the target, and any child now at the origin. */
  private async leftBehind(sessionID: string, r: MoveRecord): Promise<readonly string[]> {
    const out: string[] = r.origin === r.target ? [] : [...(await this.port.children(sessionID, r.origin))];
    for (const id of r.descendants) {
      const s = await this.port.session(id);
      if (s !== undefined && s.directory !== r.target) out.push(id);
    }
    return out;
  }

  private async afterMove(event: ExecuteAfterEvent & { status: "completed" }, r: MoveRecord): Promise<void> {
    let note: string | undefined;
    try {
      // Earlier moves that are still open count too: the host moves only the children at the session's own place, so a
      // repeated move does not reach a child that an earlier one left behind.
      const all = new Set(r.descendants);
      const left = new Set(await this.leftBehind(event.sessionID, r));
      for (const earlier of await this.otherMoves(movePrefix(event.sessionID), undefined)) {
        if (earlier === undefined) throw new Error("unreadable move record");
        for (const id of earlier.descendants) all.add(id);
        for (const id of await this.leftBehind(event.sessionID, earlier)) left.add(id);
      }
      for (const id of left) all.add(id);
      if (left.size > 0) note = `PARTIAL: ${left.size} of ${all.size} child sessions did not move. Once this session is at the target, repeating the move does not bring them along.`;
    } catch {
      note = "PARTIAL: whether the child sessions moved could not be confirmed.";
    }
    if (note === undefined) return;
    const output = event.result.output;
    event.result = {
      ...(output === undefined ? {} : { output }),
      content: `${note} Delegation stays blocked until every one of them is at ${r.target}. Report this to the Human Owner.`,
    };
  }

  /**
   * The sessions the host moves along (children in the same directory, recursively), once all are idle; undefined when one
   * is not within a second or there are too many. It only observes: a session can become busy right afterwards.
   */
  private async idleDescendants(sessionID: string, directory: string): Promise<readonly string[] | undefined> {
    const found = new Set<string>();
    const queue = [sessionID];
    for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
      for (const id of await this.port.children(parent, directory)) {
        if (id === sessionID || found.has(id)) continue;
        found.add(id);
        queue.push(id);
        if (found.size > MAX_DESCENDANTS) return undefined;
      }
    }
    if (found.size === 0) return [];
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("busy")), IDLE_MS);
      });
      await Promise.race([Promise.all([...found].map((id) => this.port.waitIdle(id, abort.signal))), late]);
      return [...found];
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }
}
