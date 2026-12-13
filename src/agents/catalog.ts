import type { Role } from "../guard/matrix.js";
import { andrew } from "./specs/andrew.js";
import { kira } from "./specs/kira.js";
import { meyrin } from "./specs/meyrin.js";

export interface AgentSpec {
  id: `freedom/${string}`;
  role: Role;
  mode: AgentMode;
  revision: number;
  description: string;
  system: string; // first line: integrity marker (spec 6.3)
  steps?: number;
}

export type AgentMode = "primary" | "subagent" | "all";

export const AGENT_SPECS: readonly AgentSpec[] = Object.freeze([kira, andrew, meyrin]);

export const markerFor = (spec: Pick<AgentSpec, "id" | "revision">): string =>
  `[freedom-agent id=${spec.id} rev=${spec.revision}]`;
