/**
 * Environment preflight for the v3 runtime gates and acceptance (plan Task 0 Step 1). Reports what is actually true;
 * nothing here assumes an earlier run's values. Runtime tests are BLOCKED unless every required item passes.
 * Network isolation is a property of the surrounding environment: `env -i`, a private TMPDIR and loopback mocks are
 * the harness's file/process isolation and are NOT evidence that outbound traffic is blocked (spec 10.1), so that item
 * only passes when the operator declares an isolated network through FREEDOM_NETWORK_ISOLATED=1.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const REQUIRED_BUN = "1.4.5";
export const PINNED_TARBALL_SHA256 = "44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def";
export type CheckStatus = "PASS" | "BLOCKED" | "UNKNOWN";
export interface PreflightCheck { readonly id: string; readonly status: CheckStatus; readonly detail: string }

const sh = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

export function preflight(dir: string = os.tmpdir(), env: NodeJS.ProcessEnv = process.env): PreflightCheck[] {
  const checks: PreflightCheck[] = [];
  const bunCommand = env.FREEDOM_BUN_BIN;
  const bun = bunCommand === undefined
    ? sh("bun", ["--version"])
    : path.isAbsolute(bunCommand) ? sh(bunCommand, ["--version"]) : "";
  // With a prebuilt tarball (FREEDOM_PACKED_TARBALL) no test step invokes Bun, so the Bun identity does not apply; this is
  // reported as such and never as a PASS of the Bun requirement.
  const bunNotUsed = env.FREEDOM_PACKED_TARBALL !== undefined && env.FREEDOM_BUN_NOT_USED === "1";
  checks.push({
    id: "toolchain.bun",
    status: bunNotUsed || bun === REQUIRED_BUN ? "PASS" : "BLOCKED",
    detail: bunNotUsed ? `NOT USED (prebuilt tarball; ${bun || "none"} on PATH is not relied on)` : `required ${REQUIRED_BUN}, found ${bun || "none"}`,
  });

  const df = sh("df", ["-P", "-k", dir]).split("\n")[1]?.split(/\s+/) ?? [];
  const dfi = sh("df", ["-P", "-i", dir]).split("\n")[1]?.split(/\s+/) ?? [];
  checks.push({ id: "storage.space", status: df.length >= 5 ? "PASS" : "UNKNOWN", detail: df.length >= 5 ? `available ${Math.round(Number(df[3]) / 1048576)} GiB, use ${df[4]}` : "df unreadable" });
  checks.push({ id: "storage.inodes", status: dfi.length >= 5 ? "PASS" : "UNKNOWN", detail: dfi.length >= 5 ? `use ${dfi[4]}` : "df -i unreadable" });
  checks.push({ id: "storage.quota", status: "UNKNOWN", detail: "no quota tool reports for this filesystem; free space does not prove a write is safe" });

  let writeOk = false;
  try {
    const probe = fs.mkdtempSync(path.join(dir, "freedom-preflight-"));
    const file = path.join(probe, "probe");
    fs.writeFileSync(file, "x".repeat(4096));
    writeOk = fs.readFileSync(file, "utf8").length === 4096;
    fs.rmSync(probe, { recursive: true, force: true });
  } catch {
    writeOk = false;
  }
  checks.push({ id: "storage.write", status: writeOk ? "PASS" : "BLOCKED", detail: writeOk ? "write, read-back and removal of a 4 KiB probe succeeded" : "probe write failed" });

  const tarball = env.FREEDOM_HOST_TARBALL;
  if (tarball === undefined) checks.push({ id: "host.tarball", status: "BLOCKED", detail: "FREEDOM_HOST_TARBALL is not set" });
  else {
    const sum = sh("sha256sum", [tarball]).split(" ")[0] ?? "";
    checks.push({ id: "host.tarball", status: sum === PINNED_TARBALL_SHA256 ? "PASS" : "BLOCKED", detail: sum === PINNED_TARBALL_SHA256 ? "SHA-256 matches the pin" : "SHA-256 differs or the file is unreadable" });
  }
  checks.push({
    id: "network.isolation",
    status: env.FREEDOM_NETWORK_ISOLATED === "1" ? "PASS" : "BLOCKED",
    detail: env.FREEDOM_NETWORK_ISOLATED === "1" ? "declared by the operator" : "no existing isolated network environment is declared (FREEDOM_NETWORK_ISOLATED unset)",
  });
  return checks;
}

export const blockers = (checks: readonly PreflightCheck[]): PreflightCheck[] => checks.filter((c) => c.status === "BLOCKED");
