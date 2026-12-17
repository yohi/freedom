import { describe, expect, it } from "vitest";
import { AGENT_SPECS, markerFor, type AgentSpec } from "../../src/agents/catalog.js";
import { AgentRegistry } from "../../src/agents/register.js";
import { rulesFor, type Rule } from "../../src/guard/matrix.js";
import { nativeFetchRules } from "../../src/guard/fetch-url.js";
import { parseLegacyPermissions as parsePermissionPolicy } from "../../src/policy/legacy.js";
import type { ResolvedPolicy as PermissionPolicy } from "../../src/policy/types.js";
import { G3_CONFIRMED, createNativePort, type FreedomContext } from "../../src/native.js";

// ---------------------------------------------------------------------------------------------
// Fake ctx (shapes mirror @opencode/plugin 2.5.1 Promise API; see task-6a-report.md citations)
// ---------------------------------------------------------------------------------------------

type Info = {
  id: string;
  name?: string;
  description?: string;
  system?: string;
  mode: string;
  hidden?: boolean;
  model?: unknown;
  steps?: number;
  permissions: Rule[];
};

type Reg = { spec: string | undefined; cb: (editor: unknown) => void; disposed: boolean; disposeCalls: number };

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await tick();
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Editor modelled on core/src/agent.ts: update() creates Info.default(id) (primary, allow-all) when absent. */
function makeEditor(initial: Info[] = []) {
  const agents = new Map(initial.map((a) => [a.id, a]));
  let updates = 0;
  const editor = {
    list: () => [...agents.values()],
    get: (id: string) => agents.get(id),
    default: () => {},
    update: (id: string, fn: (a: Info) => void) => {
      updates++;
      const cur: Info = agents.get(id) ?? {
        id,
        name: id,
        mode: "primary",
        hidden: false,
        permissions: [{ action: "*", resource: "*", effect: "allow" }],
      };
      agents.set(id, cur);
      fn(cur);
    },
    remove: (id: string) => agents.delete(id),
  };
  return { editor, agents, updates: () => updates };
}

const freedomInfo = (s: AgentSpec): Info => {
  const { editor, agents } = makeEditor();
  editor.update(s.id, (a) => {
    a.description = s.description;
    a.mode = s.mode;
    a.system = s.system;
    a.permissions = rulesFor(s.role).map((r) => ({ ...r }));
  });
  return agents.get(s.id)!;
};

type AgentScript = (id: string, ctx: Fake) => Info | "absent" | Error | Promise<Info | "absent" | Error>;

class Fake {
  regs: Reg[] = [];
  getCalls: string[] = [];
  inFlight = 0;
  maxInFlight = 0;
  signal: AbortSignal | undefined;
  subscribeTypes: readonly string[] | undefined;
  disposeImpl: (reg: Reg) => Promise<void> = async () => {};
  /** Spec IDs whose `agent.transform` registration rejects. */
  transformFails = new Set<string>();
  transformCalls = 0;
  subscribeCalls = 0;
  private queue: unknown[] = [];
  /** Stream control: "open" (normal), "end" (ends cleanly), or an Error the stream rejects with. */
  private streamEnd: "open" | "end" | Error = "open";
  subscribeThrows: Error | undefined;
  private waiter: (() => void) | undefined;
  sessionCreateInputs: unknown[] = [];
  session: Record<string, (input: any) => Promise<unknown>> = {};
  worktreeList: (input: any) => Promise<unknown> = async () => [];

  constructor(public script: AgentScript) {}

  registrationFor(id: string): Reg | undefined {
    return this.regs.find((r) => r.spec === id);
  }

  emit(type = "agent.updated") {
    this.queue.push({ type, data: {} });
    this.waiter?.();
  }

  endStream(how: "end" | Error = "end") {
    this.streamEnd = how;
    this.waiter?.();
  }

  ctx(): FreedomContext {
    const self = this;
    const ctx = {
      agent: {
        transform: async (cb: (editor: unknown) => void) => {
          // Discover which spec this transform registers by running it on an empty editor.
          const probe = makeEditor();
          cb(probe.editor);
          self.transformCalls++;
          if (self.transformFails.has([...probe.agents.keys()][0]!)) throw new Error("transform failed");
          const reg: Reg = { spec: [...probe.agents.keys()][0], cb, disposed: false, disposeCalls: 0 };
          self.regs.push(reg);
          return {
            dispose: async () => {
              reg.disposeCalls++;
              await self.disposeImpl(reg);
              reg.disposed = true;
            },
          };
        },
        get: async (input: { agentID: string }) => {
          self.getCalls.push(input.agentID);
          self.inFlight++;
          self.maxInFlight = Math.max(self.maxInFlight, self.inFlight);
          try {
            const r = await self.script(input.agentID, self);
            if (r === "absent") throw new Error(`Agent not found: ${input.agentID}`);
            if (r instanceof Error) throw r;
            return { location: { directory: "/x" }, data: r };
          } finally {
            self.inFlight--;
          }
        },
      },
      event: {
        subscribe: (opts?: { types?: readonly string[]; signal?: AbortSignal }) => {
          self.subscribeCalls++;
          if (self.subscribeThrows) throw self.subscribeThrows;
          self.signal = opts?.signal;
          self.subscribeTypes = opts?.types;
          return {
            [Symbol.asyncIterator]() {
              return {
                next: async (): Promise<IteratorResult<unknown>> => {
                  for (;;) {
                    if (self.signal?.aborted) return { done: true, value: undefined };
                    if (self.queue.length > 0) return { done: false, value: self.queue.shift() };
                    if (self.streamEnd === "end") return { done: true, value: undefined };
                    if (self.streamEnd instanceof Error) throw self.streamEnd;
                    await new Promise<void>((r) => {
                      self.waiter = r;
                      self.signal?.addEventListener("abort", () => r(), { once: true });
                    });
                    self.waiter = undefined;
                  }
                },
                return: async () => ({ done: true as const, value: undefined }),
              };
            },
          };
        },
      },
      session: new Proxy(
        {},
        {
          get: (_t, key: string) => (input: any) => {
            if (key === "create") self.sessionCreateInputs.push(input);
            const fn = self.session[key];
            if (!fn) return Promise.reject(new Error(`no fake for session.${key}`));
            return fn(input);
          },
        },
      ),
      worktree: { list: (input: any) => self.worktreeList(input) },
    };
    return ctx as unknown as FreedomContext;
  }
}

const allGood: AgentScript = (id) => freedomInfo(AGENT_SPECS.find((s) => s.id === id)!);
const meyrin = AGENT_SPECS.find((s) => s.id === "freedom/meyrin")!;
const kira = AGENT_SPECS.find((s) => s.id === "freedom/kira")!;

/** Config-defined freedom/meyrin merged after the plugin transform (N4): config scalars win, permissions appended. */
const configMeyrin = (withFreedomRules: boolean): Info => ({
  id: meyrin.id,
  description: "user's own meyrin",
  system: "You are the user's meyrin.",
  mode: "all",
  permissions: [
    ...(withFreedomRules ? rulesFor(meyrin.role).map((r) => ({ ...r })) : []),
    { action: "edit", resource: "*", effect: "allow" },
  ],
});

/** meyrin collides until its registration is disposed; after that `after` decides what is seen. */
const collision =
  (after: (fake: Fake) => Info | "absent" | Error): AgentScript =>
  (id, fake) => {
    if (id !== meyrin.id) return allGood(id, fake);
    return fake.registrationFor(meyrin.id)?.disposed ? after(fake) : configMeyrin(true);
  };

async function setup(script: AgentScript) {
  const fake = new Fake(script);
  const ctx = fake.ctx();
  const registry = new AgentRegistry(createNativePort(ctx));
  await registry.register();
  return { fake, registry };
}

// ---------------------------------------------------------------------------------------------

describe("AgentRegistry registration", () => {
  it("registers one transform per spec", async () => {
    const { fake } = await setup(allGood);
    expect(fake.regs.map((r) => r.spec)).toEqual(AGENT_SPECS.map((s) => s.id));
    for (const s of AGENT_SPECS) {
      const { editor, agents } = makeEditor();
      fake.registrationFor(s.id)!.cb(editor);
      expect([...agents.keys()]).toEqual([s.id]);
      const a = agents.get(s.id)!;
      expect(a.mode).toBe(s.mode);
      expect(a.permissions).toEqual([...rulesFor(s.role)]); // full replacement of the default allow-all
      expect(a.system!.split("\n")[0]).toBe(markerFor(s));
      expect(a.system).toBe(s.system);
      expect(a.description).toBe(s.description);
      expect("model" in a).toBe(false);
    }
  });

  it("transform never overwrites existing id", async () => {
    const { fake } = await setup(allGood);
    for (const s of AGENT_SPECS) {
      const existing: Info = { id: s.id, description: "other", mode: "primary", permissions: [] };
      const ed = makeEditor([existing]);
      fake.registrationFor(s.id)!.cb(ed.editor);
      expect(ed.updates()).toBe(0);
      expect(ed.agents.get(s.id)).toEqual({ id: s.id, description: "other", mode: "primary", permissions: [] });
    }
  });

  it("initial state UNKNOWN before first recheck", async () => {
    const { fake, registry } = await setup(allGood);
    await flush();
    expect(fake.getCalls).toEqual([]); // nothing read during setup / before a trigger
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("UNKNOWN");
  });

  it("first state query triggers the first recheck (outside setup)", async () => {
    const { fake, registry } = await setup(allGood);
    expect(registry.state(kira.id)).toBe("UNKNOWN");
    await flush();
    expect(fake.getCalls.length).toBe(AGENT_SPECS.length);
    expect(registry.state(kira.id)).toBe("VERIFIED");
  });

  it("first agent.updated event triggers the first recheck", async () => {
    const { fake, registry } = await setup(allGood);
    expect(fake.subscribeTypes).toEqual(["agent.updated"]);
    fake.emit();
    await flush();
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("VERIFIED");
  });

  it("status awaits the first recheck and reports the read mode", async () => {
    const { registry } = await setup(allGood);
    expect(await registry.status(kira.id)).toEqual({ state: "VERIFIED", mode: "all" });
  });

  it("unknown id is UNKNOWN", async () => {
    const { registry } = await setup(allGood);
    await registry.recheck();
    expect(registry.state("freedom/nobody")).toBe("UNKNOWN");
  });
});

describe("AgentRegistry recheck", () => {
  it("recheck VERIFIED", async () => {
    const { registry } = await setup(allGood);
    await registry.recheck();
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("VERIFIED");
  });

  it("recheck MISSING when read ok and agent absent", async () => {
    const { registry } = await setup((id, f) => (id === kira.id ? "absent" : allGood(id, f)));
    await registry.recheck();
    expect(registry.state(kira.id)).toBe("MISSING");
    expect(registry.state(meyrin.id)).toBe("VERIFIED");
  });

  it("agent.get throws → UNKNOWN (distinct from MISSING)", async () => {
    const { registry } = await setup((id, f) => (id === kira.id ? new Error("connection reset") : allGood(id, f)));
    await registry.recheck();
    expect(registry.state(kira.id)).toBe("UNKNOWN");
    expect(await registry.status(kira.id)).toEqual({ state: "UNKNOWN" });
  });

  it("malformed agent.get payload → UNKNOWN", async () => {
    const { registry } = await setup((id, f) =>
      id === kira.id ? ({ id: "freedom/other", mode: "subagent", permissions: [] } as Info) : allGood(id, f),
    );
    await registry.recheck();
    expect(registry.state(kira.id)).toBe("UNKNOWN");
  });

  it("previously VERIFIED becomes UNKNOWN on a failed read", async () => {
    let fail = false;
    const { registry } = await setup((id, f) => (fail ? new Error("down") : allGood(id, f)));
    await registry.recheck();
    expect(registry.state(kira.id)).toBe("VERIFIED");
    fail = true;
    await registry.recheck();
    expect(registry.state(kira.id)).toBe("UNKNOWN");
  });

  it("recheck mismatch disposes that registration only → COLLIDED_PENDING → COLLIDED_DISPOSED", async () => {
    const seen: string[] = [];
    const { fake, registry } = await setup(collision(() => configMeyrin(false)));
    fake.disposeImpl = async () => {
      seen.push(registry.state(meyrin.id));
    };
    await registry.recheck();
    expect(seen).toEqual(["COLLIDED_PENDING"]);
    expect(registry.state(meyrin.id)).toBe("COLLIDED_DISPOSED");
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
    expect(fake.registrationFor(kira.id)!.disposeCalls).toBe(0);
    expect(fake.registrationFor("freedom/andrew")!.disposeCalls).toBe(0);
    expect(registry.state(kira.id)).toBe("VERIFIED");
  });

  it.each(["freedom/lacus", "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"])("collision withdraws only %s, preserving the user definition", async (id) => {
    const target = AGENT_SPECS.find((s) => s.id === id)!;
    expect(target).toBeDefined();
    const user: Info = { id, mode: "all", description: "user definition", system: "User system", permissions: [{ action: "edit", resource: "*", effect: "allow" }] };
    const { fake, registry } = await setup((readID, f) => {
      if (readID !== id) return allGood(readID, f);
      return f.registrationFor(id)?.disposed ? user : { ...user, permissions: [...rulesFor(target.role), ...user.permissions] };
    });
    await registry.recheck();
    expect(registry.state(id)).toBe("COLLIDED_DISPOSED");
    await registry.recheck();
    for (const s of AGENT_SPECS) {
      expect(fake.registrationFor(s.id)!.disposeCalls).toBe(s.id === id ? 1 : 0);
      expect(registry.state(s.id)).toBe(s.id === id ? "COLLIDED_DISPOSED" : "VERIFIED");
    }
  });

  it("disposed then absent → MISSING", async () => {
    const { registry } = await setup(collision(() => "absent"));
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("MISSING");
  });

  it("disposal not confirmed: marker or rule prefix remains → UNRESOLVED", async () => {
    const { registry } = await setup(collision(() => configMeyrin(true)));
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("UNRESOLVED");

    const markerOnly = await setup(
      collision(() => ({ ...configMeyrin(false), system: `${markerFor(meyrin)}\nsomething else` })),
    );
    await markerOnly.registry.recheck();
    expect(markerOnly.registry.state(meyrin.id)).toBe("UNRESOLVED");
  });

  it("dispose throws → UNRESOLVED", async () => {
    const { fake, registry } = await setup((id, f) => (id === meyrin.id ? configMeyrin(true) : allGood(id, f)));
    fake.disposeImpl = async () => {
      throw new Error("dispose failed");
    };
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("UNRESOLVED");
    // Sticky: a later clean-looking read cannot confirm a disposal that threw.
    fake.script = (id, f) => (id === meyrin.id ? configMeyrin(false) : allGood(id, f));
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("UNRESOLVED");
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
  });

  it("re-read fails → UNRESOLVED", async () => {
    const { registry } = await setup(collision(() => new Error("read failed")));
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("UNRESOLVED");
  });

  it("UNRESOLVED recheck re-reads without a second dispose", async () => {
    let after: Info | "absent" | Error = configMeyrin(true);
    const { fake, registry } = await setup(collision(() => after));
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("UNRESOLVED");
    const readsBefore = fake.getCalls.filter((id) => id === meyrin.id).length;
    await registry.recheck();
    expect(fake.getCalls.filter((id) => id === meyrin.id).length).toBe(readsBefore + 1);
    expect(registry.state(meyrin.id)).toBe("UNRESOLVED");
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
    after = configMeyrin(false);
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("COLLIDED_DISPOSED");
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
  });

  it("COLLIDED_DISPOSED is terminal", async () => {
    const { fake, registry } = await setup(collision(() => configMeyrin(false)));
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("COLLIDED_DISPOSED");
    const reads = fake.getCalls.filter((id) => id === meyrin.id).length;
    fake.script = allGood; // even a perfect Freedom view later does not re-evaluate it
    await registry.recheck();
    fake.emit();
    await flush();
    expect(fake.getCalls.filter((id) => id === meyrin.id).length).toBe(reads);
    expect(registry.state(meyrin.id)).toBe("COLLIDED_DISPOSED");
    expect(fake.regs.length).toBe(AGENT_SPECS.length); // never re-registered
  });
});

describe("AgentRegistry serialization", () => {
  it("concurrent rechecks serialize", async () => {
    const gates: Array<ReturnType<typeof deferred<void>>> = [];
    const { fake, registry } = await setup(async (id, f) => {
      const d = deferred<void>();
      gates.push(d);
      await d.promise;
      return allGood(id, f);
    });
    const a = registry.recheck();
    await flush();
    expect(gates.length).toBe(1); // first recheck is mid-read
    const b = registry.recheck();
    const c = registry.recheck(); // coalesces with b (dirty flag): still exactly one more recheck
    expect(c).toBe(b);
    for (let i = 0; i < 20 && gates.length < 1 + AGENT_SPECS.length; i++) {
      await flush(2);
      gates.forEach((g) => g.resolve());
    }
    await Promise.all([a, b, c]);
    expect(fake.maxInFlight).toBe(1);
    // never interleaved; the first run went stale mid-read and returned early (1 read), then one full follow-up (catalog size)
    expect(fake.getCalls.length).toBe(1 + AGENT_SPECS.length);
  });

  it("agent.updated during a recheck causes exactly one more recheck", async () => {
    const first = deferred<void>();
    let calls = 0;
    const { fake, registry } = await setup(async (id, f) => {
      calls++;
      if (calls === 1) await first.promise;
      return allGood(id, f);
    });
    const p = registry.recheck();
    await flush();
    fake.emit();
    fake.emit();
    fake.emit();
    await flush();
    first.resolve();
    await p;
    await flush();
    // stale first run returns early after its in-flight read (1), then exactly one more full recheck (catalog size)
    expect(fake.getCalls.length).toBe(1 + AGENT_SPECS.length);
    expect(registry.state(kira.id)).toBe("VERIFIED");
  });

  it("stale generation result is discarded", async () => {
    const first = deferred<void>();
    let firstRound = true;
    const { fake, registry } = await setup(async (id, f) => {
      if (firstRound) {
        if (id === kira.id) await first.promise;
        return allGood(id, f); // would be VERIFIED
      }
      return "absent";
    });
    const p = registry.recheck();
    await flush();
    fake.emit(); // newer generation requested while the first recheck is reading
    await flush();
    first.resolve();
    await p;
    // first recheck completed but its (stale) results were not applied
    expect(registry.state(kira.id)).toBe("UNKNOWN");
    firstRound = false;
    await flush();
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("MISSING");
  });

  it("own dispose's agent.updated leads to one confirming recheck", async () => {
    const { fake, registry } = await setup(collision(() => configMeyrin(false)));
    fake.disposeImpl = async () => {
      fake.emit();
      await flush(2);
    };
    await registry.recheck();
    await flush();
    expect(registry.state(meyrin.id)).toBe("COLLIDED_DISPOSED");
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
  });
});

describe("AgentRegistry status settles rechecks", () => {
  it("status called mid-read of an event-triggered first recheck awaits it", async () => {
    const gate = deferred<void>();
    const { fake, registry } = await setup(async (id, f) => {
      await gate.promise;
      return allGood(id, f);
    });
    fake.emit();
    await flush();
    expect(fake.getCalls.length).toBe(1); // event-triggered first recheck is mid-read
    const st = registry.status(kira.id);
    await flush();
    gate.resolve();
    expect(await st).toEqual({ state: "VERIFIED", mode: "all" });
  });

  it("status awaits a stale first run and its queued follow-up", async () => {
    const gate = deferred<void>();
    let round = 1;
    const { fake, registry } = await setup(async (id, f) => {
      if (round === 1) {
        await gate.promise;
        return allGood(id, f);
      }
      return "absent";
    });
    fake.emit();
    await flush();
    fake.emit(); // makes the first run stale and queues one follow-up
    await flush();
    const st = registry.status(kira.id);
    round = 2;
    gate.resolve();
    expect(await st).toEqual({ state: "MISSING" });
  });
});

describe("AgentRegistry stream loss (R11)", () => {
  const verifiedThenLose = async (lose: (fake: Fake) => void) => {
    const s = await setup(allGood);
    await s.registry.recheck();
    expect(s.registry.state(kira.id)).toBe("VERIFIED");
    lose(s.fake);
    await flush();
    return s;
  };

  it("stream ends → all non-terminal states UNKNOWN", async () => {
    const { registry } = await verifiedThenLose((f) => f.endStream("end"));
    expect(registry.degraded).toBe(true);
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("UNKNOWN");
  });

  it("stream throws → all non-terminal states UNKNOWN", async () => {
    const { registry } = await verifiedThenLose((f) => f.endStream(new Error("stream broke")));
    expect(registry.degraded).toBe(true);
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("UNKNOWN");
  });

  it("subscribe throws synchronously → register resolves, degraded", async () => {
    const fake = new Fake(allGood);
    fake.subscribeThrows = new Error("no events");
    const ctx = fake.ctx();
    const registry = new AgentRegistry(createNativePort(ctx));
    await expect(registry.register()).resolves.toEqual({ ok: true });
    expect(fake.regs.length).toBe(AGENT_SPECS.length);
    expect(registry.degraded).toBe(true);
    await registry.recheck();
    expect(await registry.status(kira.id)).toEqual({ state: "UNKNOWN" });
    expect(fake.getCalls).toEqual([]);
  });

  it("COLLIDED_DISPOSED and UNRESOLVED are kept on stream loss", async () => {
    const { fake, registry } = await setup(collision(() => configMeyrin(false)));
    // kira: description changed but marker and rule prefix stay → mismatch, then trace remains → UNRESOLVED
    fake.script = (id, f) =>
      id === kira.id ? { ...freedomInfo(kira), description: "changed" } : collision(() => configMeyrin(false))(id, f);
    await registry.recheck();
    expect(registry.state(meyrin.id)).toBe("COLLIDED_DISPOSED");
    expect(registry.state(kira.id)).toBe("UNRESOLVED"); // kira still carries the marker after dispose
    fake.endStream("end");
    await flush();
    expect(registry.state(meyrin.id)).toBe("COLLIDED_DISPOSED");
    expect(registry.state(kira.id)).toBe("UNRESOLVED");
    expect(registry.state("freedom/andrew")).toBe("UNKNOWN");
  });

  it("in-flight recheck results are discarded on stream loss", async () => {
    const gate = deferred<void>();
    const { fake, registry } = await setup(async (id, f) => {
      await gate.promise;
      return allGood(id, f);
    });
    const p = registry.recheck();
    await flush();
    fake.endStream("end");
    await flush();
    gate.resolve();
    await p;
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("UNKNOWN");
  });

  it("recheck after stream loss never raises to VERIFIED", async () => {
    const { fake, registry } = await verifiedThenLose((f) => f.endStream("end"));
    const reads = fake.getCalls.length;
    await registry.recheck();
    fake.emit();
    await flush();
    expect(fake.getCalls.length).toBe(reads);
    expect(await registry.status(kira.id)).toEqual({ state: "UNKNOWN" });
  });

  it("notifies once when the stream is lost (end, error or failed subscribe), never on dispose()", async () => {
    for (const lose of [(f: Fake) => f.endStream("end"), (f: Fake) => f.endStream(new Error("stream broke"))]) {
      const fake = new Fake(allGood);
      const notified: number[] = [];
      const registry = new AgentRegistry(createNativePort(fake.ctx()), () => notified.push(1));
      await registry.register();
      await registry.recheck();
      lose(fake);
      await flush();
      fake.emit();
      await flush();
      expect(notified).toEqual([1]);
    }
    const throwing = new Fake(allGood);
    throwing.subscribeThrows = new Error("no events");
    const onSubscribe: number[] = [];
    await new AgentRegistry(createNativePort(throwing.ctx()), () => onSubscribe.push(1)).register();
    expect(onSubscribe).toEqual([1]);

    const disposed = new Fake(allGood);
    const none: number[] = [];
    const registry = new AgentRegistry(createNativePort(disposed.ctx()), () => none.push(1));
    await registry.register();
    await registry.dispose();
    await flush();
    expect(none).toEqual([]);
  });

  it("a throwing notification does not disturb the degraded state", async () => {
    const fake = new Fake(allGood);
    const registry = new AgentRegistry(createNativePort(fake.ctx()), () => {
      throw new Error("log failed");
    });
    await registry.register();
    fake.endStream("end");
    await flush();
    expect(registry.degraded).toBe(true);
  });

  it("abort through dispose() does NOT degrade", async () => {
    const { fake, registry } = await setup(allGood);
    await registry.recheck();
    await registry.dispose();
    await flush();
    expect(fake.signal?.aborted).toBe(true);
    expect(registry.degraded).toBe(false);
    expect(registry.state(kira.id)).toBe("VERIFIED");
  });
});

describe("AgentRegistry registration result (F-002)", () => {
  it("register() reports success", async () => {
    const fake = new Fake(allGood);
    const registry = new AgentRegistry(createNativePort(fake.ctx()));
    expect(await registry.register()).toEqual({ ok: true });
    expect(fake.regs.map((r) => r.spec)).toEqual(AGENT_SPECS.map((s) => s.id));
    expect(fake.subscribeCalls).toBe(1);
  });

  it("a failing transform stops registration and reports which agent failed and which were registered", async () => {
    const fake = new Fake(allGood);
    fake.transformFails.add("freedom/andrew");
    const registry = new AgentRegistry(createNativePort(fake.ctx()));
    expect(await registry.register()).toEqual({ ok: false, failed: "freedom/andrew", registered: [kira.id] });
    expect(fake.transformCalls).toBe(2); // meyrin is never attempted
    expect(fake.regs.map((r) => r.spec)).toEqual([kira.id]);
    expect(fake.subscribeCalls).toBe(0);
    // An incompletely registered registry never reads agents: every agent stays UNKNOWN (guarded).
    expect(registry.state(kira.id)).toBe("UNKNOWN");
    await registry.recheck();
    await flush();
    expect(fake.getCalls).toEqual([]);
    expect(await registry.dispose()).toEqual({ confirmed: true, residual: [] });
    expect(fake.registrationFor(kira.id)!.disposeCalls).toBe(1);
  });

  it("before register() completes the registry makes no host call (it may exist before the guard is installed)", async () => {
    const fake = new Fake(allGood);
    const registry = new AgentRegistry(createNativePort(fake.ctx()));
    for (const s of AGENT_SPECS) expect(registry.state(s.id)).toBe("UNKNOWN");
    expect(await registry.status(kira.id)).toEqual({ state: "UNKNOWN" });
    await registry.recheck();
    await flush();
    expect(fake.getCalls).toEqual([]);
    expect(fake.transformCalls).toBe(0);
    expect(fake.subscribeCalls).toBe(0);
    // After registration the lazy first recheck works as before.
    await registry.register();
    expect(registry.state(kira.id)).toBe("UNKNOWN");
    await flush();
    expect(registry.state(kira.id)).toBe("VERIFIED");
  });
});

describe("AgentRegistry dispose result (F-002)", () => {
  it("confirms only when every registration's dispose resolved", async () => {
    const { registry } = await setup(allGood);
    expect(await registry.dispose()).toEqual({ confirmed: true, residual: [] });
  });

  it("a dispose that rejects is reported as residual (attempted is not confirmed)", async () => {
    const { fake, registry } = await setup(allGood);
    fake.disposeImpl = async (reg) => {
      if (reg.spec === "freedom/andrew") throw new Error("dispose failed");
    };
    expect(await registry.dispose()).toEqual({ confirmed: false, residual: ["freedom/andrew"] });
    expect(fake.regs.every((r) => r.disposeCalls === 1)).toBe(true);
  });

  it("a dispose that throws synchronously is reported as residual", async () => {
    const fake = new Fake(allGood);
    const port = createNativePort(fake.ctx());
    const registry = new AgentRegistry({
      ...port,
      agentTransform: async (cb) => {
        const reg = await port.agentTransform(cb);
        return fake.regs.length === 1
          ? {
              dispose: () => {
                throw new Error("sync throw");
              },
            }
          : reg;
      },
    });
    await registry.register();
    expect(await registry.dispose()).toEqual({ confirmed: false, residual: [kira.id] });
  });

  it("a second dispose() call disposes nothing again and returns the same result", async () => {
    const { fake, registry } = await setup(allGood);
    fake.disposeImpl = async (reg) => {
      if (reg.spec === meyrin.id) throw new Error("dispose failed");
    };
    const first = await registry.dispose();
    const second = await registry.dispose();
    expect(second).toEqual(first);
    expect(first).toEqual({ confirmed: false, residual: [meyrin.id] });
    expect(fake.regs.every((r) => r.disposeCalls === 1)).toBe(true);
  });

  it("dispose() during an in-flight collision dispose awaits it instead of disposing twice", async () => {
    const gate = deferred<void>();
    const { fake, registry } = await setup(collision(() => configMeyrin(false)));
    fake.disposeImpl = async (reg) => {
      if (reg.spec === meyrin.id) await gate.promise;
    };
    const rechecking = registry.recheck();
    for (let i = 0; i < 20 && fake.registrationFor(meyrin.id)!.disposeCalls === 0; i++) await flush(2);
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1); // collision dispose is in flight
    let settled = false;
    const disposing = registry.dispose().then((r) => {
      settled = true;
      return r;
    });
    await flush();
    expect(settled).toBe(false); // waits for the collision dispose to finish
    gate.resolve();
    expect(await disposing).toEqual({ confirmed: true, residual: [] });
    await rechecking;
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
  });

  it("an in-flight collision dispose that rejects makes dispose() report that agent as residual", async () => {
    const gate = deferred<void>();
    const { fake, registry } = await setup(collision(() => configMeyrin(false)));
    fake.disposeImpl = async (reg) => {
      if (reg.spec === meyrin.id) {
        await gate.promise;
        throw new Error("dispose failed");
      }
    };
    const rechecking = registry.recheck();
    for (let i = 0; i < 20 && fake.registrationFor(meyrin.id)!.disposeCalls === 0; i++) await flush(2);
    const disposing = registry.dispose();
    gate.resolve();
    expect(await disposing).toEqual({ confirmed: false, residual: [meyrin.id] });
    await rechecking;
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
  });
});

describe("AgentRegistry dispose", () => {
  it("disposes all registrations and aborts the subscription", async () => {
    const { fake, registry } = await setup(allGood);
    await registry.dispose();
    expect(fake.regs.every((r) => r.disposeCalls === 1)).toBe(true);
    expect(fake.signal?.aborted).toBe(true);
    fake.emit();
    await flush();
    expect(fake.getCalls).toEqual([]);
  });

  it("does not dispose an already-disposed registration twice", async () => {
    const { fake, registry } = await setup(collision(() => configMeyrin(false)));
    await registry.recheck();
    await registry.dispose();
    expect(fake.registrationFor(meyrin.id)!.disposeCalls).toBe(1);
    expect(fake.registrationFor(kira.id)!.disposeCalls).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------

const sessionInfo = (over: Record<string, unknown> = {}) => ({
  id: "ses_child",
  parentID: "ses_parent",
  projectID: "prj_1",
  agent: "freedom/kira",
  time: { created: 1, updated: 2, idle: 3 },
  location: { directory: "/repo/wt" },
  ...over,
});

const notFound = () => Object.assign(new Error("not found"), { _tag: "Session.NotFoundError", sessionID: "ses_child" });

describe("native port", () => {
  it("G3_CONFIRMED is false until gate G3 passes", () => {
    expect(G3_CONFIRMED).toBe(false);
  });

  it("sessionAgent reads the agent from session.get alone, never the conversation", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => sessionInfo();
    let contextCalls = 0;
    fake.session.context = async () => {
      contextCalls++;
      throw new Error("session.context must not be called");
    };
    const r = await createNativePort(fake.ctx()).sessionAgent("ses_child");
    expect(r.ok).toBe(true);
    expect(r.ok && typeof r.agent).toBe("string");
    expect(contextCalls).toBe(0);
  });

  it("sessionAgent: absent session → agent undefined; get failure and malformed session → {ok:false}", async () => {
    const absent = new Fake(allGood);
    absent.session.get = async () => {
      throw notFound();
    };
    expect(await createNativePort(absent.ctx()).sessionAgent("ses_child")).toEqual({ ok: true, agent: undefined });
    const failing = new Fake(allGood);
    failing.session.get = async () => {
      throw new Error("db locked");
    };
    expect(await createNativePort(failing.ctx()).sessionAgent("ses_child")).toEqual({ ok: false, reason: "db locked" });
    const malformed = new Fake(allGood);
    malformed.session.get = async () => ({ ...sessionInfo(), agent: 42 });
    expect((await createNativePort(malformed.ctx()).sessionAgent("ses_child")).ok).toBe(false);
  });

  it("sessionGet maps a session.get failure to {ok:false}", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => {
      throw new Error("db locked");
    };
    const r = await createNativePort(fake.ctx()).sessionGet("ses_child");
    expect(r).toEqual({ ok: false, reason: "db locked" });
  });

  it("sessionGet maps Session.NotFoundError to absent", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => {
      throw notFound();
    };
    expect(await createNativePort(fake.ctx()).sessionGet("ses_child")).toEqual({ ok: true, session: undefined });
  });

  it("sessionGet returns UNKNOWN idleness when session.context fails", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => sessionInfo();
    fake.session.context = async () => {
      throw new Error("context failed");
    };
    const r = await createNativePort(fake.ctx()).sessionGet("ses_child");
    expect(r.ok && r.session?.idleness).toBe("UNKNOWN");
  });

  it("sessionGet returns UNKNOWN idleness when session.context is not an array", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => sessionInfo();
    fake.session.context = async () => ({ messages: [{ id: "m1", type: "user" }] });
    const r = await createNativePort(fake.ctx()).sessionGet("ses_child");
    expect(r.ok && r.session?.idleness).toBe("UNKNOWN");
  });

  it("sessionGet returns UNKNOWN while G3_CONFIRMED is false", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => sessionInfo({ time: { created: 1, updated: 2, idle: 3 } });
    fake.session.context = async () => [{ id: "m1", type: "location-switched" }];
    const r = await createNativePort(fake.ctx()).sessionGet("ses_child");
    expect(r).toEqual({
      ok: true,
      session: { id: "ses_child", parentID: "ses_parent", agent: "freedom/kira", directory: "/repo/wt", idleness: "UNKNOWN" },
    });
  });

  it("sessionGet ACTIVE when context has a user message", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => sessionInfo();
    fake.session.context = async () => [{ id: "m1", type: "user" }];
    const r = await createNativePort(fake.ctx()).sessionGet("ses_child");
    expect(r.ok && r.session?.idleness).toBe("ACTIVE");
    fake.session.context = async () => [{ id: "m2", type: "assistant" }];
    const r2 = await createNativePort(fake.ctx()).sessionGet("ses_child");
    expect(r2.ok && r2.session?.idleness).toBe("ACTIVE");
  });

  it("sessionGet rejects a malformed session as a read failure", async () => {
    const fake = new Fake(allGood);
    fake.session.get = async () => ({ id: "ses_child" });
    const r = await createNativePort(fake.ctx()).sessionGet("ses_child");
    expect(r.ok).toBe(false);
  });

  it("sessionCreate never passes location and returns the id", async () => {
    const fake = new Fake(allGood);
    fake.session.create = async () => sessionInfo({ id: "ses_new" });
    const r = await createNativePort(fake.ctx()).sessionCreate({ parentID: "ses_parent", agent: "freedom/kira", title: "t" });
    expect(r).toEqual({ id: "ses_new" });
    expect(fake.sessionCreateInputs).toEqual([{ parentID: "ses_parent", agent: "freedom/kira", title: "t" }]);
  });

  it("sessionMove / sessionRemove pass the native input shapes", async () => {
    const fake = new Fake(allGood);
    const calls: unknown[] = [];
    fake.session.move = async (i) => void calls.push(["move", i]);
    fake.session.remove = async (i) => void calls.push(["remove", i]);
    const port = createNativePort(fake.ctx());
    await port.sessionMove("ses_c", "/repo/wt");
    await port.sessionRemove("ses_c");
    expect(calls).toEqual([
      ["move", { sessionID: "ses_c", directory: "/repo/wt" }],
      ["remove", { sessionID: "ses_c" }],
    ]);
  });

  it("worktreeRoots and projectOf", async () => {
    const fake = new Fake(allGood);
    let asked: unknown;
    fake.worktreeList = async (i) => {
      asked = i;
      return [{ directory: "/repo" }, { directory: "/repo-wt", strategy: "git" }];
    };
    fake.session.get = async () => sessionInfo({ projectID: "prj_9" });
    const port = createNativePort(fake.ctx());
    expect(await port.worktreeRoots("prj_9")).toEqual(["/repo", "/repo-wt"]);
    expect(asked).toEqual({ projectID: "prj_9" });
    expect(await port.projectOf("ses_child")).toBe("prj_9");
  });

  it("agentGet maps exactly 'Agent not found: <id>' to absent, anything else to a failed read", async () => {
    const port = createNativePort(new Fake((id) => (id === kira.id ? "absent" : new Error("Agent not found: someone-else"))).ctx());
    expect(await port.agentGet(kira.id)).toEqual({ ok: true, agent: undefined });
    expect((await port.agentGet(meyrin.id)).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Permission architecture v2: owner policy projection
// ---------------------------------------------------------------------------------------------

describe("AgentRegistry owner policy projection", () => {
  const parsed = parsePermissionPolicy({
    agents: {
      "freedom/kira": { capabilities: { "filesystem.edit": "ask" } },
      "freedom/andrew": { capabilities: { "skill.load": "deny" } },
    },
  });
  if (!parsed.ok) throw new Error(parsed.error);
  const policy = parsed.policy;
  const andrew = AGENT_SPECS.find((s) => s.id === "freedom/andrew")!;

  const registered = async (p?: PermissionPolicy) => {
    const fake = new Fake(allGood);
    const registry = new AgentRegistry(createNativePort(fake.ctx()), undefined, p);
    await registry.register();
    const apply = (s: AgentSpec, existing: Info[] = []) => {
      const ed = makeEditor(existing);
      fake.registrationFor(s.id)!.cb(ed.editor);
      return ed;
    };
    return { fake, registry, apply };
  };

  it("new native rules are the baseline prefix plus the owner restriction", async () => {
    const { apply } = await registered(policy);
    expect(apply(kira).agents.get(kira.id)!.permissions).toEqual([...rulesFor("implementer"), { action: "edit", resource: "*", effect: "ask" }]);
    expect(apply(andrew).agents.get(andrew.id)!.permissions).toEqual([...rulesFor("read-only"), { action: "skill", resource: "*", effect: "deny" }]);
    expect(apply(meyrin).agents.get(meyrin.id)!.permissions).toEqual([...rulesFor("read-only")]);
  });

  it("policy omitted gives the baseline rules for every agent", async () => {
    const { apply } = await registered();
    for (const s of AGENT_SPECS) expect(apply(s).agents.get(s.id)!.permissions).toEqual([...rulesFor(s.role)]);
  });

  it("an existing same-named agent is never changed", async () => {
    const { apply } = await registered(policy);
    const existing: Info = { id: kira.id, description: "other", mode: "primary", permissions: [] };
    const ed = apply(kira, [existing]);
    expect(ed.updates()).toBe(0);
    expect(ed.agents.get(kira.id)).toEqual({ id: kira.id, description: "other", mode: "primary", permissions: [] });
  });

  it("integrity still matches an agent carrying the owner restriction", async () => {
    const withRestriction: AgentScript = (id) => {
      const s = AGENT_SPECS.find((x) => x.id === id)!;
      const info = freedomInfo(s);
      if (id === kira.id) info.permissions.push({ action: "edit", resource: "*", effect: "ask" });
      return info;
    };
    const fake = new Fake(withRestriction);
    const registry = new AgentRegistry(createNativePort(fake.ctx()), undefined, policy);
    await registry.register();
    await registry.recheck();
    expect(await registry.status(kira.id)).toMatchObject({ state: "VERIFIED" });
  });
});

describe("AgentRegistry research.fetch projection", () => {
  const allow = ["https://docs.freedom.test/", "https://repo.freedom.test/org/repo/"];
  const parsed = parsePermissionPolicy({ enable: { "freedom/erica": { "research.fetch": { allow } } } });
  if (!parsed.ok) throw new Error(parsed.error);
  const erica = AGENT_SPECS.find((s) => s.id === "freedom/erica")!;
  const projected = [...rulesFor("read-only"), ...nativeFetchRules(allow)];

  it("Erica alone carries the allowlist rules after the baseline; every other agent keeps the baseline", async () => {
    const fake = new Fake(allGood);
    await new AgentRegistry(createNativePort(fake.ctx()), undefined, parsed.policy).register();
    for (const s of AGENT_SPECS) {
      const ed = makeEditor([]);
      fake.registrationFor(s.id)!.cb(ed.editor);
      expect(ed.agents.get(s.id)!.permissions).toEqual(s.id === erica.id ? projected : [...rulesFor(s.role)]);
    }
  });

  it("integrity still matches Erica carrying the projected rules", async () => {
    const script: AgentScript = (id) => {
      const s = AGENT_SPECS.find((x) => x.id === id)!;
      const info = freedomInfo(s);
      if (id === erica.id) info.permissions.push(...nativeFetchRules(allow).map((r) => ({ ...r })));
      return info;
    };
    const registry = new AgentRegistry(createNativePort(new Fake(script).ctx()), undefined, parsed.policy);
    await registry.register();
    await registry.recheck();
    expect(await registry.status(erica.id)).toMatchObject({ state: "VERIFIED" });
  });
});

import { projectAgentRules } from "../../src/agents/register.js";
import { parsePolicyOptions } from "../../src/options.js";

describe("projectAgentRules", () => {
  it("equals AgentPolicy.rules and throws for an unknown agent", () => {
    const r = parsePolicyOptions({ permissions: { agents: { "freedom/kira": { capabilities: { "filesystem.edit": "ask" } } } } });
    if (!r.ok) throw new Error("x");
    expect(projectAgentRules(r.policy, "freedom/kira")).toBe(r.policy.agents["freedom/kira"]!.rules);
    expect(() => projectAgentRules(r.policy, "freedom/nobody")).toThrow();
  });
});

describe("v3 policy projection and integrity share one snapshot", () => {
  it("a profile that does not start with the role rules still verifies", async () => {
    const parsed = parsePolicyOptions({ policy: { version: 3, profiles: { n: { extends: ["freedom:none"], rules: [{ action: "read", resource: "*", effect: "allow" }] } }, default: "n" } });
    if (!parsed.ok) throw new Error(parsed.error);
    const policy = parsed.policy;
    const projected = new Map<string, Info>();
    const script: AgentScript = (id, fake) => {
      const ed = makeEditor();
      const registration = fake.registrationFor(id);
      if (registration === undefined) return new Error(`no registration for ${id}`);
      registration.cb(ed.editor);
      const info = ed.agents.get(id);
      if (info === undefined) return new Error(`callback did not project ${id}`);
      projected.set(id, info);
      return info;
    };
    const fake = new Fake(script);
    const registry = new AgentRegistry(createNativePort(fake.ctx()), undefined, policy);
    await registry.register();
    await registry.recheck();
    for (const s of AGENT_SPECS) {
      expect(projected.get(s.id)?.permissions, s.id).toEqual([...policy.agents[s.id]!.rules]);
      expect(await registry.status(s.id)).toMatchObject({ state: "VERIFIED" });
    }
  });
});
