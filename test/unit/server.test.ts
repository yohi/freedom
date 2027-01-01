import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import plugin, { setup } from "../../src/server.js";
import { AGENT_SPECS } from "../../src/agents/catalog.js";

type Fail = {
  /** Registration rejects. */
  permissionHook?: boolean;
  toolHook?: boolean;
  /** 1-based index of the agent.transform call that rejects. */
  agentTransform?: number;
  /** Dispose rejects. */
  permissionDispose?: boolean;
  toolDispose?: boolean;
  /** 1-based agent registration indexes whose dispose rejects. */
  agentDispose?: number[];
  /** Agent disposes resolve only after this many macrotasks (to prove hooks wait for them). */
  agentDisposeDelay?: number;
};

/** Fake plugin ctx that records every registration and disposal, in order. */
function makeCtx(options: unknown, fail: Fail = {}) {
  const calls = { agentTransform: 0, toolTransform: 0, agentGet: 0, permissionHooks: [] as string[], toolHooks: [] as string[], other: [] as string[], transforms: [] as ((editor: unknown) => void)[], evaluate: undefined as undefined | ((e: any) => Promise<void>), execBefore: undefined as undefined | ((e: any) => Promise<void>) };
  const order: string[] = [];
  const disposed: string[] = [];
  const disposeCalls: Record<string, number> = {};
  const reg = (label: string, rejects = false, delay = 0) => ({
    dispose: async () => {
      disposeCalls[label] = (disposeCalls[label] ?? 0) + 1;
      for (let i = 0; i < delay; i++) await new Promise((r) => setTimeout(r, 0));
      order.push(`dispose:${label}`);
      if (rejects) throw new Error(`dispose ${label} failed`);
      disposed.push(label);
    },
  });
  const ctx = {
    options,
    agent: {
      transform: async (cb?: (editor: unknown) => void) => {
        if (cb) calls.transforms.push(cb);
        calls.agentTransform++;
        const n = calls.agentTransform;
        if (fail.agentTransform === n) throw new Error(`agent transform ${n} failed`);
        order.push(`register:agent#${n}`);
        return reg(`agent#${n}`, fail.agentDispose?.includes(n) ?? false, fail.agentDisposeDelay ?? 0);
      },
      get: async () => {
        calls.agentGet++;
        throw new Error("Agent not found");
      },
    },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }) },
    permission: {
      hook: async (name: string, cb?: (e: any) => Promise<void>) => {
        calls.evaluate = cb;
        if (fail.permissionHook) throw new Error("permission hook failed");
        calls.permissionHooks.push(name);
        order.push(`register:permission:${name}`);
        return reg(`permission:${name}`, fail.permissionDispose ?? false);
      },
    },
    tool: {
      transform: async () => {
        calls.toolTransform++;
        return reg("tool.transform");
      },
      hook: async (name: string, cb?: (e: any) => Promise<void>) => {
        calls.execBefore = cb;
        if (fail.toolHook) throw new Error("hook failed");
        calls.toolHooks.push(name);
        order.push(`register:tool:${name}`);
        return reg(`tool:${name}`, fail.toolDispose ?? false);
      },
    },
    session: new Proxy({}, { get: (_t, k: string) => () => (calls.other.push(`session.${k}`), Promise.reject(new Error("unused"))) }),
    worktree: new Proxy({}, { get: (_t, k: string) => () => (calls.other.push(`worktree.${k}`), Promise.reject(new Error("unused"))) }),
  };
  return { ctx: ctx as never, calls, disposed, order, disposeCalls };
}

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});
const logged = (spy: ReturnType<typeof quiet>) => spy.mock.calls.map((c) => String(c[0]));
const GUARD = ["permission:evaluate", "tool:execute.before"];
const AGENTS = AGENT_SPECS.map((_s, i) => `agent#${i + 1}`);
const indexOf = (order: string[], entry: string) => {
  const i = order.indexOf(entry);
  expect(i, `${entry} in ${order.join(", ")}`).toBeGreaterThanOrEqual(0);
  return i;
};

describe("plugin entry", () => {
  it("is Plugin.define({ id: freedom, setup })", () => {
    expect(plugin.id).toBe("freedom");
    expect(typeof plugin.setup).toBe("function");
  });

  it("invalid options registers nothing", async () => {
    const spy = quiet();
    for (const bad of [{ bogus: 1 }, "x", [], null, { allowedDirectories: "nope" }, { allowedDirectories: ["rel"] }]) {
      const { ctx, calls, disposed } = makeCtx(bad);
      const cleanup = await setup(ctx);
      expect(calls.agentTransform).toBe(0);
      expect(calls.toolTransform).toBe(0);
      expect(calls.permissionHooks).toEqual([]);
      expect(calls.toolHooks).toEqual([]);
      expect(calls.other).toEqual([]);
      await cleanup?.();
      expect(disposed).toEqual([]);
    }
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("the worktree opt-in adds the after hook and the project subscription, and only then", async () => {
    const worktree = { projects: [{ root: "/p", directory: ".w" }], plugins: [{ type: "local", path: "/x" }] };
    for (const grant of [false, true]) {
      const { ctx, calls, disposed } = makeCtx({ policy: { version: 3, agents: { "freedom/murrue": grant ? { worktree } : {} } } });
      const types: string[] = [];
      const signals: AbortSignal[] = [];
      Object.assign(ctx as object, {
        app: { version: "2.5.1" }, location: { directory: "/p", project: { id: "x", directory: "/p", canonical: "/p" } },
        event: { subscribe: (o: { types: string[]; signal: AbortSignal }) => { types.push(...o.types); signals.push(o.signal); return { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }; } },
      });
      const cleanup = await setup(ctx);
      expect(calls.toolHooks).toEqual(grant ? ["execute.before", "execute.after"] : ["execute.before"]);
      expect(types).toEqual(grant ? ["project.updated", "agent.updated"] : ["agent.updated"]);
      await cleanup();
      expect(disposed.filter((d) => d.startsWith("tool:"))).toEqual(calls.toolHooks.map((h) => `tool:${h}`));
      expect(signals.every((s) => s.aborted)).toBe(true);
    }
  });

  it("an unreadable Location with the opt-in registers nothing and does not reject", async () => {
    const spy = quiet();
    const { ctx, calls } = makeCtx({ policy: { version: 3, agents: { "freedom/murrue": { worktree: { projects: [{ root: "/p", directory: ".w" }], plugins: [{ type: "local", path: "/x" }] } } } } });
    await setup(ctx); // no app, no location
    expect([calls.agentTransform, calls.permissionHooks, calls.toolHooks]).toEqual([0, [], []]);
    spy.mockRestore();
  });

  it("valid options registers agents and guard hooks, and no tool", async () => {
    const { ctx, calls } = makeCtx(undefined);
    await setup(ctx);
    expect(calls.agentTransform).toBe(AGENT_SPECS.length);
    expect(calls.permissionHooks).toEqual(["evaluate"]);
    expect(calls.toolHooks).toEqual(["execute.before"]);
    expect(calls.toolTransform).toBe(0);
  });

  it("both guard hooks are registered before any Freedom agent, and setup reads no agent", async () => {
    const { ctx, calls, order } = makeCtx({});
    await setup(ctx);
    expect(order).toEqual([...GUARD.map((g) => `register:${g}`), ...AGENTS.map((a) => `register:${a}`)]);
    expect(calls.agentGet).toBe(0);
  });

  it("cleanup disposes every registration, agents before guard hooks (even when agent disposal is slow)", async () => {
    const { ctx, calls, disposed, order } = makeCtx({}, { agentDisposeDelay: 3 });
    const cleanup = await setup(ctx);
    expect(disposed).toEqual([]);
    await cleanup?.();
    expect(disposed).toHaveLength(calls.agentTransform + 2);
    const lastAgent = Math.max(...AGENTS.map((a) => indexOf(order, `dispose:${a}`)));
    for (const g of GUARD) expect(indexOf(order, `dispose:${g}`)).toBeGreaterThan(lastAgent);
  });

  it("cleanup called again (sequentially or concurrently) disposes nothing twice", async () => {
    const { ctx, disposeCalls } = makeCtx({}, { agentDisposeDelay: 2 });
    const cleanup = await setup(ctx);
    await Promise.all([cleanup(), cleanup()]);
    await cleanup();
    expect(Object.values(disposeCalls).every((n) => n === 1)).toBe(true);
    expect(Object.keys(disposeCalls).sort()).toEqual([...AGENTS, ...GUARD].sort());
  });

  it("cleanup: an agent whose withdrawal is unconfirmed keeps the guard in place and is reported", async () => {
    const spy = quiet();
    const { ctx, disposed, disposeCalls } = makeCtx({}, { agentDispose: [2] });
    const cleanup = await setup(ctx);
    await cleanup();
    expect(disposed).toEqual(AGENTS.filter((a) => a !== "agent#2"));
    for (const g of GUARD) expect(disposeCalls[g]).toBeUndefined();
    expect(logged(spy).some((l) => l.includes("freedom/andrew") && l.includes("guard stays"))).toBe(true);
    await cleanup();
    expect(disposeCalls["agent#2"]).toBe(1); // no second dispose
    spy.mockRestore();
  });

  it("cleanup: a guard hook whose withdrawal fails is reported", async () => {
    const spy = quiet();
    const { ctx, disposed } = makeCtx({}, { toolDispose: true });
    const cleanup = await setup(ctx);
    await cleanup();
    expect(disposed).toEqual([...AGENTS, "permission:evaluate"]);
    expect(logged(spy).some((l) => l.includes("cleanup") && l.includes("guard hook"))).toBe(true);
    spy.mockRestore();
  });

  it("no option enables session preparation", async () => {
    const spy = quiet();
    const withDirs = makeCtx({ allowedDirectories: ["/"] });
    await setup(withDirs.ctx);
    expect(withDirs.calls.toolTransform).toBe(0);
    expect(withDirs.calls.toolHooks).toEqual(["execute.before"]);
    for (const key of ["enableSessionPreparation", "sessionPreparation", "prepare", "enablePrepare"]) {
      const { ctx, calls } = makeCtx({ [key]: true });
      await setup(ctx);
      expect(calls.agentTransform).toBe(0);
      expect(calls.toolTransform).toBe(0);
      expect(calls.permissionHooks).toEqual([]);
      expect(calls.toolHooks).toEqual([]);
    }
    spy.mockRestore();
  });

  it("permission (evaluate) hook registration fails: no Freedom agent and no other hook is registered", async () => {
    const spy = quiet();
    const { ctx, calls, disposed } = makeCtx({}, { permissionHook: true });
    const cleanup = await setup(ctx);
    expect(calls.agentTransform).toBe(0);
    expect(calls.toolHooks).toEqual([]);
    expect(disposed).toEqual([]);
    expect(logged(spy)).toContain("[freedom] setup failed, nothing registered: permission hook failed");
    await cleanup();
    expect(disposed).toEqual([]);
    spy.mockRestore();
  });

  it("execute.before hook registration fails: no Freedom agent is registered and the evaluate hook is withdrawn", async () => {
    const spy = quiet();
    const { ctx, calls, disposed, disposeCalls } = makeCtx({}, { toolHook: true });
    const cleanup = await setup(ctx);
    expect(calls.toolTransform).toBe(0);
    expect(calls.agentTransform).toBe(0);
    expect(disposed).toEqual(["permission:evaluate"]);
    expect(logged(spy)).toContain("[freedom] setup failed, nothing registered: hook failed");
    await cleanup();
    expect(disposeCalls["permission:evaluate"]).toBe(1); // no double dispose
    spy.mockRestore();
  });

  it("execute.before fails and the evaluate hook cannot be withdrawn: reported as residual, never as nothing registered", async () => {
    const spy = quiet();
    const { ctx, calls } = makeCtx({}, { toolHook: true, permissionDispose: true });
    await setup(ctx);
    expect(calls.agentTransform).toBe(0);
    const lines = logged(spy);
    expect(lines.some((l) => l.includes("nothing registered"))).toBe(false);
    expect(lines.some((l) => l.includes("setup failed") && l.includes("guard hook") && l.includes("could not be withdrawn"))).toBe(true);
    spy.mockRestore();
  });

  it("an agent registration fails part-way: registered agents are withdrawn first, then the guard; later agents are never registered", async () => {
    const spy = quiet();
    const { ctx, calls, disposed, order, disposeCalls } = makeCtx({}, { agentTransform: 2 });
    const cleanup = await setup(ctx);
    expect(calls.agentTransform).toBe(2);
    expect(disposed).toEqual(["agent#1", ...GUARD]);
    for (const g of GUARD) expect(indexOf(order, `dispose:${g}`)).toBeGreaterThan(indexOf(order, "dispose:agent#1"));
    expect(logged(spy)).toContain("[freedom] setup failed, nothing registered: agent registration failed for freedom/andrew");
    await cleanup();
    expect(Object.values(disposeCalls).every((n) => n === 1)).toBe(true);
    spy.mockRestore();
  });

  it("a new agent registration failure withdraws only prior registrations before the guard", async () => {
    const spy = quiet();
    const { ctx, calls, disposed, order, disposeCalls } = makeCtx({}, { agentTransform: 5, agentDisposeDelay: 3 });
    const cleanup = await setup(ctx);
    expect(calls.agentTransform).toBe(5);
    expect(disposed).toEqual([...AGENTS.slice(0, 4), ...GUARD]);
    expect(disposeCalls["agent#5"]).toBeUndefined();
    expect(disposeCalls["agent#6"]).toBeUndefined();
    const lastAgent = Math.max(...AGENTS.slice(0, 4).map((a) => indexOf(order, `dispose:${a}`)));
    for (const g of GUARD) expect(indexOf(order, `dispose:${g}`)).toBeGreaterThan(lastAgent);
    expect(logged(spy)).toContain("[freedom] setup failed, nothing registered: agent registration failed for freedom/cagalli");
    await cleanup();
    expect(Object.values(disposeCalls).every((n) => n === 1)).toBe(true);
    spy.mockRestore();
  });

  it("Mu registration failure withdraws six prior agents before guard", async () => {
    const spy = quiet();
    const { ctx, calls, disposed, order, disposeCalls } = makeCtx({}, { agentTransform: 7, agentDisposeDelay: 3 });
    const cleanup = await setup(ctx);
    expect(calls.agentTransform).toBe(7);
    expect(disposed).toEqual([...AGENTS.slice(0, 6), ...GUARD]);
    expect(disposeCalls["agent#7"]).toBeUndefined();
    expect(disposeCalls["agent#8"]).toBeUndefined();
    const lastAgent = Math.max(...AGENTS.slice(0, 6).map((a) => indexOf(order, `dispose:${a}`)));
    for (const g of GUARD) expect(indexOf(order, `dispose:${g}`)).toBeGreaterThan(lastAgent);
    expect(logged(spy)).toContain("[freedom] setup failed, nothing registered: agent registration failed for freedom/mu");
    await cleanup();
    expect(Object.values(disposeCalls).every((n) => n === 1)).toBe(true);
    spy.mockRestore();
  });

  it.each([
    { agent: "Athrun", id: 6, idName: "freedom/athrun" },
    { agent: "Erica", id: 8, idName: "freedom/erica" },
  ])("unconfirmed $agent withdrawal leaves guard installed and is never retried", async ({ id, idName }) => {
    const spy = quiet();
    const { ctx, disposed, disposeCalls } = makeCtx({}, { agentDispose: [id] });
    const cleanup = await setup(ctx);
    await cleanup();
    expect(disposed).toEqual(AGENTS.filter((a) => a !== `agent#${id}`));
    for (const g of GUARD) expect(disposeCalls[g]).toBeUndefined();
    expect(logged(spy).some((l) => l.includes(idName) && l.includes("guard stays"))).toBe(true);
    await cleanup();
    expect(disposeCalls[`agent#${id}`]).toBe(1);
    for (const g of GUARD) expect(disposeCalls[g]).toBeUndefined();
    spy.mockRestore();
  });

  it("an agent registration fails and a registered agent cannot be withdrawn: the guard stays and the residual agent is reported", async () => {
    const spy = quiet();
    const { ctx, disposed, disposeCalls } = makeCtx({}, { agentTransform: 3, agentDispose: [1] });
    const cleanup = await setup(ctx);
    expect(disposed).toEqual(["agent#2"]);
    for (const g of GUARD) expect(disposeCalls[g]).toBeUndefined();
    const lines = logged(spy);
    expect(lines.some((l) => l.includes("nothing registered"))).toBe(false);
    expect(lines.some((l) => l.includes("setup failed") && l.includes("freedom/kira") && l.includes("guard stays"))).toBe(true);
    await cleanup();
    for (const g of GUARD) expect(disposeCalls[g]).toBeUndefined();
    expect(disposeCalls["agent#1"]).toBe(1);
    spy.mockRestore();
  });

  it("an agent registration fails and a guard hook cannot be withdrawn: no agent remains, the residual hook is reported", async () => {
    const spy = quiet();
    const { ctx, disposed } = makeCtx({}, { agentTransform: 1, permissionDispose: true });
    await setup(ctx);
    expect(disposed).toEqual(["tool:execute.before"]);
    const lines = logged(spy);
    expect(lines.some((l) => l.includes("nothing registered"))).toBe(false);
    expect(lines.some((l) => l.includes("setup failed") && l.includes("guard hook") && l.includes("could not be withdrawn"))).toBe(true);
    spy.mockRestore();
  });

  it("setup never rejects into the host, whatever fails", async () => {
    const spy = quiet();
    const cases: Fail[] = [
      { permissionHook: true },
      { toolHook: true, permissionDispose: true },
      { agentTransform: 1, agentDispose: [], toolDispose: true },
      { agentTransform: 2, agentDispose: [1] },
    ];
    for (const fail of cases) await expect(setup(makeCtx({}, fail).ctx)).resolves.toBeTypeOf("function");
    spy.mockRestore();
  });
});

// ---------------------------------------------------------------------------------------------
// Permission architecture v2
// ---------------------------------------------------------------------------------------------

const POLICY = {
  agents: {
    "freedom/kira": { capabilities: { "filesystem.edit": "ask" } },
    "freedom/andrew": { capabilities: { "skill.load": "deny" } },
  },
};

describe("permissions option", () => {
  it("invalid permissions register no guard and no agent", async () => {
    const spy = quiet();
    const bads = [
      { permissions: { agents: { "freedom/erica": { capabilities: { "filesystem.edit": "allow" } } } } },
      { permissions: { agents: { "freedom/kira": { capabilities: { "shell.execute": "allow" } } } } },
      { permissions: { unknown: 1 } },
      { permissions: null },
      { permissions: [] },
      { allowedDirectories: [], permissions: { observe: "yes" } },
    ];
    for (const bad of bads) {
      const { ctx, calls, disposed } = makeCtx(bad);
      const cleanup = await setup(ctx);
      expect(calls.agentTransform).toBe(0);
      expect(calls.permissionHooks).toEqual([]);
      expect(calls.toolHooks).toEqual([]);
      await cleanup();
      expect(disposed).toEqual([]);
    }
    expect(logged(spy).every((l) => !/erica|shell\.execute/.test(l))).toBe(true);
    spy.mockRestore();
  });

  it("valid allowedDirectories with permissions still succeeds", async () => {
    const { ctx, calls } = makeCtx({ allowedDirectories: ["/"], permissions: POLICY });
    await setup(ctx);
    expect(calls.agentTransform).toBe(AGENT_SPECS.length);
  });

  it("the native projection and the guard use the same restriction", async () => {
    const { ctx, calls } = makeCtx({ permissions: POLICY });
    await setup(ctx);
    const rulesOfFirst: { action: string; effect: string }[] = [];
    calls.transforms[0]!({
      get: () => undefined,
      update: (_id: string, fn: (a: { permissions?: typeof rulesOfFirst }) => void) => {
        const a: { permissions?: typeof rulesOfFirst } = {};
        fn(a);
        rulesOfFirst.push(...(a.permissions ?? []));
      },
    });
    expect(rulesOfFirst.at(-1)).toEqual({ action: "edit", resource: "*", effect: "ask" });
    const ev = { sessionID: "s", agent: "freedom/kira", action: "edit", resources: ["x"], effect: "allow" as string };
    await calls.evaluate!(ev);
    expect(ev.effect).toBe("ask");
    await expect(calls.execBefore!({ tool: "skill", agent: "freedom/andrew", codemode: false, sessionID: "s", messageID: "m", id: "c", input: {} })).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
  });

  it("observe false logs nothing extra", async () => {
    const spy = quiet();
    const { ctx, calls } = makeCtx({ permissions: POLICY });
    await setup(ctx);
    await calls.evaluate!({ sessionID: "s", agent: "freedom/kira", action: "edit", resources: ["x"], effect: "allow" });
    expect(logged(spy)).toEqual([]);
    spy.mockRestore();
  });

  it("observe true logs fixed-vocabulary JSON, 100 lines then one notice", async () => {
    const spy = quiet();
    const { ctx, calls } = makeCtx({ permissions: { ...POLICY, observe: true } });
    await setup(ctx);
    for (let i = 0; i < 105; i++) {
      await calls.evaluate!({ sessionID: "ses_SECRET", agent: "freedom/kira", action: "edit", resources: ["/secret/path"], metadata: { k: "s3cret" }, effect: "allow" });
    }
    const lines = logged(spy);
    expect(lines).toHaveLength(101);
    expect(lines[100]).toBe("[freedom] observation limit reached: further decisions are not logged");
    expect(lines.join("\n")).not.toMatch(/SECRET|secret|s3cret/);
    const first = JSON.parse(lines[0]!.replace("[freedom] ", "")) as Record<string, unknown>;
    expect(first).toMatchObject({ stage: "evaluate", agent: "freedom/kira", key_class: "NATIVE_ASSERTING", reason: "PROFILE_CEILING", disposition: "TIGHTEN", applied: true, final_host_effect: "UNKNOWN" });
    spy.mockRestore();
  });

  it("research.fetch observations use the fixed vocabulary and never log the URL", async () => {
    const spy = quiet();
    const enable = { "freedom/erica": { "research.fetch": { allow: ["https://docs.freedom.test/"] } } };
    const { ctx, calls } = makeCtx({ permissions: { enable, observe: true } });
    await setup(ctx);
    await calls.evaluate!({ sessionID: "s", agent: "freedom/erica", action: "webfetch", resources: ["https://evil.test/SECRETPATH"], effect: "allow" });
    await calls.evaluate!({ sessionID: "s", agent: "freedom/erica", action: "webfetch", resources: ["https://docs.freedom.test/x"], effect: "ask" });
    const lines = logged(spy);
    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).not.toMatch(/https|evil|SECRETPATH|docs\.freedom/);
    expect(lines.map((l) => (JSON.parse(l.replace("[freedom] ", "")) as { key_class: string; reason: string; applied: boolean }))).toEqual([
      expect.objectContaining({ key_class: "NATIVE_ASSERTING", reason: "AGENT_UNVERIFIED", applied: true }),
      expect.objectContaining({ key_class: "NATIVE_ASSERTING", reason: "ASK_NOT_SUPPORTED", applied: true }),
    ]);
    spy.mockRestore();
  });

  it("acceptance trace records an evaluate event and decision together only when opted in", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-server-trace-"));
    const home = path.join(root, "home");
    const traceFile = path.join(root, "rf-observations.jsonl");
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(root, ".freedom-run"), "");
    const previous = {
      home: process.env.HOME,
      autoUpdate: process.env.OPENCODE_DISABLE_AUTOUPDATE,
      trace: process.env.FREEDOM_ACCEPTANCE_TRACE,
    };
    process.env.HOME = home;
    process.env.OPENCODE_DISABLE_AUTOUPDATE = "1";
    process.env.FREEDOM_ACCEPTANCE_TRACE = traceFile;
    const spy = quiet();
    try {
      const enable = { "freedom/erica": { "research.fetch": { allow: ["https://docs.freedom.test/"] } } };
      const { ctx, calls } = makeCtx({ permissions: { enable, observe: true } });
      await setup(ctx);
      const event = {
        sessionID: "test-session",
        agent: "freedom/erica",
        action: "webfetch",
        resources: ["https://evil.test/private"],
        effect: "allow",
      };
      await calls.evaluate!(event);
      const traces = fs.readFileSync(traceFile, "utf8").trim().split("\n");
      expect(traces).toHaveLength(1);
      const trace = JSON.parse(traces[0]!) as {
        correlationID: string;
        event: { sessionID: string; resources: string[]; effect: string };
        decision: { key_class: string; freedom_decision: string; applied: boolean };
      };
      expect(trace.correlationID).toMatch(/^evaluate-\d+$/);
      expect(trace.event).toMatchObject({ sessionID: "test-session", resources: event.resources, effect: "deny" });
      expect(trace.decision).toMatchObject({ key_class: "NATIVE_ASSERTING", freedom_decision: "deny", applied: true });
      expect(fs.statSync(traceFile).mode & 0o077).toBe(0);
      const publicLog = logged(spy).filter((line) => line.startsWith("[freedom] {")).join("\n");
      expect(publicLog).toContain('"key_class":"NATIVE_ASSERTING"');
      expect(publicLog).not.toContain("evil.test");
    } finally {
      if (previous.home === undefined) delete process.env.HOME;
      else process.env.HOME = previous.home;
      if (previous.autoUpdate === undefined) delete process.env.OPENCODE_DISABLE_AUTOUPDATE;
      else process.env.OPENCODE_DISABLE_AUTOUPDATE = previous.autoUpdate;
      if (previous.trace === undefined) delete process.env.FREEDOM_ACCEPTANCE_TRACE;
      else process.env.FREEDOM_ACCEPTANCE_TRACE = previous.trace;
      spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("a throwing logger neither blocks nor changes a decision", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("log down");
    });
    const { ctx, calls } = makeCtx({ permissions: { ...POLICY, observe: true } });
    await setup(ctx);
    const ev = { sessionID: "s", agent: "freedom/kira", action: "edit", resources: ["x"], effect: "allow" as string };
    await expect(calls.evaluate!(ev)).resolves.toBeUndefined();
    expect(ev.effect).toBe("ask");
    await expect(calls.execBefore!({ tool: "webfetch", agent: "freedom/kira", codemode: false, sessionID: "s", messageID: "m", id: "c", input: {} })).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
    spy.mockRestore();
  });
});
