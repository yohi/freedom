# Primary Agent Mode Implementation Plan

> **For agentic workers:** This plan is a proposal only. Do not execute until the Human Owner approves implementation. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the three existing Freedom specialists as OpenCode primary agents while retaining Native subagent delegation and the existing permission ceilings.

**Architecture:** Use a fixed per-agent `mode` field in `AgentSpec`; register and fingerprint that same value. Keep the Permission Guard keyed to agent ID and role. Extend the existing isolated OpenCode v2.5.1 integration harness rather than adding an orchestrator or runtime.

**Tech Stack:** TypeScript, Bun, Vitest, existing v2.5.1 Integration harness, pinned OpenCode v2.5.1 host, scripted mock provider.

**Spec:** `docs/superpowers/specs/2026-12-13-primary-agent-mode-design.md`

## Global Constraints

- Host target is OpenCode v2.5.1 only.
- No paid inference; runtime tests use the existing scripted mock provider.
- Do not modify real OpenCode configuration, HOME, XDG state, or dotfiles-ai.
- Do not add Freedom agents or user-facing arbitrary mode overrides.
- Do not widen the Permission Matrix or disable the Guard.
- Kira shell remains `ask`; Andrew and Meyrin remain read-only.
- Preserve G1/G2; `G3: FAIL`, `G3_CONFIRMED: false`, Session Preparation/Handoff `HOLD`, Task 8 `NOT_IMPLEMENTED`.
- No model is fixed; no Category or Justice integration is added.
- No commit, push, PR, merge, release, or deploy without separate Owner authorization.

## Review Focus

1. A registered `all` agent must verify as `VERIFIED`; it must not self-dispose as an integrity mismatch. Pin with integrity and registration tests.
2. A primary session switched between a Freedom ID, another Freedom ID, a non-Freedom ID, and an unidentified state must apply the correct role or fail closed. Pin with isolated runtime identity-switch tests.
3. Read-only primary agents must not execute edit/write/patch/shell/execute/subagent or MCP tools. Pin direct-tool and permission-event tests.
4. Kira's shell request must still require approval even under permissive parent/global shell policy. Pin the runtime allow-to-ask case.
5. `all` must preserve subagent dispatch while leaving Build/Plan and same-ID collision behavior intact. Pin native dispatch, control-agent, and collision regressions.

## File Structure

- Modify `src/agents/catalog.ts` — add the explicit mode type and field to `AgentSpec`.
- Modify `src/agents/specs/{kira,andrew,meyrin}.ts` — choose `all`, bump revisions as needed, and remove subagent-only prompt wording without weakening role limits.
- Modify `src/agents/register.ts` — register `spec.mode` instead of hardcoding `subagent`.
- Modify `src/agents/integrity.ts` — compare against `spec.mode`.
- Modify `test/unit/integrity.test.ts` and `test/unit/register.test.ts` — pin all-mode integrity, registration, and mismatch/collision behavior.
- Modify `test/integration/acceptance.test.ts` and, only if needed, `test/integration/fixtures/acceptance-probe.js` — add all-mode runtime acceptance using existing isolated infrastructure.
- Modify `README.md` and `CHANGELOG.md` — explain primary selection and retained native delegation after runtime checks pass.
- Do not modify `src/guard/matrix.ts`, permission ceilings, `src/options.ts`, or add a new config file.

---

### Task 1: Make Agent Mode Explicit and Integrity-Checked

**Files:**

- Modify: `src/agents/catalog.ts`
- Modify: `src/agents/specs/kira.ts`
- Modify: `src/agents/specs/andrew.ts`
- Modify: `src/agents/specs/meyrin.ts`
- Modify: `src/agents/register.ts`
- Modify: `src/agents/integrity.ts`
- Test: `test/unit/register.test.ts`
- Test: `test/unit/integrity.test.ts`

**Interfaces:**

- `AgentMode = "primary" | "subagent" | "all"`.
- `AgentSpec.mode: AgentMode` is required.
- `applySpec(editor, spec)` sets `agent.mode = spec.mode`.
- `checkIntegrity(spec, view)` matches only when `view.mode === spec.mode`.
- All three current specs declare `mode: "all"`; no spec sets a model.

- [ ] **Step 1: Add failing integrity tests.** Cover a matching `all` spec/view, a mode mismatch, and preservation of role-rule prefix checks.
- [ ] **Step 2: Run the targeted test.** Run `bun run vitest run test/unit/integrity.test.ts`; expect the new all-mode case to fail against the current hardcoded integrity rule.
- [ ] **Step 3: Add the explicit mode type/property and update integrity comparison.** Keep marker, description, and permission-prefix checks intact.
- [ ] **Step 4: Add failing registration tests.** Assert each transform writes its spec's mode; assert an existing ID is still not overwritten.
- [ ] **Step 5: Update registration and current specs.** Set each current mode to `all`; bump each affected revision and matching integrity marker. Do not change permissions.
- [ ] **Step 6: Run targeted and full unit tests.** Run `bun run test`; expect all unit tests to pass.

### Task 2: Make Role Prompts Entry-Mode Neutral

**Files:**

- Modify: `src/agents/specs/kira.ts`
- Modify: `src/agents/specs/andrew.ts`
- Modify: `src/agents/specs/meyrin.ts`
- Test: `test/unit/integrity.test.ts` (or a focused catalog prompt assertion in the existing test suite)

**Interfaces:**

- Prompt first line remains the current agent integrity marker using the revision declared in Task 1.
- Prompt role instructions remain authoritative for both primary and child-session use.

- [ ] **Step 1: Add prompt assertions.** Assert no prompt requires subagent-only status and that Kira approval/session-directory limits and Andrew/Meyrin no-modification/no-shell limits remain explicit.
- [ ] **Step 2: Run the targeted test and observe the expected failure.** Run `bun run vitest run test/unit/integrity.test.ts`.
- [ ] **Step 3: Replace only subagent-specific self-descriptions with role wording.** Do not alter permission rules, add character imitation, or claim primary context isolation.
- [ ] **Step 4: Run unit tests and typecheck.** Run `bun run test && bun run typecheck`; expect both to pass.

### Task 3: Prove Native Primary and Delegated Paths in the Isolated Host

**Files:**

- Modify: `test/integration/acceptance.test.ts`
- Modify only if required: `test/integration/fixtures/acceptance-probe.js`
- Reuse: `test/integration/harness/{fetch-host.sh,runner.sh,start.ts,mock_llm.py}`

**Interfaces:**

- Use the existing per-run isolated HOME/XDG directories and pinned v2.5.1 binary.
- Do not add a paid provider or modify the host configuration outside the run root.
- Do not add production code solely to make the probe pass.

- [ ] **Step 1: Add P1/P2 runtime cases.** Verify an `all` agent is returned as an eligible primary agent, remains an `@` candidate where applicable, and is accepted by the native `subagent` tool from a permitted parent.
- [ ] **Step 2: Add P3/P4 identity cases.** Directly prompt an `all` Freedom primary to use an allowed probe tool. In the same session, switch between Kira, a read-only Freedom agent, a non-Freedom agent, and an unavailable/unidentified identity; record hook identity and assert the role ceiling follows the active ID or fails closed.
- [ ] **Step 3: Add P5/P6 permission cases.** As Andrew and Meyrin primary, attempt write/edit/patch/shell/execute/subagent and a plugin/MCP probe; assert no operation body runs. As Kira primary, request shell under a permissive global rule and assert the permission becomes `ask`, not `allow`.
- [ ] **Step 4: Add P7/P8 controls.** Verify ordinary Build/Plan behavior against the same host fixture; exercise same-ID collision, expected-mode integrity, disposal, and guard state. Keep the current G2 assertions.
- [ ] **Step 5: Run integration acceptance.** Run `TMPDIR=/tmp/opencode FREEDOM_INTEGRATION=1 bun run test:integration`; expect every targeted case to pass on the pinned host.
- [ ] **Step 6: Stop on an inconclusive safety result.** If identity, read-only, or Kira ask-only cannot be confirmed, do not ship primary mode for that path; do not weaken the Guard or replace the host/provider.

### Task 4: Update User Documentation and Final Regression

**Files:**

- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Verify: existing unit, integration, typecheck, and build scripts

- [ ] **Step 1: Update usage docs.** State that the selected non-hidden agents appear as primary choices and can still be delegated through Native subagent tooling. Clarify that `@` mention is not itself a spawned subagent and that primary use shares the current session.
- [ ] **Step 2: Preserve permission and HOLD documentation.** Re-state Kira shell approval, read-only limitations, plugin-hook ordering limitations, and the unchanged G3/Session Preparation/Handoff HOLD.
- [ ] **Step 3: Run final checks.** Run `bun run test && bun run typecheck && bun run build && TMPDIR=/tmp/opencode FREEDOM_INTEGRATION=1 bun run test:integration`; expect unit, typecheck, build, and all integration tests to pass.
- [ ] **Step 4: Report evidence and residual risk to the Owner.** No release or repository publication is part of this plan.

## Completion and Stop Conditions

Implementation is eligible for Owner review only when all targeted runtime cases pass on OpenCode v2.5.1 and the existing checks pass. If the native selector works but identity/permission safety is inconclusive, keep the affected primary mode on HOLD and report the precise blocker. Never modify G3 or treat an all-mode test as evidence for Session Preparation.

The plan does not authorize execution. Start only after the Human Owner explicitly approves the design and implementation scope.
