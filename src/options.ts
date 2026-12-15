import { DEFAULT_PERMISSION_POLICY, parsePermissionPolicy, type PermissionPolicy } from "./guard/policy.js";

export interface FsPort {
  /** Returns the canonical path, or undefined when the path does not exist. */
  realpath(p: string): string | undefined;
  isDirectory(p: string): boolean;
}

export interface FreedomOptions {
  readonly allowedDirectories: readonly string[];
  readonly permissions: PermissionPolicy;
}

export type ParseOptionsResult =
  | { ok: true; options: FreedomOptions; warnings: string[] }
  | { ok: false; error: string };

const KNOWN_KEYS: ReadonlySet<string> = new Set(["allowedDirectories", "permissions"]);

/** Own data property only: an accessor on the options object is never evaluated. */
function ownData(obj: object, key: string): { present: false } | { present: true; value: unknown } | { present: "accessor" } {
  const d = Object.getOwnPropertyDescriptor(obj, key);
  if (d === undefined) return { present: false };
  return "value" in d ? { present: true, value: d.value as unknown } : { present: "accessor" };
}

export function parseOptions(raw: unknown, fs: FsPort): ParseOptionsResult {
  if (raw === undefined) {
    return { ok: true, options: { allowedDirectories: [], permissions: DEFAULT_PERMISSION_POLICY }, warnings: [] };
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
  const permissionsRead = ownData(obj, "permissions");
  if (permissionsRead.present === "accessor") return { ok: false, error: "invalid permissions: must be a data property" };
  const parsedPermissions = parsePermissionPolicy(permissionsRead.present ? permissionsRead.value : undefined);
  if (!parsedPermissions.ok) return { ok: false, error: parsedPermissions.error };
  const permissions = parsedPermissions.policy;

  const list = obj.allowedDirectories;
  if (list === undefined) {
    return { ok: true, options: { allowedDirectories: [], permissions }, warnings: [] };
  }
  if (!Array.isArray(list)) {
    return { ok: false, error: "allowedDirectories must be an array of absolute paths" };
  }
  const resolved: string[] = [];
  const warnings: string[] = [];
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
  return { ok: true, options: { allowedDirectories: resolved, permissions }, warnings };
}
