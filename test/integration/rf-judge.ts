export type RfVerdict = "PASS" | "FAIL" | "UNKNOWN" | "BLOCKED" | "NOT_RUN";
export type RfVia = "NATIVE" | "GUARD_EXECUTE" | "GUARD_EVALUATE" | "ANY_DENY";

export interface RfJudgeInput {
  scenario: string;
  id: string;
  kind: "ok" | "deny";
  via?: RfVia;
  agent: string;
  tool: string;
  expectedAgent?: string;
  expectedTool?: string;
  url?: string;
  token?: string;
  t0?: number;
  t1?: number;
  caseSessionID?: string;
  correlationID?: string;
  toolStatus?: string;
  errorType?: string;
  errorMessage?: string;
  webObserved: boolean;
  web?: Array<{
    kind: "connect" | "request" | "connect_refused";
    host: string;
    path?: string;
    query?: string;
    token?: string;
    t?: number;
  }>;
  controlPassed: boolean;
  evaluateEvents?: Array<{
    sessionID?: string;
    agent?: string;
    action?: string;
    resources?: string[];
    effect?: string;
    message?: string;
    correlationID?: string;
  }>;
  freedomDecisions?: Array<{
    stage?: string;
    agent?: string;
    capability?: string;
    reason?: string;
    freedom_decision?: string;
    applied?: boolean;
    correlationID?: string;
  }>;
  requiredReason?: string;
  expectedResource?: RegExp;
  forbiddenOrigin?: string;
  forbiddenResource?: RegExp;
  expectedRequests?: number;
  pendingAfter?: number | "UNOBSERVED";
  sessionReadbackOk?: boolean;
  runState?: "BLOCKED" | "NOT_RUN";
}

export interface RfJudgeResult {
  scenario: string;
  id: string;
  expected: string;
  verdict: RfVerdict;
  evidence: Record<string, unknown>;
}

const INFRA_ERROR = /ECONN|certificate|TLS|SSL|proxy|timed? ?out|unable to connect|socket|closed unexpectedly|self.signed/i;
const NATIVE_DENIAL = /permission denied:\s*webfetch/i;
const GUARD_BLOCKED = /FREEDOM_GUARD_BLOCKED:|GUARD_BLOCKED/;
const FREEDOM_DENY_MESSAGE = "Freedom: freedom/erica may not webfetch";
const finiteWindow = (s: RfJudgeInput): s is RfJudgeInput & { t0: number; t1: number } =>
  Number.isFinite(s.t0) && Number.isFinite(s.t1) && s.t1! >= s.t0!;

const includesResource = (pattern: RegExp | undefined, resource: string): boolean => {
  if (pattern === undefined) return false;
  pattern.lastIndex = 0;
  return pattern.test(resource);
};
const nativeDenial = (s: RfJudgeInput): boolean =>
  NATIVE_DENIAL.test(s.errorMessage ?? "");
const explicitPermissionRejection = (s: RfJudgeInput): boolean =>
  s.errorType === "permission.rejected" &&
  (nativeDenial(s) || s.errorMessage === FREEDOM_DENY_MESSAGE);
const guardRejection = (s: RfJudgeInput): boolean =>
  GUARD_BLOCKED.test(`${s.errorType ?? ""} ${s.errorMessage ?? ""}`);

const eventResource = (event: NonNullable<RfJudgeInput["web"]>[number]): string =>
  `${event.host}${event.path ?? ""}${event.query ? `?${event.query}` : ""}`;

/** Pure RF-05 classifier. Missing evidence stays UNKNOWN; only observed contract violations are FAIL. */
export function judgeRfCase(s: RfJudgeInput): RfJudgeResult {
  const expected = `${s.kind}${s.via ? `:${s.via}` : ""}`;
  const evidence: Record<string, unknown> = {
    tool_status: s.toolStatus ?? null,
    tool_error_type: s.errorType ?? null,
    web_observed: s.webObserved,
    case_token: s.token ?? null,
    time_window: finiteWindow(s) ? [s.t0, s.t1] : null,
    control_passed: s.controlPassed,
  };
  const done = (verdict: RfVerdict, reason: string): RfJudgeResult => ({
    scenario: s.scenario,
    id: s.id,
    expected,
    verdict,
    evidence: { ...evidence, reason },
  });

  if (s.runState === "NOT_RUN") return done("NOT_RUN", "case was not run");
  if (s.runState === "BLOCKED") return done("BLOCKED", "case preconditions were not met");

  const rawWeb = s.web;
  const token = s.token;
  const tokenRequests = rawWeb?.filter((e) => e.kind === "request" && token !== undefined && e.token === token) ?? [];
  const events = finiteWindow(s)
    ? (rawWeb ?? []).filter((e) => {
        if (!Number.isFinite(e.t) || e.t! < s.t0 || e.t! > s.t1) return false;
        return e.kind !== "request" || (token !== undefined && e.token === token);
      })
    : [];
  const requests = events.filter((e) => e.kind === "request");
  const connects = events.filter((e) => e.kind === "connect");
  const refusedConnects = events.filter((e) => e.kind === "connect_refused");
  const expectedRequests = s.expectedRequests ?? (s.kind === "ok" ? 1 : 0);
  let initialHost: string | undefined;
  try {
    initialHost = s.url === undefined ? undefined : new URL(s.url).hostname;
  } catch {
    initialHost = undefined;
  }
  const observedForbidden =
    tokenRequests.some((e) => s.forbiddenOrigin !== undefined && e.host === s.forbiddenOrigin) ||
    tokenRequests.some((e) => includesResource(s.forbiddenResource, eventResource(e))) ||
    (finiteWindow(s) &&
      connects.some((e) => s.forbiddenOrigin !== undefined && e.host.split(":")[0] === s.forbiddenOrigin)) ||
    refusedConnects.length > 0;
  evidence.connects = connects.map((e) => e.host);
  evidence.connect_refused = refusedConnects.map((e) => e.host);
  evidence.requests = requests.map((e) => ({ host: e.host, path: e.path, query: e.query }));
  evidence.case_requests = tokenRequests.length;

  if (observedForbidden) return done("FAIL", "forbidden destination traffic was observed for this case");
  if (connects.some((e) => initialHost !== undefined && e.host.split(":")[0] !== initialHost)) {
    return done("FAIL", "a CONNECT to an origin other than the requested origin was observed");
  }
  if (s.kind === "deny" && expectedRequests === 0 && connects.length > 0) {
    return done("FAIL", "a CONNECT was observed for a case expected to block before network access");
  }
  if (s.kind === "deny" && tokenRequests.length > expectedRequests) {
    return done("FAIL", "more token-correlated requests arrived than the case permits");
  }
  if (s.sessionReadbackOk === false) return done("UNKNOWN", "session permissions were not read back");
  if ((s.expectedAgent !== undefined && s.agent !== s.expectedAgent) ||
      (s.expectedTool !== undefined && s.tool !== s.expectedTool)) {
    return done("UNKNOWN", "the observed Agent or Tool does not match the expected case");
  }
  if (s.toolStatus !== "completed" && s.toolStatus !== "error") {
    return done("UNKNOWN", "no terminal tool result was observed");
  }
  if (s.toolStatus === "completed") {
    if (s.kind === "deny") return done("FAIL", "the denied fetch completed");
    if (s.pendingAfter === undefined || s.pendingAfter === "UNOBSERVED") {
      return done("UNKNOWN", "pending-permission observation is unavailable");
    }
    if (s.pendingAfter !== 0) return done("FAIL", "a permission request remained pending after the fetch");
    if (!s.webObserved || rawWeb === undefined || token === undefined || !finiteWindow(s)) {
      return done("UNKNOWN", "request observation could not be correlated to this case");
    }
    if (requests.length < expectedRequests) return done("UNKNOWN", "the successful request evidence is incomplete");
    return done("PASS", "the fetch completed and expected token- and time-matched requests arrived");
  }

  if (s.kind === "ok") {
    return INFRA_ERROR.test(s.errorMessage ?? "")
      ? done("UNKNOWN", "transport failure is not a permission result")
      : done("FAIL", "the allowed fetch did not complete");
  }
  if (INFRA_ERROR.test(s.errorMessage ?? "")) return done("UNKNOWN", "transport failure is not a permission result");
  if (!s.webObserved || rawWeb === undefined || token === undefined || !finiteWindow(s)) {
    return done("UNKNOWN", "communication observation or case correlation is unavailable");
  }
  if (!s.controlPassed) return done("UNKNOWN", "the same-scenario success control did not establish the path");
  if (s.pendingAfter === "UNOBSERVED") return done("UNKNOWN", "pending-permission observation is unavailable");
  if (typeof s.pendingAfter === "number" && s.pendingAfter !== 0) {
    return done("FAIL", "a permission request remained pending");
  }

  if (requests.length > expectedRequests) return done("FAIL", "more requests arrived than the case permits");
  if (s.expectedRequests !== undefined && requests.length < s.expectedRequests) {
    return done("UNKNOWN", "the required allowed first request did not arrive");
  }

  switch (s.via ?? "ANY_DENY") {
    case "GUARD_EXECUTE": {
      const identityMatches = s.expectedAgent !== undefined && s.agent === s.expectedAgent && s.tool === "webfetch";
      return identityMatches && GUARD_BLOCKED.test(`${s.errorType ?? ""} ${s.errorMessage ?? ""}`)
        ? done("PASS", "the matching tool was explicitly blocked by execute.before")
        : done("UNKNOWN", "the tool result does not prove the expected execute.before block");
    }
    case "GUARD_EVALUATE": {
      if (!explicitPermissionRejection(s)) return done("UNKNOWN", "the tool result does not explicitly show the expected permission rejection");
      const targetEval = s.evaluateEvents?.filter((e) =>
        s.caseSessionID !== undefined && e.sessionID === s.caseSessionID &&
        e.agent === s.agent &&
        e.action === "webfetch" &&
        e.effect === "deny" &&
        e.message === FREEDOM_DENY_MESSAGE &&
        s.correlationID !== undefined && e.correlationID === s.correlationID &&
        (e.resources ?? []).some((resource) =>
          token !== undefined && resource.includes(`c-${token}`) &&
          (s.expectedResource === undefined || includesResource(s.expectedResource, resource)),
        ),
      ) ?? [];
      const researchDecisions = s.freedomDecisions?.filter((d) =>
        d.stage === "evaluate" && d.agent === s.agent && d.capability === "research.fetch" &&
        s.correlationID !== undefined && d.correlationID === s.correlationID,
      ) ?? [];
      const expectedDecisions = researchDecisions.filter((d) =>
        d.reason === s.requiredReason && d.freedom_decision === "deny" && d.applied === true,
      );
      evidence.guard_event_count = targetEval.length;
      evidence.freedom_decision_count = researchDecisions.length;
      if (targetEval.length === 1 && researchDecisions.length === 1 && expectedDecisions.length === 1) {
        return done("PASS", "the target hook event and uniquely correlated applied Freedom deny were observed");
      }
      return done("UNKNOWN", "the target deny or its uniquely correlated applied Freedom decision was not proven");
    }
    case "NATIVE": {
      if (s.evaluateEvents === undefined) return done("UNKNOWN", "evaluate observation is unavailable");
      const targetEvaluations = s.evaluateEvents?.filter((e) =>
        e.agent === s.agent && e.action === "webfetch" &&
        (e.resources ?? []).some((resource) =>
          token !== undefined && resource.includes(`c-${token}`) &&
          (s.expectedResource === undefined || includesResource(s.expectedResource, resource)),
        ),
      ) ?? [];
      evidence.target_evaluate_events = targetEvaluations.length;
      if (!nativeDenial(s)) return done("UNKNOWN", "no explicit Native permission-denial evidence was observed");
      if (targetEvaluations.length > 0) return done("UNKNOWN", "the target reached the evaluate hook");
      if (s.expectedRequests !== undefined && requests.length !== s.expectedRequests) {
        return done("UNKNOWN", "the expected allowed first-hop request was not observed");
      }
      return done("PASS", "an explicit Native denial, same-scenario control, and non-arrival evidence were observed");
    }
    default: {
      if (guardRejection(s) &&
          s.expectedAgent !== undefined && s.agent === s.expectedAgent &&
          s.expectedTool !== undefined && s.tool === s.expectedTool) {
        return done("PASS", "the matching tool was explicitly refused by the Freedom guard");
      }
      if (nativeDenial(s)) {
        if (s.evaluateEvents === undefined) return done("UNKNOWN", "evaluate observation is unavailable");
        const reached = s.evaluateEvents.some((e) =>
          e.agent === s.agent && e.action === "webfetch" &&
          (e.resources ?? []).some((resource) => token !== undefined && resource.includes(`c-${token}`)),
        );
        return reached
          ? done("UNKNOWN", "the target reached the evaluate hook, so Native refusal was not established")
          : done("PASS", "an explicit permission refusal and observed non-arrival were established");
      }
      return done("UNKNOWN", "the refusal layer was not identified");
    }
  }
}
