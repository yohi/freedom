import type { Rule } from "./matrix.js";

/** research.fetch (spec R0.2.1 sections 5.2, 6.2, 6.3): the owner's URL prefix allowlist and its Native projection. */
export const FETCH_ACTION = "webfetch";
export const MAX_FETCH_PREFIXES = 32;
export const MAX_FETCH_PREFIX_LENGTH = 256;
export const MAX_FETCH_URL_LENGTH = 2048;

/**
 * Native deny patterns placed after the allow patterns (last match wins). Proven against the host Wildcard.match
 * mirror in test/unit/fetch-boundary.test.ts (RF-03): a string matching `P*` and none of these stays inside P.
 */
export const FETCH_HAZARD_PATTERNS: readonly string[] = Object.freeze(["*/..", "*/..?*", "*%*", "*\t*", "*\n*", "*\r*"]);

const PREFIX_RE = /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:\/[A-Za-z0-9._~-]+)*\/$/;
const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp"] as const;

/** One allowlist entry: a canonical https origin plus an optional path, ending in "/". */
export function isFetchPrefix(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_FETCH_PREFIX_LENGTH || !PREFIX_RE.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.href !== value) return false;
  if (url.pathname.split("/").some((seg) => seg === "." || seg === "..")) return false;
  const host = url.hostname;
  if (!/^[a-z]+$/.test(host.slice(host.lastIndexOf(".") + 1))) return false;
  if (host === "localhost" || INTERNAL_SUFFIXES.some((s) => host.endsWith(s))) return false;
  return true;
}

/** Guard-side check (spec 6.3): canonical https URL, no credentials/port/query/fragment/percent, inside a prefix. */
export function fetchURLAllowed(raw: unknown, allow: readonly string[]): boolean {
  if (typeof raw !== "string" || raw.length > MAX_FETCH_URL_LENGTH || !Array.isArray(allow)) return false;
  // `\s` also rejects Unicode whitespace; the control range intentionally overlaps tab, LF and CR.
  if (/[%?#\s\u0000-\u001f\u007f]/.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "" || url.search !== "" || url.hash !== "") return false;
  if (url.href !== raw) return false;
  return allow.some((p) => raw.startsWith(p));
}

/** Native rules for the allowlist: one allow per prefix (input order), then every hazard deny. Empty for no allowlist. */
export function nativeFetchRules(allow: readonly string[]): readonly Readonly<Rule>[] {
  if (allow.length === 0) return Object.freeze([]);
  const rule = (resource: string, effect: Rule["effect"]): Readonly<Rule> => Object.freeze({ action: FETCH_ACTION, resource, effect });
  return Object.freeze([...allow.map((p) => rule(p + "*", "allow")), ...FETCH_HAZARD_PATTERNS.map((h) => rule(h, "deny"))]);
}
