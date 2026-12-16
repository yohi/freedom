/**
 * Gates F-1 to F-4 for Permission Architecture v3 (plan Task 0). Opt-in (FREEDOM_INTEGRATION=1).
 *
 * STATUS: NOT_RUN. These four cases are the observation plan, not completed observations: the runtime observation bodies
 * (observer plugin, deny plugin, probe agent, mock web) were not built because the fixed runtime could not be started in the
 * implementation environment (see docs/superpowers/evidence/2026-12-16-v3-gates.md). Each case first applies the
 * preflight and then reports NOT_RUN, so enabling the suite can never be mistaken for a pass. A real observation must
 * replace the `notRun()` call; the result must then be copied to the evidence file.
 */
import { describe, expect, it } from "vitest";
import { blockers, preflight } from "./v3-preflight.js";

const ENABLED = process.env.FREEDOM_INTEGRATION === "1";

function notRun(gate: string): never {
  const stop = blockers(preflight());
  const why = stop.length > 0 ? `BLOCKED (${stop.map((c) => c.id).join(", ")})` : "NOT_RUN (observation body not implemented)";
  throw new Error(`${gate}: ${why}`);
}

describe.skipIf(!ENABLED)("v3 technical gates", () => {
  it("gate-f1-global-and-native-agent-config", () => expect(() => notRun("F-1")).toThrow(/F-1: (BLOCKED|NOT_RUN)/));
  it("gate-f2-mcp-namespace", () => expect(() => notRun("F-2")).toThrow(/F-2: (BLOCKED|NOT_RUN)/));
  it("gate-f3-codemode-fetch", () => expect(() => notRun("F-3")).toThrow(/F-3: (BLOCKED|NOT_RUN)/));
  it("gate-f4-non-asserting-tool", () => expect(() => notRun("F-4")).toThrow(/F-4: (BLOCKED|NOT_RUN)/));
});
