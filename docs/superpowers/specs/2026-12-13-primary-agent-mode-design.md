# Primary Agent Mode: Technical Findings and Design

- Status: DESIGN APPROVED — implementation completed on the feature branch
- Date: 2026-12-13
- Issue: [yohi/freedom#7](https://github.com/yohi/freedom/issues/7)
- Repository baseline: `master` at `c1fd9704366130d89fee58ddbdeef626205d89e5`
- Host target: OpenCode v2.5.1, tag commit `d98c6c183c72d0f9aa66108721b2a27c04936df2`
- Scope: source investigation, feasibility, design, and implementation plan only

## 1. Decision Summary

**Primary Agent support is technically feasible without an orchestrator or a permission expansion.** In OpenCode v2.5.1, `mode: "all"` is the native mode that is eligible both for primary selection and for the native `subagent` tool. Freedom can keep its existing native delegation route and expose selected specialists in the primary-agent selector by changing only their declarative mode.

The safe implementation is not a one-line mode change. Freedom currently fingerprints every registered agent as `subagent`; changing registration to `all` without changing that integrity contract makes every such definition fail integrity verification. Mode must become part of `AgentSpec`, be registered from that spec, and be checked against the same expected value. The Permission Guard should remain keyed to the catalog agent ID and role, not to mode.

**Recommendation:** adopt fixed per-agent modes in `AgentSpec` (Approach A), with no user-facing mode override. Set the three existing agents to `all`; this is additive for users because `all` remains accepted by native subagent dispatch. Preserve each role's current permissions and tighten-only Guard behavior. Before release, add isolated v2.5.1 runtime tests for primary execution, same-session agent switching, and the existing permission contracts under `all`.

The current integration suite passed **47/47**, but it exercises the released `subagent` definitions and is not evidence that `all` has passed a runtime acceptance test. In particular, direct primary interaction and same-session identity changes remain unverified.

## 2. Intent, Scope, and Constraints

### Intent

Allow the Human Owner to select Freedom specialists directly as OpenCode primary agents while retaining explicit/native specialist delegation. Native OpenCode remains responsible for agent/session execution, model selection, and background subagent lifecycle.

### Non-goals

- No custom orchestrator, scheduler, queue, runtime, model policy, or Category system.
- No new Freedom agents in this change.
- No user configuration for arbitrary mode changes unless later evidence establishes a real need.
- No permission-matrix widening and no change to the existing role boundaries.
- No changes to Justice, Superpowers, MCP policy, or external execution environments.
- No attempt to make `@` autocomplete itself an execution or delegation mechanism.

### Safety and release constraints

- Preserve Native First, Agent First, Category Agnostic, Justice Optional, Superpowers Compatible, Minimal Harness, Observable by Design, Cost-aware Execution, and Human Sovereignty.
- Kira retains edit permission and `shell: ask`; automatic shell allow remains prohibited.
- Andrew and Meyrin remain read-only under the Freedom Permission Guard. Read-only is not an OS sandbox.
- Unknown identity remains fail-closed at `execute.before`; no mode-based bypass.
- G1/G2 contracts remain; G3 stays `FAIL`, `G3_CONFIRMED=false`, Session Preparation and handoff remain `HOLD`, and Task 8 remains unimplemented.
- No product code, agent mode, permissions, host configuration, or external repository was changed in this investigation.

Held status remains exactly:

```yaml
G3: FAIL
G3_CONFIRMED: false
session_preparation: HOLD
handoff_recheck: HOLD
task_8: NOT_IMPLEMENTED
```

## 3. Evidence Labels

- **SOURCE_CONFIRMED** — directly visible in the OpenCode v2.5.1 source or current Freedom source.
- **RUNTIME_CONFIRMED** — exercised against the specified v2.5.1 host in an isolated runtime.
- **INFERRED** — follows from source structure but was not exercised for the target scenario.
- **NOT_VERIFIED** — neither a target-specific runtime result nor enough source evidence to claim the behavior.
- **UNSUPPORTED** — the target host implementation rejects or excludes the behavior.

These labels identify evidence, not a guarantee that undocumented host internals are stable APIs. Current official docs returned by Context7 were not versioned to v2.5.1; no current-doc claim is substituted for the tagged source.

## 4. OpenCode v2.5.1 Native Contract

The following source references are pinned to tag `v2.5.1` (commit above), not `dev`:

- [Agent schema](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/schema/src/agent.ts) — `Agent.Info.mode` is the union `subagent | primary | all`; `Agent.Info.default` initializes new definitions as `primary`.
- [Agent registry and transform](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/agent.ts) — `Agent.select` and `Agent.resolve` treat any non-`subagent`, non-hidden agent as selectable; transform editor supports `list/get/default/update/remove`; `update` creates a default definition if absent.
- [Built-in agent transform](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/plugin/agent.ts) — built-in Build is `primary`; General and Explore are `subagent`; internal hidden agents are primary-mode but hidden.
- [Primary selector state](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/tui/src/context/local.tsx) — primary choices exclude `mode === "subagent"` and hidden agents.
- [Prompt autocomplete](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/tui/src/component/prompt/autocomplete.tsx) — `@` agent candidates exclude `mode === "primary"` and hidden agents; selection inserts an agent mention into the prompt. This is not itself a call to the native `subagent` tool.
- [Native subagent tool](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/tool/plugin/subagent.ts) — dispatch rejects `mode === "primary"`; `subagent` and `all` are accepted. Candidate display also excludes primary/hidden agents and applies the caller's `subagent` permission.
- [Session and permission source](https://github.com/anomalyco/opencode/tree/v2.5.1/packages/core/src) — the permission evaluation event contains the session and agent identity; session records carry an agent ID; native session-agent switching and model selection are host behavior, not Freedom-managed state.
- [Promise plugin API](https://github.com/anomalyco/opencode/tree/v2.5.1/packages/plugin/src/promise) and [plugin lifecycle](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/plugin.ts) — the v2.5.1 Promise API exposes agent transforms and hook registrations with disposable registrations. Setup failure/unload closes the plugin scope and withdraws registered contributions. This lifecycle behavior is source-confirmed, not runtime-tested here.

| Mode | Primary selector | Native `subagent` dispatch | Evidence |
| --- | --- | --- | --- |
| `primary` | Eligible unless hidden | Rejected by native tool | SOURCE_CONFIRMED |
| `subagent` | Excluded | Eligible subject to caller permission | SOURCE_CONFIRMED |
| `all` | Eligible unless hidden | Eligible subject to caller permission | SOURCE_CONFIRMED |

### Contract by concern

| Concern | Finding | Evidence class / limit |
| --- | --- | --- |
| Primary selection | Non-hidden `primary` and `all` agents appear in the TUI's primary list. | SOURCE_CONFIRMED; implementation detail in tagged TUI/core source |
| Agent switching | TUI changes the selected agent for the current session; session agent identity is used by core permission resolution. | SOURCE_CONFIRMED at source level; switching a Freedom agent and observing each hook was not runtime-tested |
| `@` completion | Non-hidden `subagent` and `all` agents are suggested. Selection inserts an agent reference; it does not itself execute the native `subagent` tool. | SOURCE_CONFIRMED |
| Native delegation | `primary` is rejected; `all` passes the mode check. Parent `subagent` permission still applies. | SOURCE_CONFIRMED; `all` delegation not runtime-tested |
| Transform/API | The v2.5.1 agent schema accepts all three modes; plugin agent transforms can update definitions and return disposable registrations. | SOURCE_CONFIRMED from tagged schema/source; don't rely on newer Context7 docs for this version |
| Identity | Native hooks carry agent/session identity; Freedom can classify by catalog ID without mode-dependent logic. | SOURCE_CONFIRMED for event fields; identity correctness after UI switching is not runtime-confirmed |
| Permission | Mode does not itself change permission rules. The native permission layer evaluates the selected agent's permissions; Freedom's hook may only tighten. | SOURCE_CONFIRMED from source plus current Freedom code; later plugin hooks may still overwrite an earlier hook, a documented host limitation |
| Model | Freedom does not set an agent model. Native primary model selection applies. Native subagent resolution is explicit input override, then agent model, then parent model. | SOURCE_CONFIRMED from tagged subagent source and Freedom definitions; exact primary UI behavior is Host-owned |
| Context | A primary agent uses the current session; native subagents use child sessions and fresh context on creation. Switching the primary agent is not a context-isolation boundary. | SOURCE_CONFIRMED for session relationship; practical prompt/history effects after switching are not runtime-tested |
| Registration/disposal | Each Freedom registration is a transform contribution; disposal withdraws the contribution. Freedom registers Guard hooks before agents and withholds Guard disposal until agent withdrawal is confirmed. | SOURCE_CONFIRMED in Freedom; host unload order is source-only |
| Collision | Freedom does not overwrite an existing ID in its transform. Runtime config merging/collision outcomes are Host-sensitive; the current G2 suite covers the existing subagent definition. | SOURCE_CONFIRMED plus RUNTIME_CONFIRMED for current G2; `all` collision path NOT_VERIFIED |
| Reload/competing plugins | Host transforms are order-sensitive and config/other-plugin changes can affect the resolved definition. `agent.updated` lets Freedom recheck, but no origin authentication exists. | SOURCE_CONFIRMED / current design limit; multi-plugin race/reload with `all` NOT_VERIFIED |

## 5. Freedom Impact Analysis

### Agent Registry and integrity

Current source:

- `src/agents/catalog.ts` — `AgentSpec` has role, revision, description, system, and steps, but no mode.
- `src/agents/register.ts:305-315` — `applySpec` skips an existing ID, then hardcodes `agent.mode = "subagent"`.
- `src/agents/integrity.ts:29-35` — `checkIntegrity` requires `view.mode === "subagent"` in addition to the exact system/description and the role rules as a prefix.
- `src/agents/register.ts` — integrity mismatches enter the existing collision/disposal state machine. No unverified definition is promoted to trusted.

**Impact:** changing only `applySpec` to `all` makes the expected agent fail integrity. The registry can dispose its own transform and move through existing mismatch handling; it will not regard the newly-modeled definition as `VERIFIED`. This is a real implementation incompatibility, not an OpenCode registration bug. Add an explicit mode to `AgentSpec`, use it in registration and integrity comparison, and keep collision behavior unchanged.

The integrity marker is not origin authentication. Mode is already part of the observed `AgentView` fingerprint, but not encoded in the marker text. Treat a mode change as an agent-definition revision: bump the affected `revision` and marker when changing an existing spec. Keep permission-prefix comparison and G2 disposal semantics unchanged.

### Permission Guard and identity

- `src/guard/guard.ts:53-56` classifies by ID; `guardedRole` uses the catalog role and registry state, without inspecting mode.
- `onEvaluate` uses `event.agent`, falling back to `sessionAgent(sessionID)` only when absent. `onExecuteBefore` requires `event.agent`; unidentified calls are blocked.
- `src/native.ts:214-223` reads the current `session.get(...).agent` for the fallback.
- The tool allowlist remains role-based. For either Freedom role, `subagent`, Code Mode `execute`, MCP, unknown tools, and tools outside the role ceiling remain blocked by `execute.before`.
- Kira's shell `allow` is capped to `ask`; Andrew and Meyrin's write/edit/shell actions remain denied.

**Design consequence:** do not add mode branches to the Guard. For a recognized Freedom ID, the same role ceiling applies whether the agent is primary or a subagent. Switching to a different known Freedom ID must select that ID's role. Switching to a confirmed non-Freedom ID uses the host's own policy, as today; a missing/unreadable ID must not be treated as non-Freedom. Verify these transitions at runtime before release.

Known limits remain: later plugins may rewrite an earlier permission result or `event.tool`; plugin ordering is not a final-effect security boundary. No claim of OS sandboxing is added.

### Prompts and role behavior

The current Kira, Andrew, and Meyrin prompts explicitly call themselves an “implementation/review/exploration subagent.” Their operational boundaries are otherwise role-based. Direct primary use does not require an orchestrator, but the subagent-only self-description should be replaced with neutral role language. Preserve all scope and permission instructions:

- Kira: implement only the Human-approved scope inside the session directory; shell still requires approval; no subagents/network/host-level execute.
- Andrew: independent review and findings; never modify or run shell.
- Meyrin: explore and report; never modify or run shell.

Do not introduce character imitation or claim that a primary agent has a separate context. Direct primary use shares the user's selected session and history; native subagent use remains the separate child-session path.

### Existing features and compatibility

| Area | Impact |
| --- | --- |
| Build / Plan | No default-agent change is proposed. Freedom agent IDs are additive; no change to the Host's Build/Plan behavior is intended. Dedicated regression remains required. |
| Superpowers | No changes to skills, workflow, or handoff. A Freedom primary can follow existing instructions; its prompt must not supersede them. |
| Justice | Remains optional and untouched. No Category/model routing is added. |
| Native delegation | `all` is eligible for native subagent dispatch. Keep parent permission checks and Freedom's own prohibition on Freedom agents spawning nested subagents. |
| MCP / other tools | No additions to the Freedom tool allowlist. Primary mode must not make MCP, execute, external directories, or plugin tools available to a Freedom agent. |
| Skill | Existing role allowlist keeps `skill`; no new Skill policy. |
| Session/context | Primary uses the current session; subagent invocation remains a child session. Do not imply context isolation for a primary. |
| Existing installs | Existing IDs, descriptions where unchanged, and native subagent use remain. Primary selector visibility is an additive behavior change. User-defined same-ID agents remain subject to existing collision policy. |

## 6. Minimal PoC and Verification Status

No all-mode product implementation or temporary all-mode plugin fixture was created. The existing isolated Integration suite was run against its pinned OpenCode v2.5.1 artifact with the project's mock provider:

```text
TMPDIR=/tmp/opencode FREEDOM_INTEGRATION=1 bun run test:integration
Test Files  3 passed (3)
Tests       47 passed (47)
```

This is **RUNTIME_CONFIRMED for the existing integration coverage only**. It is not an `all`-mode test and does not prove the altered identity/mode contract. No paid LLM was used.

| Probe | Result | Evidence |
| --- | --- | --- |
| P1 — `all` appears in Primary selection | SOURCE_CONFIRMED; no runtime UI test | v2.5.1 Agent selectable predicate and TUI filter include non-hidden modes other than `subagent` |
| P2 — `all` remains eligible for Native subagent dispatch | SOURCE_CONFIRMED; no all-mode runtime dispatch | v2.5.1 tool rejects only `primary`; existing runtime suite covers the current `subagent` path |
| P3 — direct primary conversation and tool execution | SOURCE_CONFIRMED for eligibility; NOT_VERIFIED at runtime | Native selection accepts `all`; no isolated `all` prompt/tool run |
| P4 — same-session switching updates identity and Guard behavior | INFERRED / NOT_VERIFIED | Source exposes agent/session identity and stores session agent; no runtime switch sequence under `all` |
| P5 — read-only primary denies changes | Existing subagent control RUNTIME_CONFIRMED; all-mode result NOT_VERIFIED | Existing integration suite covers read-only blocks, but not a primary Andrew/Meyrin |
| P6 — Kira shell remains `ask` | Existing subagent control RUNTIME_CONFIRMED; all-mode result NOT_VERIFIED | Existing integration suite covers the shell approval cap, but not primary Kira |
| P7 — ordinary Build / Plan unaffected | NOT_VERIFIED as an explicit regression | No all-mode install is active; design is additive by ID, but no targeted Build/Plan comparison was run |
| P8 — same-ID collision and integrity | Existing subagent G2 RUNTIME_CONFIRMED; all-mode result NOT_VERIFIED | Existing collision tests pass for released definitions; new expected-mode fingerprint is not implemented |

P4-P8 must not be promoted to PASS by inference. A later implementation must run target-specific probes in an isolated home/XDG environment using only the pinned v2.5.1 host and mock provider. If the host or harness cannot prove identity and permissions after a primary session switch, HOLD primary execution for the affected agent; do not weaken the Guard or switch environments/providers.

## 7. Mode Management Approaches

| Approach | Native fit / usability | Compatibility and safety | Cost / maintenance | Decision |
| --- | --- | --- | --- | --- |
| **A. Fixed per-agent mode in `AgentSpec`** | Uses Native `mode`; makes selected specialists primary and keeps `all` subagent-capable | Deterministic, no user mode override; Permission Guard remains role/ID-based | Small, one authoritative definition and fingerprint | **Recommend** |
| **B. Default mode plus user override** | Native-capable but needs a new option/configuration surface | More combinations to fingerprint and test; arbitrary mode settings can create unexpected reachability and collision states. No demonstrated user need | More configuration, validation, docs, and test matrix | Reject for now; YAGNI |
| **C. Separate primary and subagent definitions** | Can represent distinct experiences but duplicates Native agents | Risks duplicate prompts, inconsistent permissions, extra IDs, and split Guard/integrity mappings; no need because `all` exists | Highest ongoing maintenance and Context/catalog noise | Reject |

Approach A best preserves Native First, Minimal Harness, existing delegation, and the separation of Agent role from model/Category. A fixed mode controls where the agent can be invoked; it does not grant a role permission.

## 8. Recommended Assignment and Compatibility

| Agent | Recommended mode | Rationale | Existing permissions |
| --- | --- | --- | --- |
| `freedom/kira` | `all` | Direct implementation is useful; native subagent delegation remains available. | Implementer ceiling unchanged; edit allowed; shell ask-only |
| `freedom/andrew` | `all` | Owner can request an independent review directly; parent agents can still delegate reviews. | Read-only ceiling unchanged |
| `freedom/meyrin` | `all` | Direct codebase exploration is useful and read-only; delegation remains useful for fresh-context exploration. | Read-only ceiling unchanged |

No user-controlled mode setting is recommended. Existing subagent calls keep the same IDs and remain supported through `all`. The primary selector gains three choices; no default agent is changed. `@` autocomplete eligibility is separate from dispatch and must not be documented as spawning a child. Do not set a model on any agent.

Future agents should declare one explicit fixed mode in their `AgentSpec`. Use `all` only when both direct primary and delegated use are valuable; use `subagent` when fresh-context delegation is the intended sole entry point; use `primary` only when native delegation is intentionally unsupported. Do not add a `primary`-only definition merely to duplicate an `all` agent.

## 9. Implementation Plan Overview

Detailed task breakdown: [`../plans/2026-12-13-primary-agent-mode.md`](../plans/2026-12-13-primary-agent-mode.md).

1. Make mode an explicit catalog and integrity field; set the three existing agents to `all`; update mode-sensitive marker revisions and unit tests.
2. Make prompts describe role rather than subagent status, preserving exact authority boundaries.
3. Extend the existing isolated v2.5.1 integration harness for P1-P8, especially primary direct tools, session switching/identity, read-only denies, and Kira ask-only shell.
4. Update README/CHANGELOG only after runtime acceptance; retain G3 and known limitations verbatim.

Implementation must stop before release if P4, P5, or P6 fails or cannot be verified. Other failures hold only the affected functionality unless the failure demonstrates a wider Guard or registry regression. No implementation should change G3 or Session Preparation scope.

## 10. Remaining Risks and Owner Decisions

- The TUI filter and native subagent mode check are source-confirmed Host internals; they may change on upgrade.
- Same-session switch identity/permission behavior under `all` is not runtime-confirmed.
- Primary-mode direct LLM/tool execution has not been exercised with the mock provider.
- `@` mention insertion is not equivalent to native subagent dispatch.
- Existing same-name collision tests do not prove collision behavior for `all`.
- Existing runtime suite does not explicitly prove Build/Plan parity for a plugin with primary agents.
- Permission hooks registered later by another plugin can still overwrite effects; this is an existing Host limitation.
- `VERIFIED` remains definition integrity, not origin authentication; permission-only collisions remain undetectable.

**Owner checkpoint:** approve or reject Approach A and the proposed `all` assignments; decide whether to authorize implementation. No implementation, Issue update, commit, push, PR, merge, or release is part of this task.
