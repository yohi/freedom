import { rulesFor } from "../guard/matrix.js";
import type { AgentEditor, NativePort, NativeRegistration } from "../native.js";
import type { AgentState } from "../prepare/machine.js";
import { AGENT_SPECS, type AgentSpec } from "./catalog.js";
import { checkIntegrity, hasFreedomTrace } from "./integrity.js";

type Registration = NativeRegistration;

export interface AgentStatus {
  state: AgentState;
  /** Mode from the last read that produced this state (only present when the agent was read). */
  mode?: string;
}

interface Entry {
  readonly spec: AgentSpec;
  registration: Registration | undefined;
  registrationDisposed: boolean;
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

  constructor(private readonly port: Pick<NativePort, "agentGet" | "agentTransform" | "agentUpdates">) {
    for (const spec of AGENT_SPECS) {
      this.entries.set(spec.id, {
        spec,
        registration: undefined,
        registrationDisposed: false,
        state: "UNKNOWN",
        mode: undefined,
        disposeAttempted: false,
        disposeThrew: false,
      });
    }
  }

  async register(): Promise<void> {
    for (const entry of this.entries.values()) {
      try {
        entry.registration = await this.port.agentTransform((editor) => applySpec(editor, entry.spec));
      } catch {
        // No registration: the agent will read as absent (MISSING) or mismatched (dispose impossible → UNRESOLVED).
        entry.registration = undefined;
      }
    }
    this.subscribe();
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
    if (this.disposed || this.streamLost) return Promise.resolve();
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

  async dispose(): Promise<void> {
    this.disposed = true;
    this.abort.abort();
    await Promise.allSettled(
      [...this.entries.values()].map(async (entry) => {
        if (entry.registration === undefined || entry.registrationDisposed) return;
        entry.registrationDisposed = true;
        await entry.registration.dispose();
      }),
    );
  }

  private start(): void {
    if (!this.started) void this.recheck();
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
    const fingerprint = checkIntegrity(entry.spec, read.agent);
    if (fingerprint === "ABSENT") return this.apply(entry, { state: "MISSING" });
    if (fingerprint === "MATCH") return this.apply(entry, { state: "VERIFIED", mode: read.agent!.mode });

    // MISMATCH → COLLIDED_PENDING → dispose only this registration → re-read.
    this.apply(entry, { state: "COLLIDED_PENDING" });
    entry.disposeAttempted = true; // a side-effect fact, recorded regardless of generation
    if (entry.registration === undefined || entry.registrationDisposed) {
      entry.disposeThrew = true;
    } else {
      try {
        entry.registrationDisposed = true;
        await entry.registration.dispose();
      } catch {
        entry.disposeThrew = true;
      }
    }
    const outcome = await this.afterDispose(entry);
    if (current()) this.apply(entry, outcome);
  }

  /** Re-read only (never a second dispose). */
  private async afterDispose(entry: Entry): Promise<Outcome> {
    if (entry.disposeThrew) return { state: "UNRESOLVED" };
    const read = await this.port.agentGet(entry.spec.id);
    if (!read.ok) return { state: "UNRESOLVED" };
    if (read.agent === undefined) return { state: "MISSING" };
    if (hasFreedomTrace(entry.spec, read.agent)) return { state: "UNRESOLVED" };
    return { state: "COLLIDED_DISPOSED" };
  }

  private apply(entry: Entry, outcome: Outcome): void {
    entry.state = outcome.state;
    entry.mode = outcome.mode;
  }
}

/** One spec per transform. Never overwrites an id that already exists in the editor. No model is set. */
function applySpec(editor: AgentEditor, spec: AgentSpec): void {
  try {
    if (editor.get(spec.id) !== undefined) return;
    editor.update(spec.id, (agent) => {
      agent.description = spec.description;
      agent.mode = "subagent";
      agent.system = spec.system;
      agent.permissions = rulesFor(spec.role).map((r) => ({ action: r.action, resource: r.resource, effect: r.effect }));
      if (spec.steps !== undefined) agent.steps = spec.steps;
    });
  } catch {
    // A throwing transform would detach every registration of this plugin (core/src/state.ts `disable`),
    // including guard hooks. Contain it: the agent then reads as absent or mismatched (fail-closed).
  }
}
