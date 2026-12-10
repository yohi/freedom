# Freedom MVP design

- Status: DRAFT — awaiting Human Owner approval
- Date: 2026-12-11 (JST)
- Founding intent: [Issue #1](https://github.com/yohi/freedom/issues/1) (not restated here)
- Evidence: Native capability PoC on OpenCode v2.5.1, run in an isolated environment with a scripted mock LLM
  (artifacts under `/tmp/freedom-research/poc`, summarized in [Evidence](#evidence-and-observed-facts))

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
  denied by default.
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
- Plugin API: Promise API (`@opencode/plugin`). The plugin must not use `experimental.*` APIs.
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

## 5. Native API contract

| Used API | Purpose | Basis |
| --- | --- | --- |
| `ctx.agent.transform`, `ctx.agent.get` | register and inspect agents | Docs |
| `Registration.dispose()` | withdraw one agent's contribution | Docs |
| `ctx.permission.hook("evaluate")` | tighten-only ceiling | Docs ("explicit deny is final"; the hook may set `deny`) |
| `ctx.tool.hook("execute.before")` | block tools that skip permission checks and re-verify handoff | Docs (blocking by throwing is **unverified**) |
| `ctx.tool.transform` | register `freedom_prepare_session` | Docs |
| `ctx.session.create({ parentID, agent, title })`, `move`, `get`, `remove` | prepare and clean up child | Docs |
| `ctx.session.active` (client `session.active`) | idleness check | Client API; not in the plugin docs list → **verify at implementation** |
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
   `ctx.agent.get` with its fingerprint. Status values:
   - `VERIFIED`: the agent matches the fingerprint.
   - `COLLIDED`: a fingerprint mismatch (another source changed the prompt, description, or mode).
   - `UNKNOWN`: the agent could not be read.
3. **On `COLLIDED`.** Freedom disposes that agent's registration so that the other definition stands
   alone without Freedom's rules, logs a warning naming the ID, and marks the agent unavailable to
   Session Preparation. If a re-read after disposal does not show an agent free of Freedom's rules, the
   status becomes `UNRESOLVED` (see 6.4).
4. **What cannot be detected.** If another definition changes only permissions, the change looks the
   same as global rules (N5) and is not reported as a collision. The guard ceiling (§7) still applies.
   Freedom does not claim to detect it.

### 6.4 Guard applicability by status

| Status | Guard | Session Preparation |
| --- | --- | --- |
| `VERIFIED` | applies | allowed |
| `COLLIDED`, disposal confirmed | does not apply (not Freedom's agent) | refused |
| `UNRESOLVED` or `UNKNOWN` | applies tighten-only (fail-closed) | refused |

Applying a tighten-only guard to an agent Freedom cannot classify is deliberate. It can only restrict,
never widen, and Freedom reports it.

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
| `shell` | ask (allow `git status*`, `git diff*`, `git log*`) | deny |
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

**Guard contract.**

1. `permission.hook("evaluate")`: for an agent under the guard (§6.4), any action outside the ceiling
   becomes `deny` with the message `Freedom: <id> may not <action>`. Configured denies never reach the
   hook, and the hook never sets `allow` or `ask`.
2. `tool.hook("execute.before")`: for an agent under the guard, a tool whose name is not in the ceiling's
   tool list is blocked by throwing. This covers tools that never call `permission.assert` and were made
   visible by a user allow (N6). If an implementation test shows that throwing does not block, the MVP
   documents that path as uncontrolled.
3. The guard limits OpenCode tool permissions only. An allowed shell command (implementer) runs with the
   user's OS rights. Read-only is not a sandbox.

**Uncontrolled or unverified paths** (not counted as guarantees): mutating MCP tools reached through user
allows (not exercised in the PoC), and side effects of shell commands the user approves for kira.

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

Plugin `move` skips native external-directory authorization (N7), so this boundary is Freedom's own and
is mandatory.

### 8.3 State machine

```text
REQUESTED
  → VALIDATING   caller agent is not freedom/*; agent spec VERIFIED; agent mode is subagent;
                 boundary (8.2)
      ✗ → REJECTED            (no side effects)
  → CREATING     session.create({ parentID: caller, agent, title })   (no location; N1)
      ✗ → REJECTED            (nothing created)
  → MOVING       session.move({ sessionID: child, directory })
      ✗ → CLEANUP
  → VERIFYING    session.get(child): parentID == caller, realpath(location) == directory,
                 not active, no user messages
      ✗ → CLEANUP
  → READY        record { child, caller, directory, agent, createdAt } in storage; return

CLEANUP (only for the child created in this call)
  check again: id from this call, parentID == caller, not active, no user messages
    ok   → session.remove(child) → re-read → REMOVED        (report)
    else → RESIDUAL                                          (report id; never delete)
```

### 8.4 Handoff integrity (between READY and `subagent`)

- **Native guarantees** (N3): `subagent` rejects a session that is not a child of the caller.
- **Freedom re-check**: `tool.hook("execute.before")` for `subagent` calls whose `sessionID` is a recorded
  prepared session re-verifies the parent, location, and idleness. On a mismatch it throws (blocking
  handoff) and keeps the record for reporting.
- **Not guaranteed**: the window between that re-check and native prompt admission, and changes made by
  other clients or the user after handoff. Once handed off, the child belongs to native session
  management.
- **Never handed off**: prepared sessions remain idle children (observed in the PoC). The MVP does not
  delete them automatically. They stay listed in storage, and the tool result says to use them or discard
  them through native session removal.

## 9. Errors

Every failure is a tool error `FREEDOM_<CODE>: <message>` with structured details. Codes:

`INVALID_INPUT`, `DIR_NOT_FOUND`, `NOT_A_DIRECTORY`, `DIR_PARENT_CHECKOUT`, `DIR_NOT_ALLOWED`,
`AGENT_UNKNOWN`, `AGENT_NOT_SUBAGENT`, `AGENT_UNAVAILABLE` (not `VERIFIED`), `CALLER_FORBIDDEN`,
`CREATE_FAILED`, `MOVE_FAILED`, `VERIFY_FAILED`, `HANDOFF_MISMATCH`.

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
- **Integration (opt-in, zero cost)**: a scripted harness derived from the PoC. It downloads the
  v2.5.1 binary, checks its sha256 (`44fb9fb3…1def`), and runs it with `env -i`, an isolated HOME and XDG
  directories, the mock OpenAI-compatible LLM, and a throwaway git repository. No global writes:
  version checks also run isolated.

**Acceptance (all must pass on v2.5.1):**

1. The three agents are listed as subagents, with Freedom's rules first and no `* allow`.
2. A config-defined `freedom/meyrin` is reported `COLLIDED`. After disposal, its permissions contain no
   Freedom rules, the guard does not apply to it, and preparation refuses it.
3. The read-only agents are denied `edit`, `write`, `shell`, `execute`, `subagent`, and
   `freedom_prepare_session`, including when a global `shell *` allow exists. A user `deny` is still
   enforced.
4. Preparation into a worktree: the first tool call runs in the worktree, the parent checkout stays
   clean, and native completion and cancellation reach the parent.
5. The parent directory, its ancestors, non-allowlisted directories, relative paths, symlinks out of
   bounds, unknown or primary agents, and callers that are Freedom agents are rejected with no session
   created.
6. A forced move or verification failure removes only that call's child, or reports it as residual.
7. A mismatch at handoff (child moved after READY) is blocked by the re-check, or documented as
   uncontrolled if throwing in `execute.before` does not block.
8. Two prepared children run in parallel, and each reports separately (native).

## 12. Packaging and install

- ESM TypeScript, built with `tsc` to `dist/`. `package.json` `exports` has a `./server` entry.
  `@opencode/plugin` and `effect` (`^4`) are peer and dev dependencies and are never bundled.
- Install (not performed in this phase): `opencode plugin add @yohi/freedom@<version>`, or a `plugins`
  entry with options. Pin exact versions until compatibility is established.
- The license is still to be decided by the Owner before publication.

## 13. Known limits and unverified items

| Item | Impact | Next-step effect | Evidence |
| --- | --- | --- | --- |
| Collision detection relies on fingerprint and disposal; disposal behavior is unverified | High if wrong | Acceptance 2 decides; otherwise refuse to register | Source and PoC: N4 observed, disposal not tested |
| Blocking by throwing in `execute.before` is unverified | Medium | Acceptance 7; document if it fails | Docs only |
| Plugin access to `session.active` unverified | Low | Fallback: verify idleness from the message list | Client type only |
| Real-LLM usefulness, MCP paths, restart recovery | Medium | Outside MVP acceptance; record | Not exercised |
| N1–N8 are host internals | Medium per upgrade | Integration suite is the upgrade gate | PoC, source |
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
