import { describe, expect, it } from "vitest";
import { formatterPossible, type ConfigSources } from "../../src/guard/formatter-check.js";

const AT = { directory: "/p/.wt/work", projectID: "prj" };
const sources = (files: Record<string, string | Error>, env: Record<string, string> = {}): ConfigSources => ({
  home: "/h", env,
  read: (p) => {
    const v = files[p];
    if (v instanceof Error) throw v;
    return v;
  },
});
const possible = (files: Record<string, string | Error>, env?: Record<string, string>) => formatterPossible(sources(files, env), AT);
const G = "/h/.config/opencode/opencode.json";
const ON = '{"formatter":true}';

describe("formatterPossible", () => {
  it("is false when no source sets one", () => {
    expect(possible({})).toBe(false);
    expect(possible({ [G]: '{ /* formatter */ "model": "formatter", // "formatter": true\n "x": {"formatter": true}, }' })).toBe(false);
    expect(possible({ [G]: '{"formatter": false}' })).toBe(false);
    expect(possible({ [G]: "  \n" })).toBe(false);
  });
  it.each([
    ["system", "/etc/opencode/opencode.jsonc"], ["global", G], ["overlay", "/h/.config/opencode/project/prj/opencode.json"],
    ["location", "/p/.wt/work/opencode.json"], ["location directory", "/p/.wt/work/.opencode/opencode.jsonc"],
    ["main checkout", "/p/.opencode/opencode.json"], ["file system root", "/opencode.json"],
  ])("finds it in the %s source", (_n, file) => expect(possible({ [file]: ON })).toBe(true));
  it("finds it in the sources the environment names", () => {
    expect(possible({ "/c/x.json": ON }, { OPENCODE_CONFIG: "/c/x.json" })).toBe(true);
    expect(possible({ "/c/opencode.json": ON }, { OPENCODE_CONFIG_DIR: "/c" })).toBe(true);
    expect(possible({ "/x/opencode/opencode.json": ON }, { XDG_CONFIG_HOME: "/x" })).toBe(true);
    expect(possible({}, { OPENCODE_CONFIG_CONTENT: ON })).toBe(true);
  });
  it.each([
    ["an empty object, which enables the built-ins", '{"formatter":{}}'], ["a custom command", '{"formatter":{"x":{"command":["x"],"extensions":[".md"]}}}'],
    ["null", '{"formatter":null}'], ["an escaped key", '{"\\u0066ormatter":true}'], ["after a comment and a trailing comma", '{/* a */"a":[1,],\n"formatter":true,}'],
    ["a key read from a file", '{"{file:k}":true}'], ["part of a key read from a file", '{"form{file:k}":true}'], ["malformed JSON", '{"a":'],
  ])("is true for %s", (_n, text) => expect(possible({ [G]: text })).toBe(true));
  it("expands the environment like the host: raw, or escaped when raw breaks the JSON", () => {
    const text = '{"a":"{env:V}"}';
    expect(possible({ [G]: text }, { V: "plain" })).toBe(false);
    expect(possible({ [G]: text })).toBe(false);
    expect(possible({ [G]: text }, { V: 'x","formatter":true,"b":"' })).toBe(true);
    expect(possible({ [G]: text }, { V: 'a "quoted" word' })).toBe(false);
    expect(possible({ [G]: '{"{env:V}":true}' }, { V: "formatter" })).toBe(true);
    expect(possible({ [G]: '{"key":"{file:~/secret}"}' })).toBe(false);
  });
  it("is true when a source cannot be read", () => expect(possible({ [G]: new Error("EACCES") })).toBe(true));
});
