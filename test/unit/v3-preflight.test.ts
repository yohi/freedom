import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blockers, preflight, REQUIRED_BUN } from "../integration/v3-preflight.js";

describe("v3 runtime preflight", () => {
  it("blocks without a declared isolated network or a host tarball", () => {
    const checks = preflight(undefined, {});
    expect(blockers(checks).map((c) => c.id)).toEqual(expect.arrayContaining(["network.isolation", "host.tarball"]));
    expect(checks.find((c) => c.id === "storage.quota")!.status).toBe("UNKNOWN");
    expect(checks.find((c) => c.id === "storage.write")!.status).toBe("PASS");
  });
  it("accepts only the exact Bun version", () => {
    const bun = preflight(undefined, {}).find((c) => c.id === "toolchain.bun")!;
    expect(bun.detail).toContain(REQUIRED_BUN);
    expect(bun.status).toBe(bun.detail.endsWith(`found ${REQUIRED_BUN}`) ? "PASS" : "BLOCKED");
  });
  it("network isolation is only trusted when declared", () => {
    expect(preflight(undefined, { FREEDOM_NETWORK_ISOLATED: "1" }).find((c) => c.id === "network.isolation")!.status).toBe("PASS");
  });
  it("checks the explicitly supplied absolute Bun executable", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-bun-preflight-"));
    const bun = path.join(dir, "bun");
    try {
      fs.writeFileSync(bun, "#!/bin/sh\nprintf '1.4.5\\n'\n", { mode: 0o700 });
      fs.chmodSync(bun, 0o700);
      const check = preflight(undefined, { FREEDOM_BUN_BIN: bun }).find((c) => c.id === "toolchain.bun")!;
      expect(check.status).toBe("PASS");
      expect(check.detail).toContain("1.4.5");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("does not treat an empty packed-tarball path as a prebuilt tarball", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-bun-empty-tarball-"));
    const bun = path.join(dir, "bun");
    try {
      fs.writeFileSync(bun, "#!/bin/sh\nprintf '1.4.4\\n'\n", { mode: 0o700 });
      fs.chmodSync(bun, 0o700);
      const check = preflight(undefined, {
        FREEDOM_BUN_BIN: bun,
        FREEDOM_PACKED_TARBALL: "",
        FREEDOM_BUN_NOT_USED: "1",
      }).find((c) => c.id === "toolchain.bun")!;
      expect(check.status).toBe("BLOCKED");
      expect(check.detail).toContain("found 1.4.4");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("allows Bun to be omitted for a non-empty prebuilt tarball", () => {
    const check = preflight(undefined, {
      FREEDOM_PACKED_TARBALL: "/tmp/freedom.tgz",
      FREEDOM_BUN_NOT_USED: "1",
    }).find((c) => c.id === "toolchain.bun")!;
    expect(check.status).toBe("PASS");
    expect(check.detail).toContain("NOT USED");
  });
});
