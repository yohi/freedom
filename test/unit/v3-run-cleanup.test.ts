import { describe, expect, it } from "vitest";
import { teardownOutcome } from "../integration/v3-run.js";

describe("teardownOutcome", () => {
  it("retains a run root when stopping the Host fails", () => {
    expect(teardownOutcome(false, false)).toEqual({
      removeRoot: false,
      failure: undefined,
    });
  });

  it("keeps the run failure primary when stopping also fails", () => {
    const runFailure = new Error("run failed");
    const stopFailure = new Error("stop failed");

    expect(teardownOutcome(false, false, { error: runFailure }, { error: stopFailure })).toEqual({
      removeRoot: false,
      failure: { error: runFailure },
    });
  });
  it("retains a stopped run root when raw evidence could not be copied", () => {
    expect(teardownOutcome(true, false, undefined, undefined, false)).toEqual({
      removeRoot: false,
      failure: undefined,
    });
  });
  it("removes a stopped run root after evidence is copied", () => {
    expect(teardownOutcome(true, false, undefined, undefined, true)).toEqual({
      removeRoot: true,
      failure: undefined,
    });
  });
});
