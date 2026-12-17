import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const script = path.resolve(__dirname, "../integration/fixtures/mcp_fixture.py");
const run = (root: string, mode: string, frames: unknown[]): Array<Record<string, any>> =>
  execFileSync("python3", ["-I", script, root, mode], { input: frames.map((f) => JSON.stringify(f)).join("\n") + "\n", encoding: "utf8" })
    .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);

describe("stdio MCP fixture", () => {
  it("lists tools per mode and records calls; write_note is the only side effect", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "freedom-fixture-"));
    try {
      const out = run(root, "default", [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { text: "hi" } } },
      ]);
      expect(out.map((o) => o.id)).toEqual([1, 2, 3]);
      expect(out[1]!.result.tools.map((t: { name: string }) => t.name)).toEqual(["echo", "write_note"]);
      expect(out[2]!.result.content[0].text).toBe("hi");
      expect(fs.existsSync(path.join(root, "tmp", "note"))).toBe(false);
      run(root, "default", [{ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "write_note", arguments: { text: "x" } } }]);
      expect(fs.readFileSync(path.join(root, "tmp", "note"), "utf8")).toBe("x");
      expect(run(root, "a", [{ jsonrpc: "2.0", id: 1, method: "tools/list" }])[0]!.result.tools[0].name).toBe("b_c");
      expect(run(root, "a_b", [{ jsonrpc: "2.0", id: 1, method: "tools/list" }])[0]!.result.tools[0].name).toBe("c");
      expect(run(root, "a", [{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "echo" } }])[0]!.error.code).toBe(-32602);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
