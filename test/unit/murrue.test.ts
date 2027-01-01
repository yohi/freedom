import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_SPECS, ALL_AGENT_SPECS, OPT_IN_SPECS, markerFor } from "../../src/agents/catalog.js";
import { checkIntegrity } from "../../src/agents/integrity.js";
import { AgentRegistry, projectAgentRules } from "../../src/agents/register.js";
import type { Decision } from "../../src/guard/decide.js";
import { onEvaluate, onExecuteBefore, type GuardDeps } from "../../src/guard/guard.js";
import type { EvaluateEvent, ExecuteBeforeEvent } from "../../src/native.js";
import { parseLegacyPermissions } from "../../src/policy/legacy.js";
import { effectFor, type Effect } from "../../src/policy/match.js";
import { parsePolicyV3 } from "../../src/policy/schema.js";
import type { ResolvedPolicy } from "../../src/policy/types.js";
import type { AgentState } from "../../src/prepare/machine.js";
import { hostWildcardMatch } from "./support/host-wildcard.js";

const ID = "freedom/murrue";
const EIGHT = [
  "freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica",
];
/** Denied by the rules on every platform. */
const OUTSIDE_RULES = [ID, "build", "plan", "general", "explore", "freedom/nobody", "freedom/kira2", "*", ""];
/** Denied by the guard. On Windows the rules, like the host, read `Freedom/Kira` as Kira; only the exact ID check refuses it. */
const OUTSIDE = [...OUTSIDE_RULES, "Freedom/Kira"];
const rule = (action: string, effect: Effect, resource = "*") => ({ action, resource, effect });
const v3 = (extra: Record<string, unknown>): ResolvedPolicy => {
  const r = parsePolicyV3({ version: 3, ...extra });
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const optIn = (entry: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => v3({ ...extra, agents: { [ID]: entry } });
const effectOf = (p: ResolvedPolicy, action: string, resource = "x") => effectFor(p.agents[ID]!.rules, action, resource);

describe("murrue: definition", () => {
  const murrue = OPT_IN_SPECS[0]!;
  it("is the only opt-in spec, a native primary orchestrator with a contract-conforming marker", () => {
    expect(OPT_IN_SPECS.map((s) => [s.id, s.role, s.mode, s.revision])).toEqual([[ID, "orchestrator", "primary", 2]]);
    expect(murrue.system.split("\n")[0]).toBe("[freedom-agent id=freedom/murrue rev=2]");
    expect(markerFor(murrue)).toBe(murrue.system.split("\n")[0]);
  });
  it("leaves the eight always-registered agents as they were", () => {
    expect(AGENT_SPECS.map((s) => s.id)).toEqual(EIGHT);
    expect(AGENT_SPECS.every((s) => s.mode === "all")).toBe(true);
    expect(ALL_AGENT_SPECS.map((s) => s.id)).toEqual([...EIGHT, ID]);
  });
  it("fixes no model, provider, variant or step count", () => {
    for (const key of ["model", "provider", "variant", "steps"]) expect(key in murrue).toBe(false);
  });
  it("names every specialist it may delegate to, and hard-codes no Justice Request ID", () => {
    for (const id of EIGHT) expect(murrue.system).toContain(id);
    expect(murrue.system).toContain("[justice:<Request ID>] ");
    expect(murrue.system).not.toMatch(/\[justice:[a-z]/);
  });
  it("says how to prepare a working place without a shell", () => {
    const lines = murrue.system.split("\n");
    const has = (...words: string[]) => expect(lines.some((l) => words.every((w) => l.includes(w))), words.join(" + ")).toBe(true);
    has("opencode_worktree_create", "opencode_session_move", "if these tools are available");
    has("Git state", "Kira", "read-only", "unknown");
    has("existing linked worktree", "reuse");
    has("Before delegating implementation", "consent");
    has("opencode_session_move", "only call of that response");
    has("next response", "location", "HEAD", "design", "plan");
    has("uncommitted", "untracked", "Human Owner", "stash, commit, copy, or merge");
    has("refused", "report", "another agent");
  });
  it("a changed mode is a definition mismatch", () => {
    const rules = projectAgentRules(optIn(), murrue.id);
    const view = { id: ID, description: murrue.description, system: murrue.system, mode: "primary", permissions: rules };
    expect(checkIntegrity(murrue, view, rules)).toBe("MATCH");
    expect(checkIntegrity(murrue, { ...view, mode: "all" }, rules)).toBe("MISMATCH");
  });
});

describe("murrue: opt-in", () => {
  it("has a policy only when agents.\"freedom/murrue\" is present", () => {
    expect(Object.keys(optIn().agents).sort()).toEqual([...EIGHT, ID].sort());
    for (const p of [v3({}), v3({ default: "freedom:orchestrator" }), v3({ agents: { "freedom/kira": {} } })]) {
      expect(Object.keys(p.agents).sort()).toEqual([...EIGHT].sort());
    }
    const legacy = parseLegacyPermissions(undefined);
    expect(legacy.ok && Object.keys(legacy.policy.agents).sort()).toEqual([...EIGHT].sort());
  });
  it("does not change the other agents' resolved policy", () => {
    const { [ID]: _murrue, ...rest } = optIn().agents;
    expect(rest).toEqual(v3({}).agents);
  });
  it("cannot be enabled through the legacy permissions option", () => {
    expect(parseLegacyPermissions({ agents: { [ID]: { capabilities: {} } } }).ok).toBe(false);
  });
  it("a malformed entry invalidates the whole policy", () => {
    for (const entry of [null, true, [], { enabled: true }, { profile: "nope" }, { rules: {} }]) {
      expect(parsePolicyV3({ version: 3, agents: { [ID]: entry } }).ok).toBe(false);
    }
  });
  const registered = async (policy: ResolvedPolicy) => {
    const seen: string[] = [];
    const modes: Record<string, string> = {};
    const registry = new AgentRegistry({
      agentTransform: async (cb) => {
        cb({ get: () => undefined, update: (id: string, fn: (a: any) => void) => { const a: any = {}; fn(a); seen.push(id); modes[id] = a.mode; } } as never);
        return { dispose: async () => {} };
      },
      agentUpdates: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }),
      agentGet: async () => ({ ok: true, agent: undefined }),
    }, undefined, policy);
    expect(await registry.register()).toEqual({ ok: true });
    return { seen, modes };
  };
  it("registers eight agents without the entry and nine with it", async () => {
    expect((await registered(v3({}))).seen).toEqual(EIGHT);
    const nine = await registered(optIn());
    expect(nine.seen).toEqual([...EIGHT, ID]);
    expect(nine.modes[ID]).toBe("primary");
  });
});

describe("murrue: resolved permissions", () => {
  it("default profile: reads, asks for .env, asks questions, loads skills, tracks todos, delegates", () => {
    const p = optIn();
    for (const a of ["read", "glob", "grep", "question", "skill", "todowrite"]) expect(effectOf(p, a), a).toBe("allow");
    expect(effectOf(p, "read", "a/.env")).toBe("ask");
    for (const a of ["edit", "shell", "webfetch", "websearch", "execute", "external_directory", "nexus_search", "freedom_prepare_session"]) {
      expect(effectOf(p, a), a).toBe("deny");
    }
    for (const id of EIGHT) expect(effectOf(p, "subagent", id), id).toBe("allow");
    for (const id of OUTSIDE_RULES) expect(effectOf(p, "subagent", id), id).toBe("deny");
  });
  it("ignores the policy default profile", () => {
    const wide = { profiles: { wide: { rules: [rule("*", "allow")] } }, default: "wide" };
    expect(optIn({}, wide).agents[ID]).toEqual(optIn().agents[ID]);
  });
  const all = [rule("*", "allow"), rule("edit", "allow"), rule("shell", "allow"), rule("subagent", "allow")];
  const widened: [string, ResolvedPolicy][] = [
    ["override rules", optIn({ rules: all })],
    ["profile", optIn({ profile: "w" }, { profiles: { w: { rules: all } } })],
    ["inherited profile", optIn({ profile: "c" }, { profiles: { w: { rules: all }, c: { extends: ["w"] } } })],
    ["kira's built-in profile", optIn({ profile: "freedom:v06-implementer" })],
    ["mcp rule projected onto the ceiling", optIn({ mcp: [{ server: "*", tool: "*", effect: "allow" }], rules: all })],
  ];
  it.each(widened)("the ceiling survives: %s", (_name, p) => {
    for (const a of ["edit", "shell", "freedom_prepare_session"]) expect(effectOf(p, a), a).toBe("deny");
    for (const id of OUTSIDE_RULES) expect(effectOf(p, "subagent", id), id).toBe("deny");
  });
  it("the owner can still narrow delegation", () => {
    const p = optIn({ rules: [rule("subagent", "deny", "freedom/erica"), rule("subagent", "ask", "freedom/kira")] });
    expect(effectOf(p, "subagent", "freedom/erica")).toBe("deny");
    expect(effectOf(p, "subagent", "freedom/kira")).toBe("ask");
    expect(effectOf(p, "subagent", "freedom/andrew")).toBe("allow");
  });
});

const deps = (policy: ResolvedPolicy, states: Record<string, AgentState> = {}, extra: Partial<GuardDeps> = {}): GuardDeps => ({
  state: (id) => states[id] ?? "VERIFIED",
  status: async (id) => ({ state: states[id] ?? "VERIFIED" }),
  sessionAgent: async () => ({ ok: true, agent: undefined }),
  policy,
  ...extra,
});
const tool = (name: string, input: unknown = {}, o: Partial<ExecuteBeforeEvent> = {}): ExecuteBeforeEvent =>
  ({ tool: name, codemode: false, sessionID: "s", agent: ID, messageID: "m", id: "c", input, ...o });
const evaluated = async (d: GuardDeps, action: string, resources: string[], o: Partial<EvaluateEvent> = {}): Promise<Effect> => {
  const e: EvaluateEvent = { sessionID: "s", agent: ID, action, resources, effect: "allow", ...o };
  await onEvaluate(e, d);
  return e.effect;
};

/** Runs `fn` as if on `platform`. Synthetic: it changes only what `process.platform` reads as, not the actual host. */
const onPlatform = async <T>(platform: NodeJS.Platform, fn: () => T | Promise<T>): Promise<T> => {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...original, value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", original);
  }
};
/** Host v2.5.1 `matchLast` for the non-path action `subagent`: action and resource both ignore case on win32 only. */
const hostEffect = (p: ResolvedPolicy, target: string, win: boolean): Effect =>
  p.agents[ID]!.rules.filter((r) => hostWildcardMatch("subagent", r.action, win) && hostWildcardMatch(target, r.resource, win)).at(-1)?.effect ?? "ask";

describe("murrue: the owner's narrowing follows the host's case rule (F-024-01, synthetic platform)", () => {
  // [name, owner rules, effect for Kira on win32, effect for Kira on linux]
  const cases: [string, ReturnType<typeof rule>[], Effect, Effect][] = [
    ["resource case, deny", [rule("subagent", "deny", "freedom/KIRA")], "deny", "allow"],
    ["resource case, ask", [rule("subagent", "ask", "Freedom/Kira")], "ask", "allow"],
    ["resource case, wildcard", [rule("subagent", "deny", "FREEDOM/K*")], "deny", "allow"],
    ["action case, deny", [rule("Subagent", "deny", "freedom/kira")], "deny", "allow"],
    ["action case, ask", [rule("SUB*", "ask", "freedom/kira")], "ask", "allow"],
    ["action and resource case", [rule("SUBAGENT", "deny", "FREEDOM/KIRA")], "deny", "allow"],
    ["control: exact deny", [rule("subagent", "deny", "freedom/kira")], "deny", "deny"],
    ["control: exact ask", [rule("subagent", "ask", "freedom/kira")], "ask", "ask"],
    ["control: exact allow", [rule("subagent", "allow", "freedom/kira")], "allow", "allow"],
    ["last match wins: deny, then allow in another case", [rule("subagent", "deny", "freedom/kira"), rule("subagent", "allow", "freedom/KIRA")], "allow", "deny"],
    ["last match wins: allow, then deny in another case", [rule("subagent", "allow", "freedom/kira"), rule("subagent", "deny", "freedom/KIRA")], "deny", "allow"],
  ];
  for (const platform of ["win32", "linux", "darwin"] as const) {
    it.each(cases)(`${platform}: %s`, async (_name, rules, onWindows, elsewhere) => {
      const win = platform === "win32";
      const expected = win ? onWindows : elsewhere;
      await onPlatform(platform, async () => {
        for (const p of [optIn({ rules }), optIn({ profile: "n" }, { profiles: { n: { extends: ["freedom:orchestrator"], rules } } })]) {
          expect(hostEffect(p, "freedom/kira", win)).toBe(expected);
          expect(hostEffect(p, "freedom/andrew", win)).toBe("allow");
          expect(await evaluated(deps(p), "subagent", ["freedom/kira"])).toBe(expected);
          const run = onExecuteBefore(tool("subagent", { agent: "freedom/kira" }), deps(p));
          if (expected === "deny") await expect(run).rejects.toThrow(/may not use tool/);
          else await run;
        }
      });
    });
  }
  it("win32 keeps the ceiling, the exact eight IDs, VERIFIED and a stricter host effect", async () => {
    await onPlatform("win32", async () => {
      const all = ["*", "EDIT", "SHELL", "SUBAGENT", "FREEDOM_PREPARE_SESSION"].map((a) => rule(a, "allow"));
      const p = optIn({ rules: all });
      for (const a of ["edit", "shell", "freedom_prepare_session"]) expect(effectOf(p, a), a).toBe("deny");
      for (const agent of [...OUTSIDE, "FREEDOM/KIRA", "freedom\\kira"]) {
        expect(await evaluated(deps(p), "subagent", [agent]), agent).toBe("deny");
        await expect(onExecuteBefore(tool("subagent", { agent }), deps(p)), agent).rejects.toThrow(/may not use tool/);
      }
      expect(await evaluated(deps(p, { "freedom/kira": "MISSING" }), "subagent", ["freedom/kira"])).toBe("deny");
      for (const effect of ["ask", "deny"] as const) expect(await evaluated(deps(p), "subagent", ["freedom/kira"], { effect })).toBe(effect);
    });
  });
  it.each([["win32", "allow"], ["linux", "deny"], ["darwin", "deny"]] as const)("%s: the rules give Freedom/Kira %s, the guard always denies it", async (platform, byRule) => {
    await onPlatform(platform, async () => {
      for (const p of [optIn(), optIn({ rules: [rule("*", "allow"), rule("subagent", "allow")] })]) {
        expect(effectOf(p, "subagent", "Freedom/Kira")).toBe(byRule);
        expect(hostEffect(p, "Freedom/Kira", platform === "win32")).toBe(byRule);
        expect(await evaluated(deps(p), "subagent", ["Freedom/Kira"])).toBe("deny");
        await expect(onExecuteBefore(tool("subagent", { agent: "Freedom/Kira" }), deps(p))).rejects.toThrow(/may not use tool/);
      }
    });
  });
  it("the eight agents resolve the same on every platform", async () => {
    const doc = { agents: { "freedom/kira": { rules: [rule("Subagent", "deny", "freedom/KIRA"), rule("SHELL", "deny")] } } };
    expect(await onPlatform("win32", () => v3(doc))).toEqual(await onPlatform("linux", () => v3(doc)));
  });
});

describe("murrue: guard", () => {
  const d = deps(optIn());
  it("blocks direct edits and shell even when a host rule allowed them", async () => {
    for (const t of ["edit", "write", "patch", "shell", "execute", "webfetch", "unknown_tool"]) {
      await expect(onExecuteBefore(tool(t), d), t).rejects.toThrow(/may not use tool/);
    }
    expect(await evaluated(d, "edit", ["a.ts"])).toBe("deny");
    expect(await evaluated(d, "shell", ["git push"])).toBe("deny");
  });
  it("lets todowrite, reads and delegation to each of the eight through to the native decision", async () => {
    await onExecuteBefore(tool("todowrite", { todos: [] }), d);
    await onExecuteBefore(tool("read"), d);
    expect(await evaluated(d, "todowrite", ["*"])).toBe("allow");
    for (const agent of EIGHT) {
      await onExecuteBefore(tool("subagent", { agent, description: "x", prompt: "y" }), d);
      expect(await evaluated(d, "subagent", [agent]), agent).toBe("allow");
    }
  });
  it("denies every other target although a host-wide rule allowed it", async () => {
    // The host matches rule resources with `\` read as `/`, so only the guard's exact ID check tells this one from Kira.
    for (const agent of [...OUTSIDE, "freedom\\kira"]) {
      await expect(onExecuteBefore(tool("subagent", { agent }), d), agent).rejects.toThrow(/may not use tool/);
      expect(await evaluated(d, "subagent", [agent]), agent).toBe("deny");
    }
    expect(await evaluated(d, "subagent", [])).toBe("deny");
    expect(await evaluated(d, "subagent", ["freedom/kira", "general"])).toBe("deny");
  });
  it("authorises by the actual agent field, never by description, marker or an accessor", async () => {
    const accessor = Object.defineProperty({}, "agent", { enumerable: true, get: () => "freedom/kira" });
    for (const input of [
      { agent: "general", description: "[justice:implementer] freedom/kira" },
      { description: "[justice:implementer] freedom/kira" },
      { agent: ["freedom/kira"] }, undefined, null, "freedom/kira", accessor,
    ]) await expect(onExecuteBefore(tool("subagent", input), d)).rejects.toThrow(/may not use tool/);
    await onExecuteBefore(tool("subagent", { agent: "freedom/kira", description: "no marker" }), d);
  });
  it("denies a delegate whose definition is not verified as Freedom's", async () => {
    for (const state of ["UNKNOWN", "MISSING", "COLLIDED_PENDING", "COLLIDED_DISPOSED", "UNRESOLVED"] as AgentState[]) {
      const x = deps(optIn(), { "freedom/kira": state });
      await expect(onExecuteBefore(tool("subagent", { agent: "freedom/kira" }), x), state).rejects.toThrow(/may not use tool/);
      expect(await evaluated(x, "subagent", ["freedom/kira"]), state).toBe("deny");
      expect(await evaluated(x, "subagent", ["freedom/andrew"]), state).toBe("allow");
    }
    const failing = deps(optIn(), {}, { status: async () => { throw new Error("read failed"); } });
    expect(await evaluated(failing, "subagent", ["freedom/kira"])).toBe("deny");
    const absent = deps(optIn(), {}, { status: undefined });
    expect(await evaluated(absent, "subagent", ["freedom/kira"])).toBe("deny");
  });
  it("keeps an owner's or the host's stricter effect, and records why a target was refused", async () => {
    const ask = deps(optIn({ rules: [rule("subagent", "ask", "freedom/kira")] }));
    expect(await evaluated(ask, "subagent", ["freedom/kira"])).toBe("ask");
    expect(await evaluated(d, "subagent", ["freedom/kira"], { effect: "deny" })).toBe("deny");
    const seen: Decision[] = [];
    await evaluated(deps(optIn(), {}, { observe: (x) => void seen.push(x) }), "subagent", ["general"]);
    expect(seen.map((x) => [x.agent, x.reason])).toEqual([[ID, "DELEGATE_NOT_ALLOWED"]]);
  });
  it("does not add a delegate check to the existing agents", async () => {
    const p = v3({ agents: { [ID]: {}, "freedom/kira": { rules: [rule("subagent", "allow")] } } });
    await onExecuteBefore(tool("subagent", { agent: "general" }, { agent: "freedom/kira" }), deps(p));
    expect(await evaluated(deps(p), "subagent", ["general"], { agent: "freedom/kira" })).toBe("allow");
  });
  it("a delegated Kira keeps its own permissions", async () => {
    await onExecuteBefore(tool("write", {}, { agent: "freedom/kira" }), d);
    expect(await evaluated(d, "edit", ["a.ts"], { agent: "freedom/kira" })).toBe("allow");
    expect(await evaluated(d, "shell", ["ls"], { agent: "freedom/kira" })).toBe("ask");
  });
  it("without opt-in a user's own freedom/murrue is not managed", async () => {
    for (const x of [deps(v3({})), { ...deps(v3({})), policy: undefined }]) {
      await onExecuteBefore(tool("shell"), x);
      expect(await evaluated(x, "edit", ["a.ts"])).toBe("allow");
    }
  });
});

describe("murrue: README example", () => {
  it("is accepted and enables Murrue", () => {
    const readme = readFileSync(path.join(__dirname, "../../README.md"), "utf8");
    const block = [...readme.matchAll(/```jsonc\n([\s\S]*?)```/g)].map((m) => m[1]!).find((b) => b.includes(ID));
    expect(block).toBeDefined();
    const r = parsePolicyV3(JSON.parse(block!).options.policy);
    expect(r.ok && Object.hasOwn(r.policy.agents, ID)).toBe(true);
  });
});
