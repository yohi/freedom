import path from "node:path";
import { ALL_AGENT_SPECS } from "../agents/catalog.js";
import { isFetchPrefix, MAX_FETCH_PREFIXES } from "../guard/fetch-url.js";
import { BUILTIN_PROFILES } from "./builtin.js";
import { isEffect, type Effect, type Rule } from "./match.js";
import { plainArray, plainEntries, plainStringArray } from "./plain.js";
import { DOCUMENT_SCOPES, resolveDocument } from "./resolve.js";
import type { DocumentsGrant, PluginRef, ResolvedPolicy, WorktreeGrant } from "./types.js";

export interface McpRuleInput {
  readonly server: string;
  readonly tool: string;
  readonly effect: Effect;
}
export interface ProfileBody {
  readonly rules: readonly Rule[];
  readonly mcp: readonly McpRuleInput[];
  readonly prefixes: readonly string[];
  readonly codemodeFetch: "deny" | "rules" | undefined;
}
export interface ProfileDef extends ProfileBody {
  readonly extends: readonly string[];
}
export interface AgentOverride extends ProfileBody {
  readonly profile: string | undefined;
  readonly worktree?: WorktreeGrant;
  readonly documents?: DocumentsGrant;
}
/** The validated, plain intermediate form of a v3 `policy` option. Never aliases the raw input. */
export interface PolicyDocument {
  readonly profiles: ReadonlyMap<string, ProfileDef>;
  readonly default: string | undefined;
  readonly agents: ReadonlyMap<string, AgentOverride>;
  readonly observe: boolean;
}

export const MAX_PROFILES = 64;
export const MAX_RULES_PER_LIST = 512;
export const MAX_MCP_PER_PROFILE = 128;
export const MAX_EXTENDS = 16;
export const MAX_EXTENDS_DEPTH = 8;
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (reason: string): { ok: false; error: string } => ({ ok: false, error: `invalid policy: ${reason}` });

const pattern = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 256 && !CONTROL_RE.test(v);

/** Exactly the listed keys must be present (`optional` ones may be absent); anything else is rejected. */
function exact(value: unknown, required: readonly string[], optional: readonly string[] = []): Map<string, unknown> | undefined {
  const entries = plainEntries(value);
  if (entries === undefined) return undefined;
  const map = new Map<string, unknown>();
  for (const [k, v] of entries) {
    if (!required.includes(k) && !optional.includes(k)) return undefined;
    map.set(k, v);
  }
  return required.every((k) => map.has(k)) ? map : undefined;
}

function parseRules(raw: unknown): Parsed<Rule[]> {
  const items = plainArray(raw, 0, MAX_RULES_PER_LIST);
  if (items === undefined) return fail("rules must be an array of at most 512 rules");
  const out: Rule[] = [];
  for (const item of items) {
    const m = exact(item, ["action", "resource", "effect"]);
    if (m === undefined) return fail("a rule must contain only action, resource and effect");
    const action = m.get("action");
    const resource = m.get("resource");
    const effect = m.get("effect");
    if (!pattern(action) || !pattern(resource)) return fail("rule action and resource must be 1 to 256 characters without control characters");
    if (!isEffect(effect)) return fail("rule effect must be allow, ask or deny");
    out.push({ action, resource, effect });
  }
  return { ok: true, value: out };
}

function parseMcp(raw: unknown): Parsed<McpRuleInput[]> {
  const items = plainArray(raw, 0, MAX_MCP_PER_PROFILE);
  if (items === undefined) return fail("mcp must be an array of at most 128 rules");
  const out: McpRuleInput[] = [];
  for (const item of items) {
    const m = exact(item, ["server", "tool", "effect"]);
    if (m === undefined) return fail("an mcp rule must contain only server, tool and effect");
    const server = m.get("server");
    const tool = m.get("tool");
    const effect = m.get("effect");
    if (!pattern(server) || !pattern(tool)) return fail("mcp server and tool must be 1 to 256 characters without control characters");
    if (!isEffect(effect)) return fail("mcp effect must be allow, ask or deny");
    out.push({ server, tool, effect });
  }
  return { ok: true, value: out };
}

function parseBody(entries: ReadonlyMap<string, unknown>): Parsed<ProfileBody> {
  let rules: Rule[] = [];
  let mcp: McpRuleInput[] = [];
  let prefixes: string[] = [];
  let codemodeFetch: "deny" | "rules" | undefined;
  if (entries.has("rules")) {
    const p = parseRules(entries.get("rules"));
    if (!p.ok) return p;
    rules = p.value;
  }
  if (entries.has("mcp")) {
    const p = parseMcp(entries.get("mcp"));
    if (!p.ok) return p;
    mcp = p.value;
  }
  if (entries.has("webfetch")) {
    const m = exact(entries.get("webfetch"), [], ["prefixes"]);
    if (m === undefined) return fail("webfetch must contain only prefixes");
    if (m.has("prefixes")) {
      const list = plainStringArray(m.get("prefixes"), MAX_FETCH_PREFIXES);
      if (list === undefined || !list.every(isFetchPrefix)) return fail("webfetch.prefixes must be 1 to 32 supported https prefixes");
      prefixes = list;
    }
  }
  if (entries.has("codemode")) {
    const m = exact(entries.get("codemode"), [], ["fetch"]);
    if (m === undefined) return fail("codemode must contain only fetch");
    if (m.has("fetch")) {
      const f = m.get("fetch");
      if (f !== "deny" && f !== "rules") return fail("codemode.fetch must be deny or rules");
      codemodeFetch = f;
    }
  }
  return { ok: true, value: { rules, mcp, prefixes, codemodeFetch } };
}

const BODY_KEYS = ["rules", "mcp", "webfetch", "codemode"] as const;

function parseProfile(raw: unknown): Parsed<ProfileDef> {
  const entries = exact(raw, [], ["extends", ...BODY_KEYS]);
  if (entries === undefined) return fail("a profile contains an unsupported key or is not a plain object");
  let ext: string[] = [];
  if (entries.has("extends")) {
    const list = plainStringArray(entries.get("extends"), MAX_EXTENDS);
    if (list === undefined) return fail("extends must be an array of 1 to 16 profile names");
    ext = list;
  }
  const body = parseBody(entries);
  if (!body.ok) return body;
  return { ok: true, value: { ...body.value, extends: ext } };
}

export const MAX_WORKTREE_ENTRIES = 64;
/** An absolute path in the one form `realpath` can also return. */
const absolute = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 4096 && !CONTROL_RE.test(v) && path.isAbsolute(v) && path.normalize(v) === v && !v.endsWith("/");

function parsePluginRef(raw: unknown): PluginRef | undefined {
  const local = exact(raw, ["type", "path"]);
  if (local !== undefined) {
    const p = local.get("path");
    return local.get("type") === "local" && absolute(p) ? { type: "local", path: p } : undefined;
  }
  const pkg = exact(raw, ["type", "target"], ["version"]);
  const target = pkg?.get("target");
  if (pkg === undefined || pkg.get("type") !== "package" || !pattern(target)) return undefined;
  if (!pkg.has("version")) return { type: "package", target };
  const version = pkg.get("version");
  return pattern(version) ? { type: "package", target, version } : undefined;
}

function parsePlugins(raw: unknown, owner: string): Parsed<PluginRef[]> {
  const items = plainArray(raw, 1, MAX_WORKTREE_ENTRIES);
  if (items === undefined) return fail(`${owner}.plugins must be an array of 1 to 64 entries`);
  const plugins: PluginRef[] = [];
  for (const item of items) {
    const ref = parsePluginRef(item);
    if (ref === undefined) return fail(`a ${owner} plugin must be a package target or an absolute local path`);
    if (plugins.some((x) => JSON.stringify(x) === JSON.stringify(ref))) return fail(`a ${owner} plugin is listed twice`);
    plugins.push(ref);
  }
  return { ok: true, value: plugins };
}

function parseDocuments(raw: unknown): Parsed<DocumentsGrant> {
  const m = exact(raw, ["projects", "plugins"]);
  if (m === undefined) return fail("documents must contain only projects and plugins");
  const projects = plainArray(m.get("projects"), 1, MAX_WORKTREE_ENTRIES);
  if (projects === undefined || !projects.every(absolute)) return fail("documents.projects must be an array of 1 to 64 absolute, normalised paths");
  if (new Set(projects).size !== projects.length) return fail("a documents project is listed twice");
  const plugins = parsePlugins(m.get("plugins"), "documents");
  return plugins.ok ? { ok: true, value: { projects: projects as string[], plugins: plugins.value } } : plugins;
}

function parseWorktree(raw: unknown): Parsed<WorktreeGrant> {
  const m = exact(raw, ["projects", "plugins"], ["recovered"]);
  if (m === undefined) return fail("worktree must contain only projects, plugins and recovered");
  const rawProjects = plainArray(m.get("projects"), 1, MAX_WORKTREE_ENTRIES);
  if (rawProjects === undefined) return fail("worktree.projects must be an array of 1 to 64 entries");
  const projects: { root: string; directory: string }[] = [];
  for (const item of rawProjects) {
    const p = exact(item, ["root", "directory"]);
    const root = p?.get("root");
    const raw = p?.get("directory");
    if (!absolute(root)) return fail("a worktree project needs an absolute, normalised root");
    if (typeof raw !== "string" || raw === "" || raw !== raw.trim()) return fail("a worktree project needs a directory");
    const directory = path.resolve(root, raw);
    if (!absolute(directory) || directory === root || root.startsWith(`${directory}/`)) return fail("a worktree directory must not contain its project root");
    if (directory.split("/").includes(".git")) return fail("a worktree directory must not be inside .git");
    if (projects.some((x) => x.root === root)) return fail("a worktree project is listed twice");
    projects.push({ root, directory });
  }
  const plugins = parsePlugins(m.get("plugins"), "worktree");
  if (!plugins.ok) return plugins;
  let recovered: string[] = [];
  if (m.has("recovered")) {
    const list = plainArray(m.get("recovered"), 0, MAX_WORKTREE_ENTRIES);
    if (list === undefined || !list.every(pattern)) return fail("worktree.recovered must be an array of at most 64 ids");
    recovered = list as string[];
  }
  return { ok: true, value: { projects, plugins: plugins.value, recovered } };
}

function parseAgent(raw: unknown, id: string, orchestrator: boolean): Parsed<AgentOverride> {
  const entries = exact(raw, [], ["profile", ...BODY_KEYS, ...(orchestrator ? ["worktree"] : []), ...(DOCUMENT_SCOPES.has(id) ? ["documents"] : [])]);
  if (entries === undefined) return fail("an agent entry contains an unsupported key or is not a plain object");
  let profile: string | undefined;
  if (entries.has("profile")) {
    const p = entries.get("profile");
    if (typeof p !== "string") return fail("profile must be a string");
    profile = p;
  }
  const body = parseBody(entries);
  if (!body.ok) return body;
  if (entries.has("documents")) {
    const documents = parseDocuments(entries.get("documents"));
    return documents.ok ? { ok: true, value: { ...body.value, profile, documents: documents.value } } : documents;
  }
  if (!entries.has("worktree")) return { ok: true, value: { ...body.value, profile } };
  const worktree = parseWorktree(entries.get("worktree"));
  if (!worktree.ok) return worktree;
  return { ok: true, value: { ...body.value, profile, worktree: worktree.value } };
}

/** Longest `extends` chain below `name` in hops; undefined on a cycle. */
function depthOf(name: string, profiles: ReadonlyMap<string, ProfileDef>, visiting: Set<string>, memo: Map<string, number>): number | undefined {
  if (BUILTIN_PROFILES.has(name)) return 0;
  const known = memo.get(name);
  if (known !== undefined) return known;
  if (visiting.has(name)) return undefined;
  visiting.add(name);
  let depth = 0;
  for (const parent of profiles.get(name)!.extends) {
    const d = depthOf(parent, profiles, visiting, memo);
    if (d === undefined) return undefined;
    depth = Math.max(depth, d + 1);
  }
  visiting.delete(name);
  memo.set(name, depth);
  return depth;
}

function parseProfiles(map: ReadonlyMap<string, unknown>): Parsed<Map<string, ProfileDef>> {
  const profiles = new Map<string, ProfileDef>();
  if (map.has("profiles")) {
    const list = plainEntries(map.get("profiles"));
    if (list === undefined) return fail("profiles must be a plain object");
    if (list.length > MAX_PROFILES) return fail("too many profiles");
    for (const [name, value] of list) {
      if (!NAME_RE.test(name)) return fail("a profile name is invalid or reserved");
      const p = parseProfile(value);
      if (!p.ok) return p;
      profiles.set(name, p.value);
    }
  }
  return { ok: true, value: profiles };
}

function validateProfileInheritance(profiles: ReadonlyMap<string, ProfileDef>): string | undefined {
  const exists = (name: string): boolean => profiles.has(name) || BUILTIN_PROFILES.has(name);
  for (const def of profiles.values()) {
    if (!def.extends.every(exists)) return "extends references an unknown profile";
  }
  const memo = new Map<string, number>();
  for (const name of profiles.keys()) {
    const d = depthOf(name, profiles, new Set(), memo);
    if (d === undefined) return "extends contains a cycle";
    if (d > MAX_EXTENDS_DEPTH) return "extends is nested too deeply";
  }
  return undefined;
}

function parseDefault(map: ReadonlyMap<string, unknown>, profiles: ReadonlyMap<string, ProfileDef>): Parsed<string | undefined> {
  const exists = (name: string): boolean => profiles.has(name) || BUILTIN_PROFILES.has(name);
  if (map.has("default")) {
    const value = map.get("default");
    if (typeof value !== "string" || !exists(value)) return fail("default must name an existing profile");
    return { ok: true, value };
  }
  return { ok: true, value: undefined };
}

function parseAgents(map: ReadonlyMap<string, unknown>, profiles: ReadonlyMap<string, ProfileDef>): Parsed<Map<string, AgentOverride>> {
  const exists = (name: string): boolean => profiles.has(name) || BUILTIN_PROFILES.has(name);
  const known = new Map<string, boolean>(ALL_AGENT_SPECS.map((s) => [s.id, s.role === "orchestrator"]));
  const agents = new Map<string, AgentOverride>();
  if (map.has("agents")) {
    const list = plainEntries(map.get("agents"));
    if (list === undefined) return fail("agents must be a plain object");
    for (const [id, value] of list) {
      if (!known.has(id)) return fail("unsupported agent");
      const a = parseAgent(value, id, known.get(id) === true);
      if (!a.ok) return a;
      if (a.value.profile !== undefined && !exists(a.value.profile)) return fail("an agent references an unknown profile");
      agents.set(id, a.value);
    }
  }
  return { ok: true, value: agents };
}

export function parsePolicyDocument(raw: unknown): Parsed<PolicyDocument> {
  const top = plainEntries(raw);
  if (top === undefined) return fail("must be a plain object");
  const map = new Map(top);
  for (const key of map.keys()) {
    if (!["version", "profiles", "default", "agents", "observe"].includes(key)) return fail("unsupported key");
  }
  if (map.get("version") !== 3) return fail("version must be 3");

  const parsedProfiles = parseProfiles(map);
  if (!parsedProfiles.ok) return parsedProfiles;
  const profiles = parsedProfiles.value;
  const inheritanceError = validateProfileInheritance(profiles);
  if (inheritanceError !== undefined) return fail(inheritanceError);

  const parsedDefault = parseDefault(map, profiles);
  if (!parsedDefault.ok) return parsedDefault;
  const parsedAgents = parseAgents(map, profiles);
  if (!parsedAgents.ok) return parsedAgents;
  let observe = false;
  if (map.has("observe")) {
    if (typeof map.get("observe") !== "boolean") return fail("observe must be a boolean");
    observe = map.get("observe") as boolean;
  }
  return {
    ok: true,
    value: { profiles, default: parsedDefault.value, agents: parsedAgents.value, observe },
  };
}

export function parsePolicyV3(raw: unknown): { ok: true; policy: ResolvedPolicy } | { ok: false; error: string } {
  const doc = parsePolicyDocument(raw);
  if (!doc.ok) return doc;
  const resolved = resolveDocument(doc.value);
  if (typeof resolved === "string") return fail(resolved);
  return { ok: true, policy: resolved };
}
