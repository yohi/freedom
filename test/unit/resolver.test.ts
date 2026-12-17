import { describe, expect, it } from "vitest";
import { AGENT_SPECS } from "../../src/agents/catalog.js";
import { CAPABILITIES, invariantFor, type CapabilityID, type Effect } from "../support/v06-oracle/capabilities.js";
import { DEFAULT_PERMISSION_POLICY, parsePermissionPolicy, type PermissionPolicy } from "../support/v06-oracle/policy.js";
import { fetchAllowFor } from "../support/v06-oracle/policy.js";
import { resolveEvaluate, resolveTool, type DecisionSubject } from "../support/v06-oracle/resolver.js";

const rank: Record<Effect, number> = { allow: 0, ask: 1, deny: 2 };
const EFFECTS: Effect[] = ["allow", "ask", "deny"];
const managed = (id: string): DecisionSubject => {
  const spec = AGENT_SPECS.find((s) => s.id === id);
  if (spec === undefined) throw new Error(id);
  return { kind: "MANAGED", spec, registryVerified: id === "freedom/erica" };
};
const policyOf = (id: string, c: Record<string, string>): PermissionPolicy => {
  const r = parsePermissionPolicy({ agents: { [id]: { capabilities: c } } });
  if (!r.ok) throw new Error(r.error);
  return r.policy;
};
const actionOf = (id: CapabilityID) => CAPABILITIES.find((c) => c.id === id)!.actions[0]!;
const UNIDENTIFIED: DecisionSubject = { kind: "UNIDENTIFIED" };
const NON: DecisionSubject = { kind: "NON_FREEDOM" };
const COLLIDED: DecisionSubject = { kind: "COLLIDED_DISPOSED" };

describe("resolveEvaluate", () => {
  it("monotonic rank for every role capability and valid restriction", () => {
    for (const spec of AGENT_SPECS) {
      for (const cap of CAPABILITIES.filter((c) => c.id !== "research.fetch")) {
        const inv = invariantFor(spec.role, cap.id);
        for (const owner of EFFECTS.filter((e) => rank[e] >= rank[inv])) {
          const policy = policyOf(spec.id, { [cap.id]: owner });
          for (const action of cap.actions) {
            for (const received of EFFECTS) {
              const d = resolveEvaluate(managed(spec.id), action, received, policy);
              const max = Math.max(rank[inv], rank[owner], rank[received]);
              expect(rank[d.freedom_decision!]).toBe(max);
              expect(rank[d.freedom_decision!]).toBeGreaterThanOrEqual(rank[received]);
              expect(d.capability).toBe(cap.id);
              expect(d.invariant).toBe(inv);
              expect(d.owner).toBe(owner);
              expect(d.native_received).toBe(received);
              expect(d.disposition).toBe(d.freedom_decision === received ? "UNCHANGED" : "TIGHTEN");
              expect(d.final_host_effect).toBe("UNKNOWN");
              expect(d.stage).toBe("evaluate");
              expect(d.agent).toBe(spec.id);
            }
          }
        }
      }
    }
  });

  it("reasons follow the fixed order", () => {
    const kira = managed("freedom/kira");
    const restricted = policyOf("freedom/kira", { "filesystem.edit": "ask" });
    expect(resolveEvaluate(kira, "edit", "allow", restricted).reason).toBe("OWNER_RESTRICTION");
    expect(resolveEvaluate(kira, "shell", "allow", DEFAULT_PERMISSION_POLICY).reason).toBe("INVARIANT_LIMIT");
    expect(resolveEvaluate(kira, "edit", "deny", restricted).reason).toBe("NATIVE_MORE_RESTRICTIVE");
    expect(resolveEvaluate(kira, "edit", "ask", restricted).reason).toBe("NATIVE_UNCHANGED");
    expect(resolveEvaluate(kira, "read", "allow", DEFAULT_PERMISSION_POLICY).reason).toBe("NATIVE_UNCHANGED");
    // owner equal to invariant is not an owner restriction
    expect(resolveEvaluate(managed("freedom/andrew"), "edit", "allow", DEFAULT_PERMISSION_POLICY).reason).toBe("INVARIANT_LIMIT");
  });

  it("unknown action and effect fail closed", () => {
    const kira = managed("freedom/kira");
    for (const action of ["constructor", "__proto__", "execute", "", undefined, null, {}, 3]) {
      const d = resolveEvaluate(kira, action, "allow", DEFAULT_PERMISSION_POLICY);
      expect(d.freedom_decision).toBe("deny");
      expect(d.capability).toBe("UNKNOWN");
      expect(d.reason).toBe("UNKNOWN_CAPABILITY");
      expect(d.disposition).toBe("TIGHTEN");
    }
    expect(resolveEvaluate(kira, "execute", "deny", DEFAULT_PERMISSION_POLICY).disposition).toBe("UNCHANGED");
    for (const received of ["constructor", "__proto__", "", undefined, null, {}, 1, "ALLOW"]) {
      const d = resolveEvaluate(kira, "read", received, DEFAULT_PERMISSION_POLICY);
      expect(d.freedom_decision).toBe("deny");
      expect(d.reason).toBe("UNKNOWN_EFFECT");
      expect(d.native_received).toBeNull();
      expect(d.disposition).toBe("TIGHTEN");
    }
    // unknown effect outranks unknown capability
    expect(resolveEvaluate(kira, "execute", "maybe", DEFAULT_PERMISSION_POLICY).reason).toBe("UNKNOWN_EFFECT");
  });

  it("unidentified unknown effect denies", () => {
    for (const received of ["constructor", undefined, null, {}, "x"]) {
      const d = resolveEvaluate(UNIDENTIFIED, "read", received, DEFAULT_PERMISSION_POLICY);
      expect(d.freedom_decision).toBe("deny");
      expect(d.disposition).toBe("TIGHTEN");
      expect(d.reason).toBe("UNIDENTIFIED");
      expect(d.agent).toBe("UNIDENTIFIED");
    }
    const a = resolveEvaluate(UNIDENTIFIED, "read", "allow", DEFAULT_PERMISSION_POLICY);
    expect([a.freedom_decision, a.disposition]).toEqual(["ask", "TIGHTEN"]);
    for (const e of ["ask", "deny"] as const) {
      const d = resolveEvaluate(UNIDENTIFIED, "read", e, DEFAULT_PERMISSION_POLICY);
      expect([d.freedom_decision, d.disposition]).toEqual([e, "UNCHANGED"]);
    }
  });

  it("non-managed pass-through", () => {
    for (const subject of [NON, COLLIDED]) {
      for (const received of ["allow", "constructor", undefined, {}]) {
        const d = resolveEvaluate(subject, {}, received, DEFAULT_PERMISSION_POLICY);
        expect(d.disposition).toBe("PASS_THROUGH");
        expect(d.reason).toBe("NOT_MANAGED");
        expect(d.freedom_decision).toBeNull();
        expect(d.final_host_effect).toBe("UNKNOWN");
      }
    }
  });
});

describe("resolveTool", () => {
  it("owner deny blocks all mapped tools", () => {
    const kira = managed("freedom/kira");
    const edit = policyOf("freedom/kira", { "filesystem.edit": "deny" });
    for (const tool of ["edit", "write", "patch"]) {
      const d = resolveTool(kira, tool, edit);
      expect([d.disposition, d.freedom_decision, d.reason, d.capability]).toEqual(["BLOCK", "deny", "OWNER_RESTRICTION", "filesystem.edit"]);
    }
    const search = policyOf("freedom/meyrin", { "filesystem.search": "deny" });
    for (const tool of ["glob", "grep"]) {
      expect(resolveTool(managed("freedom/meyrin"), tool, search).disposition).toBe("BLOCK");
    }
    const inv = resolveTool(managed("freedom/andrew"), "write", DEFAULT_PERMISSION_POLICY);
    expect([inv.disposition, inv.reason]).toEqual(["BLOCK", "INVARIANT_LIMIT"]);
  });

  it("ask requires native and final remains unknown", () => {
    const kira = managed("freedom/kira");
    for (const [tool, policy, eff] of [
      ["shell", DEFAULT_PERMISSION_POLICY, "ask"],
      ["edit", policyOf("freedom/kira", { "filesystem.edit": "ask" }), "ask"],
      ["read", DEFAULT_PERMISSION_POLICY, "allow"],
    ] as const) {
      const d = resolveTool(kira, tool, policy);
      expect([d.disposition, d.reason, d.freedom_decision]).toEqual(["REQUIRE_NATIVE", "NATIVE_REQUIRED", eff]);
      expect(d.final_host_effect).toBe("UNKNOWN");
      expect(d.stage).toBe("execute.before");
    }
  });

  it("unknown tool, unidentified and non-managed", () => {
    const kira = managed("freedom/kira");
    for (const tool of ["execute", "bash", "constructor", "", undefined, null, {}]) {
      const d = resolveTool(kira, tool, DEFAULT_PERMISSION_POLICY);
      expect([d.disposition, d.reason, d.freedom_decision, d.capability]).toEqual(["BLOCK", "UNKNOWN_CAPABILITY", "deny", "UNKNOWN"]);
    }
    const u = resolveTool(UNIDENTIFIED, "read", DEFAULT_PERMISSION_POLICY);
    expect([u.disposition, u.reason, u.freedom_decision]).toEqual(["BLOCK", "UNIDENTIFIED", "deny"]);
    for (const subject of [NON, COLLIDED]) {
      for (const tool of ["execute", {}, undefined]) {
        const d = resolveTool(subject, tool, DEFAULT_PERMISSION_POLICY);
        expect([d.disposition, d.reason, d.freedom_decision]).toEqual(["PASS_THROUGH", "NOT_MANAGED", null]);
      }
    }
  });

  it("fixed safe reason fields", () => {
    const secret = "SECRET-/home/x/.env";
    const decisions = [
      resolveEvaluate(managed("freedom/kira"), secret, secret, DEFAULT_PERMISSION_POLICY),
      resolveEvaluate(UNIDENTIFIED, secret, secret, DEFAULT_PERMISSION_POLICY),
      resolveEvaluate(NON, secret, secret, DEFAULT_PERMISSION_POLICY),
      resolveTool(managed("freedom/kira"), secret, DEFAULT_PERMISSION_POLICY),
    ];
    for (const d of decisions) {
      expect(JSON.stringify(d)).not.toContain("SECRET");
      expect(Object.keys(d).sort()).toEqual(
        ["agent", "capability", "disposition", "final_host_effect", "freedom_decision", "invariant", "native_received", "owner", "reason", "stage"].sort(),
      );
      expect(d.final_host_effect).toBe("UNKNOWN");
    }
  });
});

describe("research.fetch resolution (Erica, enabled)", () => {
  const A = "https://docs.freedom.test/";
  const policy = (() => {
    const r = parsePermissionPolicy({ enable: { "freedom/erica": { "research.fetch": { allow: [A, "https://repo.freedom.test/org/repo/"] } } } });
    if (!r.ok) throw new Error(r.error);
    return r.policy;
  })();
  const erica = managed("freedom/erica");
  const ok = `${A}next/`;

  it("allows only when every resource is an allowed URL and the received effect is allow", () => {
    const d = resolveEvaluate(erica, "webfetch", "allow", policy, [ok]);
    expect([d.freedom_decision, d.disposition, d.reason, d.capability]).toEqual(["allow", "UNCHANGED", "NATIVE_UNCHANGED", "research.fetch"]);
    for (const resources of [[ok, "https://evil.test/"], [], undefined, "x", [ok, 1], ["https://docs.freedom.test/a?x=1"]]) {
      const x = resolveEvaluate(erica, "webfetch", "allow", policy, resources);
      expect([x.freedom_decision, x.disposition, x.reason]).toEqual(["deny", "TIGHTEN", "RESOURCE_NOT_ALLOWED"]);
    }
  });

  it("denies a received ask, inside or outside the allowlist", () => {
    for (const resources of [[ok], ["https://evil.test/"], undefined]) {
      const d = resolveEvaluate(erica, "webfetch", "ask", policy, resources);
      expect([d.freedom_decision, d.disposition, d.reason]).toEqual(["deny", "TIGHTEN", "ASK_NOT_SUPPORTED"]);
    }
  });

  it("checks ASK_NOT_SUPPORTED before registry verification", () => {
    const subject = managed("freedom/erica");
    if (subject.kind !== "MANAGED") throw new Error("Erica must be managed");
    const unverified: DecisionSubject = { ...subject, registryVerified: false };
    const ask = resolveEvaluate(unverified, "webfetch", "ask", policy, [ok]);
    const allow = resolveEvaluate(unverified, "webfetch", "allow", policy, [ok]);
    expect(ask.reason).toBe("ASK_NOT_SUPPORTED");
    expect(allow.reason).toBe("AGENT_UNVERIFIED");
  });

  it("keeps a received deny and fails closed on an unknown effect", () => {
    const d = resolveEvaluate(erica, "webfetch", "deny", policy, [ok]);
    expect([d.freedom_decision, d.disposition]).toEqual(["deny", "UNCHANGED"]);
    for (const received of [undefined, "ALLOW", 1]) {
      const x = resolveEvaluate(erica, "webfetch", received, policy, [ok]);
      expect([x.freedom_decision, x.reason]).toEqual(["deny", "UNKNOWN_EFFECT"]);
    }
  });

  it("never loosens: the result rank is at least the received rank for every input", () => {
    for (const received of EFFECTS) {
      for (const resources of [[ok], ["https://evil.test/"], [], undefined]) {
        const d = resolveEvaluate(erica, "webfetch", received, policy, resources);
        expect(rank[d.freedom_decision!]).toBeGreaterThanOrEqual(rank[received]);
      }
    }
  });

  it("is deny by invariant for Erica without enable and for every other agent, even with an allowlist", () => {
    for (const spec of AGENT_SPECS) {
      const p = spec.id === "freedom/erica" ? DEFAULT_PERMISSION_POLICY : policy;
      expect(fetchAllowFor(p, spec)).toEqual([]);
      const d = resolveEvaluate(managed(spec.id), "webfetch", "allow", p, [ok]);
      expect([d.freedom_decision, d.reason, d.capability]).toEqual(["deny", "INVARIANT_LIMIT", "research.fetch"]);
      const t = resolveTool(managed(spec.id), "webfetch", p, { codemode: false, input: { url: ok } });
      expect([t.disposition, t.reason]).toEqual(["BLOCK", "INVARIANT_LIMIT"]);
    }
  });

  it("passes non-Freedom and disposed-collision agents through, and treats UNIDENTIFIED as before", () => {
    expect(resolveEvaluate(NON, "webfetch", "allow", policy, ["https://evil.test/"]).disposition).toBe("PASS_THROUGH");
    expect(resolveEvaluate(COLLIDED, "webfetch", "allow", policy, ["https://evil.test/"]).disposition).toBe("PASS_THROUGH");
    expect(resolveEvaluate(UNIDENTIFIED, "webfetch", "allow", policy, [ok]).freedom_decision).toBe("ask");
  });

  it("execute.before requires an allowed url, a non-Code-Mode call and a plain input", () => {
    const pass = (call: unknown) => resolveTool(erica, "webfetch", policy, call as never);
    for (const url of [ok, `${ok}#sec`]) {
      const d = pass({ codemode: false, input: { url, format: "markdown" } });
      expect([d.disposition, d.freedom_decision, d.reason]).toEqual(["REQUIRE_NATIVE", "allow", "NATIVE_REQUIRED"]);
    }
    const blocked = [
      { codemode: true, input: { url: ok } },
      { codemode: false, input: { url: "https://evil.test/" } },
      { codemode: false, input: { url: `${ok}?q=1` } },
      { codemode: false, input: { url: `${A}a%20b` } },
      { codemode: false, input: { url: 12 } },
      { codemode: false, input: {} },
      { codemode: false, input: null },
      { codemode: false, input: [ok] },
      { codemode: false, input: ok },
      { codemode: false, input: Object.defineProperty({}, "url", { get: () => ok }) },
      { codemode: false },
      undefined,
    ];
    for (const call of blocked) {
      const d = pass(call);
      expect([d.disposition, d.reason]).toEqual(["BLOCK", "RESOURCE_NOT_ALLOWED"]);
    }
  });

  it("accepts only Object.prototype or null-prototype inputs without invoking accessors", () => {
    const decide = (input: unknown) => resolveTool(erica, "webfetch", policy, { codemode: false, input });
    const nullPrototype = Object.assign(Object.create(null) as object, { url: ok });
    class Input {
      url = ok;
    }
    let getterCalls = 0;
    const accessor = Object.defineProperty({}, "url", {
      get() {
        getterCalls++;
        return ok;
      },
    });
    const badPrototype = Object.create({ url: ok });
    const throwingPrototype = new Proxy({ url: ok }, {
      getPrototypeOf() {
        throw new Error("unreadable prototype");
      },
    });
    const throwingDescriptor = new Proxy({ url: ok }, {
      getOwnPropertyDescriptor() {
        throw new Error("unreadable descriptor");
      },
    });

    for (const input of [{ url: ok }, nullPrototype]) {
      expect(decide(input).disposition).toBe("REQUIRE_NATIVE");
    }
    for (const input of [new Input(), accessor, badPrototype, throwingPrototype, throwingDescriptor]) {
      expect(decide(input).disposition).toBe("BLOCK");
    }
    expect(getterCalls).toBe(0);
  });

  it("leaves the other tools' tool decisions unchanged when no call argument is given", () => {
    expect(resolveTool(managed("freedom/kira"), "edit", DEFAULT_PERMISSION_POLICY).disposition).toBe("REQUIRE_NATIVE");
    expect(resolveTool(managed("freedom/andrew"), "edit", DEFAULT_PERMISSION_POLICY).reason).toBe("INVARIANT_LIMIT");
  });
});
