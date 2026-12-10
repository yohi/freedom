import { describe, expect, it } from "vitest";
import { checkDirectory, type BoundaryInput } from "../../src/prepare/boundary.js";
import type { FsPort } from "../../src/options.js";

function makeFs(dirs: string[], files: string[] = [], links: Record<string, string> = {}): FsPort {
  const real = (p: string): string | undefined => {
    for (const [from, to] of Object.entries(links)) {
      if (p === from) return real(to);
      if (p.startsWith(`${from}/`)) return real(to + p.slice(from.length));
    }
    return dirs.includes(p) || files.includes(p) ? p : undefined;
  };
  return {
    realpath: real,
    isDirectory: (p) => {
      const r = real(p);
      return r !== undefined && dirs.includes(r);
    },
  };
}

const DIRS = [
  "/",
  "/r",
  "/r/.lane",
  "/r/.lane/trees",
  "/r/.lane/trees/a",
  "/r/.lane/trees/a/sub",
  "/r/src",
  "/w",
  "/w/main",
  "/w/main/sub",
  "/w/b",
  "/w/b/sub",
  "/ext",
  "/ext/x",
  "/a",
  "/a/b",
  "/a/bc",
];
const FILES = ["/f.txt"];

// caller = /r (canonical checkout == caller)
const base: BoundaryInput = {
  directory: "/r/.lane/trees/a",
  callerDirectory: "/r",
  canonicalDirectory: "/r",
  worktreeRoots: ["/r", "/r/.lane/trees/a"],
  allowedDirectories: [],
};
// caller = a linked worktree /w/b, canonical = /w/main
const linked: BoundaryInput = {
  directory: "/ext/x",
  callerDirectory: "/w/b",
  canonicalDirectory: "/w/main",
  worktreeRoots: ["/w/main", "/w/b"],
  allowedDirectories: [],
};

const fs = makeFs(DIRS, FILES, { "/link-canon": "/w/main", "/link-ext": "/ext/x", "/link-ok": "/ext/x" });
const run = (over: Partial<BoundaryInput>, f: FsPort = fs) => checkDirectory({ ...base, ...over }, f);
const runL = (over: Partial<BoundaryInput>, f: FsPort = fs) => checkDirectory({ ...linked, ...over }, f);
const code = (r: ReturnType<typeof checkDirectory>) => (r.ok ? "ok" : r.code);

describe("checkDirectory input validity", () => {
  it("rejects relative path", () => expect(code(run({ directory: "r/x" }))).toBe("INVALID_INPUT"));
  it("rejects empty", () => expect(code(run({ directory: "" }))).toBe("INVALID_INPUT"));
  it("missing -> DIR_NOT_FOUND", () => expect(code(run({ directory: "/nope" }))).toBe("DIR_NOT_FOUND"));
  it("file -> NOT_A_DIRECTORY", () => expect(code(run({ directory: "/f.txt" }))).toBe("NOT_A_DIRECTORY"));
});

describe("checkDirectory precedence", () => {
  it("equals caller", () => expect(code(run({ directory: "/r" }))).toBe("DIR_PARENT_CHECKOUT"));
  it("ancestor of caller", () => {
    expect(code(runL({ directory: "/w" }))).toBe("DIR_PARENT_CHECKOUT");
    expect(code(runL({ directory: "/" }))).toBe("DIR_PARENT_CHECKOUT");
  });
  it("canonical checkout (not caller) rejected", () =>
    expect(code(runL({ directory: "/w/main" }))).toBe("DIR_NOT_ALLOWED"));
  it("exact worktree root ok", () => {
    const r = run({ directory: "/w/b", callerDirectory: "/w/main", canonicalDirectory: "/w/main", worktreeRoots: ["/w/main", "/w/b"] });
    expect(r).toEqual({ ok: true, directory: "/w/b" });
  });
  it("worktree subdirectory rejected", () =>
    expect(code(run({ directory: "/w/b/sub", callerDirectory: "/ext/x", canonicalDirectory: "/w/main", worktreeRoots: ["/w/main", "/w/b"] }))).toBe("DIR_NOT_ALLOWED"));
  it("descendant of caller that is exact worktree root ok", () =>
    expect(run({})).toEqual({ ok: true, directory: "/r/.lane/trees/a" }));
  it("descendant of caller not a worktree", () =>
    expect(code(run({ directory: "/r/src" }))).toBe("DIR_PARENT_CHECKOUT"));
  it("descendant of caller subdir of worktree not exact", () =>
    expect(code(run({ directory: "/r/.lane/trees/a/sub" }))).toBe("DIR_PARENT_CHECKOUT"));
  it("exact allowlist entry ok", () =>
    expect(runL({ allowedDirectories: ["/ext/x"] })).toEqual({ ok: true, directory: "/ext/x" }));
  it("not listed -> DIR_NOT_ALLOWED", () => expect(code(runL({}))).toBe("DIR_NOT_ALLOWED"));
  it("allowlist compared by realpath", () => {
    expect(runL({ directory: "/link-ok", allowedDirectories: ["/ext/x"] })).toEqual({ ok: true, directory: "/ext/x" });
    expect(runL({ allowedDirectories: ["/link-ext"] })).toEqual({ ok: true, directory: "/ext/x" });
  });
  it("allowlisted canonical still rejected", () =>
    expect(code(runL({ directory: "/w/main", allowedDirectories: ["/w/main"] }))).toBe("DIR_NOT_ALLOWED"));
  it("allowlisted ancestor of canonical rejected", () => {
    const c = { callerDirectory: "/ext/x", canonicalDirectory: "/a/b", worktreeRoots: [], allowedDirectories: ["/a"] };
    expect(code(runL({ ...c, directory: "/a" }))).toBe("DIR_NOT_ALLOWED");
  });
  it("allowlisted caller or ancestor rejected", () => {
    expect(code(runL({ directory: "/w/b", allowedDirectories: ["/w/b"] }))).toBe("DIR_PARENT_CHECKOUT");
    expect(code(runL({ directory: "/w", allowedDirectories: ["/w"] }))).toBe("DIR_PARENT_CHECKOUT");
  });
  it("canonical subdirectory not a worktree", () =>
    expect(code(runL({ directory: "/w/main/sub" }))).toBe("DIR_NOT_ALLOWED"));
  it("segment-wise: /a/bc is not under /a/b", () => {
    const c = { callerDirectory: "/ext/x", canonicalDirectory: "/a/b", worktreeRoots: [], allowedDirectories: ["/a/bc"] };
    expect(runL({ ...c, directory: "/a/bc" })).toEqual({ ok: true, directory: "/a/bc" });
  });
  it("symlink to forbidden", () =>
    expect(code(runL({ directory: "/link-canon" }))).toBe("DIR_NOT_ALLOWED"));
  it("allowlisted symlink resolving to canonical", () =>
    expect(code(runL({ directory: "/link-canon", allowedDirectories: ["/link-canon"] }))).toBe("DIR_NOT_ALLOWED"));
  it("normalizes trailing slash and dot segments", () => {
    expect(run({ directory: "/r/.lane/trees/a/" })).toEqual({ ok: true, directory: "/r/.lane/trees/a" });
    expect(run({ directory: "/r/.lane/./trees/../trees/a" })).toEqual({ ok: true, directory: "/r/.lane/trees/a" });
  });
  it("ignores allowlist entries with undefined realpath", () =>
    expect(code(runL({ allowedDirectories: ["/missing"] }))).toBe("DIR_NOT_ALLOWED"));
  it("fails closed when caller or canonical realpath is undefined", () => {
    expect(code(runL({ callerDirectory: "/missing" }))).toBe("DIR_NOT_ALLOWED");
    expect(code(runL({ canonicalDirectory: "/missing" }))).toBe("DIR_NOT_ALLOWED");
  });
  it("fails closed when caller is empty or canonical is relative", () => {
    expect(code(runL({ callerDirectory: "" }))).toBe("DIR_NOT_ALLOWED");
    expect(code(runL({ canonicalDirectory: "w/main" }))).toBe("DIR_NOT_ALLOWED");
  });
  it("allowlisted descendant of caller that is not a worktree root", () =>
    expect(code(run({ directory: "/r/src", allowedDirectories: ["/r/src"] }))).toBe("DIR_PARENT_CHECKOUT"));
});
