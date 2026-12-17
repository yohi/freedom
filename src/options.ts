import { DEFAULT_RESOLVED_POLICY, parseLegacyPermissions } from "./policy/legacy.js";
import { parsePolicyV3 } from "./policy/schema.js";
import type { ResolvedPolicy } from "./policy/types.js";

export interface FsPort {
  /** Returns the canonical path, or undefined when the path does not exist. */
  realpath(p: string): string | undefined;
  isDirectory(p: string): boolean;
}

export interface FreedomOptions {
  readonly allowedDirectories: readonly string[];
  /** The one resolved policy snapshot, shared by the agent registry and the guard (F-003). */
  readonly policy: ResolvedPolicy;
}

export type ParseOptionsResult =
  | { ok: true; options: FreedomOptions; warnings: string[] }
  | { ok: false; error: string };

const KNOWN_KEYS: ReadonlySet<string> = new Set(["allowedDirectories", "permissions", "policy"]);

/** Own data property only: an accessor on the options object is never evaluated. */
function ownData(obj: object, key: string): { present: false } | { present: true; value: unknown } | { present: "accessor" } {
  const d = Object.getOwnPropertyDescriptor(obj, key);
  if (d === undefined) return { present: false };
  return "value" in d ? { present: true, value: d.value as unknown } : { present: "accessor" };
}

export function parseOptions(raw: unknown, fs: FsPort): ParseOptionsResult {
  if (raw === undefined) {
    return { ok: true, options: { allowedDirectories: [], policy: DEFAULT_RESOLVED_POLICY }, warnings: [] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "options must be an object" };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.has(key)) {
      return { ok: false, error: `unknown option key: ${key}` };
    }
  }
  const parsedPolicy = parsePolicyOptions(obj);
  if (!parsedPolicy.ok) return { ok: false, error: parsedPolicy.error };
  const policy = parsedPolicy.policy;
  const policyWarnings = [...policy.warnings];

  const list = obj.allowedDirectories;
  if (list === undefined) {
    return { ok: true, options: { allowedDirectories: [], policy }, warnings: policyWarnings };
  }
  if (!Array.isArray(list)) {
    return { ok: false, error: "allowedDirectories must be an array of absolute paths" };
  }
  const resolved: string[] = [];
  const warnings: string[] = [...policyWarnings];
  for (const entry of list as unknown[]) {
    if (typeof entry !== "string" || !entry.startsWith("/")) {
      return { ok: false, error: "allowedDirectories entries must be absolute path strings" };
    }
    const real = fs.realpath(entry);
    if (real === undefined) {
      warnings.push(`allowedDirectories entry dropped (not found): ${entry}`);
      continue;
    }
    if (!resolved.includes(real)) resolved.push(real);
  }
  return { ok: true, options: { allowedDirectories: resolved, policy }, warnings };
}

/**
 * Picks and parses exactly one of `policy` (v3) or `permissions` (v0.6.0 form); neither means the v0.6.0 default.
 * Both together are invalid: nothing is merged or prioritised.
 */
export function parsePolicyOptions(raw: Record<string, unknown>): { ok: true; policy: ResolvedPolicy } | { ok: false; error: string } {
  const policy = ownData(raw, "policy");
  const permissions = ownData(raw, "permissions");
  if (policy.present === "accessor") return { ok: false, error: "invalid policy: must be a data property" };
  if (permissions.present === "accessor") return { ok: false, error: "invalid permissions: must be a data property" };
  if (policy.present && permissions.present) return { ok: false, error: "invalid options: permissions and policy cannot be combined" };
  if (policy.present) return parsePolicyV3(policy.value);
  return parseLegacyPermissions(permissions.present ? permissions.value : undefined);
}
