import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readResearchObservations } from "../integration/research-observations.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("research observation evidence", () => {
  it("distinguishes a missing trace from a successfully read empty trace", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-research-observations-"));
    roots.push(root);
    const evidence = path.join(root, "evidence");
    fs.mkdirSync(evidence);

    expect(readResearchObservations(root, evidence).evaluations).toBeUndefined();

    const tracePath = path.join(root, "rf-observations.jsonl");
    fs.mkdirSync(tracePath);
    expect(readResearchObservations(root, evidence).evaluations).toBeUndefined();

    fs.rmSync(tracePath, { recursive: true });
    fs.writeFileSync(tracePath, "");
    expect(readResearchObservations(root, evidence).evaluations).toEqual([]);
  });

  it("preserves successfully read trace contents in the evidence directory", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-research-observations-"));
    roots.push(root);
    const evidence = path.join(root, "evidence");
    fs.mkdirSync(evidence);
    const trace = '{"correlationID":"evaluate-1","event":{"action":"webfetch"},"decision":{}}\n';
    fs.writeFileSync(path.join(root, "rf-observations.jsonl"), trace);

    readResearchObservations(root, evidence);

    expect(fs.readFileSync(path.join(evidence, "rf-observations.jsonl"), "utf8")).toBe(trace);
  });
});
