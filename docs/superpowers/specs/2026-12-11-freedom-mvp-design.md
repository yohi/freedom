# Freedom MVP design

- Status: DRAFT — awaiting Human Owner approval
- Date: 2026-12-11 (JST)
- Founding intent: [Issue #1](https://github.com/yohi/freedom/issues/1) (not restated here)
- Evidence: Native capability PoC on OpenCode v2.5.1, run in an isolated environment with a scripted mock LLM
  (artifacts under `/tmp/freedom-research/poc`, summarized in [Evidence](#evidence-and-observed-facts))

## Scope amendment: Agent Library MVP (Owner decision, 2026-12-11)

Gate G3 failed (§11.1). A child session whose prompt the host has accepted but not yet started cannot be
told apart from a never-prompted child, so `IDLE` cannot be decided safely. The Owner accepted the G3
FAIL and narrowed the initial release candidate:

- **In scope (Agent Library MVP):** the Agent Library (`freedom/kira`, `freedom/andrew`,
  `freedom/meyrin`), the role-based permissions, the Permission Guard, native agent registration, the
  plugin server entry, build, package, tests, and README.
- **On HOLD (§11.2 G3):** Session Preparation (`freedom_prepare_session`) and the handoff re-check (§8.5).
  The existing preparation code stays in the repository, but the plugin entry does not register the
  tool or the handoff hook, and no option can enable them. `G3_CONFIRMED` stays `false`; an accepted but
  not started prompt is never classified `IDLE`. No waits, polling, queues, or locks are added to work
  around G3.
- The Agent Library MVP is not the full MVP described below. §8 and acceptance items 4–8 of §11.3 remain
  the design of the held feature, not acceptance criteria for this release candidate.
- **Shell (§7):** kira's automatic `git status*`, `git diff*`, and `git log*` allows are removed, because
  the host may match a chained command (`git status; rm -rf x`) against them. kira's `shell` is `ask`, and
  the guard caps it at `ask` so a user or global `allow` cannot skip the explicit approval.

## 1. Purpose

Freedom MVP adds three things OpenCode V2 does not provide natively, and nothing else:

1. **Agent Library** — namespaced specialist subagents (`freedom/kira`, `freedom/andrew`, `freedom/meyrin`)
   with role-based prompts and permissions and no fixed model.
2. **Permission Guard** — keeps each Freedom agent within its role's permission ceiling, even when user or
   global rules would widen it.
3. **Session Preparation** — one tool that creates an idle child session, moves it to a validated worktree
   or allowed directory, verifies it, and returns a session ID for the native `subagent` tool.

Everything else (running, background execution, notification, result retrieval, cancellation,
parallelism, model selection) stays native.

### Goals

- Works with OpenCode v2.5.1 and no Justice.
- Delegate to a specialist subagent in a different worktree without any work happening in the parent
  checkout.
- Read-only agents cannot change files through any path Freedom can control. Paths it cannot control are
  denied by default. This holds only while the guard is in effect and its blocking gate (§11, G1) has
  passed. Without that, Freedom does not offer read-only agents at all (§11.2).
- Every failure is fail-closed and reported. Freedom never falls back to the parent checkout.

### Non-goals

Freedom does not manage worktrees, session execution, background tasks, parallelism, notification, results,
cancellation, models, or Categories, and it does not encode a development methodology.

It does not implement the other five candidate agents in the MVP (Lacus, Cagalli, Athrun, Mu, Erica). It
does not change the native `subagent` tool or its description. It does not cover Issue #2 (ecosystem /
cross-project work). It does not support v2.3.2 or v2.4.2.

### Anti-goals (failure even if it "works")

- Silently merging Freedom permissions into a user-defined agent, or presenting an undetected collision
  as detected.
- Turning a user `deny` into `allow`.
- Any child work starting in the parent checkout.
- Requiring an `experimental` flag or hook.
- Calling read-only agents a sandbox.

## 2. Approaches considered

| Approach | Trade-off | Decision |
| --- | --- | --- |
| A. Prompt pack only (Markdown agents, no plugin) | Cannot keep a permission ceiling, cannot prepare sessions in a worktree, and creates new `.opencode/agents` files | Rejected |
| B. Thin native-first plugin (Agent Library + Guard + Preparation) | Small surface. Relies on a few native behaviors observed in the PoC | **Chosen** (Owner, 2026-12-11) |
| C. Own delegate tool (create, prompt, wait, collect) | Duplicates native background jobs and notification, and needs the experimental `session.wait` | Rejected (Native First) |

## 3. Constraints

- Host: OpenCode v2.5.1 (tag commit `d98c6c18`). Older hosts are untested and unsupported.
- Plugin API: Promise API from `@opencode/plugin` **2.5.1**, the SDK released with host v2.5.1 (npm
  integrity `sha512-51K7/SGyMPfeEaWfzP6qRGGIkOvP7CxVq6JbonDukEwDNB+23Z0hfGtqmG3XDhzP7MGAhXF9vJp4x7MSrPd6Xw==`).
  It brings `effect` 4.1.0 as its own dependency. Freedom does not import `effect` directly. The plugin must
  not use `experimental.*` APIs.
- No new agent configuration files. Agents are registered at runtime, and options use the plugin's
  `options` object (no `freedom.jsonc` in the MVP).
- No paid inference in tests. Integration tests use the scripted mock LLM approach from the PoC.

## 4. Plugin structure and module boundaries

One npm package (`@yohi/freedom`) exposes one server plugin entry, with plugin ID `freedom`.

```text
src/
  server.ts            Plugin.define: wires modules, owns registrations and cleanup
  options.ts           parse/validate plugin options (pure)
  agents/
    catalog.ts         AgentSpec list (data only); adding an agent = adding a spec
    specs/kira.ts | andrew.ts | meyrin.ts
    register.ts        one ctx.agent.transform registration per spec
    integrity.ts       expected fingerprint vs ctx.agent.get() result (pure compare)
  guard/
    matrix.ts          role -> rules and action ceiling (pure)
    guard.ts           permission "evaluate" hook + tool "execute.before" hook
  prepare/
    boundary.ts        directory allow/deny decision (pure; fs injected)
    machine.ts         preparation state machine (pure; ports injected)
    tool.ts            freedom_prepare_session tool definition (adapter)
    registry.ts        prepared-session records in ctx.storage
  native.ts            narrow port over the ctx calls used (for fakes in tests)
```

Pure modules have no `ctx` access. `native.ts` is the only module that touches the plugin context,
apart from `server.ts` wiring.

**Setup and cleanup order** (limited correction of PR #3, F-002). `setup` runs: parse options → create
the native port → create the `AgentRegistry` (no host call; it never reads agents before all agents are
registered) → install both guard hooks → register the agents. The contract:

- No Freedom agent is registered before both guard hooks are registered. If either hook fails, no agent
  is registered.
- If an agent registration fails, the agents registered so far are withdrawn first. The guard hooks are
  withdrawn only when every agent withdrawal is confirmed (its `dispose()` resolved); otherwise the
  guard stays in place.
- Cleanup uses the same order and disposes each registration at most once. A collision dispose already
  in flight (6.4) is awaited, not repeated.
- Nothing is reported as withdrawn unless its `dispose()` resolved. A guard hook whose withdrawal
  failed is reported as possibly still active.
- `setup` never rejects. A rejection would make the host close the plugin scope and withdraw every
  registration unconditionally, including a guard hook that protects an agent whose withdrawal is
  unconfirmed. At unload the host closes the plugin scope after Freedom's cleanup and withdraws the
  remaining registrations in reverse registration order, so agents go before the guard hooks (host
  source v2.5.1, `core/src/plugin.ts`, `plugin/src/promise/adapter.ts`; not exercised at runtime).

## 5. Native API contract

| Used API | Purpose | Basis |
| --- | --- | --- |
| `ctx.agent.transform`, `ctx.agent.get` | register and inspect agents | Docs |
| `Registration.dispose()` | withdraw one agent's contribution | Docs |
| `ctx.permission.hook("evaluate")` | tighten-only ceiling | Docs ("explicit deny is final"; the hook may set `deny`) |
| `ctx.tool.hook("execute.before")` | block tools that skip permission checks and re-verify handoff | Docs (hook exists). Blocking: source evidence N9; runtime gate G1 (§11.1) |
| `ctx.tool.transform` | register `freedom_prepare_session` | Docs |
| `ctx.session.create({ parentID, agent, title })`, `move`, `get`, `remove` | prepare and clean up child | Docs |
| `ctx.session.get` → `agent`, `parentID`, `location`, `time.busy`, `time.idle` | identity and idleness evidence | Client `SessionInfo` type. Meaning of `busy`/`idle` NOT_PROVEN → gate G3 |
| `ctx.session.context` | message history (never-prompted evidence) | Docs |
| `ctx.worktree.list({ projectID })` | native worktree inventory | Docs |
| `ctx.event.subscribe({ types: ["agent.updated"] })` | invalidate integrity cache | Docs |
| `ctx.storage` | prepared-session records | Docs |

Native behaviors Freedom depends on but that are not documented contracts (observed in the PoC or read
from source; recheck on every host upgrade):

- N1. Creating a session with `parentID` places it at the parent's location. When `location` is also
  given, it is **silently ignored**. Freedom therefore never passes `location`, and always verifies after
  moving.
- N2. Moving an idle session applies immediately and keeps `parentID`.
- N3. Passing `sessionID` to the native `subagent` tool continues a never-prompted child of the caller,
  starts a background job, and delivers `<background-result>`. The native code rejects a child of another
  parent.
- N4. Agents from configuration files merge **after** plugin agent transforms. During setup, neither
  `ctx.agent.list()` nor `editor.list()` shows them. The merge keeps the config's scalar values (prompt,
  description) and appends permissions.
- N5. Global and user permission rules are appended after a plugin agent's rules.
- N6. A tool whose action resolves to `deny` is removed from the model's tool list. A tool that does not
  call `permission.assert` is not checked when it executes.
- N7. Plugin `session.move` does not run the `external_directory` authorization that the
  `opencode.session.move` tool runs.
- N8. Native cancellation is `opencode.session.interrupt`, reached through Code Mode `execute`. It is
  undocumented (source only).
- N9. (Source only.) In `@opencode/plugin` 2.5.1, a rejected Promise in an `execute.before` callback is
  converted into a `Tool.Error` that rejects that one call before the tool runs. Source:
  `plugin/src/promise/adapter.ts` ("Only execute.before may reject a call"). Core fires the hook for direct
  calls, Code Mode nested calls, and durable calls (`core/src/tool.ts`). The event carries the required
  fields `agent` and `sessionID` and a `codemode` flag. A call resumed after suspension reuses its first
  hook outcome. **Not exercised at runtime in the PoC.** Gate G1 later exercised it at runtime (§11.1).
- N10. (Source only.) Continuing an existing child through `subagent` with a different `agent` switches
  the child's agent (`core/src/tool/plugin/subagent.ts`). Freedom does not rely on this and rejects an
  agent change at handoff (§8.4).
- No native API supplies an `active` flag to plugins (plugin `SessionContext` has none), and there is no
  conditional delete (compare-and-remove).

## 6. Agent Library

### 6.1 AgentSpec

```ts
interface AgentSpec {
  id: `freedom/${string}`       // e.g. "freedom/kira"
  role: "implementer" | "read-only"
  revision: number              // bump when prompt or rules change
  description: string
  system: string                // first line: integrity marker, see 6.3
  steps?: number
}
```

Rules and ceilings come from the role (§7), not from each spec. Adding one of the remaining five
candidates means adding a spec file, plus a role if a new permission shape is needed. No model is set:
the native rules apply (explicit `model` argument, then agent model (none), then parent model).

### 6.2 Namespace

IDs use the `freedom/` prefix. `/` is valid: the ID is an unconstrained string, and the docs show nested
IDs. `*` in permission patterns also matches `/`. The namespace makes collisions unlikely but does not
prevent them.

### 6.3 Collision handling

Facts: Freedom cannot see a config-defined agent with the same ID when it registers (N4), and there is no
public field that says where an agent came from.

Design:

1. **Marker.** The first line of each `system` prompt is `[freedom-agent id=<id> rev=<revision>]`. The
   expected fingerprint is the marker, description, mode, and Freedom's rule list as the **prefix** of
   the final permissions.
2. **Check.** After setup, and on every `agent.updated` event, Freedom compares each agent from
   `ctx.agent.get` with its fingerprint. The resulting states are defined in 6.4.
3. **What `VERIFIED` means.** The agent seen at runtime matches Freedom's expected definition. It does
   **not** authenticate who created the agent: another source that copies the marker, description, and
   rule prefix exactly is indistinguishable.
4. **What cannot be detected.** If another definition changes only permissions, the change looks the
   same as global rules (N5) and is not reported as a collision. The guard ceiling (§7) still applies.
   Freedom does not claim to detect it. This is a known limit. The MVP does not extend collision
   detection beyond the fingerprint.

### 6.4 Integrity state machine (per catalog agent)

```text
UNKNOWN (initial; also any failed read)
  ── get ok, matches fingerprint ─────────────▶ VERIFIED
  ── get ok, agent absent ────────────────────▶ MISSING
  ── get ok, mismatch ────────────────────────▶ COLLIDED_PENDING ──dispose──▶ re-read:
        no Freedom marker and no Freedom rule prefix  ▶ COLLIDED_DISPOSED (terminal)
        agent absent                                  ▶ MISSING
        Freedom marker or rule prefix still present   ▶ UNRESOLVED
        re-read failed, or dispose threw              ▶ UNRESOLVED
VERIFIED / MISSING / UNKNOWN ── next recheck ─▶ re-evaluated as above
UNRESOLVED ── next recheck ─▶ re-read only (no second dispose): conditions above, else stays UNRESOLVED
COLLIDED_DISPOSED: never re-registered or re-evaluated in this process (restart required)
```

- `MISSING` (read succeeded, no such agent) is different from `UNKNOWN` (read failed or threw).
- **Serialization.** Rechecks run one at a time on a single promise chain inside the registry. An
  `agent.updated` event that arrives during a recheck, including the one caused by Freedom's own
  `dispose`, sets a "dirty" flag and triggers exactly one more recheck afterwards. Each transition is
  applied only if its recheck generation is still current. This is ordering inside one object, not a
  lock manager.
- **Before the first recheck completes**, every catalog agent is `UNKNOWN`.

| State | Guard | Session Preparation | Handoff |
| --- | --- | --- | --- |
| `VERIFIED` | applies | allowed | allowed |
| `COLLIDED_DISPOSED` | does not apply (Freedom's rules withdrawn; not Freedom's agent) | refused (`AGENT_UNAVAILABLE`) | refused (`HANDOFF_MISMATCH`) |
| `UNKNOWN`, `MISSING`, `COLLIDED_PENDING`, `UNRESOLVED` | applies tighten-only (fail-closed) | refused (`AGENT_UNAVAILABLE`) | refused (`HANDOFF_MISMATCH`) |

No state that Freedom cannot confirm is ever moved out of the guard's scope. Only a confirmed disposal
(`COLLIDED_DISPOSED`) removes an agent from the guard.

## 7. Permission Matrix

Freedom replaces the permissions from `Agent.Info.default`, so there is no `* allow`. Rules are evaluated
last-match-wins. User and global rules come after Freedom's (N5), and the guard caps the result.

| Action | `freedom/kira` (implementer) | `freedom/andrew`, `freedom/meyrin` (read-only) |
| --- | --- | --- |
| `*` (baseline, first rule) | deny | deny |
| `read`, `glob`, `grep` | allow | allow |
| `read` `*.env`, `*.env.*` | ask | ask |
| `read` `*.env.example` | allow | allow |
| `edit` (edit, write, patch) | allow | deny |
| `shell` | ask (capped at ask by the guard) | deny |
| `question`, `skill` | allow | allow |
| `external_directory` | deny | deny |
| `execute` (Code Mode) | deny | deny |
| `subagent` | deny | deny |
| `freedom_prepare_session` | deny | deny |
| `webfetch`, `websearch` | deny | deny |
| MCP and other plugin tools | deny (baseline) | deny (baseline) |

**Ceiling** (the guard's allowed-action set):

- implementer: `read`, `glob`, `grep`, `edit`, `shell`, `question`, `skill`
- read-only: `read`, `glob`, `grep`, `question`, `skill`

**Guarantee scope.**

| Layer | What it guarantees | Can user or global rules override it? |
| --- | --- | --- |
| Action ceiling (guard) | No action outside the role's ceiling is allowed for a guarded agent | No. The guard turns such `allow`/`ask` into `deny`. It never turns `deny` into anything else |
| Shell approval cap (guard, implementer) | kira's `shell` is never more permissive than `ask` | No. The guard turns a `shell` `allow` into `ask`, for example when a global `shell *` allow exists |
| Resource-level defaults (table above), e.g. `.env` ask | Freedom's defaults only | **Yes.** Later user or global rules (N5) can widen them within the ceiling. Not guaranteed |
| User and global denies | Kept: they come after Freedom's rules, and denies never reach the guard | n/a (they are the user's) |

**Identity resolution** (who is acting).

| Hook | Source | Fallback |
| --- | --- | --- |
| `execute.before` | `event.agent` (required field, N9) | none |
| `evaluate` | `event.agent` (optional) | `session.get(event.sessionID).agent` |

| Identity class | Condition | Guard behavior |
| --- | --- | --- |
| `FREEDOM` | the ID is in the catalog | Apply per the 6.4 state (tighten-only unless `COLLIDED_DISPOSED`) |
| `NON_FREEDOM` | an ID was obtained and it is not in the catalog (including other `freedom/*` IDs Freedom does not ship) | Not applied |
| `UNIDENTIFIED` | no ID was obtained (absent, or the fallback lookup failed) | `evaluate`: an `allow` becomes `ask` (the user decides); `ask` and `deny` are unchanged. `execute.before`: the call is blocked with `GUARD_BLOCKED`, because the host type makes `agent` required, so its absence is a host contract violation |

`UNIDENTIFIED` is never treated as `NON_FREEDOM`. The downgrade applies only when identity lookup
fails. Sessions whose identity is confirmed `NON_FREEDOM` are never affected.

**Guard contract.**

1. `permission.hook("evaluate")`: for a guarded agent, any action outside the ceiling becomes `deny`
   with the message `Freedom: <id> may not <action>`. For the implementer role, a `shell` `allow` becomes
   `ask`. Configured denies never reach the hook, and the hook never produces a more permissive effect
   than it received.
2. `tool.hook("execute.before")`: for a guarded agent, a tool whose name is not in the role's tool
   allowlist is rejected (the Promise rejects with `GUARD_BLOCKED`). This covers tools that never call
   `permission.assert` and were made visible by a user allow (N6), including Code Mode nested calls.
   Blocking is a **required** acceptance gate (G1, §11). It is not documentation-only: if G1 fails,
   §11.2 applies.
3. The guard limits OpenCode tool permissions only. An allowed shell command (implementer) runs with the
   user's OS rights. Read-only is not a sandbox.

**Uncontrolled or unverified paths** (not counted as guarantees): mutating MCP tools reached through user
allows (not exercised in the PoC; covered by G1 if `execute.before` blocks them), and side effects of
shell commands the user approves for kira.

## 8. Session Preparation

### 8.1 Tool

`freedom_prepare_session({ agent, directory, title? })` returns
`{ sessionID, agent, directory, parentID }`. It never prompts the child.

Callers hand off with the native `subagent` tool: `subagent({ agent, description, prompt, sessionID })`.
The optional `model` argument follows native semantics. Freedom has no `category` input in the MVP.

### 8.2 Directory boundary

The caller's directory is the parent session's `location.directory`. The input directory must:

1. be absolute; be resolved with `realpath`; exist; and be a directory;
2. not equal the caller's directory, and not be an ancestor of it;
3. be either an **exact** native worktree root of the caller's project (from `worktree.list`, excluding
   the canonical checkout and the caller's directory), or an **exact** entry of
   `options.allowedDirectories` (resolved with `realpath` at setup; missing entries are dropped with a
   warning);
4. if it is a descendant of the caller's directory, be allowed only when it is an exact worktree root.
   This supports layouts such as `.lane/trees/<name>`.

**Precedence.** The exclusions take priority over every allowance, and `allowedDirectories` can never
lift them:

1. the caller's directory and its ancestors (`DIR_PARENT_CHECKOUT`);
2. the project's canonical checkout and its ancestors (`DIR_NOT_ALLOWED`), even when listed in
   `allowedDirectories` or reported by `worktree.list`;
3. only then the exact worktree roots and exact `allowedDirectories` entries.

Allowing the canonical checkout, ancestors, or arbitrary descendants would widen the boundary. That is
an Owner decision and is out of the MVP.

Plugin `move` skips native external-directory authorization (N7), so this boundary is Freedom's own and
is mandatory.

### 8.3 Idleness

Plugins get no native `active` flag (§5). Idleness is classified as follows:

| Class | Evidence required (all of them) |
| --- | --- |
| `IDLE` | `session.context` has no user or assistant messages (only control entries such as `location-switched`), **and** `SessionInfo.time` shows the session is not busy under the semantics confirmed by gate G3 |
| `ACTIVE` | any user or assistant message, or `time` shows it is busy |
| `UNKNOWN` | any read fails, or the `time` semantics are not confirmed (G3 not passed) |

Freedom never infers `IDLE` from message history alone. `UNKNOWN` blocks handoff (`HANDOFF_MISMATCH`)
and automatic deletion, and is reported with the session ID and reason.

### 8.4 State machine

```text
REQUESTED
  → VALIDATING   caller identity FREEDOM or UNIDENTIFIED → CALLER_FORBIDDEN; agent state VERIFIED;
                 agent mode subagent; boundary (8.2)
      ✗ → REJECTED            (no side effects)
  → CREATING     session.create({ parentID: caller, agent, title })   (no location; N1)
      ✗ → REJECTED            (nothing created)
  → MOVING       session.move({ sessionID: child, directory })
      ✗ → CLEANUP
  → VERIFYING    session.get(child): parentID == caller, agent == requested agent,
                 realpath(location) == directory; idleness (8.3) == IDLE
      ✗ → CLEANUP
  → RECORDING    registry.record({ sessionID, parentID, agent, directory, createdAt })
      ✗ → CLEANUP             (error REGISTRY_FAILED)
  → READY        return { sessionID, agent, directory, parentID }

CLEANUP — owner: the same tool call; target: only the child ID returned by this call's create
  re-read: parentID == caller AND agent == requested AND idleness == IDLE
    all true → session.remove(child) → re-read: absent → cleanup "removed"
                                       present or read fails → cleanup "residual"
    any false, or any read fails → no delete → cleanup "residual"
```

A session ID is returned **only** from `READY`. Every other exit raises a `FreedomError` that carries
`cleanup` and, when a child exists, `sessionID` as a residual identifier. Callers must never hand off a
session ID taken from an error.

**Atomicity not claimed.** There is no compare-and-remove (§5), so a client could prompt the child
between Freedom's re-read and `remove`. Freedom narrows the window by re-reading immediately before
removing. It does not claim atomicity. If safety cannot be shown, `residual` wins over deletion.

### 8.5 Handoff integrity (between READY and `subagent`)

`tool.hook("execute.before")` for tool `subagent` with an `input.sessionID`:

1. Look up the registry for `sessionID`:
   - read fails → if `session.get(sessionID).agent` is a catalog agent, or that lookup also fails →
     block with `REGISTRY_UNAVAILABLE`; if the agent is confirmed `NON_FREEDOM` → pass (native rules);
   - read succeeds, no record → pass (not a Freedom-prepared session; native rules apply);
   - record found → step 2.
2. Require all of the following, otherwise block with `HANDOFF_MISMATCH` (details name the failed check):
   - `input.agent` == `record.agent`;
   - `session.get` `agent` == `record.agent` (if the field is present; absent counts as a failure);
   - `parentID` == `record.parentID` == `event.sessionID` (the caller);
   - realpath(`location.directory`) == `record.directory`;
   - idleness (8.3) == `IDLE`;
   - the 6.4 state of `record.agent` is `VERIFIED`.

**Native guarantees** (N3): `subagent` rejects a session that is not a child of the caller.

**Not guaranteed**: the window between this re-check and native prompt admission, and any change made
after handoff. Whether native code would switch the child's agent on its own (N10) is source-only and is
not relied on: Freedom rejects any agent difference before native code runs.

**Never handed off**: prepared sessions remain idle children (observed in the PoC). The MVP does not
delete them automatically. Their records stay in storage, and the tool result says to use them or discard
them through native session removal.

## 9. Errors

Every failure is a tool error `FREEDOM_<CODE>: <message>` with structured details. Codes:

`INVALID_INPUT`, `DIR_NOT_FOUND`, `NOT_A_DIRECTORY`, `DIR_PARENT_CHECKOUT`, `DIR_NOT_ALLOWED`,
`AGENT_UNKNOWN`, `AGENT_NOT_SUBAGENT`, `AGENT_UNAVAILABLE` (not `VERIFIED`), `CALLER_FORBIDDEN`,
`CREATE_FAILED`, `MOVE_FAILED`, `VERIFY_FAILED`, `REGISTRY_FAILED` (record write failed; no session ID is
returned), `REGISTRY_UNAVAILABLE` (record read failed at handoff), `HANDOFF_MISMATCH`, and `GUARD_BLOCKED`
(rejected by the guard's `execute.before`).

Cleanup results are reported as `cleanup: "none" | "removed" | "residual"` with the session ID. No error
path retries, falls back, or picks another directory or agent. A Category mismatch is not applicable in
the MVP (no Category input). Future Category support must reject an unresolved Category explicitly and
never fall back.

## 10. Options

```jsonc
{ "package": "@yohi/freedom", "options": { "allowedDirectories": ["/abs/path"] } }
```

Unknown option keys are rejected at setup: Freedom logs an error and registers nothing (fail-closed).
There are no options to allow the parent checkout, change rules, or disable the guard.

## 11. Testing and acceptance

- **Unit (Vitest)** on pure modules: options, boundary (including symlinks, ancestors, descendants, and
  missing allowlist entries), matrix and ceiling, fingerprint compare, and the state machine with fake
  ports (every failure branch and cleanup outcome).
- **Integration (opt-in, zero cost)**: a scripted harness derived from the PoC. It runs the host
  artifact pinned in §12 under `env -i`, with an isolated HOME and XDG directories, the mock
  OpenAI-compatible LLM, and a throwaway git repository. No global writes: version checks also run
  isolated.

### 11.1 Early gates (run before the dependent feature is built on)

| Gate | Proves | Evidence today |
| --- | --- | --- |
| G1 | A rejection from `execute.before` stops the tool from running for a guarded agent, and the call fails with `GUARD_BLOCKED`: (a) a direct call; (b) the `execute` (Code Mode) tool itself, plus a nested call when Code Mode is reachable with the default release flags (otherwise (b-nested) is recorded `NOT_APPLICABLE`, never enabled by Freedom); (c) a plugin tool that never calls `permission.assert` | **PASS** (isolated runtime run on v2.5.1, Task 7, all cases including (b-nested); re-run in the PR #3 limited correction) |
| G2 | After a config collision, `dispose()` of Freedom's registration leaves the other definition without Freedom's marker or rule prefix | **PASS** (isolated run on v2.5.1, 4 runs; re-run in the PR #3 limited correction) |
| G3 | The meaning of `SessionInfo.time.busy` / `time.idle` for a never-prompted child, a running child, and a finished child, so that `IDLE` can be decided (8.3) | **FAIL** (an accepted but not started prompt looks never-prompted; see the scope amendment) |

History: when this spec was first written, G1 rested on source evidence only (N9) and its runtime result
was `NOT_PROVEN`; Task 7 then ran it (PASS). The PR #3 limited correction re-ran G1 and G2 with a host
binary extracted fresh from the SHA-256-checked tarball in each run (§12): both PASS. A test that
confirms the G3 failure witness passing is not a G3 PASS.

### 11.2 STOP and HOLD on gate failure

Implementation stops at the failing gate and returns to the Owner. There is no documentation-only
acceptance, and no gate is replaced by a weaker check without an Owner decision.

| Gate fails | HOLD (not offered, not released) | Interim behavior if code exists |
| --- | --- | --- |
| G1 | All three agents (the ceiling cannot be guaranteed for any role), and therefore the release | Agents are not registered |
| G2 | The release | `COLLIDED_PENDING` → `UNRESOLVED`: guard applied, preparation and handoff refused (fail-closed) |
| G3 | Session Preparation and the handoff re-check (idleness is always `UNKNOWN`), and therefore the release | The tool refuses (`VERIFY_FAILED`) |

### 11.3 Acceptance (all must pass on v2.5.1)

For the Agent Library MVP, items 1–3 are required, together with: the preparation tool and handoff hook
are not registered, user denies are kept, and the plugin works without Justice. Items 4–8 belong to the
held Session Preparation feature.

1. The three agents are listed as subagents, with Freedom's rules first and no `* allow`.
2. (G2) A config-defined `freedom/meyrin` reaches `COLLIDED_DISPOSED`. Its permissions then contain no
   Freedom rules, the guard does not apply to it, and preparation and handoff refuse it.
3. (G1) The read-only agents are denied `edit`, `write`, `shell`, `execute`, `subagent`, and
   `freedom_prepare_session`, including when a global `shell *` allow exists. Calls to tools that do not
   check permissions are blocked with `GUARD_BLOCKED`. A user `deny` is still enforced.
4. (G3) Preparation into a worktree: the first tool call runs in the worktree, the parent checkout stays
   clean, and native completion and cancellation reach the parent.
5. The parent directory, its ancestors, the canonical checkout (even when allowlisted), non-allowlisted
   directories, relative paths, symlinks out of bounds, unknown or primary agents, and callers that are
   Freedom agents are rejected with no session created.
6. A forced move, verification, or registry failure removes only that call's child, or reports it as
   residual. No session ID is returned.
7. (G1, G3) Handoff is blocked with `HANDOFF_MISMATCH` when the child was moved after READY, when the
   `subagent` agent differs from the record, or when the agent's state is no longer `VERIFIED`.
8. Two prepared children run in parallel, and each reports separately (native).

## 12. Packaging and install

- ESM TypeScript, built with `tsc` to `dist/`. `package.json` `exports` has a `./server` entry.
- Dependencies: `@opencode/plugin` is a `peerDependency` (`2.5.1`) and an exact `devDependency`
  (`2.5.1`), and is never bundled. `effect` is not declared: Freedom does not import it, and the SDK
  brings 4.1.0. No runtime dependencies. Dev tools (`typescript`, `vitest`) are pinned to exact versions.
- Lockfile: `bun.lock` is committed. CI and integration runs use `bun install --frozen-lockfile`.
- Integration host artifact: GitHub release `anomalyco/opencode` tag `v2.5.1` (tag commit
  `d98c6c183c72d0f9aa66108721b2a27c04936df2`), asset `opencode-linux-x64.tar.gz`. The SHA-256
  `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def` applies to that **tarball**,
  checked before extraction, and matches the release asset digest. Linux x64 only. Other platforms are
  untested.
- Host binary integrity (limited correction of PR #3, F-001): only the tarball is cached (per user,
  `${TMPDIR:-/tmp}/freedom-host-cache-<uid>`, owner-only, no symlinks). Each run copies it into its own
  run root, checks the SHA-256 of that private copy, and extracts a fresh binary from it. An extracted
  binary is never reused. A cached tarball that fails the check is re-fetched, checked, and atomically
  replaced. A malicious process running as the same OS user is out of scope.
- Install (not performed in this phase): `opencode plugin add @yohi/freedom@<version>`, or a `plugins`
  entry with options. Pin exact versions until compatibility is established.
- License: MIT (Owner decision, 2026-12-11; `LICENSE`, `package.json` `license`). The initial MVP
  was private before the release decision. Owner-approved 0.1.0 publication targets GitHub Packages
  only, after the release workflow's same-run CI succeeds. Actual publication is verified separately.

## 13. Known limits and unverified items

| Item | Impact | Next-step effect | Evidence |
| --- | --- | --- | --- |
| Guard blocking through `execute.before` | Blocker if false | Gate G1 PASS; re-run on every host upgrade; on failure, HOLD per §11.2 | Runtime G1 PASS (isolated v2.5.1); source N9 |
| Disposal after a collision | High if false | Gate G2; on failure, HOLD the release (fail-closed interim) | G2 PASS; N4 observed |
| Idleness signal (`time.busy` / `time.idle`) | High | Gate G3 FAIL; Session Preparation and handoff re-check on HOLD | Accepted-but-not-started prompt indistinguishable |
| `VERIFIED` is definition integrity, not origin authentication; permission-only collisions are undetectable | Medium | Known limit; the ceiling still applies | Design (N4, N5) |
| Resource-level defaults can be widened by user rules within the ceiling | Medium | Known limit (§7 guarantee scope) | PoC (N5 observed) |
| No atomic check-then-remove or check-then-handoff | Low–medium | Re-read immediately before acting; residual over deletion | API surface (§5) |
| Real-LLM usefulness, MCP paths, restart recovery | Medium | Outside MVP acceptance; record | Not exercised |
| N1–N10 are host internals | Medium per upgrade | The integration suite is the upgrade gate | PoC (N1–N7), source (N8–N10) |
| Plugin unload and setup-failure paths (host scope close order, a `dispose()` that rejects) | Low–medium | Fake-context unit tests only; host order read from source (§4) | Source (v2.5.1); not exercised at runtime |
| Integration host binary integrity | Low | Fresh per-run extraction from a checked tarball copy (§12); same-user tampering out of scope | `fetch-host` integration tests |
| v2.3.2 and v2.4.2 | n/a | Unsupported | Not tested |

## Evidence and observed facts

- PoC: OpenCode v2.5.1 (sha256 `44fb9fb3…1def`, tag commit `d98c6c18`), isolated with `env -i`, mock LLM,
  throwaway repository. All scenarios are recorded in `/tmp/freedom-research/poc/mock/requests/` and
  `plugin.log`.
- Observed side effects:
  - One line (`cli starting version=2.5.1 args=["--version"]`) was appended to the global
    `~/.local/share/opencode/log/opencode.log` before isolation started.
  - Two PoC server stops interrupted the agent shell, because `pkill -f` matched the shell's own command
    line. User OpenCode processes were unaffected (verified).
  - The isolated database holds 16 PoC sessions, including 4 never-handed-off or probe children. They
    were left in place and are within `/tmp/freedom-research/poc/env` only.

## Left to the builder

Exact prompt wording (within role), exact Vitest and `tsc` configuration, internal names, and logging
format.
