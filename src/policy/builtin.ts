import { common, rulesFor } from "../guard/matrix.js";
import type { Rule } from "./match.js";

const freezeAll = (rules: readonly Rule[]): readonly Rule[] => Object.freeze(rules.map((r) => Object.freeze({ ...r })));

/**
 * Built-in profiles (reserved `freedom:` prefix). `v06-implementer` / `v06-read-only` are exactly the v0.6.0 rule lists
 * (base deny and trailing deny group included) and exist for legacy and default assignment; mixing them with other
 * profiles lets the trailing denies cancel earlier allows.
 */
export const BUILTIN_PROFILES: ReadonlyMap<string, readonly Rule[]> = new Map([
  ["freedom:v06-base", freezeAll(common.slice(1))],
  ["freedom:v06-implementer", freezeAll(rulesFor("implementer"))],
  ["freedom:v06-read-only", freezeAll(rulesFor("read-only"))],
  ["freedom:orchestrator", freezeAll(rulesFor("orchestrator").slice(1))],
  ["freedom:none", freezeAll([])],
]);

export const COMPAT_PROFILES: ReadonlySet<string> = new Set(["freedom:v06-implementer", "freedom:v06-read-only"]);
export const RESERVED_PREFIX = "freedom:";
