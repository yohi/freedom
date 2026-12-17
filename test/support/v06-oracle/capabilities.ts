// Frozen copy of the v0.6.0 authorization engine (spec 4). Test-only comparison baseline: nothing in src/ imports it.
import type { Role } from "../../../src/guard/matrix.js";

export type Effect = "allow" | "ask" | "deny";
export type CapabilityID =
  | "filesystem.read"
  | "filesystem.search"
  | "filesystem.edit"
  | "shell.execute"
  | "interaction.question"
  | "skill.load"
  | "research.fetch";

export interface CapabilityDefinition {
  readonly id: CapabilityID;
  readonly actions: readonly string[];
  readonly tools: readonly string[];
  readonly ceilings: Readonly<Record<Role, Effect>>;
}

const def = (
  id: CapabilityID,
  actions: readonly string[],
  tools: readonly string[],
  implementer: Effect,
  readOnly: Effect,
): CapabilityDefinition =>
  Object.freeze({
    id,
    actions: Object.freeze([...actions]),
    tools: Object.freeze([...tools]),
    ceilings: Object.freeze({ implementer, "read-only": readOnly }),
  });

/** Spec section 3: the fixed, deeply immutable capability registry. */
export const CAPABILITIES: readonly CapabilityDefinition[] = Object.freeze([
  def("filesystem.read", ["read"], ["read"], "allow", "allow"),
  def("filesystem.search", ["glob", "grep"], ["glob", "grep"], "allow", "allow"),
  def("filesystem.edit", ["edit"], ["edit", "write", "patch"], "allow", "deny"),
  def("shell.execute", ["shell"], ["shell"], "ask", "deny"),
  def("interaction.question", ["question"], ["question"], "allow", "allow"),
  def("skill.load", ["skill"], ["skill"], "allow", "allow"),
  // Never allowed by a Role ceiling: policy.ts parses the owner `enable` contract; resolver.ts enforces its allowlist.
  def("research.fetch", ["webfetch"], ["webfetch"], "deny", "deny"),
]);

const index = (pick: (c: CapabilityDefinition) => readonly string[]): ReadonlyMap<string, CapabilityID> =>
  new Map(CAPABILITIES.flatMap((c) => pick(c).map((k) => [k, c.id] as const)));

// A Map, not an object: inherited keys such as "constructor" must not resolve.
const BY_ACTION = index((c) => c.actions);
const BY_TOOL = index((c) => c.tools);
const BY_ID: ReadonlyMap<string, CapabilityDefinition> = new Map(CAPABILITIES.map((c) => [c.id, c]));

export const capabilityForAction = (value: unknown): CapabilityID | undefined =>
  typeof value === "string" ? BY_ACTION.get(value) : undefined;
export const capabilityForTool = (value: unknown): CapabilityID | undefined =>
  typeof value === "string" ? BY_TOOL.get(value) : undefined;
export const isCapabilityID = (value: unknown): value is CapabilityID => typeof value === "string" && BY_ID.has(value);

/** The six capabilities an owner may restrict (restrict-only contract, unchanged since v0.5.0). */
export type RestrictableCapabilityID = Exclude<CapabilityID, "research.fetch">;
export const isRestrictableCapabilityID = (value: unknown): value is RestrictableCapabilityID =>
  isCapabilityID(value) && value !== "research.fetch";

export const invariantFor = (role: Role, id: CapabilityID): Effect => BY_ID.get(id)!.ceilings[role];

/** Native actions the role may use at all (ceiling not deny). A fresh array each call. */
export const ceilingActions = (role: Role): readonly string[] =>
  CAPABILITIES.filter((c) => c.ceilings[role] !== "deny").flatMap((c) => [...c.actions]);

export const EFFECT_RANK: ReadonlyMap<string, number> = new Map([
  ["allow", 0],
  ["ask", 1],
  ["deny", 2],
]);
export const isEffect = (value: unknown): value is Effect => typeof value === "string" && EFFECT_RANK.has(value);
export const rankOf = (effect: Effect): number => EFFECT_RANK.get(effect)!;
