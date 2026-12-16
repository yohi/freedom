import { AGENT_SPECS, type AgentSpec } from "../agents/catalog.js";
import { isFetchPrefix, MAX_FETCH_PREFIXES, nativeFetchRules } from "../guard/fetch-url.js";
import { rulesFor, type Role } from "../guard/matrix.js";
import { isEffect, rankOf, type Effect, type Rule } from "./match.js";
import { plainEntries, plainStringArray } from "./plain.js";
import type { AgentPolicy, ResolvedPolicy } from "./types.js";

/**
 * Legacy adapter (spec 4). The v0.6.0 `permissions` option is parsed with its original restrict-only contract and becomes
 * the same ResolvedPolicy a v3 `policy` produces. The rule list per agent is exactly v0.6.0 `rulesForAgent`. This module
 * holds only what is needed to read the old option; it makes no authorization decision (that is `guard/decide.ts`).
 */

type LegacyCapability = "filesystem.read" | "filesystem.search" | "filesystem.edit" | "shell.execute" | "interaction.question" | "skill.load";
/** The six capabilities an owner may restrict, their native actions, and the per-role invariant (the widest allowed effect). */
const LEGACY_CAPABILITIES: readonly { id: LegacyCapability; actions: readonly string[]; invariant: Readonly<Record<Role, Effect>> }[] = [
  { id: "filesystem.read", actions: ["read"], invariant: { implementer: "allow", "read-only": "allow" } },
  { id: "filesystem.search", actions: ["glob", "grep"], invariant: { implementer: "allow", "read-only": "allow" } },
  { id: "filesystem.edit", actions: ["edit"], invariant: { implementer: "allow", "read-only": "deny" } },
  { id: "shell.execute", actions: ["shell"], invariant: { implementer: "ask", "read-only": "deny" } },
  { id: "interaction.question", actions: ["question"], invariant: { implementer: "allow", "read-only": "allow" } },
  { id: "skill.load", actions: ["skill"], invariant: { implementer: "allow", "read-only": "allow" } },
];
const BY_ID: ReadonlyMap<string, (typeof LEGACY_CAPABILITIES)[number]> = new Map(LEGACY_CAPABILITIES.map((c) => [c.id, c]));
const KNOWN_AGENTS: ReadonlyMap<string, AgentSpec> = new Map(AGENT_SPECS.map((s) => [s.id, s]));

interface LegacyPermissions {
  readonly agents: Readonly<Record<string, Readonly<Record<string, Effect>>>>;
  readonly observe: boolean;
  readonly ericaFetch: readonly string[];
}
type LegacyParse = { ok: true; value: LegacyPermissions } | { ok: false; error: string };
const fail = (reason: string): LegacyParse => ({ ok: false, error: `invalid permissions: ${reason}` });

function parseEricaFetch(raw: unknown): string[] | string {
  const enable = plainEntries(raw);
  if (enable === undefined) return "enable must be a plain object";
  if (enable.length === 0) return [];
  if (enable.length !== 1 || enable[0]![0] !== "freedom/erica") return "enable supports only the research.fetch contract of one agent";
  const cap = plainEntries(enable[0]![1]);
  if (cap === undefined || cap.length !== 1 || cap[0]![0] !== "research.fetch") return "enable entry must contain only research.fetch";
  const body = plainEntries(cap[0]![1]);
  if (body === undefined || body.length !== 1 || body[0]![0] !== "allow") return "research.fetch must contain only allow";
  const list = plainStringArray(body[0]![1], MAX_FETCH_PREFIXES);
  if (list === undefined) return "allow must be a dense array of 1 to 32 strings";
  const seen = new Set<string>();
  for (const entry of list) {
    if (!isFetchPrefix(entry)) return "allow contains an unsupported entry";
    if (seen.has(entry)) return "allow contains a duplicate";
    seen.add(entry);
  }
  return list;
}

function parseLegacy(raw: unknown): LegacyParse {
  const top = plainEntries(raw);
  if (top === undefined) return fail("must be a plain object");
  let observe = false;
  let ericaFetch: string[] = [];
  const agents: Record<string, Record<string, Effect>> = {};
  for (const [key, value] of top) {
    if (key === "observe") {
      if (typeof value !== "boolean") return fail("observe must be a boolean");
      observe = value;
    } else if (key === "enable") {
      const parsed = parseEricaFetch(value);
      if (typeof parsed === "string") return fail(parsed);
      ericaFetch = parsed;
    } else if (key === "agents") {
      const list = plainEntries(value);
      if (list === undefined) return fail("agents must be a plain object");
      for (const [id, agentValue] of list) {
        const spec = KNOWN_AGENTS.get(id);
        if (spec === undefined) return fail("unsupported agent");
        const agentEntries = plainEntries(agentValue);
        if (agentEntries === undefined) return fail("agent entry must be a plain object");
        if (agentEntries.length !== 1 || agentEntries[0]![0] !== "capabilities") return fail("agent entry must contain only capabilities");
        const capEntries = plainEntries(agentEntries[0]![1]);
        if (capEntries === undefined) return fail("capabilities must be a plain object");
        const caps: Record<string, Effect> = {};
        for (const [capId, effect] of capEntries) {
          const cap = BY_ID.get(capId);
          if (cap === undefined) return fail("unsupported capability");
          if (!isEffect(effect)) return fail("unsupported effect");
          if (rankOf(effect) < rankOf(cap.invariant[spec.role])) return fail("a permission may only be restricted, never widened");
          caps[capId] = effect;
        }
        agents[id] = caps;
      }
    } else {
      return fail("unsupported key");
    }
  }
  return { ok: true, value: { agents, observe, ericaFetch } };
}

/** v0.6.0 `rulesForAgent`: the role's baseline unchanged, then one restriction rule per action the owner tightened, then the fetch rules. */
function legacyRules(spec: AgentSpec, p: LegacyPermissions): readonly Rule[] {
  const rules: Rule[] = [...rulesFor(spec.role)];
  const entry = Object.hasOwn(p.agents, spec.id) ? p.agents[spec.id]! : {};
  for (const cap of LEGACY_CAPABILITIES) {
    const invariant = cap.invariant[spec.role];
    const set = Object.hasOwn(entry, cap.id) ? entry[cap.id] : undefined;
    const owner = set !== undefined && rankOf(set) > rankOf(invariant) ? set : invariant;
    if (rankOf(owner) <= rankOf(invariant)) continue;
    for (const action of cap.actions) rules.push({ action, resource: "*", effect: owner });
  }
  rules.push(...nativeFetchRules(spec.id === "freedom/erica" ? p.ericaFetch : []));
  return rules;
}

const resolve = (p: LegacyPermissions, source: "default" | "legacy"): ResolvedPolicy => {
  const agents: Record<string, AgentPolicy> = {};
  for (const spec of AGENT_SPECS) {
    agents[spec.id] = Object.freeze({
      rules: Object.freeze(legacyRules(spec, p).map((r) => Object.freeze({ action: r.action, resource: r.resource, effect: r.effect }))),
      mcp: Object.freeze([]),
      fetchPrefixes: Object.freeze(spec.id === "freedom/erica" ? [...p.ericaFetch] : []),
      codemodeFetch: "deny" as const,
    });
  }
  return Object.freeze({ agents: Object.freeze(agents), observe: p.observe, source, warnings: Object.freeze([]) });
};

/** `raw === undefined` is the v0.6.0 default (`source: "default"`); anything else is parsed as the old `permissions` form. */
export function parseLegacyPermissions(raw: unknown): { ok: true; policy: ResolvedPolicy } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, policy: DEFAULT_RESOLVED_POLICY };
  const parsed = parseLegacy(raw);
  return parsed.ok ? { ok: true, policy: resolve(parsed.value, "legacy") } : parsed;
}

export const DEFAULT_RESOLVED_POLICY: ResolvedPolicy = resolve({ agents: {}, observe: false, ericaFetch: [] }, "default");
