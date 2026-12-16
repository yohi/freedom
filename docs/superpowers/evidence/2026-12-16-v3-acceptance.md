# v3 acceptance AC-01 to AC-11: evidence

Date: 2026-12-16. Branch `feature/permission-v3`, uncommitted work tree.

Runtime items are BLOCKED/NOT_RUN for the reasons in
`2026-12-16-v3-gates.md`. "Unit" below means decision logic exercised in-process
by Vitest, not behaviour observed on the OpenCode host.

| ID | Runtime (host) | Unit / static evidence |
| --- | --- | --- |
| AC-01 new MCP by configuration only | NOT_RUN | PASS: `decide-tool` success control (new server, no product code) |
| AC-02 profile switch, primary and child session | NOT_RUN | Not covered in-process (host sessions) |
| AC-03 v0.6.0 unchanged, legacy WebFetch | NOT_RUN | PASS: golden (legacy adapter vs frozen v0.6.0 oracle) and differential (evaluate and execute.before, 8 configs x 8 agents x identities) with 0 divergences; legacy Erica source-less WebFetch succeeds |
| AC-04 invalid config registers nothing | NOT_RUN | PASS: schema/options tests (cycles, unknown names, both options, bad effects); `setup` no-registration tests unchanged |
| AC-05 assert-less ask blocked | NOT_RUN | PASS: `decide-tool`; write/patch map to edit without `info` |
| AC-06 MCP identity, collision table | NOT_RUN | PASS: all four collision cases, both rule orders, ask vs allow always denied, identity missing/mismatch, G-f keeps a delegated ask |
| AC-07 Code Mode six paths | NOT_RUN | PASS (unit): execute deny/allow, direct fetch deny/rules, POST/redirect, ledger anomalies, constants true/false. "Effectively prohibited" for a v3 profile is **not** confirmed on the host |
| AC-08 HOLD | NOT_RUN | PASS: owner `allow` for `freedom_prepare_session` is overridden; `G3_CONFIRMED` unchanged (`false`) |
| AC-09 eight agents | NOT_RUN | PASS: the documented eight-agent example parses and resolves (`doc-examples.test.ts`); no per-agent host success/denial |
| AC-10 Unit/Typecheck/Build/Integration/Package | PARTIAL | Unit PASS, typecheck PASS, build PASS, package PASS (see below). Integration: not run (BLOCKED) |
| AC-11 gates recorded | PASS (as a record) | All gates NOT_RUN/BLOCKED, recorded as such |

## AC-10 detail

- Unit: 28 files, 683 tests, all passed (Bun 1.4.2, not the fixed 1.4.5).
- Typecheck and build: passed.
- Integration: `FREEDOM_INTEGRATION=1` was **not** run: preflight BLOCKED. The
  existing v0.6.0 integration suites were edited for the new log vocabulary
  (`key_class` instead of `capability`/`invariant`/`owner`) and the agent
  revisions; those edits are **unexecuted**. Without the flag the integration
  directory reports 5 passed, 72 skipped.
- The official `scripts/verify-release-package.sh` was not run as a whole (its
  integration step is BLOCKED and it writes `release-artifacts/freedom.tgz`).
  Its package checks were reproduced against a temporary directory: required
  entries present, allowlist regex clean, no `src`/`test`/old engine files,
  `dist/policy/*` and `dist/guard/decide.*` present, package.json fields equal.

Verification package (temporary, not a release artefact):
`/tmp/freedom-pack-Uo30j5/yohi-freedom-0.6.0.tgz`, 44639 bytes, version
0.6.0 (unchanged), SHA-256
`8b6b4fc404efe6ab2452f7917e5c9e3ed138375dc1833d1aeddc63b03db09c0f`.

## Markdownlint (actual)

`npx --no-install markdownlint-cli2` (v0.24.2, no config file in the repo):

- `docs/permission-v3.md`: 0 issues.
- `README.md`: 11 issues, identical in count to the committed README before
  this change (pre-existing MD013/MD004).
- The two evidence files in `docs/superpowers/evidence/`: 21 MD013 findings
  (wide tables), left as is.
- The approved design and plan documents: 270 MD013 line-length findings. They
  were not edited and no lint setting was changed.
