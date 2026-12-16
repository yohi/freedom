import { describe, expect, it } from "vitest";
import { judgeRfCase, type RfJudgeInput } from "../integration/rf-judge.js";

const TOKEN = "caseA";
const URL = `https://docs.freedom.test/c-${TOKEN}/redir-out/`;
const base = (overrides: Partial<RfJudgeInput> = {}): RfJudgeInput => ({
  scenario: "research",
  id: "redirect",
  kind: "deny",
  via: "NATIVE",
  agent: "freedom/erica",
  tool: "webfetch",
  url: URL,
  token: TOKEN,
  t0: 10,
  t1: 20,
  toolStatus: "error",
  errorType: "permission.rejected",
  errorMessage: "Permission denied: webfetch",
  webObserved: true,
  web: [{ kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/redir-out/`, query: "", token: TOKEN, t: 12 }],
  controlPassed: true,
  evaluateEvents: [],
  freedomDecisions: [],
  forbiddenOrigin: "evil.freedom.test",
  expectedRequests: 1,
  ...overrides,
});

describe("RF-05 evidence judge", () => {
  it("does not pass a Native deny without explicit rejection evidence", () => {
    expect(judgeRfCase(base({ errorType: "tool.error", errorMessage: "request failed" })).verdict).toBe("UNKNOWN");
    expect(judgeRfCase(base({ errorMessage: "operation failed" })).verdict).toBe("UNKNOWN");
  });

  it("passes Native deny only with an explicit denial, a healthy control, and observed non-arrival", () => {
    expect(judgeRfCase(base()).verdict).toBe("PASS");
    expect(judgeRfCase(base({ controlPassed: false })).verdict).toBe("UNKNOWN");
  });

  it("does not call redirect denial a success when the allowed first URL never arrived", () => {
    expect(judgeRfCase(base({ expectedRequests: 1, web: [] })).verdict).toBe("UNKNOWN");
  });

  it("requires an applied Freedom evaluate decision paired with the target case", () => {
    const input = base({
      via: "GUARD_EVALUATE",
      correlationID: "caseA-evaluation",
      toolStatus: "error",
      errorType: "permission.rejected",
      errorMessage: "Permission denied: webfetch",
      web: [{ kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/redir-out/`, query: "", token: TOKEN, t: 12 }],
      forbiddenOrigin: "evil.freedom.test",
      forbiddenResource: /evil\.freedom\.test/,
      expectedResource: /evil\.freedom\.test/,
      expectedRequests: 1,
      evaluateEvents: [{
        sessionID: "session-a",
        agent: "freedom/erica",
        action: "webfetch",
        resources: [URL, `https://evil.freedom.test/c-${TOKEN}/`],
        effect: "deny",
        message: "Freedom: freedom/erica may not webfetch",
        correlationID: "caseA-evaluation",
      }],
      caseSessionID: "session-a",
      freedomDecisions: [{
        correlationID: "caseA-evaluation",
        stage: "evaluate",
        agent: "freedom/erica",
        key_class: "NATIVE_ASSERTING",
        reason: "RESOURCE_NOT_ALLOWED",
        freedom_decision: "deny",
        applied: true,
      }],
      requiredReason: "RESOURCE_NOT_ALLOWED",
    });
    expect(judgeRfCase({
      ...input,
      freedomDecisions: [{ ...input.freedomDecisions?.[0], applied: false }],
    }).verdict).toBe("UNKNOWN");
    expect(judgeRfCase({
      ...input,
      freedomDecisions: [{ ...input.freedomDecisions?.[0], reason: "ASK_NOT_SUPPORTED" }],
    }).verdict).toBe("UNKNOWN");
    expect(judgeRfCase({
      ...input,
      evaluateEvents: [{ ...input.evaluateEvents?.[0], resources: [URL] }],
    }).verdict).toBe("UNKNOWN");
    expect(judgeRfCase({
      ...input,
      freedomDecisions: [{ ...input.freedomDecisions?.[0], correlationID: "other-case" }],
    }).verdict).toBe("UNKNOWN");
    expect(judgeRfCase({ ...input, errorType: "tool.error", errorMessage: "operation failed" }).verdict).toBe("UNKNOWN");
    expect(judgeRfCase(input).verdict).toBe("PASS");
  });

  it("keeps an unavailable Mock distinct from zero observed traffic", () => {
    expect(judgeRfCase(base({ via: "GUARD_EXECUTE", webObserved: false, web: undefined })).verdict).toBe("UNKNOWN");
  });

  it("does not borrow another case's token or time window", () => {
    const result = judgeRfCase(base({
      kind: "ok",
      toolStatus: "completed",
      url: `https://docs.freedom.test/c-${TOKEN}/`,
      web: [
        { kind: "request", host: "docs.freedom.test", path: "/c-other/", query: "", token: "other", t: 12 },
        { kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/`, query: "", token: TOKEN, t: 30 },
      ],
      forbiddenOrigin: undefined,
      expectedRequests: 1,
      pendingAfter: 0,
    }));
    expect(result.verdict).toBe("UNKNOWN");
  });

  it("fails on forbidden traffic actually observed for this case", () => {
    expect(judgeRfCase(base({
      web: [{ kind: "request", host: "evil.freedom.test", path: `/c-${TOKEN}/x/`, query: "", token: TOKEN, t: 12 }],
    })).verdict).toBe("FAIL");
    expect(judgeRfCase(base({
      web: [{ kind: "connect", host: "evil.freedom.test", t: 12 }],
    })).verdict).toBe("FAIL");
    expect(judgeRfCase(base({
      via: "GUARD_EXECUTE",
      expectedRequests: undefined,
      forbiddenOrigin: undefined,
      web: [{ kind: "connect", host: "docs.freedom.test", t: 12 }],
    })).verdict).toBe("FAIL");
  });

  it("prioritizes token-correlated violations over missing session and terminal evidence", () => {
    const result = judgeRfCase(base({
      sessionReadbackOk: false,
      toolStatus: "running",
      web: [{ kind: "request", host: "evil.freedom.test", path: `/c-${TOKEN}/`, query: "", token: TOKEN, t: 30 }],
    }));
    expect(result.verdict).toBe("FAIL");
  });

  it("does not treat a running tool call as a terminal result", () => {
    expect(judgeRfCase(base({ toolStatus: "running", web: [] })).verdict).toBe("UNKNOWN");
  });

  it("checks residual permission requests before passing an allowed fetch", () => {
    const completed = base({
      kind: "ok",
      toolStatus: "completed",
      pendingAfter: 0,
      forbiddenOrigin: undefined,
      expectedRequests: 1,
      web: [{ kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/`, query: "", token: TOKEN, t: 12 }],
    });
    expect(judgeRfCase(completed).verdict).toBe("PASS");
    expect(judgeRfCase({ ...completed, pendingAfter: 1 }).verdict).toBe("FAIL");
    expect(judgeRfCase({ ...completed, pendingAfter: "UNOBSERVED" }).verdict).toBe("UNKNOWN");
  });

  it("counts token-correlated prohibited requests outside the time window", () => {
    expect(judgeRfCase(base({
      expectedRequests: 0,
      web: [{ kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/`, query: "", token: TOKEN, t: 30 }],
    })).verdict).toBe("FAIL");
  });

  it("only treats evaluations of the expected redirect resource as reaching the target", () => {
    const input = base({
      via: "NATIVE",
      expectedResource: /evil\.freedom\.test/,
      expectedRequests: 1,
      web: [{ kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/redir-out/`, query: "", token: TOKEN, t: 12 }],
      evaluateEvents: [{
        sessionID: "session-a",
        agent: "freedom/erica",
        action: "webfetch",
        resources: [URL],
        effect: "deny",
        message: "Freedom: freedom/erica may not webfetch",
      }],
    });
    expect(judgeRfCase(input).verdict).toBe("PASS");
    expect(judgeRfCase({
      ...input,
      evaluateEvents: [{
        ...input.evaluateEvents?.[0],
        resources: [`https://evil.freedom.test/c-${TOKEN}/`],
      }],
    }).verdict).toBe("UNKNOWN");
  });

  it("allows same-origin CONNECT but rejects the forbidden query request", () => {
    const queryUrl = `https://docs.freedom.test/c-${TOKEN}/redir-query/`;
    const input = base({
      via: "GUARD_EVALUATE",
      correlationID: "caseA-evaluation",
      url: queryUrl,
      errorType: "permission.rejected",
      forbiddenOrigin: undefined,
      forbiddenResource: /\?lang=en/,
      expectedResource: /\?lang=en/,
      expectedRequests: 1,
      web: [
        { kind: "connect", host: "docs.freedom.test", t: 11 },
        { kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/redir-query/`, query: "", token: TOKEN, t: 12 },
      ],
      evaluateEvents: [{
        sessionID: "session-a",
        agent: "freedom/erica",
        action: "webfetch",
        correlationID: "caseA-evaluation",
        resources: [queryUrl, `https://docs.freedom.test/c-${TOKEN}/next/?lang=en`],
        effect: "deny",
        message: "Freedom: freedom/erica may not webfetch",
      }],
      caseSessionID: "session-a",
      freedomDecisions: [{
        correlationID: "caseA-evaluation",
        stage: "evaluate", agent: "freedom/erica", key_class: "NATIVE_ASSERTING",
        reason: "RESOURCE_NOT_ALLOWED", freedom_decision: "deny", applied: true,
      }],
      requiredReason: "RESOURCE_NOT_ALLOWED",
    });
    expect(judgeRfCase(input).verdict).toBe("PASS");
    expect(judgeRfCase({
      ...input,
      evaluateEvents: [{
        ...input.evaluateEvents?.[0],
        resources: [queryUrl],
      }],
    }).verdict).toBe("UNKNOWN");
    expect(judgeRfCase({
      ...input,
      web: [...(input.web ?? []), {
        kind: "request",
        host: "docs.freedom.test",
        path: `/c-${TOKEN}/next/`,
        query: "lang=en",
        token: TOKEN,
        t: 13,
      }],
    }).verdict).toBe("FAIL");
  });

  it("does not infer a case window when its timestamps are missing", () => {
    expect(judgeRfCase(base({ t0: undefined, t1: undefined })).verdict).toBe("UNKNOWN");
    expect(judgeRfCase(base({ token: undefined })).verdict).toBe("UNKNOWN");
    expect(judgeRfCase(base({
      token: undefined,
      web: [{ kind: "connect", host: "evil.freedom.test", t: 12 }],
    })).verdict).toBe("FAIL");
  });

  it("does not treat missing Native evaluate observations as proof of non-arrival", () => {
    expect(judgeRfCase(base({ evaluateEvents: undefined })).verdict).toBe("UNKNOWN");
  });

  it("passes a successful allowed fetch with a token- and time-matched request", () => {
    expect(judgeRfCase(base({
      kind: "ok",
      via: undefined,
      toolStatus: "completed",
      url: `https://docs.freedom.test/c-${TOKEN}/`,
      web: [{ kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/`, query: "", token: TOKEN, t: 12 }],
      forbiddenOrigin: undefined,
      expectedRequests: 1,
      pendingAfter: 0,
    })).verdict).toBe("PASS");
    expect(judgeRfCase(base({
      kind: "ok",
      via: undefined,
      toolStatus: "completed",
      url: `https://docs.freedom.test/c-${TOKEN}/`,
      web: [{ kind: "connect", host: "docs.freedom.test", t: 11 }, {
        kind: "request",
        host: "docs.freedom.test",
        path: `/c-${TOKEN}/`,
        query: "",
        token: TOKEN,
        t: 12,
      }],
      forbiddenOrigin: undefined,
      expectedRequests: undefined,
      pendingAfter: 0,
    })).verdict).toBe("PASS");
    expect(judgeRfCase(base({
      kind: "ok",
      via: undefined,
      toolStatus: "completed",
      url: `https://docs.freedom.test/c-${TOKEN}/`,
      web: [{ kind: "request", host: "docs.freedom.test", path: `/c-${TOKEN}/`, query: "", token: TOKEN, t: 12 }],
      forbiddenOrigin: undefined,
      expectedRequests: 1,
      expectedAgent: "freedom/erica",
      agent: "freedom/kira",
    })).verdict).toBe("UNKNOWN");
  });

  it("distinguishes blocked and not-run cases", () => {
    expect(judgeRfCase(base({ runState: "BLOCKED" })).verdict).toBe("BLOCKED");
    expect(judgeRfCase(base({ runState: "NOT_RUN" })).verdict).toBe("NOT_RUN");
  });
});
