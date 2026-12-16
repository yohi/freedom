import { describe, expect, it } from "vitest";
import { sanitizeExecute } from "./fixtures/gates-v3-observer/server.js";

describe("sanitizeExecute", () => {
  it("sorts observed keys with English locale ordering without changing sanitized values", () => {
    const event = {
      z: true,
      a: true,
      A: true,
      _: true,
      "a-b": true,
      tool: "execute",
      info: {
        z: true,
        a: true,
        A: true,
        _: true,
        "a-b": true,
        options: {
          z: true,
          a: true,
          A: true,
          _: true,
          "a-b": true,
          namespace: "fixture",
          codemode: true,
        },
      },
    };

    expect(sanitizeExecute(event)).toEqual({
      kind: "execute.before",
      tool: "execute",
      id: undefined,
      codemode: false,
      agent: undefined,
      sessionID: undefined,
      namespace: "fixture",
      codemodeOption: true,
      shape: {
        event: ["_", "a", "A", "a-b", "info", "tool", "z"],
        info: ["_", "a", "A", "a-b", "options", "z"],
        options: ["_", "a", "A", "a-b", "codemode", "namespace", "z"],
      },
    });
  });
});
