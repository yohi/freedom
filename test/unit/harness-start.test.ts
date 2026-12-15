import { describe, expect, it } from "vitest";
import { pickPorts } from "../integration/harness/start.js";

describe("acceptance harness port selection", () => {
  it("selects three distinct ports when the web Mock is enabled", async () => {
    const ports = await pickPorts(true);
    expect(new Set([ports.serverPort, ports.mockPort, ports.webPort]).size).toBe(3);
  });

  it("selects distinct host and LLM Mock ports without a web Mock", async () => {
    const ports = await pickPorts(false);
    expect(new Set([ports.serverPort, ports.mockPort]).size).toBe(2);
    expect(ports.webPort).toBeUndefined();
  });
});
