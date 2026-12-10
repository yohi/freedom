# Freedom MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `@yohi/freedom`, an OpenCode v2.5.1 server plugin with three parts: the Agent Library (`freedom/kira`, `freedom/andrew`, `freedom/meyrin`), the Permission Guard, and `freedom_prepare_session`.

**Architecture:** A thin native-first plugin. Pure modules (options, matrix, catalog, integrity, boundary, state machine) are tested with Vitest. One adapter (`native.ts`) wraps the plugin context. `server.ts` wires the modules together. Execution, notification, cancellation, and models stay native.

**Tech Stack:** TypeScript (ESM), Bun (package manager and runner), Vitest, `tsc`, and `@opencode/plugin` (Promise API) as a peer dependency.

**Spec:** `docs/superpowers/specs/2026-12-11-freedom-mvp-design.md`

## Global Constraints

- Host target: OpenCode v2.5.1. Integration binary sha256 `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def`.
- Do not use any `experimental.*` plugin API or flag.
- `@opencode/plugin` and `effect` (`^4.0.0`) are `peerDependencies` and `devDependencies`. Never bundle them.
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
3. **Child prompted by someone else before cleanup:** must not be deleted, and is reported as residual. Test: Task 5 `cleanup leaves prompted child as residual`.
4. **`allowedDirectories` entry that is a symlink, or missing at startup:** use the resolved target and drop missing entries with a warning. Test: Task 1 `drops missing allowlist entries` and Task 4 `allowlist entry compared by realpath`.
5. **Freedom agent calling `freedom_prepare_session` through a user allow:** rejected by both the guard and the tool's caller check. Test: Task 8 `rejects freedom caller even if permitted`.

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
test/integration/             opt-in harness (mock LLM, isolated runner, scenarios)
```

---

### Task 1: Scaffold, errors, and options

**Files:**

- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `src/errors.ts`, `src/options.ts`
- Test: `test/unit/options.test.ts`

**Interfaces:**

- Produces:
  - `type FreedomCode = "INVALID_INPUT" | "DIR_NOT_FOUND" | "NOT_A_DIRECTORY" | "DIR_PARENT_CHECKOUT" | "DIR_NOT_ALLOWED" | "AGENT_UNKNOWN" | "AGENT_NOT_SUBAGENT" | "AGENT_UNAVAILABLE" | "CALLER_FORBIDDEN" | "CREATE_FAILED" | "MOVE_FAILED" | "VERIFY_FAILED" | "HANDOFF_MISMATCH"`
  - `class FreedomError extends Error { code: FreedomCode; details: Record<string, unknown> }`, whose message is `FREEDOM_${code}: ${text}`
  - `interface FsPort { realpath(p: string): string | undefined; isDirectory(p: string): boolean }`
  - `interface FreedomOptions { allowedDirectories: readonly string[] }` (realpath'd)
  - `parseOptions(raw: unknown, fs: FsPort): { ok: true; options: FreedomOptions; warnings: string[] } | { ok: false; error: string }`

- [ ] **Step 1: Scaffold.** `package.json` sets `"type": "module"`, `name` `@yohi/freedom`, `exports: { "./server": { "import": "./dist/server.js", "types": "./dist/server.d.ts" } }`, and the scripts `test` (`vitest run test/unit`), `test:integration` (`vitest run test/integration`), `typecheck` (`tsc --noEmit`), and `build` (`tsc -p tsconfig.build.json`). It also declares the peer and dev dependencies from Global Constraints, `typescript`, and `vitest`. Run `bun install`.
- [ ] **Step 2: Write the failing tests** in `test/unit/options.test.ts`:
  - `accepts empty object` → `{ ok: true, options: { allowedDirectories: [] }, warnings: [] }`
  - `accepts undefined` → same as above
  - `rejects unknown key` (`{ allowParent: true }`) → `ok: false`
  - `rejects relative allowlist entry` (`["rel/x"]`) → `ok: false`
  - `drops missing allowlist entries`: a fake fs where `realpath` returns `undefined` → the entry is dropped and `warnings` has 1 entry
  - `allowlist resolved via realpath`: `/a/link` → `/a/target`
  - `FreedomError formats message`: `new FreedomError("DIR_NOT_FOUND", "x").message === "FREEDOM_DIR_NOT_FOUND: x"`
- [ ] **Step 3: Run** `bun run test`. Expected: the tests fail (modules missing).
- [ ] **Step 4: Implement** `src/errors.ts` and `src/options.ts` using the signatures above.
- [ ] **Step 5: Run** `bun run test && bun run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `chore: プロジェクト雛形とオプション解析を追加`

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
  - `type IntegrityStatus = "VERIFIED" | "COLLIDED" | "UNKNOWN"`
  - `checkIntegrity(spec: AgentSpec, view: AgentView | undefined): IntegrityStatus`

- [ ] **Step 1: Write the failing tests:**
  - `catalog ids exact`: `["freedom/kira", "freedom/andrew", "freedom/meyrin"]`
  - `system starts with marker` for every spec
  - `no spec sets a model`: no `model` key on any spec
  - `VERIFIED when identical plus appended user rules`: view permissions = `rulesFor(role)` + `[{ action: "shell", resource: "*", effect: "allow" }]`
  - `COLLIDED when system replaced`
  - `COLLIDED when description differs`
  - `COLLIDED when mode is primary`
  - `COLLIDED when Freedom rules are not the prefix`
  - `UNKNOWN when view undefined`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** the specs, `markerFor`, and `checkIntegrity`. Each prompt is ≤ 1,200 chars and states its role boundary (kira: implement only the requested, approved change in the session directory; andrew: independent review, report findings with file:line, never modify; meyrin: explore and report, never modify).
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
  - `symlink to forbidden` → `DIR_NOT_ALLOWED`
  - `normalizes trailing slash and dot segments`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** `checkDirectory`. Apply `realpath` to every input path first, compare whole path segments (`path.relative` with no `..` prefix), and check in the order of the test list.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: 準備先ディレクトリ境界判定を追加`

### Task 5: Preparation state machine

**Files:**

- Create: `src/prepare/machine.ts`
- Test: `test/unit/machine.test.ts`

**Interfaces:**

- Consumes: `checkDirectory` (Task 4), `IntegrityStatus` (Task 3), `FreedomError` (Task 1)
- Produces:
  - `interface SessionView { id: string; parentID?: string; directory: string; active: boolean; hasUserMessages: boolean }`
  - `interface PreparePorts { getSession(id): Promise<SessionView | undefined>; createChild(i: { parentID: string; agent: string; title: string }): Promise<{ id: string }>; move(id: string, dir: string): Promise<void>; remove(id: string): Promise<void>; boundaryInput(callerID: string, directory: string): Promise<BoundaryInput>; agentStatus(agent: string): Promise<{ status: IntegrityStatus | "COLLIDED_DISPOSED" | "UNRESOLVED" | "MISSING"; mode?: string }> ; fs: FsPort }`
  - `interface PrepareResult { sessionID: string; agent: string; directory: string; parentID: string }`
  - `runPreparation(input: { callerID: string; callerAgent: string; agent: string; directory: string; title?: string }, ports: PreparePorts): Promise<PrepareResult>`. It throws a `FreedomError` whose `details.cleanup` is `"none" | "removed" | "residual"` and whose `details.sessionID` is set when a child exists.

- [ ] **Step 1: Write the failing tests** (in-memory fake ports that record calls):
  - `happy path calls create without location then move then get`: `createChild` input has no `location` key, and the order is `[createChild, move, getSession]`
  - `caller freedom agent` → `CALLER_FORBIDDEN`, no `createChild`
  - `agent MISSING` → `AGENT_UNKNOWN`; `mode primary` → `AGENT_NOT_SUBAGENT`; `COLLIDED_DISPOSED`, `UNRESOLVED`, `UNKNOWN` → `AGENT_UNAVAILABLE`; none of these call `createChild`
  - `boundary failure` → that boundary code, no `createChild`
  - `create throws` → `CREATE_FAILED`, `cleanup: "none"`
  - `move failure cleans up only own child` → `MOVE_FAILED`, `remove` called once with the created id, then a re-read finds it gone → `cleanup: "removed"`
  - `verify wrong directory` → `VERIFY_FAILED`, `cleanup: "removed"` (the parent-checkout fallback case: after the move the location is still the caller's directory)
  - `verify wrong parent` → `VERIFY_FAILED`
  - `cleanup leaves prompted child as residual`: `hasUserMessages: true` at cleanup → `remove` not called, `cleanup: "residual"`
  - `remove throws` → `cleanup: "residual"`
  - `active child at verify` → `VERIFY_FAILED`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement** `runPreparation` following the spec §8.3 state machine. A freedom caller means `callerAgent.startsWith("freedom/")`.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Session準備ステートマシンを追加`

### Task 6: Native port, agent registration, and collision monitor

**Files:**

- Create: `src/native.ts`, `src/agents/register.ts`
- Test: `test/unit/register.test.ts`

**Interfaces:**

- Consumes: `AGENT_SPECS`, `checkIntegrity`, `markerFor` (Task 3); `rulesFor` (Task 2)
- Produces:
  - `createNativePort(ctx): NativePort`, with methods `agentGet(id): Promise<AgentView | undefined>`, `sessionGet(id): Promise<SessionView | undefined>`, `sessionCreate`, `sessionMove`, `sessionRemove`, `worktreeRoots(projectID): Promise<string[]>`, and `projectOf(sessionID)`. Idleness comes from client `session.active`; if the plugin ctx lacks it, the fallback treats a session as active when its last message is an assistant message without completion. **Verify which applies against v2.5.1 in Task 10 and record it in README.**
  - `class AgentRegistry { constructor(ctx, port); register(): Promise<void>; status(id): "VERIFIED" | "COLLIDED_DISPOSED" | "UNRESOLVED" | "UNKNOWN" | "MISSING"; recheck(): Promise<void>; dispose(): Promise<void> }`
- [ ] **Step 1: Write the failing tests** (fake ctx with `agent.transform` returning disposable registrations and a scripted `agent.get`):
  - `registers one transform per spec`, setting `mode: "subagent"`, the full permission replacement `rulesFor(role)`, and `system` starting with the marker
  - `transform never overwrites existing id`: when `editor.get(id)` returns a value, `update` is not called
  - `recheck VERIFIED`
  - `recheck COLLIDED disposes that registration only`: then `agent.get` shows no Freedom rules → `COLLIDED_DISPOSED`
  - `disposal not confirmed`: after dispose, `agent.get` still has the Freedom rule prefix → `UNRESOLVED`
  - `agent.get throws` → `UNKNOWN`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement.** `register()` runs `recheck()` once setup has finished (on the first event or the first status query) and subscribes to `agent.updated` (call `recheck`). Abort the subscription in `dispose()`.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Agent登録と衝突監視を追加`

### Task 7: Permission Guard hooks

**Files:**

- Create: `src/guard/guard.ts`
- Test: `test/unit/guard.test.ts`

**Interfaces:**

- Consumes: `ceilingFor` (Task 2), `AGENT_SPECS` (Task 3), `AgentRegistry.status` (Task 6)
- Produces:
  - `guardedRole(agentID: string | undefined, status: (id) => string): Role | undefined`: the role when the status is `VERIFIED`, `UNRESOLVED`, or `UNKNOWN`; `undefined` for `COLLIDED_DISPOSED`, `MISSING`, or a non-Freedom ID
  - `onEvaluate(event: { agent?: string; action: string; effect: string; message?: string }, status): void`
  - `onExecuteBefore(event: { tool: string; sessionID: string }, agentOf: (sessionID) => Promise<string | undefined>, status): Promise<void>` (throws a `FreedomError` with code `CALLER_FORBIDDEN` to block)
  - `installGuard(ctx, registry, port): Promise<Registration[]>`

- [ ] **Step 1: Write the failing tests:**
  - `denies action outside ceiling`: read-only + `shell`, effect `allow` → `deny`, message `Freedom: freedom/andrew may not shell`
  - `keeps allowed action`: `read` + `ask` stays `ask`
  - `never loosens`: for any input, the effect after the hook is either unchanged or `deny`
  - `not applied to COLLIDED_DISPOSED`
  - `not applied to non-freedom agent` (`build`)
  - `applied to UNRESOLVED`
  - `execute.before blocks unknown tool for read-only` (`acme_tool`) → throws
  - `execute.before allows read`
  - `execute.before ignores non-freedom sessions`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement.** The `execute.before` tool allowlist is the role's ceiling plus the host tool names `edit`, `write`, and `patch` (implementer only).
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Permission Guardを追加`

### Task 8: Prepare tool, registry, and handoff re-check

**Files:**

- Create: `src/prepare/registry.ts`, `src/prepare/tool.ts`
- Test: `test/unit/tool.test.ts`

**Interfaces:**

- Consumes: `runPreparation` and `PreparePorts` (Task 5); `NativePort` and `AgentRegistry` (Task 6); `FreedomOptions` (Task 1)
- Produces:
  - `class PreparedRegistry { constructor(storage); record(r: PrepareResult & { createdAt: number }): Promise<void>; get(sessionID): Promise<(PrepareResult & { createdAt: number }) | undefined> }`. Storage keys are `prepared/<sessionID>`.
  - `prepareToolDefinition(deps): ToolInfo`: name `freedom_prepare_session`, the JSON schema `{ agent: string, directory: string, title?: string }` with `additionalProperties: false`, and `codemode: false`
  - `onSubagentHandoff(event, deps): Promise<void>`: for tool `subagent` with a `sessionID` found in the registry, re-check parent, directory, and idleness; on a mismatch, throw `HANDOFF_MISMATCH`
- [ ] **Step 1: Write the failing tests:**
  - `tool returns JSON with sessionID agent directory parentID` and records the result in the registry
  - `rejects freedom caller even if permitted`: `context.agent = "freedom/kira"` → `CALLER_FORBIDDEN`
  - `error surfaces code and cleanup` (from a failing fake port)
  - `handoff passes for unchanged child`
  - `handoff blocks moved child` → `HANDOFF_MISMATCH`
  - `handoff blocks prompted child`
  - `handoff ignores unrecorded sessionID` (native rules apply)
  - `handoff ignores subagent without sessionID`
- [ ] **Step 2: Run** `bun run test`. Expected: FAIL.
- [ ] **Step 3: Implement.** The tool result tells the caller to hand off with `subagent({ agent, description, prompt, sessionID })`, and to discard unused sessions through native session removal.
- [ ] **Step 4: Run** `bun run test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: Session準備ツールと引き渡し再検証を追加`

### Task 9: Server entry and build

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
- [ ] **Step 4: Run** `bun run test && bun run typecheck && bun run build`. Expected: PASS, and `dist/server.js` exists without bundled `effect` or `@opencode/plugin` (`grep -c "from \"effect\"" dist/*.js` only shows imports).
- [ ] **Step 5: Commit** `feat: プラグインエントリを追加`

### Task 10: Isolated integration acceptance

**Files:**

- Create: `test/integration/harness/fetch-host.sh` (download the v2.5.1 tarball and verify the sha256 from Global Constraints), `test/integration/harness/runner.sh` (`env -i`, isolated HOME and XDG, `MOCK_API_KEY`), `test/integration/harness/mock_llm.py` (scripted `PLAN:` mock from the PoC), `test/integration/acceptance.test.ts`
- Test: `test/integration/acceptance.test.ts` (skipped unless `FREEDOM_INTEGRATION=1`)

**Interfaces:**

- Consumes: the built `dist/` (Task 9)
- Produces: acceptance evidence. The suite starts the server with its own pidfile and stops it by pid, never with `pkill -f`.
- [ ] **Step 1: Write the scenarios** as tests named after spec §11 acceptance items 1–8 (`acceptance-1-agents-listed` … `acceptance-8-parallel`), plus `verify-session-active-availability`, which records whether `session.active` is reachable from the plugin.
- [ ] **Step 2: Run** `FREEDOM_INTEGRATION=1 bun run test:integration`. Expected: all pass. Items 2 and 7 may instead end with the documented fallback outcome from spec §13. Record the outcome.
- [ ] **Step 3: Verify no global writes:** compare the mtimes and line counts of `~/.local/share/opencode/log/opencode.log` and `~/.config/opencode` before and after the run. Expected: unchanged.
- [ ] **Step 4: Commit** `test: 隔離環境の受入テストを追加`

### Task 11: README

**Files:**

- Create: `README.md`

- [ ] **Step 1: Write** the README with these sections: purpose (link Issue #1), install (`opencode plugin add @yohi/freedom@<exact>` and the options example), usage (prepare, then native `subagent`), the Permission Matrix (link the spec), limits (spec §13 plus the Task 10 outcomes: N1–N8, read-only is not a sandbox, unsupported hosts), and license TBD.
- [ ] **Step 2: Run** `bunx markdownlint-cli2 README.md docs/**/*.md`. Expected: no errors.
- [ ] **Step 3: Commit** `docs: READMEを追加`
