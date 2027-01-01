import type { AgentSpec } from "../agents/catalog.js";
import type { Effect, Rule } from "./match.js";

export type AgentID = AgentSpec["id"];

/** An `mcp` rule after projection. `action` is the Native action pattern; `namespace` is the normalised server name. */
export interface McpBinding {
  readonly namespace: string;
  readonly action: string;
  readonly effect: Effect;
}

export type PluginRef =
  | { readonly type: "package"; readonly target: string; readonly version?: string }
  | { readonly type: "local"; readonly path: string };

/** The Owner's opt-in to Native worktree management by `freedom/murrue`. */
export interface WorktreeGrant {
  /** `root`: a project's main checkout. `directory`: the absolute parent directory of its worktrees. */
  readonly projects: readonly { readonly root: string; readonly directory: string }[];
  /** Every non-builtin plugin of the host; the Owner vouches that none of them changes how worktrees are made. */
  readonly plugins: readonly PluginRef[];
  /** Unverified creations (by id) the Owner has cleaned up. */
  readonly recovered: readonly string[];
}

/** The Owner's opt-in to saving the agent's own documents (`DOCUMENT_SCOPES`). */
export interface DocumentsGrant {
  /** Main checkouts. Their registered worktrees are included. */
  readonly projects: readonly string[];
  /** Every non-builtin plugin of the host; the Owner vouches that none of them loosens an `edit` decision. */
  readonly plugins: readonly PluginRef[];
}

export interface AgentPolicy {
  /** The final Native rule list for the agent (projected into the agent definition). */
  readonly rules: readonly Rule[];
  /** `mcp` rules in resolution order (later wins). */
  readonly mcp: readonly McpBinding[];
  /** Strict URL prefixes. Empty = no strict fetch mode. */
  readonly fetchPrefixes: readonly string[];
  readonly codemodeFetch: "deny" | "rules";
  /** Present only when the Owner opted in (orchestrator only). */
  readonly worktree?: WorktreeGrant;
  /** Present only when the Owner opted in (agents in `DOCUMENT_SCOPES` only). */
  readonly documents?: DocumentsGrant;
}

export interface ResolvedPolicy {
  readonly agents: Readonly<Record<string, AgentPolicy>>;
  readonly observe: boolean;
  readonly source: "default" | "legacy" | "v3";
  readonly warnings: readonly string[];
}
