import path from "node:path";
import type { DocumentPort, EvaluateEvent, ExecuteBeforeEvent } from "../native.js";
import { DOCUMENT_SCOPES } from "../policy/resolve.js";
import type { DocumentsGrant } from "../policy/types.js";
import { permissionKey, readToolInfo } from "./decide.js";
import { formatterPossible, type ConfigSources } from "./formatter-check.js";
import { gitWorktrees, type GitRunner } from "./git-check.js";
import { pluginsListed, WORKTREE_HOST_VERSION, WORKTREE_PLATFORM } from "./worktree.js";

/**
 * Checks for the `documents` opt-in of Athrun and Lacus (design 2027-01-02). The native rules already limit them to
 * `<directory>/*.md`, but host-wide rules come later and may allow more, and the host follows links. So each call is
 * checked before the tool runs, and its target again in the evaluation that the host makes right before it writes.
 * What changes between that evaluation and the write cannot be seen from a plugin.
 */
export type DocumentReason =
  | "HOST_UNSUPPORTED" | "TOOL_UNVERIFIED" | "AGENT_UNVERIFIED" | "CONTEXT_MISMATCH" | "PROJECT_NOT_ALLOWED" | "PLUGINS_UNVERIFIED"
  | "FORMATTER_POSSIBLE" | "CALL_UNVERIFIED" | "CHANGE_NOT_ALLOWED" | "CHANGE_UNKNOWN" | "PATH_NOT_ALLOWED" | "TARGET_NOT_REGULAR" | "TARGET_CHANGED"
  | "NOT_APPROVED" | "ASK_NOT_SUPPORTED" | "CHECK_FAILED";
export type DocumentVerdict =
  | { readonly effect: "allow" }
  | { readonly effect: "ask" }
  | { readonly effect: "deny"; readonly reason: DocumentReason; readonly feedback?: string };

export interface Entry {
  readonly type: "file" | "directory" | "other";
  readonly links: number;
  /** Changes when the file is replaced or written. */
  readonly identity: string;
}
export interface DocumentFs extends Pick<ConfigSources, "read"> {
  realpath(p: string): string | undefined;
  /** Never follows a link. undefined = nothing there; throws on any other failure. */
  lstat(p: string): Entry | undefined;
}
type Verify = () => Promise<boolean>;

/** The host's own file tools. Each asks for `edit` once, with every target, before it writes. */
const DOCUMENT_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "patch"]);
const MAX_CALLS = 1024;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const deny = (reason: DocumentReason, feedback?: string): DocumentVerdict => ({ effect: "deny", reason, ...(feedback ? { feedback } : {}) });
const keyOf = (sessionID: string, messageID: unknown, id: unknown): string => JSON.stringify([sessionID, messageID, id]);

/** One added or modified file, and the evaluation names exactly it. */
function singleTarget(event: EvaluateEvent): { resource: string; added: boolean } | undefined {
  const files = event.metadata?.files;
  if (event.resources.length !== 1 || !Array.isArray(files) || files.length !== 1) return undefined;
  const file: unknown = files[0];
  if (!isObj(file) || file.file !== event.resources[0] || (file.status !== "added" && file.status !== "modified")) return undefined;
  return { resource: event.resources[0]!, added: file.status === "added" };
}

export class DocumentGuard {
  /** Calls that passed `before` and were not evaluated yet -> agent. */
  private readonly calls = new Map<string, string>();
  /** Calls whose approval is open: the host evaluates the approval request with the same hooks. */
  private readonly asking = new Map<string, { seen: boolean }>();
  /** Stays set: the host may still hold the formatter of a configuration that has changed since. */
  private formatter = false;

  constructor(
    private readonly port: DocumentPort,
    private readonly io: { fs: DocumentFs; git: GitRunner; platform: NodeJS.Platform; env: ConfigSources["env"]; home: string },
  ) {
    this.checkFormatter();
  }

  /** For a call every other rule let pass. `undefined` = it may run; its target is judged in `evaluate`. */
  async before(event: ExecuteBeforeEvent, grant: DocumentsGrant, verified: Verify): Promise<DocumentReason | undefined> {
    try {
      const info = readToolInfo(event.info);
      if (!DOCUMENT_TOOLS.has(event.tool) || event.codemode !== false || info.namespace !== undefined || permissionKey(event.tool, info) !== "edit") return "TOOL_UNVERIFIED";
      const reason = await this.context(event.sessionID, grant, verified);
      if (reason !== undefined) return reason;
      this.calls.set(keyOf(event.sessionID, event.messageID, event.id), event.agent);
      while (this.calls.size > MAX_CALLS) this.calls.delete(this.calls.keys().next().value as string);
      return undefined;
    } catch {
      return "CHECK_FAILED";
    }
  }

  /** For an `edit` evaluation the host and the rules allow. Never throws, and only ever tightens. */
  async evaluate(event: EvaluateEvent, agent: string, grant: DocumentsGrant, verified: Verify): Promise<DocumentVerdict> {
    try {
      const source = isObj(event.source) ? event.source : {};
      const key = keyOf(event.sessionID, source.messageID, source.id);
      const open = this.asking.get(key);
      if (open !== undefined) {
        open.seen = true;
        return { effect: "ask" };
      }
      if (this.calls.get(key) !== agent) return deny("CALL_UNVERIFIED");
      this.calls.delete(key);

      // The host's `edit` names no file when its text does not match once, and then fails by itself.
      if (event.metadata?.files === undefined) return deny("CHANGE_UNKNOWN");
      const change = singleTarget(event);
      if (change === undefined) return deny("CHANGE_NOT_ALLOWED");
      const { resource } = change;
      const scope = DOCUMENT_SCOPES.get(agent)!;
      if (path.posix.dirname(resource) !== scope.directory || !scope.name.test(path.posix.basename(resource)) || path.posix.normalize(resource) !== resource) return deny("PATH_NOT_ALLOWED");
      const reason = await this.context(event.sessionID, grant, verified);
      if (reason !== undefined) return deny(reason);
      const target = this.target(resource);
      if (target === "REFUSED") return deny("TARGET_NOT_REGULAR");
      if (target === "NEW") return { effect: "allow" };
      // A patch may "add" over an existing file. Its diff, and so the prompt, would not show the text that is lost.
      if (change.added) return deny("CHANGE_NOT_ALLOWED", "This document exists: update it instead of adding it.");

      const refusal = await this.approve(key, event, agent);
      if (refusal !== undefined) return refusal;
      const later = await this.context(event.sessionID, grant, verified);
      if (later !== undefined) return deny(later);
      const now = this.target(resource);
      if (now === "REFUSED") return deny("TARGET_NOT_REGULAR");
      return now !== "NEW" && now.identity === target.identity ? { effect: "allow" } : deny("TARGET_CHANGED");
    } catch {
      return deny("CHECK_FAILED");
    }
  }

  /**
   * A native approval of its own, without `save`: the host's request for a write offers to allow every later edit of every
   * agent in the project. `required` keeps clients that answer requests by themselves from answering this one. It also lets the target be checked after the answer instead of before it.
   */
  private async approve(key: string, event: EvaluateEvent, agent: string): Promise<DocumentVerdict | undefined> {
    const request = { seen: false };
    this.asking.set(key, request);
    try {
      await this.port.approve({ sessionID: event.sessionID, agent, action: event.action, resources: event.resources, metadata: { ...event.metadata, required: true }, source: event.source });
      return request.seen ? undefined : deny("NOT_APPROVED");
    } catch (e) {
      return deny("NOT_APPROVED", e instanceof Error ? e.message.slice(0, 2000) : undefined);
    } finally {
      this.asking.delete(key);
    }
  }

  private async context(sessionID: string, grant: DocumentsGrant, verified: Verify): Promise<DocumentReason | undefined> {
    const { host } = this.port;
    const { fs } = this.io;
    if (this.io.platform !== WORKTREE_PLATFORM || host.version !== WORKTREE_HOST_VERSION) return "HOST_UNSUPPORTED";
    if (!(await verified())) return "AGENT_UNVERIFIED";
    const self = await this.port.session(sessionID);
    if (self === undefined || self.projectID !== host.projectID || self.directory !== host.directory || self.workspaceID !== undefined || host.workspaceID !== undefined) return "CONTEXT_MISMATCH";
    // Resources are relative to the working directory, which only the host's `cd` tool can change.
    if (host.directory !== host.projectDirectory || fs.realpath(host.directory) !== host.directory || (await this.port.toolNames()).includes("cd")) return "CONTEXT_MISMATCH";
    if (!grant.projects.includes(host.canonical) || fs.realpath(host.canonical) !== host.canonical) return "PROJECT_NOT_ALLOWED";
    if ((await gitWorktrees(host.canonical, this.io.git))?.includes(host.directory) !== true) return "PROJECT_NOT_ALLOWED";
    if (!(await pluginsListed(this.port, grant.plugins))) return "PLUGINS_UNVERIFIED";
    // Remote configuration cannot be read. The host lists each source under its URL.
    if ((await this.port.integrations()).some((id) => id.includes("://"))) this.formatter = true;
    return this.checkFormatter() ? "FORMATTER_POSSIBLE" : undefined;
  }

  private checkFormatter(): boolean {
    const { fs, env, home } = this.io;
    this.formatter ||= formatterPossible({ read: (p) => fs.read(p), env, home }, this.port.host);
    return this.formatter;
  }

  /** Every parent is a real directory or missing; the document is missing, or a regular file with no other name. */
  private target(resource: string): "NEW" | "REFUSED" | Entry {
    let p = this.port.host.directory;
    let entry: Entry | undefined;
    for (const part of resource.split("/")) {
      if (entry !== undefined && entry.type !== "directory") return "REFUSED";
      p = path.join(p, part);
      entry = this.io.fs.lstat(p);
      if (entry === undefined) return "NEW";
    }
    return entry?.type === "file" && entry.links === 1 ? entry : "REFUSED";
  }
}
