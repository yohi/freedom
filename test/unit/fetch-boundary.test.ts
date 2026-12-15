/**
 * RF-03: the Native boundary property for research.fetch, proven against a verbatim mirror of the host v2.5.1
 * Wildcard.match and the real WHATWG URL parser. Property: a URL string that matches some allowlist prefix pattern
 * `P*` and no hazard pattern, resolves (new URL) to the same origin as P with a pathname inside P's path.
 */
import { describe, expect, it } from "vitest";
import { FETCH_HAZARD_PATTERNS, fetchURLAllowed, nativeFetchRules } from "../../src/guard/fetch-url.js";
import { hostIgnoresCaseForWebfetch, hostWildcardMatch } from "./support/host-wildcard.js";

const CANDIDATE_HAZARDS = FETCH_HAZARD_PATTERNS;
const PREFIXES = ["https://docs.freedom.test/", "https://repo.freedom.test/allowed-org/allowed-repo/"] as const;

const matchesAnyPrefix = (s: string, ic: boolean): boolean => PREFIXES.some((p) => hostWildcardMatch(s, p + "*", ic));
const hazard = (s: string, ic: boolean): boolean => CANDIDATE_HAZARDS.some((h) => hostWildcardMatch(s, h, ic));
const nativeAllows = (s: string, ic: boolean): boolean => matchesAnyPrefix(s, ic) && !hazard(s, ic);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PARTS = [
  "..", ".", "%2e", "%2E", ".%2e", "%2e.", "/", "\\", "\t", "\n", "\r", "\u0000", "\u0001", "\u001f", "\u007f", " ", "?", "#",
  "@", ":443", ":8443", "A", "x", "docs", "evil.test", ".", "xn--e1afmkfd", "ü", "ｅ", "//", ";", "%2f", "%5c", "a", "b/c", "..;", "...",
];
const SUFFIXES = ["", "?q=1", "#frag", "/x", "/", "..", "/..", "\\.."];
const KNOWN = [
  "../evil-org/x", "..\\evil", ".\t./x", "..?q", "..\u0001", "%2e%2e/x", "a/../b", "a/..", "a/..\\b", ".\r./x", ".\n./x",
  "\\\\evil.test/x", "/evil.test/x", "x/%2e%2e/y", "./../x", "a\\..\\b",
];

function corpus(): string[] {
  const rnd = mulberry32(0x5eed);
  const out = new Set<string>();
  for (const p of PREFIXES) {
    for (const k of KNOWN) out.add(p + k);
    for (const sfx of SUFFIXES) out.add(p + sfx);
  }
  out.add("https://docs.freedom.test@evil.test/");
  out.add("https://docs.freedom.test.evil.test/");
  out.add("https://docs.freedom.test:8443/");
  out.add("https://docs.freedom.test:443/");
  out.add("https://DOCS.freedom.test/");
  out.add("https://docs.freedom.test./");
  out.add("https://docs.freedom.test\\@evil.test/");
  out.add("https://docs.freedom.test/\\evil.test/");
  while (out.size < 12000) {
    const p = PREFIXES[Math.floor(rnd() * PREFIXES.length)]!;
    let s = p;
    const n = 1 + Math.floor(rnd() * 6);
    for (let i = 0; i < n; i++) s += PARTS[Math.floor(rnd() * PARTS.length)]!;
    s += SUFFIXES[Math.floor(rnd() * SUFFIXES.length)]!;
    out.add(s);
  }
  return [...out];
}

describe("host Wildcard.match mirror", () => {
  it("mirrors host Wildcard.match", () => {
    expect(hostWildcardMatch("a\\b", "a/b", false)).toBe(true);
    expect(hostWildcardMatch("A", "a", false)).toBe(false);
    expect(hostWildcardMatch("A", "a", true)).toBe(true);
    expect(hostWildcardMatch("x\ny", "x*y", false)).toBe(true);
    expect(hostWildcardMatch("ls -la", "ls *", false)).toBe(true);
    expect(hostWildcardMatch("ls", "ls *", false)).toBe(true);
    expect(hostWildcardMatch("a.b", "a?b", false)).toBe(true);
    expect(hostWildcardMatch("axb", "a.b", false)).toBe(false);
    expect(hostIgnoresCaseForWebfetch("linux")).toBe(false);
    expect(hostIgnoresCaseForWebfetch("win32")).toBe(true);
  });
});

describe("RF-03 native boundary", () => {
  const all = corpus();
  const run = (ic: boolean) => {
    let allowed = 0;
    let unparsable = 0;
    const counterexamples: string[] = [];
    for (const s of all) {
      if (!nativeAllows(s, ic)) continue;
      allowed++;
      let url: URL;
      try {
        url = new URL(s);
      } catch {
        unparsable++; // the host rejects it before permission.assert (new URL in webfetch.ts)
        continue;
      }
      const owner = PREFIXES.find((p) => hostWildcardMatch(s, p + "*", ic))!;
      const base = new URL(owner);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) counterexamples.push(JSON.stringify(s));
    }
    return { allowed, unparsable, counterexamples };
  };

  it("has a corpus of at least 10000 candidates", () => {
    expect(all.length).toBeGreaterThanOrEqual(10000);
  });

  it("linux flag s: no counterexample", () => {
    const r = run(hostIgnoresCaseForWebfetch("linux"));
    console.log(`RF-03 flag=s corpus=${all.length} nativeAllowed=${r.allowed} unparsable=${r.unparsable} counterexamples=${r.counterexamples.length}`);
    expect(r.counterexamples).toEqual([]);
    expect(r.allowed).toBeGreaterThan(100);
  });

  it("win32 flag si (reference only, recorded)", () => {
    const r = run(true);
    console.log(`RF-03 flag=si corpus=${all.length} nativeAllowed=${r.allowed} unparsable=${r.unparsable} counterexamples=${r.counterexamples.length}`);
    expect(Array.isArray(r.counterexamples)).toBe(true);
  });

  it("known-bad shapes are denied natively", () => {
    for (const p of PREFIXES) {
      for (const k of ["../evil-org/x", "..\\evil", ".\t./x", "..?q", "..\u0001", "%2e%2e/x", "a/..", "a/../b"]) {
        expect(nativeAllows(p + k, false), p + JSON.stringify(k)).toBe(false);
      }
    }
    expect(nativeAllows("https://docs.freedom.test@evil.test/", false)).toBe(false);
    expect(nativeAllows("https://docs.freedom.test:8443/", false)).toBe(false);
    expect(nativeAllows("https://docs.freedom.test/next/", false)).toBe(true);
  });
});

describe("RF-03 product rules", () => {
  const rules = nativeFetchRules(PREFIXES);
  /** Host policy.ts matchLast: the last rule whose action and resource match wins; no match asks. */
  const evalNative = (s: string, ic: boolean): string => {
    for (let i = rules.length - 1; i >= 0; i--) {
      const r = rules[i]!;
      if (hostWildcardMatch("webfetch", r.action, false) && hostWildcardMatch(s, r.resource, ic)) return r.effect;
    }
    return "ask";
  };

  it("the projected rules, evaluated last-match-wins, agree with the proven predicate", () => {
    for (const s of corpus()) {
      expect(evalNative(s, false) === "allow", JSON.stringify(s)).toBe(nativeAllows(s, false));
    }
  });

  it("whatever the Guard allows stays inside a prefix; Native may only be stricter, and only for dot-led segments", () => {
    let guardAllowed = 0;
    const nativeStricter: string[] = [];
    for (const s of corpus()) {
      if (!fetchURLAllowed(s, PREFIXES)) continue;
      guardAllowed++;
      const url = new URL(s);
      const owner = PREFIXES.find((p) => s.startsWith(p))!;
      expect(url.origin, JSON.stringify(s)).toBe(new URL(owner).origin);
      expect(url.pathname.startsWith(new URL(owner).pathname), JSON.stringify(s)).toBe(true);
      if (evalNative(s, false) !== "allow") nativeStricter.push(s.slice(owner.length));
    }
    console.log(`RF-03 guardAllowed=${guardAllowed} nativeStricter=${nativeStricter.length}`);
    expect(guardAllowed).toBeGreaterThan(0);
    // Native denies "/.." followed by anything; the Guard accepts segments such as "..." that only Native rejects.
    expect(nativeStricter.every((rest) => /(^|\/)\.\./.test(rest))).toBe(true);
  });
});
