import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/** Loads a fixture plugin with `@opencode/plugin` replaced by a stub (the Host provides the real one at runtime). */
async function load(rel: string): Promise<any> {
  const src = fs.readFileSync(path.resolve(__dirname, "../integration/fixtures", rel), "utf8").replace('import { Plugin } from "@opencode/plugin"', "const Plugin = { define: (x) => x }");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v3-fixture-"));
  const file = path.join(dir, "server.mjs");
  fs.writeFileSync(file, src);
  return import(pathToFileURL(file).href);
}

function fakeCtx(options: Record<string, unknown>) {
  const hooks: Record<string, (e: any) => any> = {};
  return {
    hooks,
    ctx: {
      options,
      tool: { hook: async (n: string, cb: (e: any) => any) => { hooks[n] = cb; } },
      permission: { hook: async (n: string, cb: (e: any) => any) => { hooks[n] = cb; } },
      agent: { list: async () => [] },
      session: {},
    },
  };
}

describe("v3 observer fixture", () => {
  it("records only fixed fields and never changes the event", async () => {
    const mod = await load("gates-v3-observer/server.js");
    const secret = { token: "SECRET-TOKEN" };
    const exec = { tool: "fixture_v3_echo", id: "call_1", codemode: true, agent: "gate-probe", sessionID: "ses_1", input: secret, info: { options: { namespace: "fixture_v3", other: secret } } };
    const before = JSON.stringify(exec);
    const rec = mod.sanitizeExecute(exec);
    expect(rec).toMatchObject({ kind: "execute.before", tool: "fixture_v3_echo", id: "call_1", codemode: true, agent: "gate-probe", sessionID: "ses_1", namespace: "fixture_v3" });
    expect(rec.shape.info).toEqual(["options"]); // key names only
    expect(JSON.stringify(rec)).not.toContain("SECRET");
    expect(JSON.stringify(exec)).toBe(before);
    const ev = mod.sanitizeEvaluate({ action: "webfetch", resources: ["https://docs.freedom.test/"], source: { id: "call_1", secret: "S" }, metadata: { method: "POST", body: "S" }, agent: "a", sessionID: "s", effect: "allow" });
    expect(ev).toMatchObject({ sourceID: "call_1", method: "POST", action: "webfetch" });
    expect(JSON.stringify(ev)).not.toContain('"S"');
    expect(mod.sanitizeEvaluate({ action: "x" })).toMatchObject({ sourceID: "absent", method: "absent" });
    expect(mod.sanitizeEvaluate({ action: "x", metadata: { method: "weird" } }).method).toBe("other");
  });

  it("its hooks return without rejecting and write only to the JSONL file", async () => {
    const mod = await load("gates-v3-observer/server.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v3-obs-"));
    const jsonlFile = path.join(dir, "e.jsonl");
    const { ctx, hooks } = fakeCtx({ outFile: path.join(dir, "o.json"), jsonlFile, cases: [] });
    await mod.default.setup(ctx);
    await expect(hooks["execute.before"]!({ tool: "t", id: "i", codemode: false })).resolves.toBeUndefined();
    expect(hooks.evaluate!({ action: "a", resources: [] })).toBeUndefined();
    expect(fs.readFileSync(jsonlFile, "utf8").trim().split("\n")).toHaveLength(2);
  });
});

describe("v3 deny fixture", () => {
  it("rejects only the named tools and records each rejection", async () => {
    const mod = await load("gates-v3-deny/server.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v3-deny-"));
    const jsonlFile = path.join(dir, "d.jsonl");
    const { ctx, hooks } = fakeCtx({ jsonlFile, deny: ["opencode_session_search", "execute"] });
    await mod.default.setup(ctx);
    await expect(hooks["execute.before"]!({ tool: "opencode_session_search", id: "i1" })).rejects.toThrow(/V3_DENY_FIXTURE/);
    await expect(hooks["execute.before"]!({ tool: "execute", id: "i2", codemode: false })).rejects.toThrow(/V3_DENY_FIXTURE/);
    await expect(hooks["execute.before"]!({ tool: "read", id: "i3" })).resolves.toBeUndefined();
    expect(fs.readFileSync(jsonlFile, "utf8").trim().split("\n").map((l) => JSON.parse(l).tool)).toEqual(["opencode_session_search", "execute"]);
  });

  it("still rejects when the record cannot be written", async () => {
    const mod = await load("gates-v3-deny/server.js");
    const { ctx, hooks } = fakeCtx({ jsonlFile: "/nonexistent-dir/x.jsonl" });
    await mod.default.setup(ctx);
    await expect(hooks["execute.before"]!({ tool: "execute", id: "i" })).rejects.toThrow(/V3_DENY_FIXTURE/);
  });
});
