import type { OrchestratorRole, Role } from "../guard/matrix.js";
import { andrew } from "./specs/andrew.js";
import { kira } from "./specs/kira.js";
import { meyrin } from "./specs/meyrin.js";
import { lacus } from "./specs/lacus.js";
import { cagalli } from "./specs/cagalli.js";
import { athrun } from "./specs/athrun.js";
import { mu } from "./specs/mu.js";
import { erica } from "./specs/erica.js";
import { murrue } from "./specs/murrue.js";

export interface AgentSpec {
  id: `freedom/${string}`;
  role: Role;
  mode: AgentMode;
  revision: number;
  description: string;
  system: string; // first line: integrity marker (spec 6.3)
  steps?: number;
}

/** An agent that delegates to the specialists instead of doing their work. */
export interface OrchestratorSpec extends Omit<AgentSpec, "role"> {
  role: OrchestratorRole;
}
export type AnyAgentSpec = AgentSpec | OrchestratorSpec;

export type AgentMode = "primary" | "subagent" | "all";

/** The specialists: always registered, and the only agents an orchestrator may delegate to. */
export const AGENT_SPECS: readonly AgentSpec[] = Object.freeze([
  kira, andrew, meyrin, lacus, cagalli, athrun, mu, erica,
]);

/** Registered only when the Owner's v3 policy has an `agents` entry for the ID. */
export const OPT_IN_SPECS: readonly OrchestratorSpec[] = Object.freeze([murrue]);

export const ALL_AGENT_SPECS: readonly AnyAgentSpec[] = Object.freeze([...AGENT_SPECS, ...OPT_IN_SPECS]);

export const markerFor = (spec: Pick<AnyAgentSpec, "id" | "revision">): string =>
  `[freedom-agent id=${spec.id} rev=${spec.revision}]`;
