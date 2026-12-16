// Frozen v0.6.0 research.fetch URL validation and Native projection. Keep independent from src/guard/fetch-url.ts.
import type { Rule } from "./matrix.js";

export const MAX_FETCH_PREFIXES = 32;
const MAX_FETCH_PREFIX_LENGTH = 256;
const MAX_FETCH_URL_LENGTH = 2048;
const FETCH_HAZARD_PATTERNS: readonly string[] = Object.freeze(["*/..", "*/..?*", "*%*", "*\t*", "*\n*", "*\r*"]);
const PREFIX_RE = /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:\/[A-Za-z0-9._~-]+)*\/$/;
const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp"] as const;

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
  if (host === "localhost" || INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  return true;
}

export function fetchURLAllowed(raw: unknown, allow: readonly string[]): boolean {
  if (typeof raw !== "string" || raw.length > MAX_FETCH_URL_LENGTH || !Array.isArray(allow)) return false;
  if (/[%?#\s\u0000-\u001f\u007f]/.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "" || url.search !== "" || url.hash !== "") return false;
  if (url.href !== raw) return false;
  return allow.some((prefix) => raw.startsWith(prefix));
}

export function nativeFetchRules(allow: readonly string[]): readonly Rule[] {
  if (allow.length === 0) return Object.freeze([]);
  const rule = (resource: string, effect: Rule["effect"]): Rule => Object.freeze({ action: "webfetch", resource, effect });
  return Object.freeze([
    ...allow.map((prefix) => rule(prefix + "*", "allow")),
    ...FETCH_HAZARD_PATTERNS.map((pattern) => rule(pattern, "deny")),
  ]);
}
