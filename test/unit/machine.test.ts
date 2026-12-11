import { describe, expect, it } from "vitest";
import { FreedomError } from "../../src/errors.js";
import {
  runPreparation,
  type AgentState,
  type Idleness,
  type PreparePorts,
  type PrepareResult,
  type SessionRead,
  type SessionView,
} from "../../src/prepare/machine.js";
import type { FsPort } from "../../src/options.js";

const DIRS = ["/", "/r", "/w", "/w/a", "/other"];
const fs: FsPort = {
  realpath: (p) => (DIRS.includes(p) ? p : undefined),
  isDirectory: (p) => DIRS.includes(p),
};

const CALLER = "ses_caller";
const CHILD = "ses_child";
const AGENT = "freedom/kira";
const DIR = "/w/a";

function child(over: Partial<SessionView> = {}): SessionView {
  return { id: CHILD, parentID: CALLER, agent: AGENT, directory: DIR, idleness: "IDLE", ...over };
}
const ok = (s: SessionView | undefined): SessionRead => ({ ok: true, session: s });

interface Setup {
  reads?: SessionRead[];
  state?: AgentState;
  mode?: string | null;
  createThrows?: boolean;
  moveThrows?: boolean;
  recordThrows?: boolean;
  removeThrows?: boolean;
  boundaryThrows?: boolean;
  statusThrows?: boolean;
  catalogThrows?: boolean;
  createId?: unknown;
}

function harness(s: Setup = {}) {
  const calls: string[] = [];
  const created: Record<string, unknown>[] = [];
  const removed: string[] = [];
  const statusCalls: string[] = [];
  const recorded: (PrepareResult & { createdAt: number })[] = [];
  const reads = s.reads ?? [ok(child())];
  let i = 0;
  const ports: PreparePorts = {
    async getSession() {
      calls.push("getSession");
      const r = reads[Math.min(i, reads.length - 1)]!;
      i++;
      return r;
    },
    async createChild(input) {
      calls.push("createChild");
      created.push(input as Record<string, unknown>);
      if (s.createThrows) throw new Error("boom create");
      return { id: ("createId" in s ? s.createId : CHILD) as string };
    },
    async move() {
      calls.push("move");
      if (s.moveThrows) throw new Error("boom move");
    },
    async remove(id) {
      calls.push("remove");
      removed.push(id);
      if (s.removeThrows) throw new Error("boom remove");
    },
    async record(r) {
      calls.push("record");
      recorded.push(r);
      if (s.recordThrows) throw new Error("boom record");
    },
    async boundaryInput(_callerID, directory) {
      if (s.boundaryThrows) throw new Error("boom boundary");
      return {
        directory,
        callerDirectory: "/r",
        canonicalDirectory: "/r",
        worktreeRoots: ["/w/a"],
        allowedDirectories: [],
      };
    },
    async agentStatus() {
      statusCalls.push("agentStatus");
      if (s.statusThrows) throw new Error("boom status");
      return { state: s.state ?? "VERIFIED", mode: s.mode === null ? undefined : (s.mode ?? "subagent") };
    },
    isCatalogAgent: (id) => {
      if (s.catalogThrows) throw new Error("boom catalog");
      return id.startsWith("freedom/");
    },
    fs,
    now: () => 1234,
  };
  return { ports, calls, statusCalls, created, removed, recorded };
}

const input = { callerID: CALLER, callerAgent: "build" as string | undefined, agent: AGENT, directory: DIR };

async function fail(h: ReturnType<typeof harness>, over: Partial<typeof input> = {}): Promise<FreedomError> {
  try {
    await runPreparation({ ...input, ...over }, h.ports);
  } catch (e) {
    expect(e).toBeInstanceOf(FreedomError);
    return e as FreedomError;
  }
  throw new Error("expected failure");
}

describe("runPreparation", () => {
  it("happy path calls create without location then move then get then record", async () => {
    const h = harness();
    const r = await runPreparation(input, h.ports);
    expect(h.calls).toEqual(["createChild", "move", "getSession", "record"]);
    expect(Object.keys(h.created[0]!).sort()).toEqual(["agent", "parentID", "title"]);
    expect(h.created[0]).not.toHaveProperty("location");
    expect(r).toEqual({ sessionID: CHILD, agent: AGENT, directory: DIR, parentID: CALLER });
    expect(h.recorded).toEqual([{ ...r, createdAt: 1234 }]);
  });

  it("uses the given title when present", async () => {
    const h = harness();
    await runPreparation({ ...input, title: "T" }, h.ports);
    expect(h.created[0]!.title).toBe("T");
  });

  describe("validation", () => {
    it("caller freedom agent", async () => {
      const h = harness();
      const e = await fail(h, { callerAgent: "freedom/andrew" });
      expect(e.code).toBe("CALLER_FORBIDDEN");
      expect(e.details.cleanup).toBe("none");
      expect(h.calls).toEqual([]);
    });
    it("caller undefined (UNIDENTIFIED)", async () => {
      const h = harness();
      const e = await fail(h, { callerAgent: undefined });
      expect(e.code).toBe("CALLER_FORBIDDEN");
      expect(h.calls).not.toContain("createChild");
    });
    it("agent not in catalog is AGENT_UNKNOWN", async () => {
      const h = harness();
      const e = await fail(h, { agent: "build" });
      expect(e.code).toBe("AGENT_UNKNOWN");
      expect(h.calls).toEqual([]);
      expect(h.statusCalls).toEqual([]);
    });
    it("agentStatus throwing is AGENT_UNAVAILABLE", async () => {
      const h = harness({ statusThrows: true });
      const e = await fail(h);
      expect(e.code).toBe("AGENT_UNAVAILABLE");
      expect(e.details.cleanup).toBe("none");
      expect(e.details.agent).toBe(AGENT);
      expect(String(e.details.reason)).toContain("boom status");
      expect(h.calls).toEqual([]);
      expect(h.statusCalls).toEqual(["agentStatus"]);
    });
    it("isCatalogAgent throwing fails closed as CALLER_FORBIDDEN", async () => {
      const h = harness({ catalogThrows: true });
      const e = await fail(h);
      expect(e.code).toBe("CALLER_FORBIDDEN");
      expect(e.details.cleanup).toBe("none");
      expect(h.calls).toEqual([]);
    });
    it("isCatalogAgent throwing for requested agent is AGENT_UNKNOWN", async () => {
      const h = harness();
      const orig = h.ports.isCatalogAgent;
      let n = 0;
      h.ports.isCatalogAgent = (id) => {
        if (++n === 2) throw new Error("boom catalog");
        return orig(id);
      };
      const e = await fail(h);
      expect(e.code).toBe("AGENT_UNKNOWN");
      expect(h.calls).toEqual([]);
    });
    it("VERIFIED with mode undefined is AGENT_NOT_SUBAGENT", async () => {
      const h = harness({ mode: null });
      expect((await fail(h)).code).toBe("AGENT_NOT_SUBAGENT");
      expect(h.calls).toEqual([]);
      expect(h.statusCalls).toEqual(["agentStatus"]);
    });
    it("agent MISSING", async () => {
      const h = harness({ state: "MISSING" });
      expect((await fail(h)).code).toBe("AGENT_UNKNOWN");
      expect(h.calls).toEqual([]);
      expect(h.statusCalls).toEqual(["agentStatus"]);
    });
    it("mode primary", async () => {
      const h = harness({ mode: "primary" });
      expect((await fail(h)).code).toBe("AGENT_NOT_SUBAGENT");
      expect(h.calls).toEqual([]);
      expect(h.statusCalls).toEqual(["agentStatus"]);
    });
    for (const st of ["UNKNOWN", "COLLIDED_PENDING", "COLLIDED_DISPOSED", "UNRESOLVED"] as const) {
      it(`state ${st} is AGENT_UNAVAILABLE`, async () => {
        const h = harness({ state: st, mode: "primary" });
        const e = await fail(h);
        expect(e.code).toBe("AGENT_UNAVAILABLE");
        expect(e.details.cleanup).toBe("none");
        expect(h.calls).toEqual([]);
      expect(h.statusCalls).toEqual(["agentStatus"]);
      });
    }
    it("boundary failure", async () => {
      const h = harness();
      const e = await fail(h, { directory: "/nope" });
      expect(e.code).toBe("DIR_NOT_FOUND");
      expect(e.details.cleanup).toBe("none");
      expect(h.calls).toEqual([]);
    });
    it("boundaryInput throwing fails closed", async () => {
      const h = harness({ boundaryThrows: true });
      const e = await fail(h);
      expect(e.code).toBe("DIR_NOT_ALLOWED");
      expect(String(e.details.reason)).toContain("boom boundary");
      expect(h.calls).toEqual([]);
    });
  });

  it("create throws", async () => {
    const h = harness({ createThrows: true });
    const e = await fail(h);
    expect(e.code).toBe("CREATE_FAILED");
    expect(e.details.cleanup).toBe("none");
    expect(e.details).not.toHaveProperty("sessionID");
    expect(h.calls).toEqual(["createChild"]);
  });

  for (const bad of [undefined, "", 42]) {
    it(`create with invalid id ${String(bad)} is CREATE_FAILED`, async () => {
      const h = harness({ createId: bad });
      const e = await fail(h);
      expect(e.code).toBe("CREATE_FAILED");
      expect(e.details.cleanup).toBe("none");
      expect(e.details).not.toHaveProperty("sessionID");
      expect(h.calls).toEqual(["createChild"]);
    });
  }

  it("move failure cleans up only own child", async () => {
    const h = harness({ moveThrows: true, reads: [ok(child()), ok(undefined)] });
    const e = await fail(h);
    expect(e.code).toBe("MOVE_FAILED");
    expect(e.details.cleanup).toBe("removed");
    expect(e.details.sessionID).toBe(CHILD);
    expect(h.removed).toEqual([CHILD]);
    expect(h.calls).toEqual(["createChild", "move", "getSession", "remove", "getSession"]);
  });

  describe("verify failures", () => {
    it("wrong directory removed", async () => {
      const h = harness({ reads: [ok(child({ directory: "/r" })), ok(child({ directory: "/r" })), ok(undefined)] });
      const e = await fail(h);
      expect(e.code).toBe("VERIFY_FAILED");
      expect(e.details.cleanup).toBe("removed");
      expect(h.removed).toEqual([CHILD]);
    });
    it("unresolvable directory fails", async () => {
      const h = harness({ reads: [ok(child({ directory: "/gone" })), ok(child({ directory: "/gone" })), ok(undefined)] });
      const e = await fail(h);
      expect(e.code).toBe("VERIFY_FAILED");
      expect(e.details.cleanup).toBe("removed");
    });
    it("wrong parent residual", async () => {
      const h = harness({ reads: [ok(child({ parentID: "other" }))] });
      const e = await fail(h);
      expect(e.code).toBe("VERIFY_FAILED");
      expect(e.details.cleanup).toBe("residual");
      expect(h.removed).toEqual([]);
    });
    it("wrong agent residual", async () => {
      const h = harness({ reads: [ok(child({ agent: "freedom/andrew" }))] });
      const e = await fail(h);
      expect(e.details.cleanup).toBe("residual");
      expect(h.removed).toEqual([]);
    });
    for (const idl of ["ACTIVE", "UNKNOWN"] as Idleness[]) {
      it(`idleness ${idl} residual`, async () => {
        const h = harness({ reads: [ok(child({ idleness: idl }))] });
        const e = await fail(h);
        expect(e.code).toBe("VERIFY_FAILED");
        expect(e.details.cleanup).toBe("residual");
        expect(h.removed).toEqual([]);
      });
    }
    it("read failure residual", async () => {
      const h = harness({ reads: [{ ok: false, reason: "nope" }] });
      const e = await fail(h);
      expect(e.code).toBe("VERIFY_FAILED");
      expect(e.details.cleanup).toBe("residual");
      expect(e.details.sessionID).toBe(CHILD);
      expect(h.removed).toEqual([]);
    });
  });

  it("registry write failure cleans up and returns no sessionID", async () => {
    const h = harness({ recordThrows: true, reads: [ok(child()), ok(child()), ok(undefined)] });
    const e = await fail(h);
    expect(e.code).toBe("REGISTRY_FAILED");
    expect(e.details.cleanup).toBe("removed");
    expect(h.removed).toEqual([CHILD]);
  });

  describe("cleanup", () => {
    it("leaves prompted child as residual", async () => {
      const h = harness({ moveThrows: true, reads: [ok(child({ idleness: "ACTIVE" }))] });
      const e = await fail(h);
      expect(e.code).toBe("MOVE_FAILED");
      expect(e.details.cleanup).toBe("residual");
      expect(h.removed).toEqual([]);
    });
    it("UNKNOWN idleness leaves residual", async () => {
      const h = harness({ moveThrows: true, reads: [ok(child({ idleness: "UNKNOWN" }))] });
      expect((await fail(h)).details.cleanup).toBe("residual");
      expect(h.removed).toEqual([]);
    });
    it("absent at re-read is residual", async () => {
      const h = harness({ moveThrows: true, reads: [ok(undefined)] });
      expect((await fail(h)).details.cleanup).toBe("residual");
      expect(h.removed).toEqual([]);
    });
    it("remove throws", async () => {
      const h = harness({ moveThrows: true, removeThrows: true });
      const e = await fail(h);
      expect(e.code).toBe("MOVE_FAILED");
      expect(e.details.cleanup).toBe("residual");
    });
    it("still present after remove", async () => {
      const h = harness({ moveThrows: true, reads: [ok(child())] });
      expect((await fail(h)).details.cleanup).toBe("residual");
      expect(h.removed).toEqual([CHILD]);
    });
    it("post-remove read fails", async () => {
      const h = harness({ moveThrows: true, reads: [ok(child()), { ok: false, reason: "x" }] });
      expect((await fail(h)).details.cleanup).toBe("residual");
    });
    it("only targets own child", async () => {
      const h = harness({ moveThrows: true, reads: [ok(child()), ok(undefined)] });
      await fail(h);
      expect(h.removed.every((id) => id === CHILD)).toBe(true);
    });
  });
});
