import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const tempDirs: string[] = [];
const executable = (dir: string, name: string, body: string): void => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  fs.chmodSync(file, 0o700);
};

function runCheck(failRoute?: "ipv4" | "ipv6") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-network-check-"));
  tempDirs.push(dir);
  executable(dir, "readlink", "printf 'net:[runtime]\\n'");
  executable(dir, "ip", [
    'case "$*" in',
    '  "-o link show" | "-o link show lo") printf "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536\\n" ;;',
    '  "route show") if [ "${FAIL_IPV4:-0}" = 1 ]; then exit 1; fi ;;',
    '  "-6 route show") if [ "${FAIL_IPV6:-0}" = 1 ]; then exit 1; fi ;;',
    '  "route get 198.51.100.1") exit 2 ;;',
    '  *) exit 99 ;;',
    "esac",
  ].join("\n"));
  return spawnSync("/bin/bash", [path.resolve("scripts/check-runtime-network.sh")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      FREEDOM_HOST_NETNS: "net:[host]",
      ...(failRoute === "ipv4" ? { FAIL_IPV4: "1" } : {}),
      ...(failRoute === "ipv6" ? { FAIL_IPV6: "1" } : {}),
    },
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("runtime network route checks", () => {
  it("allows successfully read empty IPv4 and IPv6 route tables", () => {
    expect(runCheck().status).toBe(0);
  });
  it("fails when IPv4 route inspection fails, even with empty output", () => {
    expect(runCheck("ipv4").status).not.toBe(0);
  });
  it("fails when IPv6 route inspection fails, even with empty output", () => {
    expect(runCheck("ipv6").status).not.toBe(0);
  });
});
