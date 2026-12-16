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
});
