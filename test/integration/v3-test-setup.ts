import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { packFreedom, requireRuntime } from "./v3-run.js";

type SetupDependencies = {
  env: NodeJS.ProcessEnv;
  tmpBase: string;
  requireRuntime: () => void;
  packFreedom: (tmpBase: string) => string;
};

export function initializeV3Suite(
  prefix: string,
  dependencies: Partial<SetupDependencies> = {},
): { evidence: string; tarball: string } {
  const env = dependencies.env ?? process.env;
  const tmpBase = dependencies.tmpBase ?? fs.mkdtempSync(path.join(os.tmpdir(), `freedom-v3-${prefix}-`));
  const preflight = dependencies.requireRuntime ?? requireRuntime;
  const pack = dependencies.packFreedom ?? packFreedom;

  preflight();
  const evidence = env.FREEDOM_ACCEPTANCE_EVIDENCE || fs.mkdtempSync(path.join(tmpBase, `freedom-v3-${prefix}-`));
  fs.mkdirSync(evidence, { recursive: true });
  return { evidence, tarball: pack(tmpBase) };
}
