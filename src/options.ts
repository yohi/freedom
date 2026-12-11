export interface FsPort {
  /** Returns the canonical path, or undefined when the path does not exist. */
  realpath(p: string): string | undefined;
  isDirectory(p: string): boolean;
}

export interface FreedomOptions {
  readonly allowedDirectories: readonly string[];
}

export type ParseOptionsResult =
  | { ok: true; options: FreedomOptions; warnings: string[] }
  | { ok: false; error: string };

const KNOWN_KEYS: ReadonlySet<string> = new Set(["allowedDirectories"]);

export function parseOptions(raw: unknown, fs: FsPort): ParseOptionsResult {
  if (raw === undefined) {
    return { ok: true, options: { allowedDirectories: [] }, warnings: [] };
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
  const list = obj.allowedDirectories;
  if (list === undefined) {
    return { ok: true, options: { allowedDirectories: [] }, warnings: [] };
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
  return { ok: true, options: { allowedDirectories: resolved }, warnings };
}
