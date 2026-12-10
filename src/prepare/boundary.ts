import * as path from "node:path";
import type { FreedomCode } from "../errors.js";
import type { FsPort } from "../options.js";

export interface BoundaryInput {
  directory: string;
  callerDirectory: string;
  canonicalDirectory: string;
  worktreeRoots: readonly string[];
  allowedDirectories: readonly string[];
}

export type BoundaryResult =
  | { ok: true; directory: string }
  | { ok: false; code: FreedomCode; details: Record<string, unknown> };

/** True when `p` equals `base` or is a descendant of it (whole-segment comparison). */
function isSelfOrDescendant(p: string, base: string): boolean {
  const rel = path.posix.relative(base, p);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !path.posix.isAbsolute(rel));
}

/** Directory boundary check (spec 8.2). Pure: all filesystem access goes through `fs`. */
export function checkDirectory(input: BoundaryInput, fs: FsPort): BoundaryResult {
  const fail = (code: FreedomCode, directory: string | undefined, reason: string): BoundaryResult => ({
    ok: false,
    code,
    details: { directory, reason },
  });

  const raw = input.directory;
  if (typeof raw !== "string" || raw === "" || !path.posix.isAbsolute(raw)) {
    return fail("INVALID_INPUT", raw, "directory must be a non-empty absolute path");
  }
  const resolvedInput = path.posix.resolve(raw);
  const dir = fs.realpath(resolvedInput);
  if (dir === undefined) return fail("DIR_NOT_FOUND", resolvedInput, "directory does not exist");
  if (!fs.isDirectory(dir)) return fail("NOT_A_DIRECTORY", dir, "path is not a directory");

  const isAbs = (v: unknown): v is string => typeof v === "string" && v !== "" && path.posix.isAbsolute(v);
  if (!isAbs(input.callerDirectory) || !isAbs(input.canonicalDirectory)) {
    return fail("DIR_NOT_ALLOWED", dir, "caller/canonical directory is not an absolute path");
  }

  const caller = fs.realpath(path.posix.resolve(input.callerDirectory));
  const canonical = fs.realpath(path.posix.resolve(input.canonicalDirectory));
  if (caller === undefined) return fail("DIR_NOT_ALLOWED", dir, "caller directory cannot be resolved");
  if (canonical === undefined) return fail("DIR_NOT_ALLOWED", dir, "canonical checkout cannot be resolved");

  const resolveAll = (list: readonly string[]): string[] =>
    list.flatMap((p) => {
      const r = path.posix.isAbsolute(p) ? fs.realpath(path.posix.resolve(p)) : undefined;
      return r === undefined ? [] : [r];
    });
  const worktrees = resolveAll(input.worktreeRoots).filter((r) => r !== canonical && r !== caller);
  const allowed = resolveAll(input.allowedDirectories);

  // 1. caller and its ancestors
  if (isSelfOrDescendant(caller, dir)) {
    return fail("DIR_PARENT_CHECKOUT", dir, "directory is the caller directory or its ancestor");
  }
  // 2. canonical checkout and its ancestors
  if (isSelfOrDescendant(canonical, dir)) {
    return fail("DIR_NOT_ALLOWED", dir, "directory is the canonical checkout or its ancestor");
  }
  const isWorktree = worktrees.includes(dir);
  // 3. descendants of the caller: only exact worktree roots
  if (isSelfOrDescendant(dir, caller)) {
    return isWorktree
      ? { ok: true, directory: dir }
      : fail("DIR_PARENT_CHECKOUT", dir, "descendant of the caller directory that is not an exact worktree root");
  }
  // 4. exact worktree root or exact allowlist entry
  if (isWorktree || allowed.includes(dir)) return { ok: true, directory: dir };
  return fail("DIR_NOT_ALLOWED", dir, "directory is neither an exact worktree root nor an allowed directory");
}
