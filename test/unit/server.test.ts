import { describe, expect, it, vi } from "vitest";
import plugin, { setup } from "../../src/server.js";
import { AGENT_SPECS } from "../../src/agents/catalog.js";

/** Fake plugin ctx that records every registration and disposal. */
function makeCtx(options: unknown, opts: { failToolHook?: boolean } = {}) {
  const calls = { agentTransform: 0, toolTransform: 0, permissionHooks: [] as string[], toolHooks: [] as string[], other: [] as string[] };
  const disposed: string[] = [];
  const reg = (label: string) => ({ dispose: async () => void disposed.push(label) });
  const ctx = {
    options,
    agent: {
      transform: async () => {
        calls.agentTransform++;
        return reg(`agent#${calls.agentTransform}`);
      },
      get: async () => {
        throw new Error("Agent not found");
      },
    },
    event: { subscribe: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) }) },
    permission: {
      hook: async (name: string) => {
        calls.permissionHooks.push(name);
        return reg(`permission:${name}`);
      },
    },
    tool: {
      transform: async () => {
        calls.toolTransform++;
        return reg("tool.transform");
      },
      hook: async (name: string) => {
        if (opts.failToolHook) throw new Error("hook failed");
        calls.toolHooks.push(name);
        return reg(`tool:${name}`);
      },
    },
    session: new Proxy({}, { get: (_t, k: string) => () => (calls.other.push(`session.${k}`), Promise.reject(new Error("unused"))) }),
    worktree: new Proxy({}, { get: (_t, k: string) => () => (calls.other.push(`worktree.${k}`), Promise.reject(new Error("unused"))) }),
  };
  return { ctx: ctx as never, calls, disposed };
}

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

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

  it("valid options registers agents and guard hooks, and no tool", async () => {
    const { ctx, calls } = makeCtx(undefined);
    await setup(ctx);
    expect(calls.agentTransform).toBe(AGENT_SPECS.length);
    expect(calls.permissionHooks).toEqual(["evaluate"]);
    expect(calls.toolHooks).toEqual(["execute.before"]);
    expect(calls.toolTransform).toBe(0);
  });

  it("cleanup disposes every registration", async () => {
    const { ctx, calls, disposed } = makeCtx({});
    const cleanup = await setup(ctx);
    expect(disposed).toEqual([]);
    await cleanup?.();
    expect(disposed).toHaveLength(calls.agentTransform + 2);
    expect(disposed).toContain("permission:evaluate");
    expect(disposed).toContain("tool:execute.before");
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

  it("a failing registration step disposes what was registered and registers nothing", async () => {
    const spy = quiet();
    const { ctx, calls, disposed } = makeCtx({}, { failToolHook: true });
    const cleanup = await setup(ctx);
    expect(calls.toolTransform).toBe(0);
    expect(disposed).toContain("permission:evaluate");
    expect(disposed).toHaveLength(calls.agentTransform + 1);
    await cleanup?.();
    expect(disposed).toHaveLength(calls.agentTransform + 1); // no double dispose
    spy.mockRestore();
  });
});
