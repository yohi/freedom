import { AGENT_SPECS, OPT_IN_SPECS, type AnyAgentSpec } from "../agents/catalog.js";
import { nativeFetchRules } from "../guard/fetch-url.js";
import { BUILTIN_PROFILES, COMPAT_PROFILES } from "./builtin.js";
import { actionMatches, effectFor, type Rule } from "./match.js";
import type { McpRuleInput, PolicyDocument, ProfileBody } from "./schema.js";
import type { AgentPolicy, DocumentsGrant, McpBinding, ResolvedPolicy, WorktreeGrant } from "./types.js";

/** Namespace of an MCP server as the host derives it: every character outside [a-zA-Z0-9_-] becomes `_` (spec H-5). */
export const normalizeNamespace = (server: string): string => server.replace(/[^a-zA-Z0-9_-]/g, "_");
/** Tool-name pattern: like the namespace, but `*` and `?` are kept. */
export const normalizeToolPattern = (tool: string): string => tool.replace(/[^a-zA-Z0-9_*?-]/g, "_");

/** Fixed HOLD (spec 9): never released by configuration. */
export const HOLD_ACTIONS: readonly string[] = Object.freeze(["freedom_prepare_session"]);
export const holdRules = (): readonly Rule[] => HOLD_ACTIONS.map((action) => ({ action, resource: "*", effect: "deny" as const }));

/** Host tools (OpenCode v2.5.1) an orchestrator may be given by the `worktree` opt-in, and only by it. */
export const WORKTREE_TOOLS = ["opencode_worktree_list", "opencode_worktree_create", "opencode_session_move"] as const;

/** The documents an agent may save with the `documents` opt-in: files directly in `directory` whose name matches `name`. */
export interface DocumentScope {
  readonly directory: string;
  readonly name: RegExp;
}
export const DOCUMENT_SCOPES: ReadonlyMap<string, DocumentScope> = new Map([
  ["freedom/athrun", { directory: "docs/superpowers/specs", name: /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9._-]{0,127}-design\.md$/ }],
  ["freedom/lacus", { directory: "docs/superpowers/plans", name: /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9._-]{0,127}\.md$/ }],
]);

/** Whether rules the Owner wrote leave a deny or an ask for any resource of this tool. Built-in denies are not a refusal. */
function refused(owner: readonly Rule[], tool: string): boolean {
  let strict = false;
  for (const rule of owner) {
    if (!actionMatches(rule, tool)) continue;
    if (rule.effect !== "allow") strict = true;
    else if (rule.resource === "*") strict = false;
  }
  return strict;
}

const worktreeCeiling = (owner: readonly Rule[], grant: WorktreeGrant | undefined): readonly Rule[] => [
  ...[...WORKTREE_TOOLS, "opencode_worktree_remove"].map((action) => ({ action, resource: "*", effect: "deny" as const })),
  ...(grant === undefined ? [] : [
    { action: "execute", resource: "*", effect: "deny" as const },
    ...WORKTREE_TOOLS.filter((t) => !refused(owner, t)).map((action) => ({ action, resource: "*", effect: "allow" as const })),
  ]),
];

/** With the opt-in the agent edits nothing but its documents. The guard checks each call: a path pattern does not see links. */
const documentRules = (owner: readonly Rule[], scope: DocumentScope): readonly Rule[] => [
  { action: "edit", resource: "*", effect: "deny" },
  ...(refused(owner, "edit") ? [] : [{ action: "edit", resource: `${scope.directory}/*.md`, effect: "allow" as const }]),
];

/**
 * Fixed ceiling of an orchestrator, appended like the HOLD so no profile, `extends` or override can lift it: it never edits
 * or runs commands itself, and delegates only to the specialists. The Owner's narrower effect per specialist is kept.
 */
const orchestratorCeiling = (rules: readonly Rule[]): readonly Rule[] => [
  { action: "edit", resource: "*", effect: "deny" },
  { action: "shell", resource: "*", effect: "deny" },
  { action: "subagent", resource: "*", effect: "deny" },
  ...AGENT_SPECS.map((s) => ({ action: "subagent", resource: s.id, effect: effectFor(rules, "subagent", s.id) })),
];

export const MAX_RESOLVED_RULES = 512;
export const COMPAT_WARNING = "policy: a v0.6 compatibility profile is combined with other profiles; later rules may cancel earlier ones";

const BASE_DENY: Rule = { action: "*", resource: "*", effect: "deny" };

const projectMcp = (m: McpRuleInput): { rule: Rule; binding: McpBinding } => {
  const namespace = normalizeNamespace(m.server);
  const action = `${namespace}_${normalizeToolPattern(m.tool)}`;
  return { rule: { action, resource: "*", effect: m.effect }, binding: { namespace, action, effect: m.effect } };
};

/** Depth-first, parents before children, left to right, first occurrence kept. */
function linearize(name: string, doc: PolicyDocument, seen: Set<string>, out: string[]): void {
  if (seen.has(name)) return;
  seen.add(name);
  const def = doc.profiles.get(name);
  if (def !== undefined) for (const parent of def.extends) linearize(parent, doc, seen, out);
  out.push(name);
}

const DEFAULT_PROFILES: Readonly<Record<AnyAgentSpec["role"], string>> = {
  implementer: "freedom:v06-implementer",
  "read-only": "freedom:v06-read-only",
  orchestrator: "freedom:orchestrator",
};

const freezeGrant = (g: WorktreeGrant): WorktreeGrant => Object.freeze({
  projects: Object.freeze(g.projects.map((p) => Object.freeze({ ...p }))),
  plugins: Object.freeze(g.plugins.map((p) => Object.freeze({ ...p }))),
  recovered: Object.freeze([...g.recovered]),
});

const freezeDocuments = (g: DocumentsGrant): DocumentsGrant => Object.freeze({
  projects: Object.freeze([...g.projects]),
  plugins: Object.freeze(g.plugins.map((p) => Object.freeze({ ...p }))),
});

function resolveAgent(spec: AnyAgentSpec, doc: PolicyDocument, warnings: Set<string>): AgentPolicy | string {
  const override = doc.agents.get(spec.id);
  // The Owner writes `default` for the specialists; it must not hand an orchestrator their permissions.
  const inherited = spec.role === "orchestrator" ? undefined : doc.default;
  const root = override?.profile ?? inherited ?? DEFAULT_PROFILES[spec.role];
  const chain: string[] = [];
  linearize(root, doc, new Set(), chain);
  if (chain.length > 1 && chain.some((n) => COMPAT_PROFILES.has(n))) warnings.add(COMPAT_WARNING);

  const rules: Rule[] = [BASE_DENY];
  const owner: Rule[] = [];
  const mcp: McpBinding[] = [];
  const prefixes: string[] = [];
  let codemodeFetch: "deny" | "rules" = "deny";

  const apply = (body: ProfileBody): void => {
    rules.push(...body.rules);
    owner.push(...body.rules);
    for (const m of body.mcp) {
      const p = projectMcp(m);
      rules.push(p.rule);
      owner.push(p.rule);
      mcp.push(p.binding);
    }
    for (const p of body.prefixes) if (!prefixes.includes(p)) prefixes.push(p);
    if (body.codemodeFetch !== undefined) codemodeFetch = body.codemodeFetch;
  };
  for (const name of chain) {
    const builtin = BUILTIN_PROFILES.get(name);
    if (builtin !== undefined) rules.push(...builtin);
    else apply(doc.profiles.get(name)!);
  }
  if (override !== undefined) apply(override);
  rules.push(...nativeFetchRules(prefixes));
  if (spec.role === "orchestrator") rules.push(...orchestratorCeiling(rules), ...worktreeCeiling(owner, override?.worktree));
  const scope = DOCUMENT_SCOPES.get(spec.id);
  if (override?.documents !== undefined && scope !== undefined) rules.push(...documentRules(owner, scope));
  rules.push(...holdRules());
  if (rules.length > MAX_RESOLVED_RULES) return "an agent resolves to more than 512 rules";

  return Object.freeze({
    rules: Object.freeze(rules.map((r) => Object.freeze({ action: r.action, resource: r.resource, effect: r.effect }))),
    mcp: Object.freeze(mcp.map((b) => Object.freeze({ ...b }))),
    fetchPrefixes: Object.freeze([...prefixes]),
    codemodeFetch,
    ...(override?.worktree !== undefined ? { worktree: freezeGrant(override.worktree) } : {}),
    ...(override?.documents !== undefined ? { documents: freezeDocuments(override.documents) } : {}),
  });
}

/** Namespace collisions are configuration-wide, including declarations in profiles not currently assigned. */
function hasNamespaceCollision(doc: PolicyDocument): boolean {
  const rawByNamespace = new Map<string, string>();
  const allMcp = [
    ...[...doc.profiles.values()].flatMap((profile) => profile.mcp),
    ...[...doc.agents.values()].flatMap((override) => override.mcp),
  ];
  for (const m of allMcp) {
    const namespace = normalizeNamespace(m.server);
    const previous = rawByNamespace.get(namespace);
    if (previous !== undefined && previous !== m.server) return true;
    rawByNamespace.set(namespace, m.server);
  }
  return false;
}

/** Resolves a validated document into per-agent policy, or returns a fixed error text. The result is deeply frozen. */
export function resolveDocument(doc: PolicyDocument): ResolvedPolicy | string {
  if (hasNamespaceCollision(doc)) return "two mcp servers normalise to the same namespace";
  const agents: Record<string, AgentPolicy> = {};
  const warnings = new Set<string>();
  for (const spec of [...AGENT_SPECS, ...OPT_IN_SPECS.filter((s) => doc.agents.has(s.id))]) {
    const r = resolveAgent(spec, doc, warnings);
    if (typeof r === "string") return r;
    agents[spec.id] = r;
  }
  return Object.freeze({ agents: Object.freeze(agents), observe: doc.observe, source: "v3" as const, warnings: Object.freeze([...warnings]) });
}
