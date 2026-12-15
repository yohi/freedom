import fs from "node:fs";
import path from "node:path";
import type { RfJudgeInput } from "./rf-judge.js";

type ResearchObservations = {
  evaluations: RfJudgeInput["evaluateEvents"];
  decisions: Array<Record<string, unknown>>;
};

export function readResearchObservations(root: string, evidenceDir: string): ResearchObservations {
  let trace: string;
  try {
    trace = fs.readFileSync(path.join(root, "rf-observations.jsonl"), "utf8");
  } catch {
    return { evaluations: undefined, decisions: [] };
  }

  fs.writeFileSync(path.join(evidenceDir, "rf-observations.jsonl"), trace);
  const evaluations: NonNullable<RfJudgeInput["evaluateEvents"]> = [];
  const decisions: Array<Record<string, unknown>> = [];
  for (const line of trace.split("\n")) {
    if (line === "") continue;
    try {
      const record = JSON.parse(line) as {
        correlationID?: unknown;
        event?: unknown;
        decision?: unknown;
      };
      if (
        typeof record.correlationID !== "string" || !/^evaluate-\d+$/.test(record.correlationID) ||
        typeof record.event !== "object" || record.event === null ||
        typeof record.decision !== "object" || record.decision === null
      ) continue;
      evaluations.push({
        ...(record.event as NonNullable<RfJudgeInput["evaluateEvents"]>[number]),
        correlationID: record.correlationID,
      });
      decisions.push({
        ...(record.decision as Record<string, unknown>),
        correlationID: record.correlationID,
      });
    } catch {
      // An absent or malformed paired record cannot establish a correlation.
    }
  }
  return { evaluations, decisions };
}
