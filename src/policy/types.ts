import type { AgentSpec } from "../agents/catalog.js";
import type { Effect, Rule } from "./match.js";

export type AgentID = AgentSpec["id"];

/** An `mcp` rule after projection. `action` is the Native action pattern; `namespace` is the normalised server name. */
export interface McpBinding {
  readonly namespace: string;
  readonly action: string;
  readonly effect: Effect;
}

export interface AgentPolicy {
  /** The final Native rule list for the agent (projected into the agent definition). */
  readonly rules: readonly Rule[];
  /** `mcp` rules in resolution order (later wins). */
  readonly mcp: readonly McpBinding[];
  /** Strict URL prefixes. Empty = no strict fetch mode. */
  readonly fetchPrefixes: readonly string[];
  readonly codemodeFetch: "deny" | "rules";
}

export interface ResolvedPolicy {
  readonly agents: Readonly<Record<string, AgentPolicy>>;
  readonly observe: boolean;
  readonly source: "default" | "legacy" | "v3";
  readonly warnings: readonly string[];
}
