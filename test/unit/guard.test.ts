import { describe, expect, it } from "vitest";
import { FreedomError } from "../../src/errors.js";
import {
  classify,
  guardedRole,
  installGuard,
  onEvaluate,
  onExecuteBefore,
  type GuardDeps,
} from "../../src/guard/guard.js";
import type { Decision } from "../../src/guard/decide.js";
import { DEFAULT_RESOLVED_POLICY as DEFAULT_PERMISSION_POLICY, parseLegacyPermissions as parsePermissionPolicy } from "../../src/policy/legacy.js";
import type { ResolvedPolicy as PermissionPolicy } from "../../src/policy/types.js";
import type { EvaluateEvent, ExecuteBeforeEvent, NativeRegistration, SessionAgentRead } from "../../src/native.js";
import type { AgentState } from "../../src/prepare/machine.js";

type Effect = EvaluateEvent["effect"];

const STATES: AgentState[] = ["UNKNOWN", "VERIFIED", "MISSING", "COLLIDED_PENDING", "COLLIDED_DISPOSED", "UNRESOLVED"];
const EFFECTS: Effect[] = ["allow", "ask", "deny"];
const RANK: Record<Effect, number> = { allow: 0, ask: 1, deny: 2 };

const sessionWith = (agent: string | undefined): SessionAgentRead => ({ ok: true, agent });

const deps = (
  state: AgentState | ((id: string) => AgentState) = "VERIFIED",
  sessionAgent: (id: string) => Promise<SessionAgentRead> = async () => ({ ok: false, reason: "no session" }),
): GuardDeps => ({ state: typeof state === "function" ? state : () => state, sessionAgent });

const evalEvent = (over: Partial<EvaluateEvent> & { effect: Effect; action: string }): EvaluateEvent => ({
  sessionID: "ses_1",
  resources: ["x"],
  ...over,
});

const execEvent = (tool: string, agent: string | undefined, codemode = false): ExecuteBeforeEvent =>
  ({ tool, agent, codemode, sessionID: "ses_1", messageID: "msg_1", id: "call_1", input: {} }) as ExecuteBeforeEvent;

const expectBlocked = async (p: Promise<void>): Promise<FreedomError> => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(FreedomError);
  const fe = err as FreedomError;
  expect(fe.code).toBe("GUARD_BLOCKED");
  expect(fe.message.startsWith("FREEDOM_GUARD_BLOCKED: ")).toBe(true);
  return fe;
};

describe("new read-only specialists", () => {
  it.each(["freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"])("%s follows the read-only guard contract", async (id) => {
    expect(classify(id)).toEqual({ kind: "FREEDOM", id });
    for (const state of STATES) {
      expect(guardedRole(classify(id), () => state)).toBe(state === "COLLIDED_DISPOSED" ? undefined : "read-only");
    }
    for (const action of ["edit", "shell", "execute", "subagent", "websearch", "webfetch", "external_directory", "freedom_prepare_session", "acme_tool"]) {
      const event = evalEvent({ agent: id, action, effect: "allow" });
      await onEvaluate(event, deps());
      expect(event.effect).toBe("deny");
    }
    for (const tool of ["edit", "write", "patch", "shell", "execute", "subagent", "websearch", "webfetch", "freedom_prepare_session", "acme_tool"]) {
      await expectBlocked(onExecuteBefore(execEvent(tool, id), deps()));
    }
    for (const tool of ["read", "glob", "grep", "question", "skill"]) {
      await expect(onExecuteBefore(execEvent(tool, id), deps())).resolves.toBeUndefined();
    }
    const denied = evalEvent({ agent: id, action: "read", effect: "deny", message: "user deny" });
    await onEvaluate(denied, deps());
    expect(denied).toMatchObject({ effect: "deny", message: "user deny" });
    const fallback = evalEvent({ action: "edit", effect: "allow" });
    await onEvaluate(fallback, deps("VERIFIED", async () => sessionWith(id)));
    expect(fallback.effect).toBe("deny");
    await expectBlocked(onExecuteBefore(execEvent("acme_tool", id, true), deps()));
    const collision = evalEvent({ agent: id, action: "edit", effect: "allow" });
    await onEvaluate(collision, deps("COLLIDED_DISPOSED"));
    expect(collision.effect).toBe("allow");
    await expect(onExecuteBefore(execEvent("edit", id), deps("COLLIDED_DISPOSED"))).resolves.toBeUndefined();
  });
});

describe("classify / guardedRole", () => {
  it("classifies catalog, non-catalog and missing ids", () => {
    expect(classify("freedom/kira")).toEqual({ kind: "FREEDOM", id: "freedom/kira" });
    expect(classify("build")).toEqual({ kind: "NON_FREEDOM", id: "build" });
    expect(classify("freedom/other")).toEqual({ kind: "NON_FREEDOM", id: "freedom/other" });
    expect(classify(undefined)).toEqual({ kind: "UNIDENTIFIED" });
    expect(classify("")).toEqual({ kind: "UNIDENTIFIED" });
  });

  it("guardedRole follows the 6.4 table", () => {
    for (const s of STATES) {
      const role = guardedRole(classify("freedom/andrew"), () => s);
      expect(role).toBe(s === "COLLIDED_DISPOSED" ? undefined : "read-only");
    }
    expect(guardedRole(classify("freedom/kira"), () => "VERIFIED")).toBe("implementer");
    expect(guardedRole(classify("build"), () => "VERIFIED")).toBeUndefined();
  });
});

describe("onEvaluate", () => {
  it.each([
    {
      agent: "freedom/andrew",
      action: "shell",
      effect: "allow" as const,
      expected: "deny",
      message: "Freedom: freedom/andrew may not shell",
      name: "denies action outside ceiling",
    },
    {
      agent: "freedom/kira",
      action: "shell",
      effect: "allow" as const,
      expected: "ask",
      message: "Freedom: freedom/kira requires approval for shell",
      name: "caps implementer shell allow to ask",
    },
  ])("$name", async ({ agent, action, effect, expected, message }) => {
    const e = evalEvent({ agent, action, effect });
    await onEvaluate(e, deps());
    expect(e.effect).toBe(expected);
    expect(e.message).toBe(message);
  });

  it("keeps allowed action", async () => {
    const e = evalEvent({ agent: "freedom/andrew", action: "read", effect: "ask" });
    await onEvaluate(e, deps());
    expect(e.effect).toBe("ask");
    expect(e.message).toBeUndefined();
  });

  it("keeps implementer shell ask", async () => {
    const e = evalEvent({ agent: "freedom/kira", action: "shell", effect: "ask" });
    await onEvaluate(e, deps());
    expect(e.effect).toBe("ask");
    expect(e.message).toBeUndefined();
  });

  it("implementer shell deny unchanged", async () => {
    const e = evalEvent({ agent: "freedom/kira", action: "shell", effect: "deny", message: "user deny" });
    await onEvaluate(e, deps());
    expect(e.effect).toBe("deny");
    expect(e.message).toBe("user deny");
  });

  it("never loosens", async () => {
    const agents = ["freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica", "build", "freedom/other", undefined];
    const actions = ["read", "edit", "shell", "execute", "subagent", "webfetch", "acme_tool", "external_directory"];
    for (const agent of agents)
      for (const state of STATES)
        for (const action of actions)
          for (const effect of EFFECTS) {
            const e = evalEvent({ ...(agent !== undefined ? { agent } : {}), action, effect });
            await onEvaluate(e, deps(state));
            const out = e.effect;
            if (agent === undefined) {
              expect(out).toBe(effect === "allow" ? "ask" : effect);
            } else {
              expect(RANK[out]).toBeGreaterThanOrEqual(RANK[effect]);
              const tightenedOk = out === effect || out === "deny" || (action === "shell" && effect === "allow" && out === "ask");
              expect(tightenedOk).toBe(true);
            }
          }
  });

  it("not applied to COLLIDED_DISPOSED", async () => {
    const e = evalEvent({ agent: "freedom/andrew", action: "shell", effect: "allow" });
    await onEvaluate(e, deps("COLLIDED_DISPOSED"));
    expect(e.effect).toBe("allow");
    expect(e.message).toBeUndefined();
  });

  it.each(["UNKNOWN", "MISSING", "COLLIDED_PENDING", "UNRESOLVED"] as AgentState[])(
    "applied to UNKNOWN, MISSING, COLLIDED_PENDING, UNRESOLVED (%s)",
    async (state) => {
      const e = evalEvent({ agent: "freedom/meyrin", action: "edit", effect: "allow" });
      await onEvaluate(e, deps(state));
      expect(e.effect).toBe("deny");
      const k = evalEvent({ agent: "freedom/kira", action: "shell", effect: "allow" });
      await onEvaluate(k, deps(state));
      expect(k.effect).toBe("ask");
    },
  );

  it.each(["build", "freedom/other"])("not applied to NON_FREEDOM (%s)", async (agent) => {
    const e = evalEvent({ agent, action: "execute", effect: "allow" });
    await onEvaluate(e, deps());
    expect(e.effect).toBe("allow");
    expect(e.message).toBeUndefined();
  });

  it("evaluate UNIDENTIFIED: allow becomes ask, deny unchanged", async () => {
    const failing = deps("VERIFIED", async () => ({ ok: false, reason: "boom" }));
    const a = evalEvent({ action: "read", effect: "allow" });
    await onEvaluate(a, failing);
    expect(a.effect).toBe("ask");
    const d = evalEvent({ action: "read", effect: "deny" });
    await onEvaluate(d, failing);
    expect(d.effect).toBe("deny");
    const q = evalEvent({ action: "read", effect: "ask" });
    await onEvaluate(q, failing);
    expect(q.effect).toBe("ask");
    // A session that exists but has no agent is also UNIDENTIFIED.
    const n = evalEvent({ action: "read", effect: "allow" });
    await onEvaluate(n, deps("VERIFIED", async () => sessionWith(undefined)));
    expect(n.effect).toBe("ask");
  });

  it("evaluate uses session agent when event.agent absent", async () => {
    const seen: string[] = [];
    const d = deps("VERIFIED", async (id) => {
      seen.push(id);
      return sessionWith("freedom/andrew");
    });
    const e = evalEvent({ sessionID: "ses_42", action: "shell", effect: "allow" });
    await onEvaluate(e, d);
    expect(seen).toEqual(["ses_42"]);
    expect(e.effect).toBe("deny");
    expect(e.message).toBe("Freedom: freedom/andrew may not shell");
    // Session agent NON_FREEDOM: untouched.
    const b = evalEvent({ action: "shell", effect: "allow" });
    await onEvaluate(b, deps("VERIFIED", async () => sessionWith("build")));
    expect(b.effect).toBe("allow");
  });

  it("evaluate never throws", async () => {
    const throwingSession = deps("VERIFIED", async () => {
      throw new Error("session exploded");
    });
    const a = evalEvent({ action: "read", effect: "allow" });
    await expect(onEvaluate(a, throwingSession)).resolves.toBeUndefined();
    expect(a.effect).toBe("ask");

    // state() throwing for a catalog agent: still guarded (fail-closed), still no throw.
    const throwingState = deps(() => {
      throw new Error("registry exploded");
    });
    const b = evalEvent({ agent: "freedom/andrew", action: "edit", effect: "allow" });
    await expect(onEvaluate(b, throwingState)).resolves.toBeUndefined();
    expect(b.effect).toBe("deny");

    // Malformed event objects do not make it throw.
    await expect(onEvaluate(null as unknown as EvaluateEvent, deps())).resolves.toBeUndefined();
    const frozen = Object.freeze(evalEvent({ agent: "freedom/andrew", action: "shell", effect: "allow" }));
    await expect(onEvaluate(frozen, deps())).resolves.toBeUndefined();
  });
});

describe("onExecuteBefore", () => {
  it("execute.before blocks unknown tool for read-only", async () => {
    const err = await expectBlocked(onExecuteBefore(execEvent("acme_tool", "freedom/andrew"), deps()));
    expect(err.message).toContain("acme_tool");
  });

  it("execute.before blocks execute tool for every role", async () => {
    for (const agent of ["freedom/kira", "freedom/andrew", "freedom/meyrin"])
      await expectBlocked(onExecuteBefore(execEvent("execute", agent), deps()));
  });

  it("execute.before allows read", async () => {
    for (const agent of ["freedom/kira", "freedom/andrew", "freedom/meyrin"])
      await expect(onExecuteBefore(execEvent("read", agent), deps())).resolves.toBeUndefined();
  });

  it("execute.before allowlists by role (host tool names)", async () => {
    const implementer = ["read", "glob", "grep", "edit", "write", "patch", "shell", "question", "skill"];
    const readOnly = ["read", "glob", "grep", "question", "skill"];
    const blocked = [
      "execute",
      "subagent",
      "webfetch",
      "websearch",
      "opencode_session_rename",
      "opencode_worktree_create",
      "classify",
      "automation_create",
      "generate_image",
      "todowrite",
      "bash",
      "freedom_prepare_session",
      "constructor",
      "__proto__",
      "",
    ];
    for (const tool of implementer)
      await expect(onExecuteBefore(execEvent(tool, "freedom/kira"), deps())).resolves.toBeUndefined();
    for (const tool of readOnly)
      await expect(onExecuteBefore(execEvent(tool, "freedom/andrew"), deps())).resolves.toBeUndefined();
    for (const tool of ["edit", "write", "patch", "shell"]) await expectBlocked(onExecuteBefore(execEvent(tool, "freedom/meyrin"), deps()));
    for (const tool of blocked) {
      await expectBlocked(onExecuteBefore(execEvent(tool, "freedom/kira"), deps()));
      await expectBlocked(onExecuteBefore(execEvent(tool, "freedom/andrew"), deps()));
    }
  });

  it("execute.before blocks nested Code Mode calls the same way", async () => {
    await expectBlocked(onExecuteBefore(execEvent("acme_tool", "freedom/kira", true), deps()));
    await expect(onExecuteBefore(execEvent("read", "freedom/kira", true), deps())).resolves.toBeUndefined();
  });

  it("execute.before follows the 6.4 table", async () => {
    for (const s of STATES) {
      const p = onExecuteBefore(execEvent("execute", "freedom/andrew"), deps(s));
      if (s === "COLLIDED_DISPOSED") await expect(p).resolves.toBeUndefined();
      else await expectBlocked(p);
    }
  });

  it("execute.before ignores NON_FREEDOM agents", async () => {
    for (const agent of ["build", "freedom/other"])
      await expect(onExecuteBefore(execEvent("execute", agent), deps())).resolves.toBeUndefined();
  });

  it("execute.before blocks UNIDENTIFIED", async () => {
    // Identity from event.agent only: the session lookup is never consulted.
    let lookups = 0;
    const d = deps("VERIFIED", async () => {
      lookups++;
      return sessionWith("build");
    });
    await expectBlocked(onExecuteBefore(execEvent("read", undefined), d));
    expect(lookups).toBe(0);
  });
});

describe("installGuard", () => {
  const reg = (log: string[], name: string): NativeRegistration => ({
    dispose: async () => {
      log.push(`dispose:${name}`);
    },
  });

  it("registers evaluate and execute.before through the port", async () => {
    const log: string[] = [];
    let evaluateCb: ((e: EvaluateEvent) => Promise<void>) | undefined;
    let toolCb: ((e: ExecuteBeforeEvent) => Promise<void>) | undefined;
    const port = {
      permissionHook: async (cb: (e: EvaluateEvent) => Promise<void>) => {
        evaluateCb = cb;
        return reg(log, "permission");
      },
      toolHook: async (cb: (e: ExecuteBeforeEvent) => Promise<void>) => {
        toolCb = cb;
        return reg(log, "tool");
      },
      sessionAgent: async () => sessionWith("freedom/andrew"),
    };
    const installed = await installGuard(port, { state: () => "VERIFIED" });
    expect(installed.ok).toBe(true);
    expect(installed.ok && installed.registrations).toHaveLength(2);
    const e = evalEvent({ action: "shell", effect: "allow" });
    await evaluateCb!(e);
    expect(e.effect).toBe("deny");
    await expectBlocked(toolCb!(execEvent("shell", "freedom/andrew")));
  });

  it("evaluate (permission hook) registration fails: nothing registered, nothing to withdraw", async () => {
    const log: string[] = [];
    let toolCalls = 0;
    const port = {
      permissionHook: async (): Promise<NativeRegistration> => {
        throw new Error("permission hook failed");
      },
      toolHook: async () => {
        toolCalls++;
        return reg(log, "tool");
      },
      sessionAgent: async () => sessionWith(undefined),
    };
    expect(await installGuard(port, { state: () => "VERIFIED" })).toEqual({ ok: false, error: "permission hook failed", residual: 0 });
    expect(toolCalls).toBe(0);
    expect(log).toEqual([]);
  });

  it("execute.before registration fails: the evaluate hook is withdrawn and the withdrawal is confirmed", async () => {
    const log: string[] = [];
    const port = {
      permissionHook: async () => reg(log, "permission"),
      toolHook: async (): Promise<NativeRegistration> => {
        throw new Error("hook failed");
      },
      sessionAgent: async () => sessionWith(undefined),
    };
    expect(await installGuard(port, { state: () => "VERIFIED" })).toEqual({ ok: false, error: "hook failed", residual: 0 });
    expect(log).toEqual(["dispose:permission"]);
  });

  it("execute.before registration fails and withdrawing the evaluate hook fails: reported as residual, not as withdrawn", async () => {
    let disposeCalls = 0;
    const port = {
      permissionHook: async (): Promise<NativeRegistration> => ({
        dispose: async () => {
          disposeCalls++;
          throw new Error("dispose failed");
        },
      }),
      toolHook: async (): Promise<NativeRegistration> => {
        throw new Error("hook failed");
      },
      sessionAgent: async () => sessionWith(undefined),
    };
    expect(await installGuard(port, { state: () => "VERIFIED" })).toEqual({ ok: false, error: "hook failed", residual: 1 });
    expect(disposeCalls).toBe(1);
  });

  it("a rejection value that cannot be stringified still resolves with a fixed message (never rejects)", async () => {
    const unprintable = Object.create(null) as unknown; // `String(value)` throws a TypeError for it
    const log: string[] = [];
    const first = {
      permissionHook: async (): Promise<NativeRegistration> => {
        throw unprintable;
      },
      toolHook: async () => reg(log, "tool"),
      sessionAgent: async () => sessionWith(undefined),
    };
    expect(await installGuard(first, { state: () => "VERIFIED" })).toEqual({ ok: false, error: "unprintable error", residual: 0 });
    const second = {
      permissionHook: async () => reg(log, "permission"),
      toolHook: async (): Promise<NativeRegistration> => {
        throw unprintable;
      },
      sessionAgent: async () => sessionWith(undefined),
    };
    // The withdrawal result is kept even though the error cannot be formatted.
    expect(await installGuard(second, { state: () => "VERIFIED" })).toEqual({ ok: false, error: "unprintable error", residual: 0 });
    expect(log).toEqual(["dispose:permission"]);
  });
});

describe("fail-closed on malformed input", () => {
  const bogus = ["constructor", "toString", "__proto__", "hasOwnProperty", "", "ALLOW"] as unknown as Effect[];

  it.each(bogus)("treats unknown received effect %j as deny for a guarded agent", async (value) => {
    const e = evalEvent({ agent: "freedom/andrew", action: "read", effect: value });
    await onEvaluate(e, deps("VERIFIED"));
    expect(e.effect).toBe("deny");
  });

  it.each(bogus)("never loosens an unknown effect %j for a non-Freedom agent", async (value) => {
    const e = evalEvent({ agent: "other", action: "read", effect: value });
    await onEvaluate(e, deps("VERIFIED"));
    expect(e.effect).toBe(value);
  });

  it.each(bogus)("denies unknown effect %j when identity is unconfirmed", async (value) => {
    const e = evalEvent({ action: "read", effect: value });
    await onEvaluate(e, deps("VERIFIED"));
    expect(e.effect).toBe("deny"); // permission v2: an unconfirmed identity with an unreadable effect fails closed
  });

  it.each([null, undefined, 42, "x", []] as unknown[])("onExecuteBefore rejects malformed event %j with GUARD_BLOCKED", async (bad) => {
    const err = await expectBlocked(onExecuteBefore(bad as ExecuteBeforeEvent, deps("VERIFIED")));
    expect(err.code).toBe("GUARD_BLOCKED");
  });
});

// ---------------------------------------------------------------------------------------------
// Permission architecture v2: owner restrictions, unknown effects, observation
// ---------------------------------------------------------------------------------------------

const policyOf = (agents: Record<string, Record<string, string>>, observe = false): PermissionPolicy => {
  const r = parsePermissionPolicy({
    agents: Object.fromEntries(Object.entries(agents).map(([id, capabilities]) => [id, { capabilities }])),
    observe,
  });
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const withPolicy = (policy: PermissionPolicy, observe?: GuardDeps["observe"], state: AgentState = "VERIFIED"): GuardDeps => ({
  ...deps(state),
  policy,
  observe,
});

describe("owner restrictions", () => {
  it("passes the default policy source into tool decisions", async () => {
    const kiraPolicy = DEFAULT_PERMISSION_POLICY.agents["freedom/kira"]!;
    const policy: PermissionPolicy = {
      ...DEFAULT_PERMISSION_POLICY,
      agents: {
        ...DEFAULT_PERMISSION_POLICY.agents,
        "freedom/kira": {
          ...kiraPolicy,
          rules: [...kiraPolicy.rules, { action: "custom_tool", resource: "*", effect: "allow" }],
        },
      },
    };
    await expectBlocked(onExecuteBefore(execEvent("custom_tool", "freedom/kira"), { ...deps(), policy }));
  });

  it("owner restricts native evaluate and direct tool", async () => {
    const policy = policyOf({
      "freedom/kira": { "filesystem.edit": "ask" },
      "freedom/andrew": { "skill.load": "deny" },
      "freedom/meyrin": { "filesystem.search": "deny" },
    });
    const d = withPolicy(policy);
    const kiraEdit = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" });
    await onEvaluate(kiraEdit, d);
    expect(kiraEdit.effect).toBe("ask");
    for (const e of ["ask", "deny"] as const) {
      const ev = evalEvent({ agent: "freedom/kira", action: "edit", effect: e });
      await onEvaluate(ev, d);
      expect(ev.effect).toBe(e);
    }
    const shell = evalEvent({ agent: "freedom/kira", action: "shell", effect: "allow" });
    await onEvaluate(shell, d);
    expect([shell.effect, shell.message]).toEqual(["ask", "Freedom: freedom/kira requires approval for shell"]);

    const skill = evalEvent({ agent: "freedom/andrew", action: "skill", effect: "allow" });
    await onEvaluate(skill, d);
    expect(skill.effect).toBe("deny");
    await expectBlocked(onExecuteBefore(execEvent("skill", "freedom/andrew"), d));
    await expect(onExecuteBefore(execEvent("read", "freedom/andrew"), d)).resolves.toBeUndefined();

    for (const action of ["glob", "grep"]) {
      const ev = evalEvent({ agent: "freedom/meyrin", action, effect: "allow" });
      await onEvaluate(ev, d);
      expect(ev.effect).toBe("deny");
      await expectBlocked(onExecuteBefore(execEvent(action, "freedom/meyrin"), d));
    }
    await expect(onExecuteBefore(execEvent("edit", "freedom/kira"), d)).resolves.toBeUndefined();
    await expect(onExecuteBefore(execEvent("shell", "freedom/kira"), d)).resolves.toBeUndefined();

    const denied = withPolicy(policyOf({ "freedom/kira": { "filesystem.edit": "deny" } }));
    for (const tool of ["edit", "write", "patch"]) await expectBlocked(onExecuteBefore(execEvent(tool, "freedom/kira"), denied));
  });

  it("resolved session identity uses same policy", async () => {
    const policy = policyOf({ "freedom/kira": { "filesystem.edit": "ask" } });
    const ev = evalEvent({ action: "edit", effect: "allow" });
    await onEvaluate(ev, { ...withPolicy(policy), sessionAgent: async () => sessionWith("freedom/kira") });
    expect(ev.effect).toBe("ask");
  });

  it("owner policy not applied to disposed collisions and non-Freedom", async () => {
    const policy = policyOf({ "freedom/kira": { "filesystem.edit": "deny" } });
    const collided = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" });
    await onEvaluate(collided, withPolicy(policy, undefined, "COLLIDED_DISPOSED"));
    expect(collided.effect).toBe("allow");
    await expect(onExecuteBefore(execEvent("edit", "freedom/kira"), withPolicy(policy, undefined, "COLLIDED_DISPOSED"))).resolves.toBeUndefined();
    const other = evalEvent({ agent: "other", action: "edit", effect: "allow" });
    await onEvaluate(other, withPolicy(policy));
    expect(other.effect).toBe("allow");
  });

  it("all guarded registry states retain restriction", async () => {
    const policy = policyOf({ "freedom/kira": { "filesystem.edit": "ask" } });
    for (const state of STATES.filter((x) => x !== "COLLIDED_DISPOSED")) {
      const ev = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" });
      await onEvaluate(ev, withPolicy(policy, undefined, state));
      expect(ev.effect).toBe("ask");
    }
  });

  it("a throwing state lookup keeps the restriction (fail-closed)", async () => {
    const policy = policyOf({ "freedom/kira": { "filesystem.edit": "ask" } });
    const ev = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" });
    await onEvaluate(ev, {
      ...withPolicy(policy),
      state: () => {
        throw new Error("x");
      },
    });
    expect(ev.effect).toBe("ask");
  });
});

describe("observation", () => {
  const record = () => {
    const seen: [Decision, boolean][] = [];
    return { seen, observe: (d: Decision, applied: boolean) => void seen.push([d, applied]) };
  };
  const policy = policyOf({ "freedom/kira": { "filesystem.edit": "ask" } }, true);

  it("observation safe and cannot change effect", async () => {
    const { seen, observe } = record();
    const ev = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow", resources: ["/secret/path"], metadata: { token: "s3cret" } });
    await onEvaluate(ev, withPolicy(policy, observe));
    expect(ev.effect).toBe("ask");
    expect(seen).toHaveLength(1);
    const [decision, applied] = seen[0]!;
    expect(applied).toBe(true);
    expect([decision.reason, decision.disposition, decision.freedom_decision, decision.final_host_effect]).toEqual([
      "PROFILE_CEILING",
      "TIGHTEN",
      "ask",
      "UNKNOWN",
    ]);
    expect(JSON.stringify(decision)).not.toMatch(/secret|s3cret|ses_1/);

    seen.length = 0;
    await onEvaluate(evalEvent({ agent: "freedom/kira", action: "read", effect: "allow" }), withPolicy(policy, observe));
    await onEvaluate(evalEvent({ agent: "other", action: "edit", effect: "allow" }), withPolicy(policy, observe));
    expect(seen).toHaveLength(0);

    const thrower = withPolicy(policy, () => {
      throw new Error("observer");
    });
    const ev2 = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" });
    await onEvaluate(ev2, thrower);
    expect(ev2.effect).toBe("ask");
    await expectBlocked(onExecuteBefore(execEvent("execute", "freedom/kira"), thrower));
  });

  it("emits the evaluated event and applied decision together as test evidence", async () => {
    const observations: Array<{ correlationID: string; event: unknown; decision: unknown; applied: boolean }> = [];
    const ev = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" });
    await onEvaluate(ev, {
      ...withPolicy(policy),
      onEvaluateObservation: (observation) => observations.push(observation),
    });
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      event: ev,
      decision: { stage: "evaluate", agent: "freedom/kira", freedom_decision: "ask" },
      applied: true,
    });
    expect(observations[0]?.correlationID).toEqual(expect.any(String));
    expect(Object.isFrozen(observations[0])).toBe(true);
    expect(Object.isFrozen(observations[0]?.event)).toBe(true);
  });

  it("frozen event reports applied=false", async () => {
    const { seen, observe } = record();
    const ev = Object.freeze(evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" }));
    await expect(onEvaluate(ev, withPolicy(policy, observe))).resolves.toBeUndefined();
    expect(ev.effect).toBe("allow");
    expect(seen).toHaveLength(1);
    expect(seen[0]![1]).toBe(false);
  });

  it("execute.before block is observed once with applied=true", async () => {
    const { seen, observe } = record();
    const err = await expectBlocked(onExecuteBefore(execEvent("webfetch", "freedom/kira"), withPolicy(policy, observe)));
    expect(err.message).toBe("FREEDOM_GUARD_BLOCKED: freedom/kira may not use tool webfetch");
    expect(seen).toHaveLength(1);
    expect([seen[0]![0].stage, seen[0]![0].disposition, seen[0]![1]]).toEqual(["execute.before", "BLOCK", true]);
    seen.length = 0;
    await onExecuteBefore(execEvent("read", "freedom/kira"), withPolicy(policy, observe));
    expect(seen).toHaveLength(0);
  });

  it("effect applied when message setter throws", async () => {
    const { seen, observe } = record();
    const ev = evalEvent({ agent: "freedom/kira", action: "shell", effect: "allow" });
    Object.defineProperty(ev, "message", {
      configurable: true,
      get: () => undefined,
      set: () => {
        throw new Error("no message");
      },
    });
    await expect(onEvaluate(ev, withPolicy(DEFAULT_PERMISSION_POLICY, observe))).resolves.toBeUndefined();
    expect(ev.effect).toBe("ask");
    expect(seen).toHaveLength(1);
    expect([seen[0]![0].freedom_decision, seen[0]![0].final_host_effect, seen[0]![1]]).toEqual(["ask", "UNKNOWN", true]);

    const throwing = withPolicy(DEFAULT_PERMISSION_POLICY, () => {
      throw new Error("observer");
    });
    const ev2 = evalEvent({ agent: "freedom/kira", action: "shell", effect: "allow" });
    Object.defineProperty(ev2, "message", {
      configurable: true,
      get: () => undefined,
      set: () => {
        throw new Error("x");
      },
    });
    await onEvaluate(ev2, throwing);
    expect(ev2.effect).toBe("ask");
  });

  it("installGuard wires the same policy and observer", async () => {
    const { seen, observe } = record();
    let evaluate: ((e: EvaluateEvent) => Promise<void>) | undefined;
    const port = {
      permissionHook: async (cb: (e: EvaluateEvent) => Promise<void>): Promise<NativeRegistration> => {
        evaluate = cb;
        return { dispose: async () => {} };
      },
      toolHook: async (): Promise<NativeRegistration> => ({ dispose: async () => {} }),
      sessionAgent: async (): Promise<SessionAgentRead> => ({ ok: false, reason: "none" }),
    };
    const installed = await installGuard(port, { state: () => "VERIFIED" }, policy, observe);
    expect(installed.ok).toBe(true);
    const ev = evalEvent({ agent: "freedom/kira", action: "edit", effect: "allow" });
    await evaluate!(ev);
    expect(ev.effect).toBe("ask");
    expect(seen).toHaveLength(1);
  });
});

describe("research.fetch guard (Erica, enabled)", () => {
  const A = "https://docs.freedom.test/";
  const fetchPolicy = (() => {
    const r = parsePermissionPolicy({ enable: { "freedom/erica": { "research.fetch": { allow: [A] } } } });
    if (!r.ok) throw new Error(r.error);
    return r.policy;
  })();
  const ev = (effect: Effect, resources: unknown, agent = "freedom/erica"): EvaluateEvent =>
    ({ sessionID: "ses_1", agent, action: "webfetch", resources, effect }) as EvaluateEvent;
  const tool = (url: unknown, agent = "freedom/erica", codemode = false): ExecuteBeforeEvent =>
    ({ tool: "webfetch", agent, codemode, sessionID: "ses_1", messageID: "m", id: "c", input: { url } }) as ExecuteBeforeEvent;

  it("evaluate: allowed URL stays allow; outside URL becomes deny with a URL-free message", async () => {
    const e1 = ev("allow", [`${A}next/`]);
    await onEvaluate(e1, withPolicy(fetchPolicy));
    expect(e1.effect).toBe("allow");
    const e2 = ev("allow", ["https://evil.test/secret-path/"]);
    await onEvaluate(e2, withPolicy(fetchPolicy));
    expect(e2.effect).toBe("deny");
    expect(e2.message).toBe("Freedom: freedom/erica may not webfetch");
    expect(String(e2.message)).not.toMatch(/evil|secret/);
  });

  it("evaluate: a received ask becomes deny even inside the allowlist; an unreadable resource list is not allowed", async () => {
    const e1 = ev("ask", [`${A}next/`]);
    await onEvaluate(e1, withPolicy(fetchPolicy));
    expect(e1.effect).toBe("deny");
    const e2 = { sessionID: "s", agent: "freedom/erica", action: "webfetch", effect: "allow" } as EvaluateEvent;
    Object.defineProperty(e2, "resources", { get() { throw new Error("boom"); } });
    await onEvaluate(e2, withPolicy(fetchPolicy));
    expect(e2.effect).toBe("deny");
  });

  it("evaluate: another agent and a disabled Erica are denied; a non-Freedom agent is untouched", async () => {
    for (const [agent, policy] of [["freedom/kira", fetchPolicy], ["freedom/erica", DEFAULT_PERMISSION_POLICY]] as const) {
      const e = ev("allow", [`${A}`], agent);
      await onEvaluate(e, withPolicy(policy));
      expect(e.effect).toBe("deny");
    }
    const other = ev("allow", ["https://evil.test/"], "build");
    await onEvaluate(other, withPolicy(fetchPolicy));
    expect(other.effect).toBe("allow");
  });

  it("execute.before: blocks outside URLs and Code Mode without echoing the URL; passes an allowed one", async () => {
    await expect(onExecuteBefore(tool(`${A}next/#sec`), withPolicy(fetchPolicy))).resolves.toBeUndefined();
    const err = await expectBlocked(onExecuteBefore(tool("https://evil.test/leak/"), withPolicy(fetchPolicy)));
    expect(err.message).toBe("FREEDOM_GUARD_BLOCKED: freedom/erica may not use tool webfetch");
    await expectBlocked(onExecuteBefore(tool(`${A}x`, "freedom/erica", true), withPolicy(fetchPolicy)));
    await expectBlocked(onExecuteBefore(tool(`${A}x?q=1`), withPolicy(fetchPolicy)));
    await expectBlocked(onExecuteBefore(tool(`${A}x`, "freedom/kira"), withPolicy(fetchPolicy)));
    await expectBlocked(onExecuteBefore(tool(`${A}x`), withPolicy(DEFAULT_PERMISSION_POLICY)));
  });

  it("observes a RESOURCE_NOT_ALLOWED and an ASK_NOT_SUPPORTED decision", async () => {
    const seen: Decision[] = [];
    const d = withPolicy(fetchPolicy, (x) => void seen.push(x));
    await onEvaluate(ev("allow", ["https://evil.test/"]), d);
    await onEvaluate(ev("ask", [`${A}x`]), d);
    expect(seen.map((x) => [x.key_class, x.reason])).toEqual([
      ["NATIVE_ASSERTING", "RESOURCE_NOT_ALLOWED"],
      ["NATIVE_ASSERTING", "ASK_NOT_SUPPORTED"],
    ]);
  });

  it("requires a verified Erica registry state for evaluate and execute.before", async () => {
    for (const state of STATES.filter((state) => state !== "VERIFIED" && state !== "COLLIDED_DISPOSED")) {
      const d = withPolicy(fetchPolicy, undefined, state);
      const evaluate = ev("allow", [`${A}next/`]);

      await onEvaluate(evaluate, d);
      expect(evaluate.effect, `evaluate with ${state}`).toBe("deny");
      await expectBlocked(onExecuteBefore(tool(`${A}next/`), d));
    }
  });

  it("fails closed when registry state lookup throws", async () => {
    const d = { ...withPolicy(fetchPolicy), state: () => { throw new Error("registry unavailable"); } };
    const evaluate = ev("allow", [`${A}next/`]);

    await onEvaluate(evaluate, d);
    expect(evaluate.effect).toBe("deny");
    await expectBlocked(onExecuteBefore(tool(`${A}next/`), d));
  });

  it("stops allowing after a verified registry becomes UNKNOWN, without loosening native deny", async () => {
    let state: AgentState = "VERIFIED";
    const d = { ...withPolicy(fetchPolicy), state: () => state };
    const allowed = ev("allow", [`${A}next/`]);
    await onEvaluate(allowed, d);
    expect(allowed.effect).toBe("allow");

    state = "UNKNOWN";
    const lost = ev("allow", [`${A}next/`]);
    await onEvaluate(lost, d);
    expect(lost.effect).toBe("deny");
    await expectBlocked(onExecuteBefore(tool(`${A}next/`), d));

    const nativeDeny = ev("deny", [`${A}next/`]);
    await onEvaluate(nativeDeny, d);
    expect(nativeDeny.effect).toBe("deny");
  });
});
