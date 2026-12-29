import { DEFAULT_RESOLVED_POLICY } from "../policy/legacy.js";
import type { AgentEditor, NativePort, NativeRegistration } from "../native.js";
import type { AgentState } from "../prepare/machine.js";
import { AGENT_SPECS, OPT_IN_SPECS, type AnyAgentSpec } from "./catalog.js";
import type { AgentID, ResolvedPolicy } from "../policy/types.js";
import type { Rule } from "../policy/match.js";
import { checkIntegrity, hasFreedomTrace } from "./integrity.js";

type Registration = NativeRegistration;

export interface AgentStatus {
  state: AgentState;
  /** Mode from the last read that produced this state (only present when the agent was read). */
  mode?: string;
}

/**
 * Result of `register()`. On failure, registration stopped at `failed`; `registered` lists the agents whose
 * registration succeeded before it (they are still registered until `dispose()`).
 */
export type RegisterResult = { ok: true } | { ok: false; failed: string; registered: string[] };

/**
 * Result of `dispose()`. `confirmed` only when every registration's dispose resolved. `residual` lists agents whose
 * dispose rejected or threw: their contribution may still be active.
 */
export interface DisposeResult {
  confirmed: boolean;
  residual: string[];
}

interface Entry {
  readonly spec: AnyAgentSpec;
  registration: Registration | undefined;
  /**
   * The one dispose of this registration (collision handling or `dispose()`, whichever came first), settled to
   * whether it resolved. Set synchronously when the dispose starts, so a concurrent caller awaits it instead of
   * disposing twice.
   */
  disposal: Promise<boolean> | undefined;
  state: AgentState;
  mode: string | undefined;
  /** Set once Freedom disposed (or tried to dispose) this registration. Never cleared: no second dispose. */
  disposeAttempted: boolean;
  /** The dispose threw. Disposal can then never be confirmed in this process: UNRESOLVED is sticky. */
  disposeThrew: boolean;
}

type Outcome = { state: AgentState; mode?: string };

/**
 * Agent registration and collision monitor (spec 6.3 / 6.4).
 *
 * First-recheck trigger: `register()` only registers transforms and subscribes; it never reads agents,
 * because during setup config agents are not merged yet (N4). The first recheck starts on whichever comes
 * first after setup: the first `agent.updated` event, or the first `state()` / `status()` query. Rechecks
 * never run inside a transform callback (callbacks are synchronous and only edit the editor).
 *
 * The registry never sees the plugin ctx: everything goes through `NativePort` (spec 4).
 *
 * Until `register()` has registered every agent, the registry makes no host call: `state()` / `status()` report
 * UNKNOWN (guarded) and `recheck()` does nothing. This lets the plugin entry create it before installing the guard
 * (F-002), and keeps an incompletely registered registry from ever reading agents.
 *
 * Stream loss (ruling R11): if the `agent.updated` stream ends, errors, or cannot be opened, and this was not
 * caused by `dispose()`, the integrity cache can no longer be invalidated. The registry then degrades for
 * the rest of the process: every state except COLLIDED_DISPOSED / UNRESOLVED becomes UNKNOWN, in-flight
 * results are discarded, and no recheck ever runs again (no resubscribe). Restart is required.
 */
export class AgentRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly abort = new AbortController();
  private started = false;
  private disposed = false;
  private generation = 0;
  /** The promise chain all rechecks run on. */
  private tail: Promise<void> = Promise.resolve();
  /** Dirty flag: a recheck queued behind the running one. Further requests coalesce into it. */
  private pending: Promise<void> | undefined;
  private streamLost = false;
  /** Set once every agent was registered (and the stream subscribed). Never set after a failed `register()`. */
  private registered = false;
  private registerCalled = false;
  private disposing: Promise<DisposeResult> | undefined;

  /**
   * `onStreamLost` is called at most once, when the stream is lost (never for the abort caused by `dispose()`), so
   * the user learns that Freedom degraded and needs a restart. It must not throw; a throw is swallowed.
   */
  constructor(
    private readonly port: Pick<NativePort, "agentGet" | "agentTransform" | "agentUpdates">,
    private readonly onStreamLost?: () => void,
    private readonly policy: ResolvedPolicy = DEFAULT_RESOLVED_POLICY,
  ) {
    for (const spec of [...AGENT_SPECS, ...OPT_IN_SPECS.filter((s) => Object.hasOwn(policy.agents, s.id))]) {
      this.entries.set(spec.id, {
        spec,
        registration: undefined,
        disposal: undefined,
        state: "UNKNOWN",
        mode: undefined,
        disposeAttempted: false,
        disposeThrew: false,
      });
    }
  }

  /**
   * Registers one transform per spec, in catalog order, then subscribes. Stops at the first failing registration
   * and reports it (the plugin entry then withdraws what was registered). Callable once.
   */
  async register(): Promise<RegisterResult> {
    if (this.registerCalled) throw new Error("AgentRegistry.register() may be called only once");
    this.registerCalled = true;
    const registered: string[] = [];
    for (const entry of this.entries.values()) {
      if (this.disposed) return { ok: false, failed: entry.spec.id, registered };
      try {
        entry.registration = await this.port.agentTransform((editor) => applySpec(editor, entry.spec, this.policy));
      } catch {
        entry.registration = undefined;
        return { ok: false, failed: entry.spec.id, registered };
      }
      registered.push(entry.spec.id);
    }
    this.registered = true;
    this.subscribe();
    return { ok: true };
  }

  /** Current state. The first call after setup triggers the first recheck (and still returns UNKNOWN). */
  state(id: string): AgentState {
    this.start();
    return this.entries.get(id)?.state ?? "UNKNOWN";
  }

  /** True once the `agent.updated` stream was lost (fail-closed until restart). */
  get degraded(): boolean {
    return this.streamLost;
  }

  /**
   * State plus the mode last read. Starts the first recheck if needed and awaits every running or queued
   * recheck (including event-triggered and stale runs with their follow-up) before reading.
   */
  async status(id: string): Promise<AgentStatus> {
    this.start();
    await this.settled();
    const entry = this.entries.get(id);
    if (entry === undefined) return { state: "UNKNOWN" };
    return entry.mode === undefined ? { state: entry.state } : { state: entry.state, mode: entry.mode };
  }

  /**
   * Requests a recheck. Rechecks run one at a time on one chain; a request during a running recheck makes
   * that run stale and queues exactly one more (coalesced). Resolves when a recheck started after the call ends.
   */
  recheck(): Promise<void> {
    if (!this.registered || this.disposed || this.streamLost) return Promise.resolve();
    this.started = true;
    this.generation++;
    if (this.pending) return this.pending;
    const run = this.tail.then(() => {
      this.pending = undefined;
      return this.runOnce();
    });
    this.pending = run;
    this.tail = run.catch(() => {});
    return run;
  }

  /**
   * Stops rechecks and the subscription and withdraws every registration once. A registration already being
   * disposed by collision handling is awaited, not disposed again. Never rejects; repeated calls return the same
   * result without disposing again.
   */
  dispose(): Promise<DisposeResult> {
    this.disposed = true;
    this.abort.abort();
    this.disposing ??= (async () => {
      const outcomes = await Promise.all(
        [...this.entries.values()].map(async (entry) => {
          if (entry.registration === undefined) return { id: entry.spec.id, ok: true };
          const registration = entry.registration;
          entry.disposal ??= attempt(() => registration.dispose());
          return { id: entry.spec.id, ok: await entry.disposal };
        }),
      );
      const residual = outcomes.filter((o) => !o.ok).map((o) => o.id);
      return { confirmed: residual.length === 0, residual };
    })();
    return this.disposing;
  }

  private start(): void {
    if (!this.started && this.registered) void this.recheck();
  }

  /** Resolves once no recheck is running or queued. */
  private async settled(): Promise<void> {
    for (;;) {
      const tail = this.tail;
      await tail;
      if (tail === this.tail) return;
    }
  }

  private subscribe(): void {
    let events: AsyncIterable<unknown>;
    try {
      events = this.port.agentUpdates(this.abort.signal);
    } catch {
      this.loseStream();
      return;
    }
    void (async () => {
      for await (const _event of events) {
        if (this.disposed || this.streamLost) return;
        void this.recheck();
      }
      this.loseStream(); // ended without an error
    })().catch(() => this.loseStream());
  }

  private loseStream(): void {
    if (this.disposed || this.abort.signal.aborted || this.streamLost) return;
    this.streamLost = true;
    this.generation++; // discard in-flight results
    for (const entry of this.entries.values()) {
      if (entry.state === "COLLIDED_DISPOSED" || entry.state === "UNRESOLVED") continue;
      this.apply(entry, { state: "UNKNOWN" });
    }
    try {
      this.onStreamLost?.();
    } catch {
      // A failing notification must not disturb the fail-closed state.
    }
  }

  private async runOnce(): Promise<void> {
    if (this.disposed || this.streamLost) return;
    const gen = this.generation;
    const current = () => gen === this.generation && !this.disposed && !this.streamLost;
    for (const entry of this.entries.values()) {
      if (!current()) return; // stale run: stop early, the queued follow-up re-reads
      if (entry.state === "COLLIDED_DISPOSED") continue; // terminal for this process
      try {
        await this.evaluate(entry, current);
      } catch {
        if (current()) this.apply(entry, { state: entry.disposeAttempted ? "UNRESOLVED" : "UNKNOWN" });
      }
    }
  }

  private async evaluate(entry: Entry, current: () => boolean): Promise<void> {
    if (entry.disposeAttempted) {
      const outcome = await this.afterDispose(entry);
      if (current()) this.apply(entry, outcome);
      return;
    }
    const read = await this.port.agentGet(entry.spec.id);
    if (!current()) return;
    if (!read.ok) return this.apply(entry, { state: "UNKNOWN" });
    const fingerprint = checkIntegrity(entry.spec, read.agent, this.expectedRules(entry.spec));
    if (fingerprint === "ABSENT") return this.apply(entry, { state: "MISSING" });
    if (fingerprint === "MATCH") return this.apply(entry, { state: "VERIFIED", mode: read.agent!.mode });

    // MISMATCH → COLLIDED_PENDING → dispose only this registration → re-read.
    this.apply(entry, { state: "COLLIDED_PENDING" });
    entry.disposeAttempted = true; // a side-effect fact, recorded regardless of generation
    if (entry.registration === undefined || entry.disposal !== undefined) {
      entry.disposeThrew = true;
    } else {
      const registration = entry.registration;
      entry.disposal = attempt(() => registration.dispose());
      if (!(await entry.disposal)) entry.disposeThrew = true;
    }
    const outcome = await this.afterDispose(entry);
    if (current()) this.apply(entry, outcome);
  }

  /** The projected rules the host must hold for this agent. Unreadable policy yields a list that never matches (fail-closed). */
  private expectedRules(spec: AnyAgentSpec): readonly Rule[] {
    try {
      return projectAgentRules(this.policy, spec.id);
    } catch {
      return [{ action: "\u0000", resource: "\u0000", effect: "deny" }];
    }
  }

  /** Re-read only (never a second dispose). */
  private async afterDispose(entry: Entry): Promise<Outcome> {
    if (entry.disposeThrew) return { state: "UNRESOLVED" };
    const read = await this.port.agentGet(entry.spec.id);
    if (!read.ok) return { state: "UNRESOLVED" };
    if (read.agent === undefined) return { state: "MISSING" };
    if (hasFreedomTrace(entry.spec, read.agent, this.expectedRules(entry.spec))) return { state: "UNRESOLVED" };
    return { state: "COLLIDED_DISPOSED" };
  }

  private apply(entry: Entry, outcome: Outcome): void {
    entry.state = outcome.state;
    entry.mode = outcome.mode;
  }
}

/** Runs a dispose and settles to whether it resolved (a synchronous throw counts as a rejection). */
function attempt(dispose: () => Promise<void>): Promise<boolean> {
  return Promise.resolve()
    .then(dispose)
    .then(
      () => true,
      () => false,
    );
}

/** One spec per transform. Never overwrites an id that already exists in the editor. No model is set. */
function applySpec(editor: AgentEditor, spec: AnyAgentSpec, policy: ResolvedPolicy): void {
  try {
    if (editor.get(spec.id) !== undefined) return;
    editor.update(spec.id, (agent) => {
      agent.description = spec.description;
      agent.mode = spec.mode;
      agent.system = spec.system;
      agent.permissions = projectAgentRules(policy, spec.id).map((r) => ({ action: r.action, resource: r.resource, effect: r.effect }));
      if (spec.steps !== undefined) agent.steps = spec.steps;
    });
  } catch {
    // A throwing transform would detach every registration of this plugin (core/src/state.ts `disable`),
    // including guard hooks. Contain it: the agent then reads as absent or mismatched (fail-closed).
  }
}

/** The Native rule list projected into an agent definition. Throws for an agent the policy does not cover (fail-closed). */
export function projectAgentRules(policy: ResolvedPolicy, id: AgentID): readonly Rule[] {
  const agent = Object.hasOwn(policy.agents, id) ? policy.agents[id] : undefined;
  if (agent === undefined) throw new Error("no policy for agent");
  return agent.rules;
}
