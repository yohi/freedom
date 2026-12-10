import type { Plugin } from "@opencode/plugin";
import { rulesFor } from "../guard/matrix.js";
import type { NativePort } from "../native.js";
import type { AgentState } from "../prepare/machine.js";
import { AGENT_SPECS, type AgentSpec } from "./catalog.js";
import { checkIntegrity, hasFreedomTrace } from "./integrity.js";

type Ctx = Pick<Plugin.Context, "agent" | "event">;
type Editor = Parameters<Parameters<Plugin.Context["agent"]["transform"]>[0]>[0];
type Registration = Awaited<ReturnType<Plugin.Context["agent"]["transform"]>>;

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
  private firstRecheck: Promise<void> | undefined;

  constructor(
    private readonly ctx: Ctx,
    private readonly port: Pick<NativePort, "agentGet">,
  ) {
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
        entry.registration = await this.ctx.agent.transform((editor) => applySpec(editor, entry.spec));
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

  /** State plus the mode last read. Awaits the first recheck if it has not completed yet. */
  async status(id: string): Promise<AgentStatus> {
    await this.start();
    const entry = this.entries.get(id);
    if (entry === undefined) return { state: "UNKNOWN" };
    return entry.mode === undefined ? { state: entry.state } : { state: entry.state, mode: entry.mode };
  }

  /**
   * Requests a recheck. Rechecks run one at a time on one chain; a request during a running recheck makes
   * that run stale and queues exactly one more (coalesced). Resolves when a recheck started after the call ends.
   */
  recheck(): Promise<void> {
    if (this.disposed) return Promise.resolve();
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

  private start(): Promise<void> {
    if (!this.started) this.firstRecheck = this.recheck();
    return this.firstRecheck ?? Promise.resolve();
  }

  private subscribe(): void {
    const events = this.ctx.event.subscribe({ types: ["agent.updated"], signal: this.abort.signal });
    void (async () => {
      for await (const _event of events) {
        if (this.disposed) break;
        void this.recheck();
      }
    })().catch(() => {
      // Stream ended with an error: states keep their last value; queries can still trigger rechecks.
    });
  }

  private async runOnce(): Promise<void> {
    if (this.disposed) return;
    const gen = this.generation;
    const current = () => gen === this.generation && !this.disposed;
    for (const entry of this.entries.values()) {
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
function applySpec(editor: Editor, spec: AgentSpec): void {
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
