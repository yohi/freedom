export const FREEDOM_CODES = [
  "INVALID_INPUT",
  "DIR_NOT_FOUND",
  "NOT_A_DIRECTORY",
  "DIR_PARENT_CHECKOUT",
  "DIR_NOT_ALLOWED",
  "AGENT_UNKNOWN",
  "AGENT_NOT_SUBAGENT",
  "AGENT_UNAVAILABLE",
  "CALLER_FORBIDDEN",
  "CREATE_FAILED",
  "MOVE_FAILED",
  "VERIFY_FAILED",
  "REGISTRY_FAILED",
  "REGISTRY_UNAVAILABLE",
  "HANDOFF_MISMATCH",
  "GUARD_BLOCKED",
] as const;

export type FreedomCode = (typeof FREEDOM_CODES)[number];

export class FreedomError extends Error {
  readonly code: FreedomCode;
  readonly details: Record<string, unknown>;

  constructor(code: FreedomCode, text: string, details: Record<string, unknown> = {}) {
    super(`FREEDOM_${code}: ${text}`);
    this.name = "FreedomError";
    this.code = code;
    this.details = details;
  }
}
