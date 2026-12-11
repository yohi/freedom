# Freedom MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `@yohi/freedom`, an OpenCode v2.5.1 server plugin with three parts: the Agent Library (`freedom/kira`, `freedom/andrew`, `freedom/meyrin`), the Permission Guard, and `freedom_prepare_session`.

**Architecture:** A thin native-first plugin. Pure modules (options, matrix, catalog, integrity, boundary, state machine) are tested with Vitest. One adapter (`native.ts`) wraps the plugin context. `server.ts` wires the modules together. Execution, notification, cancellation, and models stay native.

**Tech Stack:** TypeScript (ESM), Bun (package manager and runner), Vitest, `tsc`, and `@opencode/plugin` (Promise API) as a peer dependency.

**Spec:** `docs/superpowers/specs/2026-12-11-freedom-mvp-design.md`

## Scope amendment: Agent Library MVP (Owner decision, 2026-12-11)

G3 failed (Task 6). Per the spec's scope amendment, the remaining work completes the Agent Library MVP
only:

- Task 7 continues (G1 first). It also removes kira's `git status*`, `git diff*`, and `git log*` shell
  allows from the matrix (Task 2) and caps kira's `shell` at `ask` in the guard.
- Task 8 is on **HOLD**. Nothing in it is implemented.
- Task 9 registers the agents and the guard only. It does not register `freedom_prepare_session` or the
  handoff hook, and no option enables them.
- Task 10 covers spec §11.3 items 1–3 plus the Agent Library MVP checks listed there. Items 4–8 are
  held.
- Task 11 describes the Agent Library MVP and the held feature.
- A test that detects the G3 failure as expected does not make G3 a PASS.

## Limited correction: PR #3 review (F-001 to F-003)

Local fixes to the existing design. They do not change the scope, the Permission Matrix, or any HOLD
(Task 8 stays unimplemented, `G3_CONFIRMED` stays `false`).

- F-001 (Task 6 harness): `fetch-host.sh DEST` caches only the tarball, copies it into the per-run
  `DEST`, checks the SHA-256 of that copy, and extracts a fresh binary from it. No extracted binary is
  reused. Cache directories must be owner-only real directories. Covered by
  `test/integration/fetch-host.test.ts`.
- F-002 (Tasks 6, 7, 9): the guard is installed before the agents are registered, `register()` and
  `dispose()` report their outcome, and the guard is withdrawn only after every agent withdrawal is
  confirmed (spec §4, setup and cleanup order).
- F-003: the spec, this plan, and the README record the current gate results (G1 PASS, G2 PASS, G3
  FAIL) and the MIT license decision.

## Global Constraints

- Host target: OpenCode v2.5.1. Integration artifact: GitHub release `anomalyco/opencode` tag `v2.5.1` (commit `d98c6c183c72d0f9aa66108721b2a27c04936df2`), asset `opencode-linux-x64.tar.gz`. The SHA-256 `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def` is checked on the **tarball before extraction** (not on the extracted binary). Only the tarball is cached; every run extracts a fresh binary from its own checked copy of the tarball (never a reused binary).
- Do not use any `experimental.*` plugin API or flag, and do not enable release flags.
- `@opencode/plugin` is a `peerDependency` `2.5.1` and an exact `devDependency` `2.5.1`; never bundled. `effect` is not declared (not imported; the SDK brings 4.1.0). No runtime dependencies. `typescript` and `vitest` are pinned exactly. No other dependencies.
- `bun.lock` is committed; installs after Task 1 use `bun install --frozen-lockfile`.
- Gates G1 (guard blocking), G2 (collision disposal), and G3 (idleness semantics) from spec §11.1 are early STOP conditions. On failure, stop, apply the spec §11.2 HOLD, and return to the Owner. No documentation-only fallback.
- Agent IDs are exactly `freedom/kira`, `freedom/andrew`, and `freedom/meyrin`. No model is set on any agent.
- The first line of each system prompt is exactly `[freedom-agent id=<id> rev=<revision>]`.
- Error messages start with `FREEDOM_<CODE>:` followed by a space, using only the codes listed in spec §9.
- No option widens permissions or allows the parent checkout. Unknown option keys mean registering nothing.
- Never pass `location` to `session.create`. Always verify the session after moving it.
- Never modify the native `subagent` tool or its description.
- No new agent configuration files. No global environment writes in tests: integration tests run under `env -i` with an isolated HOME and XDG directories.
- No paid inference: integration tests use the scripted mock LLM only.
- Commit messages follow Conventional Commits in Japanese. Commit and push only when the Owner authorizes execution.

## Review Focus

1. **Trailing slash or `..` in `directory`:** `/x/wt1/` and `/x/a/../wt1` should resolve to the same exact worktree. Test: Task 4 `normalizes trailing slash and dot segments`.
2. **Worktree removed between `worktree.list` and `move`:** move fails, then cleanup, never a fallback. Test: Task 5 `move failure cleans up only own child`.
3. **Child prompted by someone else before cleanup, or idleness unreadable:** must not be deleted, and is reported as residual. Test: Task 5 `cleanup leaves prompted child as residual` and `cleanup with UNKNOWN idleness leaves residual`.
4. **`allowedDirectories` entry that is a symlink, missing at startup, or the canonical checkout:** use the resolved target, drop missing entries with a warning, and never let an entry lift the canonical/parent exclusion. Test: Task 1 `drops missing allowlist entries`; Task 4 `allowlist entry compared by realpath` and `allowlisted canonical checkout still rejected`.
5. **Freedom agent calling `freedom_prepare_session` through a user allow:** rejected by both the guard and the tool's caller check. Test: Task 8 `rejects freedom caller even if permitted`.
6. **Registry storage failing:** a write failure never returns a session ID; a read failure at handoff is not treated as "no record" for catalog agents. Test: Task 5 `registry write failure cleans up and returns no sessionID`; Task 8 `handoff registry read failure blocks catalog agent`.

---

## File Structure

```text
package.json, tsconfig.json, tsconfig.build.json, vitest.config.ts, README.md
src/server.ts                 plugin entry and wiring
src/options.ts                parseOptions
src/errors.ts                 FreedomError and code list
src/native.ts                 NativePort over the plugin ctx
src/agents/catalog.ts         AgentSpec, AGENT_SPECS
src/agents/specs/{kira,andrew,meyrin}.ts
src/agents/integrity.ts       fingerprint compare
src/agents/register.ts        registration and collision monitor
src/guard/matrix.ts           rulesFor, ceilingFor
src/guard/guard.ts            evaluate and execute.before hooks
src/prepare/boundary.ts       checkDirectory
src/prepare/machine.ts        runPreparation
src/prepare/registry.ts       PreparedRegistry
src/prepare/tool.ts           tool definition and handoff re-check
test/unit/*.test.ts
test/integration/harness/     fetch-host.sh, runner.sh, mock_llm.py (created in Task 7, reused in Task 10)
test/integration/gates.test.ts  G1 probe (Task 7); G2 and G3 probes (Task 6)
test/integration/acceptance.test.ts  spec §11.3 items 1–8 (Task 10)
```

---

### Task 1: Scaffold, errors, and options

**Files:**

- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `src/errors.ts`, `src/options.ts`
- Test: `test/unit/options.test.ts`

**Interfaces:**

- Produces:
  - `type FreedomCode = "INVALID_INPUT" | "DIR_NOT_FOUND" | "NOT_A_DIRECTORY" | "DIR_PARENT_CHECKOUT" | "DIR_NOT_ALLOWED" | "AGENT_UNKNOWN" | "AGENT_NOT_SUBAGENT" | "AGENT_UNAVAILABLE" | "CALLER_FORBIDDEN" | "CREATE_FAILED" | "MOVE_FAILED" | "VERIFY_FAILED" | "REGISTRY_FAILED" | "REGISTRY_UNAVAILABLE" | "HANDOFF_MISMATCH" | "GUARD_BLOCKED"` (exactly the 16 codes of spec §9)
  - `class FreedomError extends Error { code: FreedomCode; details: Record<string, unknown> }`, whose message is `FREEDOM_${code}: ${text}`
  - `interface FsPort { realpath(p: string): string | undefined; isDirectory(p: string): boolean }`
  - `interface FreedomOptions { allowedDirectories: readonly string[] }` (realpath'd)
  - `parseOptions(raw: unknown, fs: FsPort): { ok: true; options: FreedomOptions; warnings: string[] } | { ok: false; error: string }`

- [ ] **Step 1: Scaffold.** `package.json` sets `"type": "module"`, `name` `@yohi/freedom`, `exports: { "./server": { "import": "./dist/server.js", "types": "./dist/server.d.ts" } }`, and the scripts `test` (`vitest run test/unit`), `test:integration` (`vitest run test/integration`), `typecheck` (`tsc --noEmit`), and `build` (`tsc -p tsconfig.build.json`). It also declares the peer and dev dependencies from Global Constraints (exact `typescript` and `vitest`; no `effect`). Run `bun install` once to create `bun.lock`, then confirm `bun install --frozen-lockfile` succeeds.
- [ ] **Step 2: Write the failing tests** in `test/unit/options.test.ts`:
  - `accepts empty object` → `{ ok: true, options: { allowedDirectories: [] }, warnings: [] }`
  - `accepts undefined` → same as above
  - `rejects unknown key` (`{ allowParent: true }`) → `ok: false`
  - `rejects relative allowlist entry` (`["rel/x"]`) → `ok: false`
  - `drops missing allowlist entries`: a fake fs where `realpath` returns `undefined` → the entry is dropped and `warnings` has 1 entry
  - `allowlist resolved via realpath`: `/a/link` → `/a/target`
  - `FreedomError formats message`: `new FreedomError("DIR_NOT_FOUND", "x").message === "FREEDOM_DIR_NOT_FOUND: x"`
  - `code list matches spec`: the exported code list has exactly the 16 codes above
- [ ] **Step 3: Run** `bun run test`. Expected: the tests fail (modules missing).
- [ ] **Step 4: Implement** `src/errors.ts` and `src/options.ts` using the signatures above.
- [ ] **Step 5: Run** `bun run test && bun run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `chore: プロジェクト雛形とオプション解析を追加` (includes `bun.lock`)

### Task 2: Permission matrix

**Files:**

- Create: `src/guard/matrix.ts`
- Test: `test/unit/matrix.test.ts`

**Interfaces:**

- Produces:
  - `type Role = "implementer" | "read-only"`
  - `type Rule = { action: string; resource: string; effect: "allow" | "ask" | "deny" }`
  - `rulesFor(role: Role): readonly Rule[]` (spec §7 table, in order)
  - `ceilingFor(role: Role): ReadonlySet<string>` (spec §7 ceiling)

- [ ] **Step 1: Write the failing tests:**
  - `first rule is deny-all` for both roles: `{ action: "*", resource: "*", effect: "deny" }`
  - `no allow-all rule` for both roles
  - `read-only allows only read glob grep question skill`, checked with a local last-match-wins evaluator helper over `rulesFor`: `edit`, `shell`, `execute`, `subagent`, `freedom_prepare_session`, `webfetch`, `external_directory`, `acme_mcp_tool` → `deny`
  - `implementer edit allow, shell ask, git status allow`: `shell` on `rm -rf x` → `ask`; `shell` on `git status` → `allow`; `execute`, `subagent`, `freedom_prepare_session`, `external_directory` → `deny`
  - `env files ask, example allow` for both roles: `read` on `.env` → `ask`; on `.env.example` → `allow`
  - `ceilings`: implementer = `{read, glob, grep, edit, shell, question, skill}`; read-only = `{read, glob, grep, question, skill}`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/guard/matrix.ts`. The test-only evaluator uses `*` as `.*`, matching across `/` (the host semantics).
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: ロール別パーミッション行列を追加`

### Task 3: Agent catalog and integrity fingerprint

**Files:**

- Create: `src/agents/catalog.ts`, `src/agents/specs/kira.ts`, `src/agents/specs/andrew.ts`, `src/agents/specs/meyrin.ts`, `src/agents/integrity.ts`
- Test: `test/unit/integrity.test.ts`

**Interfaces:**

- Consumes: `Role`, `Rule`, and `rulesFor` (Task 2)
- Produces:
  - `interface AgentSpec { id: \`freedom/${string}\`; role: Role; revision: number; description: string; system: string; steps?: number }`
  - `AGENT_SPECS: readonly AgentSpec[]` (kira implementer, andrew and meyrin read-only, `revision: 1`)
  - `markerFor(spec): string` (the first system line from Global Constraints)
  - `type AgentView = { id: string; description?: string; system?: string; mode: string; permissions: readonly Rule[] }`
  - `type FingerprintResult = "MATCH" | "MISMATCH" | "ABSENT"` (a pure comparison of one successful read; read failures are handled in Task 6 as `UNKNOWN`)
  - `checkIntegrity(spec: AgentSpec, view: AgentView | undefined): FingerprintResult` (`undefined` = the read succeeded and the agent is absent)
  - `hasFreedomTrace(spec: AgentSpec, view: AgentView): boolean` (the marker line or the Freedom rule prefix is present; used to confirm disposal)
  - `MATCH` means definition integrity only, not origin authentication (spec §6.3).

- [ ] **Step 1: Write the failing tests:**
  - `catalog ids exact`: `["freedom/kira", "freedom/andrew", "freedom/meyrin"]`
  - `system starts with marker` for every spec
  - `no spec sets a model`: no `model` key on any spec
  - `MATCH when identical plus appended user rules`: view permissions = `rulesFor(role)` + `[{ action: "shell", resource: "*", effect: "allow" }]`
  - `MISMATCH when system replaced`
  - `MISMATCH when description differs`
  - `MISMATCH when mode is primary`
  - `MISMATCH when Freedom rules are not the prefix`
  - `ABSENT when view undefined`
  - `hasFreedomTrace true for marker only`, `true for rule prefix only`, `false for neither`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** the specs, `markerFor`, `checkIntegrity`, and `hasFreedomTrace`. Each prompt is ≤ 1,200 chars and states its role boundary (kira: implement only the requested, approved change in the session directory; andrew: independent review, report findings with file:line, never modify; meyrin: explore and report, never modify).
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Agentカタログと整合性検査を追加`

### Task 4: Directory boundary

**Files:**

- Create: `src/prepare/boundary.ts`
- Test: `test/unit/boundary.test.ts`

**Interfaces:**

- Consumes: `FsPort`, `FreedomCode` (Task 1)
- Produces:
  - `interface BoundaryInput { directory: string; callerDirectory: string; canonicalDirectory: string; worktreeRoots: readonly string[]; allowedDirectories: readonly string[] }`
  - `checkDirectory(input: BoundaryInput, fs: FsPort): { ok: true; directory: string } | { ok: false; code: FreedomCode; details: Record<string, unknown> }`

- [ ] **Step 1: Write the failing tests** (fake `FsPort`, POSIX paths):
  - `relative path` → `INVALID_INPUT`
  - `missing` → `DIR_NOT_FOUND`
  - `file` → `NOT_A_DIRECTORY`
  - `equals caller` → `DIR_PARENT_CHECKOUT`
  - `ancestor of caller` → `DIR_PARENT_CHECKOUT`
  - `canonical checkout` (≠ caller, listed in `worktreeRoots`) → `DIR_NOT_ALLOWED`
  - `exact worktree root` → ok
  - `worktree subdirectory` → `DIR_NOT_ALLOWED`
  - `descendant of caller that is exact worktree root` (`/r/.lane/trees/a`) → ok
  - `descendant of caller not a worktree` → `DIR_PARENT_CHECKOUT`
  - `exact allowlist entry` → ok
  - `allowlist entry compared by realpath`
  - `allowlisted canonical checkout still rejected` (canonical ≠ caller, in `allowedDirectories`) → `DIR_NOT_ALLOWED`
  - `allowlisted ancestor of canonical rejected` → `DIR_NOT_ALLOWED`
  - `allowlisted caller or its ancestor rejected` → `DIR_PARENT_CHECKOUT`
  - `canonical subdirectory not a worktree` → `DIR_NOT_ALLOWED`
  - `symlink to forbidden` → `DIR_NOT_ALLOWED`; `allowlisted symlink resolving to canonical` → `DIR_NOT_ALLOWED`
  - `normalizes trailing slash and dot segments`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** `checkDirectory`. Apply `realpath` to every input path first and compare whole path segments (`path.relative` with no `..` prefix). Order (spec §8.2 precedence): input validity → caller and ancestors (`DIR_PARENT_CHECKOUT`) → canonical checkout and ancestors (`DIR_NOT_ALLOWED`) → exact worktree root or exact allowlist entry → otherwise `DIR_NOT_ALLOWED`. No option can skip the exclusions.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: 準備先ディレクトリ境界判定を追加`

### Task 5: Preparation state machine

**Files:**

- Create: `src/prepare/machine.ts`
- Test: `test/unit/machine.test.ts`

**Interfaces:**

- Consumes: `checkDirectory` (Task 4), `FreedomError` (Task 1)
- Produces:
  - `type AgentState = "UNKNOWN" | "VERIFIED" | "MISSING" | "COLLIDED_PENDING" | "COLLIDED_DISPOSED" | "UNRESOLVED"` (spec §6.4; Task 6 implements the transitions)
  - `type Idleness = "IDLE" | "ACTIVE" | "UNKNOWN"` (spec §8.3)
  - `type SessionRead = { ok: true; session: SessionView | undefined } | { ok: false; reason: string }` (`session: undefined` = read succeeded, session absent)
  - `interface SessionView { id: string; parentID?: string; agent?: string; directory: string; idleness: Idleness }`
  - `interface PrepareResult { sessionID: string; agent: string; directory: string; parentID: string }`
  - `interface PreparePorts { getSession(id): Promise<SessionRead>; createChild(i: { parentID: string; agent: string; title: string }): Promise<{ id: string }>; move(id: string, dir: string): Promise<void>; remove(id: string): Promise<void>; record(r: PrepareResult & { createdAt: number }): Promise<void>; boundaryInput(callerID: string, directory: string): Promise<BoundaryInput>; agentStatus(agent: string): Promise<{ state: AgentState; mode?: string }>; isCatalogAgent(id: string): boolean; fs: FsPort; now(): number }`
  - `runPreparation(input: { callerID: string; callerAgent: string | undefined; agent: string; directory: string; title?: string }, ports: PreparePorts): Promise<PrepareResult>`. It returns only from READY. Otherwise it throws a `FreedomError` whose `details.cleanup` is `"none" | "removed" | "residual"`, whose `details.sessionID` is set when a child exists (a residual identifier, never a handoff target), and whose `details.reason` names the failed check.

- [ ] **Step 1: Write the failing tests** (in-memory fake ports that record calls):
  - `happy path calls create without location then move then get then record`: `createChild` input has no `location` key; order `[createChild, move, getSession, record]`; the result equals the recorded entry
  - `caller freedom agent` → `CALLER_FORBIDDEN`, no `createChild`; `caller undefined (UNIDENTIFIED)` → `CALLER_FORBIDDEN`, no `createChild`
  - `agent MISSING` → `AGENT_UNKNOWN`; `mode primary` → `AGENT_NOT_SUBAGENT`; `UNKNOWN`, `COLLIDED_PENDING`, `COLLIDED_DISPOSED`, `UNRESOLVED` → `AGENT_UNAVAILABLE`; none of these call `createChild`
  - `boundary failure` → that boundary code, no `createChild`
  - `create throws` → `CREATE_FAILED`, `cleanup: "none"`, no `sessionID`
  - `move failure cleans up only own child` → `MOVE_FAILED`; cleanup re-read is IDLE with matching parent and agent; `remove` called once with the created id; the next read returns absent → `cleanup: "removed"`
  - `verify wrong directory` → `VERIFY_FAILED`, `cleanup: "removed"` (the parent-checkout fallback case)
  - `verify wrong parent` → `VERIFY_FAILED`, `cleanup: "residual"` (cleanup precondition fails, no `remove`)
  - `verify wrong agent` → `VERIFY_FAILED`, `cleanup: "residual"`
  - `verify ACTIVE` → `VERIFY_FAILED`, `cleanup: "residual"`; `verify UNKNOWN idleness` → `VERIFY_FAILED`, `cleanup: "residual"`
  - `verify read failure` → `VERIFY_FAILED`, `cleanup: "residual"`
  - `registry write failure cleans up and returns no sessionID`: `record` throws → `REGISTRY_FAILED`, `remove` called, `cleanup: "removed"`; no resolved value
  - `cleanup leaves prompted child as residual`: idleness `ACTIVE` at the cleanup re-read → `remove` not called, `cleanup: "residual"`
  - `cleanup with UNKNOWN idleness leaves residual`
  - `remove throws` → `cleanup: "residual"`; `still present after remove` → `cleanup: "residual"`; `post-remove read fails` → `cleanup: "residual"`
  - `cleanup only targets own child`: `remove` is never called with any ID other than the one `createChild` returned
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** `runPreparation` following the spec §8.4 state machine (VALIDATING → CREATING → MOVING → VERIFYING → RECORDING → READY, with CLEANUP owned by the same call). A forbidden caller is `callerAgent === undefined || ports.isCatalogAgent(callerAgent)`. No retries, no locks, no atomicity claim.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Session準備ステートマシンを追加`

### Task 6: Native port, agent registration, and collision monitor

**Files:**

- Create: `src/native.ts`, `src/agents/register.ts`, `test/integration/harness/{fetch-host.sh,runner.sh,mock_llm.py}`, `test/integration/gates.test.ts`
- Test: `test/unit/register.test.ts`, `test/integration/gates.test.ts`

**Interfaces:**

- Consumes: `AGENT_SPECS`, `checkIntegrity`, `hasFreedomTrace`, `markerFor` (Task 3); `rulesFor` (Task 2); `AgentState`, `Idleness`, `SessionRead` (Task 5)
- Produces:
  - `type AgentRead = { ok: true; agent: AgentView | undefined } | { ok: false; reason: string }`
  - `createNativePort(ctx): NativePort`, with methods `agentGet(id): Promise<AgentRead>`, `sessionGet(id): Promise<SessionRead>`, `sessionCreate`, `sessionMove`, `sessionRemove`, `worktreeRoots(projectID): Promise<string[]>`, and `projectOf(sessionID)`. `sessionGet` builds `idleness` from `session.get` (`time.busy` / `time.idle`) plus `session.context` per spec §8.3, and returns `"UNKNOWN"` for any read failure and whenever `G3_CONFIRMED` (a constant in `native.ts`, `false` until Step 5 passes) is `false`. There is no `session.active` path and no history-only fallback.
  - `class AgentRegistry { constructor(port); register(): Promise<RegisterResult>; state(id): AgentState; recheck(): Promise<void>; dispose(): Promise<DisposeResult> }` (PR #3 correction: `register()` stops at the first failing registration and reports it; `dispose()` withdraws each registration once, awaits an in-flight collision dispose, and confirms only when every dispose resolved; no host call before `register()` succeeds)
- [ ] **Step 1: Write the failing tests** (fake ctx with `agent.transform` returning disposable registrations and a scripted `agent.get`):
  - `registers one transform per spec`, setting `mode: "subagent"`, the full permission replacement `rulesFor(role)`, and `system` starting with the marker
  - `transform never overwrites existing id`: when `editor.get(id)` returns a value, `update` is not called
  - `initial state UNKNOWN before first recheck`
  - `recheck VERIFIED`; `recheck MISSING when read ok and agent absent`; `agent.get throws → UNKNOWN` (distinct from `MISSING`)
  - `recheck mismatch disposes that registration only` → `COLLIDED_PENDING` → re-read with no trace → `COLLIDED_DISPOSED`; other agents' registrations untouched
  - `disposed then absent` → `MISSING`
  - `disposal not confirmed`: re-read still has the marker or rule prefix → `UNRESOLVED`; `dispose throws` → `UNRESOLVED`; `re-read fails` → `UNRESOLVED`
  - `UNRESOLVED recheck re-reads without a second dispose`
  - `COLLIDED_DISPOSED is terminal`: later rechecks neither re-evaluate nor re-register it
  - `concurrent rechecks serialize`: two `recheck()` calls never interleave reads; an `agent.updated` during a recheck causes exactly one more recheck
  - `stale generation result is discarded`
  - `sessionGet maps read failure to UNKNOWN`; `sessionGet returns UNKNOWN while G3_CONFIRMED is false`; `sessionGet ACTIVE when context has a user message`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `register()` runs `recheck()` once setup has finished (on the first event or the first state query) and subscribes to `agent.updated`. Rechecks run on one promise chain with a dirty flag and a generation counter (spec §6.4). Abort the subscription in `dispose()`.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Gates G2 and G3 (early, before Tasks 7–8 build on them).** Create the isolated harness here, derived from the PoC: `test/integration/harness/fetch-host.sh` (download the Global Constraints artifact and verify its SHA-256 on the tarball before extracting), `runner.sh` (`env -i`, isolated HOME and XDG, `MOCK_API_KEY`, own pidfile, stop by pid, never `pkill -f`), and `mock_llm.py` (scripted `PLAN:` mock). Tasks 7 and 10 reuse it. Add `test/integration/gates.test.ts` (skipped unless `FREEDOM_INTEGRATION=1`):
  - `gate-G2-collision-disposal`: a config-defined `freedom/meyrin` → the registry reaches `COLLIDED_DISPOSED` and `agent.get` shows no Freedom marker or rule prefix
  - `gate-G3-idleness-semantics`: record `time.busy` / `time.idle` for a never-prompted child, a running child, and a finished child
  - Run `FREEDOM_INTEGRATION=1 bun run test:integration -- gates`. If G3 shows a rule that separates never-prompted from running children, encode it in `sessionGet`, set `G3_CONFIRMED = true`, and add a unit test for that rule. **STOP** if G2 or G3 fails or is inconclusive: report to the Owner and apply the spec §11.2 HOLD (G2: release; G3: Session Preparation and handoff). Do not continue to Task 8 on a G3 failure.
- [ ] **Step 6: Commit** `feat: Agent登録と衝突監視を追加`

### Task 7: Permission Guard hooks

**Files:**

- Create: `src/guard/guard.ts`, `test/integration/fixtures/g1-probe.js` (throwaway probe plugin, test-only)
- Modify: `test/integration/gates.test.ts`
- Test: `test/unit/guard.test.ts`, `test/integration/gates.test.ts`

**Interfaces:**

- Consumes: `ceilingFor` (Task 2), `AGENT_SPECS` (Task 3), `AgentState` (Task 5), `AgentRegistry.state` and `NativePort.sessionGet` (Task 6)
- Produces:
  - `type Identity = { kind: "FREEDOM"; id: string } | { kind: "NON_FREEDOM"; id: string } | { kind: "UNIDENTIFIED" }` (spec §7; `FREEDOM` = in the catalog)
  - `classify(agentID: string | undefined): Identity`
  - `guardedRole(identity: Identity, state: (id) => AgentState): Role | undefined`: the role for `FREEDOM` in every state except `COLLIDED_DISPOSED`; `undefined` for `COLLIDED_DISPOSED` and `NON_FREEDOM`
  - `onEvaluate(event: { agent?: string; sessionID: string; action: string; effect: string; message?: string }, deps): Promise<void>`: identity from `event.agent`, else `sessionGet(event.sessionID).agent`; `UNIDENTIFIED` turns `allow` into `ask`
  - `onExecuteBefore(event: { tool: string; agent?: string; sessionID: string }, deps): Promise<void>`: identity from `event.agent` only; rejects with a `FreedomError` `GUARD_BLOCKED` for a guarded agent's tool outside the allowlist, and for `UNIDENTIFIED`
  - `installGuard(port, registry): Promise<GuardInstall>` (PR #3 correction: never rejects; on failure it reports how many hooks could not be withdrawn)

- [ ] **Step 1: Gate G1 (before any guard code).** Add `g1-probe.js`, a probe plugin that registers one subagent and an `execute.before` hook rejecting a fixed tool list, plus a probe tool that never calls `permission.assert`. Add `gate-G1-execute-before-blocks` to `gates.test.ts` covering spec §11.1 G1 (a), (b), (c), each asserting the tool body did not run (marker file absent) and the call failed. Run `FREEDOM_INTEGRATION=1 bun run test:integration -- gates`. **STOP** if any required case fails or is inconclusive: report to the Owner and apply the spec §11.2 HOLD (no agents registered, no release). Do not write the guard code in that case. Record (b-nested) as `NOT_APPLICABLE` if Code Mode is unreachable with default flags.
- [ ] **Step 2: Write the failing unit tests:**
  - `denies action outside ceiling`: read-only + `shell`, effect `allow` → `deny`, message `Freedom: freedom/andrew may not shell`
  - `keeps allowed action`: `read` + `ask` stays `ask`
  - `never loosens`: for any input, the effect after the hook is either unchanged or `deny` (or `allow`→`ask` for `UNIDENTIFIED`)
  - `not applied to COLLIDED_DISPOSED`
  - `applied to UNKNOWN, MISSING, COLLIDED_PENDING, UNRESOLVED` (fail-closed)
  - `not applied to NON_FREEDOM` (`build`, and an unshipped `freedom/other`)
  - `evaluate UNIDENTIFIED: allow becomes ask, deny unchanged` (no `event.agent`, `sessionGet` fails)
  - `evaluate uses session agent when event.agent absent`
  - `execute.before blocks unknown tool for read-only` (`acme_tool`) → rejects with `GUARD_BLOCKED`
  - `execute.before blocks execute tool for every role`
  - `execute.before allows read`
  - `execute.before ignores NON_FREEDOM agents`
  - `execute.before blocks UNIDENTIFIED` (no `event.agent`) → `GUARD_BLOCKED`
- [ ] **Step 3: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 4: Implement.** The `execute.before` tool allowlist is the role's ceiling plus the host tool names `edit`, `write`, and `patch` (implementer only).
- [ ] **Step 5: Run** `bun run test`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: Permission Guardを追加`

### Task 8: Prepare tool, registry, and handoff re-check

> **HOLD (G3 FAIL, Owner decision 2026-12-11).** Not implemented in the Agent Library MVP.

**Files:**

- Create: `src/prepare/registry.ts`, `src/prepare/tool.ts`
- Test: `test/unit/tool.test.ts`

**Interfaces:**

- Consumes: `runPreparation`, `PreparePorts`, `PrepareResult` (Task 5); `NativePort` and `AgentRegistry` (Task 6); `classify` (Task 7); `FreedomOptions` (Task 1)
- Produces:
  - `type RecordRead = { ok: true; record: (PrepareResult & { createdAt: number }) | undefined } | { ok: false; reason: string }`
  - `class PreparedRegistry { constructor(storage); record(r: PrepareResult & { createdAt: number }): Promise<void>; get(sessionID): Promise<RecordRead> }`. Storage keys are `prepared/<sessionID>`. `record` rejects on a storage failure (Task 5 maps it to `REGISTRY_FAILED`); `get` never maps a read failure to "no record".
  - `prepareToolDefinition(deps): ToolInfo`: name `freedom_prepare_session`, the JSON schema `{ agent: string, directory: string, title?: string }` with `additionalProperties: false`, and `codemode: false`
  - `onSubagentHandoff(event: { tool: string; agent?: string; sessionID: string; input: { agent?: string; sessionID?: string } }, deps): Promise<void>`: spec §8.5 steps 1–2; rejects with `REGISTRY_UNAVAILABLE` or `HANDOFF_MISMATCH` (`details.check` names the failed check)
- [ ] **Step 1: Write the failing tests:**
  - `tool returns JSON with sessionID agent directory parentID` and records the result in the registry
  - `rejects freedom caller even if permitted`: `context.agent = "freedom/kira"` → `CALLER_FORBIDDEN`
  - `error surfaces code and cleanup` (from a failing fake port); `error output never presents sessionID as usable`
  - `handoff same agent passes for unchanged child`
  - `handoff agent change rejected`: `input.agent` ≠ `record.agent` → `HANDOFF_MISMATCH` (`check: "input-agent"`)
  - `handoff session agent differs or absent` → `HANDOFF_MISMATCH` (`check: "session-agent"`)
  - `handoff collision after READY`: registry state for `record.agent` becomes `COLLIDED_PENDING`, `UNRESOLVED`, or `COLLIDED_DISPOSED` → `HANDOFF_MISMATCH` (`check: "agent-state"`)
  - `handoff parent mismatch`: `parentID` ≠ `record.parentID`, or caller ≠ `record.parentID` → `HANDOFF_MISMATCH`
  - `handoff directory mismatch` (child moved) → `HANDOFF_MISMATCH`
  - `handoff blocks ACTIVE child`; `handoff blocks UNKNOWN idleness`
  - `handoff registry read failure blocks catalog agent` → `REGISTRY_UNAVAILABLE`; `... and session lookup also fails` → `REGISTRY_UNAVAILABLE`
  - `handoff registry read failure passes confirmed NON_FREEDOM session`
  - `handoff ignores unrecorded sessionID` (read ok, no record; native rules apply)
  - `handoff ignores subagent without sessionID`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement.** The tool result tells the caller to hand off with `subagent({ agent, description, prompt, sessionID })`, and to discard unused sessions through native session removal.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Session準備ツールと引き渡し再検証を追加`

### Task 9: Server entry and build

> **Agent Library MVP:** `setup` is `parseOptions` → `AgentRegistry.register` → `installGuard` only. No
> `tool.transform`, no handoff hook. The second test becomes `valid options registers agents and guard
> hooks, and no tool`.
>
> **PR #3 correction (F-002):** the order is `parseOptions` → `createNativePort` → `new AgentRegistry`
> (no host call) → `installGuard` → `AgentRegistry.register`, with the failure and cleanup contract of
> spec §4. Tests cover each guard hook failing, a partial guard rollback failing, a partial agent
> registration, an agent withdrawal failing (guard kept), cleanup order, and repeated cleanup.

**Files:**

- Create: `src/server.ts`
- Test: `test/unit/server.test.ts`

**Interfaces:**

- Consumes: all of the above
- Produces: `export default Plugin.define({ id: "freedom", setup })`

- [ ] **Step 1: Write the failing tests** (fake ctx):
  - `invalid options registers nothing`: no `agent.transform`, `tool.transform`, or `hook` calls
  - `valid options registers agents, guard hooks, tool, and handoff hook`
  - `cleanup disposes every registration`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** `setup`: `parseOptions` → `AgentRegistry.register` → `installGuard` → `tool.transform(prepareToolDefinition)` → `tool.hook("execute.before", onSubagentHandoff)`. Return the cleanup function.
- [ ] **Step 4: Run** `bun run test && bun run typecheck && bun run build`. Expected: PASS, `dist/server.js` exists, `@opencode/plugin` appears only as an import, and `grep -l "effect" dist/*.js` finds no `effect` import.
- [ ] **Step 5: Commit** `feat: プラグインエントリを追加`

### Task 10: Isolated integration acceptance

> **Agent Library MVP:** items 1–3 only (item 2 asserts that preparation is not offered instead of a
> refusal), plus: `freedom_prepare_session` absent, user deny kept, no other plugin installed. Items
> 4–8 are held.

**Files:**

- Create: `test/integration/acceptance.test.ts`
- Test: `test/integration/acceptance.test.ts` (skipped unless `FREEDOM_INTEGRATION=1`)

**Interfaces:**

- Consumes: the built `dist/` (Task 9); the harness (Task 6); gate results G1–G3 (Tasks 6–7)
- Produces: acceptance evidence. The suite starts the server with its own pidfile and stops it by pid, never with `pkill -f`.
- [ ] **Step 1: Write the scenarios** as tests named after spec §11.3 acceptance items 1–8 (`acceptance-1-agents-listed` … `acceptance-8-parallel`). Item 2 asserts `COLLIDED_DISPOSED` plus refusal at preparation and handoff. Item 3 includes a non-asserting tool blocked with `GUARD_BLOCKED`. Item 5 includes an allowlisted canonical checkout. Item 6 includes a forced registry write failure. Item 7 covers a moved child, a different `subagent` agent, and a non-`VERIFIED` state.
- [ ] **Step 2: Run** `FREEDOM_INTEGRATION=1 bun run test:integration`. Expected: all pass, including the gates. Every item is required; there is no documented-fallback outcome. On any failure, STOP and report to the Owner with the spec §11.2 HOLD.
- [ ] **Step 3: Verify no global writes:** compare the mtimes and line counts of `~/.local/share/opencode/log/opencode.log` and `~/.config/opencode` before and after the run. Expected: unchanged.
- [ ] **Step 4: Commit** `test: 隔離環境の受入テストを追加`

### Task 11: README

**Files:**

- Create: `README.md`

- [ ] **Step 1: Write** the README with these sections: purpose (link Issue #1), install (`opencode plugin add @yohi/freedom@<exact>` and the options example), usage (prepare, then native `subagent`), the Permission Matrix (link the spec), limits (spec §13 plus the gate and Task 10 outcomes: N1–N10, `VERIFIED` is integrity not authentication, resource-level defaults can be widened by user rules, no atomicity for cleanup or handoff, read-only is not a sandbox, unsupported hosts), and the license (MIT, Owner decision 2026-12-11).
- [ ] **Step 2: Run** `bunx markdownlint-cli2 README.md docs/**/*.md`. Expected: no errors.
- [ ] **Step 3: Commit** `docs: READMEを追加`
