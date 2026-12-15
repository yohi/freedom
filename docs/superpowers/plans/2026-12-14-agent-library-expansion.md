# Freedom Agent Library Expansion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Ownerの実装承認と実行方式の選択後に開始する。レビュー・是正・後続Taskの自動追加は禁止。

**Goal:** Lacus・Cagalli・Athrunを既存のread-only Roleで追加し、Primary/Native両対応の6 Agent Libraryを実現する。

**Architecture:** 既存AgentSpecを3件追加し、固定Catalogの末尾へ登録する。Catalogに依存するRegistry・Integrity・Guardの製品コードはそのまま活用し、件数依存の既存テストとMock fixtureを必要な範囲で拡張する。

**Tech Stack:** TypeScript 7.0.2 / Vitest 5.1.2 / Bun 1.4.5 / @opencode/plugin 2.5.1 / OpenCode 2.5.1 Linux x64 / 既存Python Mock Provider / GitHub CI・release-please。

**Spec:** `docs/superpowers/specs/2026-12-14-agent-library-expansion-design.md` (R0.1.0, Owner approved)

**Status:** PLAN_PROPOSED / IMPLEMENTATION_NOT_AUTHORIZED

**Reference:** `yohi/freedom` v0.2.0, commit `8a5c387443f8dd97d2305f600d6ba32fa8a19fc3`. Issue #1。#5/#7は統合受入の既存残件として維持。

## Global Constraints

- 追加対象は `freedom/lacus`, `freedom/cagalli`, `freedom/athrun` のみ、全て `role: "read-only"`, `mode: "all"`, `revision: 1`。Model/Provider/Variant/stepsの新規固定なし。
- 既存3 Spec、Mode、Revision、Promptはバイト単位で保持。Catalog順序は既存 `[kira, andrew, meyrin]` を保持し、`[lacus, cagalli, athrun]` を末尾へ追加する。
- `Role` 型、Permission Matrix、Guard、Registry、Integrity、NativePort、Server entry、Session Preparation/Handoffの製品コードは変更しない。既存契約で実現できないと判明した場合は必要範囲を報告してOwner判断へ戻す。
- Native First / Justice Optional / Superpowers Compatible / Minimal Harness。追加Tool、設定、依存、Agent間再委譲、モデル管理、他Repository変更なし。
- 既存Permission Matrixは不変。利用者のより厳しいPolicyを緩和しない。新規3 Agentはread-onlyであるがOS Sandboxではない。後続Hook等の既存リスクを隠さない。
- G1/G2既存証拠、G3 FAIL/HOLD、G3_CONFIRMED=false、Session Preparation/Handoff HOLD、Task 8未実装を維持。G3既知失敗の再現テストPASSをG3成立としない。
- 既存作業ツリーの変更保護。`git reset --hard`、`git clean`、通常Host停止・再起動・sync/install、実Credential/実データ/実LLMの使用禁止。Mock用の使い捨てGit fixtureのみ操作。実行環境に必要な安全分離がなければRuntime試験はBLOCKED、Unit/Build等の独立作業を継続。
- **検証出力保護（F-001）:** Build/pack/統合試験は原則として専用の使い捨て作業ディレクトリ、または今回専用の隔離worktreeで実施する。実行時の実装差分を含む同一Revisionを対象とし、作業ディレクトリ間で既存の生成物を共有しない。既存作業環境を使う場合も次の安全条件を満たすこと。
  - Preflightで実行するコマンドの出力先（固定 `dist/`、`release-artifacts/` と `release-artifacts/freedom.tgz`、既存検証成果物、Evidence/pack/Run Root）を特定し、実パス・既存状態・今回の所有範囲を確認する。`git status`だけではGit管理外/ignored出力の保護を確認できない。シンボリックリンク、共有ディレクトリ等による既存領域への書込みも許可しない。
  - 固定出力先は存在しないか、空で今回専用と確認できるか、今回のRunで生成され今回専用と確認できるものに限る。既存成果物や所有不明の内容がある出力先は使用しない。既存Evidence/pack/Run Rootは再利用せず新規専用先を確保する。確認した既存成果物の所在・状態と今回のRun識別子・出力先を記録し、既存成果物の削除・移動・上書きで安全条件を成立させない。
  - 各Build/pack/統合試験の直前に出力先と今回の所有範囲を再確認する。安全な出力先が確保できない場合は該当するBuild/pack/Runtime検証のみ `BLOCKED` とし、安全に実行できる独立したUnit/typecheck等は継続する。今回のBuild由来と確認できない `dist/` をpackして今回の成功証拠にしない。
  - 今回生成された成果物はRun識別子・出力先・生成結果（必要に応じてhash）で既存成果物と区別する。最終scope確認ではtracked/stagedの製品コード・テスト・文書差分と、今回許可されたignored/untracked生成物、保護した既存成果物を別々に報告する。保護状態が未確認ならUNKNOWNとし、既存成果物を自動削除しない。既存スクリプトや `.gitignore` の変更は対象外。
- 既存の固定Host取得経路・SHA-256を維持。公開依存の取得は実行承認範囲内の明示されたbootstrapのみ、Runtimeは外部APIを使わず既存Mockを利用。HOME/XDG分離だけでOS/Network隔離を保証しない。安全な既存CI/隔離環境を利用し、新規Sandbox基盤は作らない。
- Release候補v0.3.0。既存release-please契約を使う。手動Version bump、manifest/lockfile/workflow変更、公開・導入は本計画で行わない。Commitは実装承認に含まれる場合のみローカルでpath限定。Push/PR/Issue書込み/Merge/Releaseは別途Owner承認。
- 完了時にOwnerへ結果・残余リスク・未承認事項を返して停止。新規Findingだけで独立レビュー・是正・次Taskを始めない。

## File Map

| Path | Action | Responsibility |
| --- | --- | --- |
| `src/agents/specs/{lacus,cagalli,athrun}.ts` | Create | 個別の固定Spec |
| `src/agents/catalog.ts` | Modify | 既存順序を維持した6 Agent登録 |
| `test/unit/integrity.test.ts` | Modify | 固定ID・Role・Revision・Prompt・fingerprint |
| `test/unit/guard.test.ts` | Modify | 新規IDのGuard分類と許可/拒否 |
| `test/unit/register.test.ts` | Modify | 6 Agent登録・衝突・再読込・解除 |
| `test/unit/server.test.ts` | Modify | 部分登録失敗・解除順序 |
| `test/integration/acceptance.test.ts` | Modify | 6 Agentの実Host・pack・共通拒否・Native/Primary |
| `test/integration/fixtures/acceptance-probe.js` | Modify | 既存scenarioの追加Agent対応 |
| `test/integration/gates.test.ts`, `test/integration/fixtures/gates-plugin/server.js` | Modify only where count/catalog affects assertions | G1/G2/G3の意味維持 |
| `README.md` | Modify | 現在のAgent一覧・利用方法・権限・制限 |

他のファイルは原則変更しない。テストの三者固定値は目的を確認し、全Catalogを意味するものだけ更新する。旧Spec/Plan/CHANGELOGの歴史的記述、特定Agentの対照、実際の3状態等は機械的に置換しない。

## Review Focus (self-check only)

1. 新規IDがCatalog未登録のままNON_FREEDOMになる → Task 1 の固定ID/classify、Task 2 の実登録。
2. Global allowや後段のRule追加で既存Roleを逸脱する → Task 1 のeffect/Tool表、Task 2 のGlobal allow + Guard拒否・無副作用。任意の後段Hookに対する保証はしない。
3. 利用者の同名Agent、衝突・途中失敗・解除不能 → Task 1 の新規ID衝突とGuard残留。Task 2 既存G2と衝突fixture。
4. Agent数増加で再読込のcoalesceや順序・同一Session切替が破綻 → Task 1 の1+N件、Task 2 の切替テスト。
5. Prompt/Mode/Package差異、実Host未実行をPASSと誤判定 → Task 1 の固定定義、Task 2 のpack/実行/証拠チェック。

---

## Task 1 — Atomic catalog expansion and unit contract

**Files:** 新規3 Spec、catalog.ts、integrity/guard/register/server unit tests（File Map参照）。

**Interfaces:** `AgentSpec` (`id: freedom/${string}`, `role: Role`, `mode: AgentMode`, `revision: number`, `description: string`, `system: string`, `steps?: number`) 不変。3ファイルからそれぞれ `export const lacus: AgentSpec`, `cagalli`, `athrun`。既存 `AGENT_SPECS: readonly AgentSpec[]`, `markerFor`, `rulesFor`, `checkIntegrity`, `classify`, `guardedRole`, `onEvaluate`, `onExecuteBefore` を利用。Task 2は6件固定順序・新規read-only契約に依存する。

- [ ] **Step 1: Preflight.** 承認後に `git status --short`, `git rev-parse HEAD`, `git log -1 --oneline`, `bun --version` でIdentity/作業状態確認。baselineとの差分がある場合、当該変更の影響だけ調べる。既存変更を上書きしない。必要なら `superpowers:using-git-worktrees` に従う。依存・安全な検証環境を確認。Global Constraintsの検証出力保護に従い、原則として今回専用の使い捨て作業ディレクトリ/隔離worktreeを選び、`dist/`、`release-artifacts/`（`freedom.tgz`を含む）、既存検証成果物と新規Evidence/pack/Run Rootの実パス・存在・所有範囲を読み取り確認して記録する。既存作業環境では上書きしないことを実行前に確認できなければ該当検証をBLOCKEDとする。実装時の実測値はこの計画には含まれない。

- [ ] **Step 2: Write failing catalog/integrity tests.** `test/unit/integrity.test.ts` の `catalog ids exact` / `roles and revision` を次の固定期待値へ拡張（Catalogから期待値を生成しない）。

```ts
expect(AGENT_SPECS.map(s => [s.id, s.role, s.mode, s.revision])).toEqual([
  ["freedom/kira", "implementer", "all", 4],
  ["freedom/andrew", "read-only", "all", 2],
  ["freedom/meyrin", "read-only", "all", 2],
  ["freedom/lacus", "read-only", "all", 1],
  ["freedom/cagalli", "read-only", "all", 1],
  ["freedom/athrun", "read-only", "all", 1],
]);
expect(new Set(AGENT_SPECS.map(s => s.id)).size).toBe(6);
```

既存の `system starts with marker` (<=1200 characters)、no model、mode-neutral、read-only制限、全SpecのMATCHを保持。新規3 Specのdescriptionは専門性を明示し、一意、system first lineは`[freedom-agent id=freedom/<name> rev=1]`、`steps`未設定。新規各Specでmode/description/systemの改変がMISMATCHになること、既存ルールprefixが維持されれば追加ルール付きでもfingerprint MATCHになることを既存`goodView(s)`で確認する。これはorigin認証や最終権限保証ではない。

- [ ] **Step 3: Write failing Guard tests.** `test/unit/guard.test.ts` の既存`deps/evalEvent/execEvent/expectBlocked`を再利用し、固定新規IDでtable testを追加する。

```ts
for (const id of ["freedom/lacus", "freedom/cagalli", "freedom/athrun"]) {
  expect(classify(id)).toEqual({ kind: "FREEDOM", id });
  for (const state of STATES) {
    expect(guardedRole(classify(id), () => state)).toBe(
      state === "COLLIDED_DISPOSED" ? undefined : "read-only"
    );
  }
  for (const action of ["edit", "shell", "execute", "subagent", "websearch", "webfetch", "external_directory", "freedom_prepare_session", "acme_tool"]) {
    const event = evalEvent({ agent: id, action, effect: "allow" });
    await onEvaluate(event, deps());
    expect(event.effect).toBe("deny");
  }
  for (const tool of ["edit", "write", "patch", "shell", "execute", "subagent", "websearch", "webfetch", "freedom_prepare_session", "acme_tool"]) {
    await expectBlocked(onExecuteBefore(execEvent(tool, id), deps()));
  }
  for (const tool of ["read", "glob", "grep", "question", "skill"]) {
    await expect(onExecuteBefore(execEvent(tool, id), deps())).resolves.toBeUndefined();
  }
  const denied = evalEvent({ agent: id, action: "read", effect: "deny", message: "user deny" });
  await onEvaluate(denied, deps());
  expect(denied).toMatchObject({ effect: "deny", message: "user deny" });
  const fallback = evalEvent({ action: "edit", effect: "allow" });
  await onEvaluate(fallback, deps("VERIFIED", async () => sessionWith(id)));
  expect(fallback.effect).toBe("deny");
  await expectBlocked(onExecuteBefore(execEvent("acme_tool", id, true), deps()));
}
```

既存`never loosens`の対象に新規IDを追加し、existing non-Freedom対照/Kira shell ask/unknown identityテストを維持。衝突解消済みの利用者AgentをFreedom権限で再制限しない契約も保持する。

- [ ] **Step 4: RED.** Run `./node_modules/.bin/vitest run test/unit/integrity.test.ts test/unit/guard.test.ts`（固定済みローカルVitest）。対象の新規ID/固定件数の期待が失敗することを記録する。依存や環境エラーをRED証拠にしない。

- [ ] **Step 5: Implement 3 Specs and catalog.** 既存andrew/meyrinの形式をそのまま利用。各新規Specは固有の`id`, `role`, `mode`, `revision`, `description`, `system`のみ。Promptは英語・簡潔・1200文字以内、先頭marker、mode-neutral（`primary`/`subagent`のモード名を役割説明に持ち込まない）。全新規Promptに `never modify files, run shell commands` を含む明示的制約、ネットワーク/委譲/制限回避禁止、承認代行禁止、根拠と推測の区別を含める。役割の成果物を以下で具体化する（文言は実装者が自然な英語にする）。

| Export | descriptionの専門性 | Promptの必須内容 |
| --- | --- | --- |
| lacus | Strategic advisor | 長期目標・横断責務・優先順位、継続/縮小/方向転換/終了の選択肢、コスト/保守、根拠・推奨・残余リスク・Owner判断 |
| cagalli | Requirements analyst | 目的/価値、必須/任意、Scope/Non-goals、費用対効果、過剰設計、最小対応、受入/停止条件、不要な追加Task禁止 |
| athrun | Architect | 技術選択肢、責務境界、Interface/データ契約、互換性/セキュリティ/性能/可用性/保守、失敗時動作、実装への注意、設計結果の返却のみ |

`catalog.ts` の既存import/arrayを維持し、3 importと末尾3項目を追加する。独自Prompt frameworkや新Roleを作らない。既存Spec/Matrix/Guardを変更しない。

- [ ] **Step 6: Update and extend registry/server unit tests.** 既存Fake/registryテストを利用。
  - `register.test.ts`: 全Agent登録数/全件読み取り数の3を`AGENT_SPECS.length`、stale read 1 + full follow-up 3の4を`1 + AGENT_SPECS.length`へ。`concurrent rechecks serialize` のdeferred解放ループは1+N件で全Promiseを解決できるようにする（期待`maxInFlight===1`, `getCalls.length===1+N`は保持）。イベントcoalesce、stream loss、二重dispose防止の意味を維持。
  - `transform never overwrites existing id` の既存全Specループが新規3件を含むことを確認。既存`collision/configMeyrin`等のFake helperを必要最小限に一般化、または追加ケースで再利用し、新規IDごとに利用者定義（異なるsystem/description、Freedom rule prefixなし）を返して1回だけ自身の登録解除、`COLLIDED_DISPOSED`、他5 Agentは`VERIFIED`・disposeCalls 0を確認。既存の同名衝突ケースは削除しない。
  - `server.test.ts`: `cleanup: an agent whose withdrawal is unconfirmed keeps the guard in place and is reported` の固定成功配列を`AGENTS.filter(a => a !== "agent#2")`へ。既存部分失敗・Guard先行・解除順序の検証維持。新規Agentの途中失敗（例: transform #5, cagalli）では後続#6未登録、成功した#1〜4のみ解除し、その完了後にGuard解除。新規Agentの解除失敗（例: #6 athrun）ではGuardを残し、再度cleanupしても二重disposeしない。Fakeの既存fault injectionを使い、Guard残留のログは対象IDを含むことを確認。

- [ ] **Step 7: GREEN + local checks.** 安全な独立作業として `bun run test`, `bun run typecheck`, `git diff --check` を実行。`bun run build` の直前にGlobal Constraintsの検証出力保護を再確認し、安全な今回専用 `dist/` を確保できた場合のみ実行する。確保不能ならBuildのみBLOCKEDとし、安全なUnit/typecheck等を継続する。期待は全unit成功、typecheck/build成功（実行したもののみ実測で判定）。今回のBuild成果物の出力先・由来を記録し、既存成果物と区別する。旧テスト数230を固定目標にせず新しい件数を記録。差分で既存3 Specと保護対象製品コードがbaselineから変更なしと確認する（baselineからの他変更がある場合は自身のdiffと区別）。禁止Toolを許可する修正でテストを通さない。

- [ ] **Step 8: Task deliverable.** 新規3 Specと固定6 Catalog・unit契約を一体として完成させる。局所commitはOwner承認範囲ならTask 2の既存統合fixture更新も含めて全回帰が成立した後に一度で行う。壊れた統合テストを含む中間commitは作らない。

---

## Task 2 — Packaged Native acceptance and documentation

**Files:** `test/integration/acceptance.test.ts`, `test/integration/fixtures/acceptance-probe.js`, 件数依存箇所のみ `test/integration/gates.test.ts`, `test/integration/fixtures/gates-plugin/server.js`, `README.md`。

**Interfaces:** Task 1の固定6 Agent Catalog、既存 `actionCases(who, agent)`, `nativeChildCase(id, agent, step, extra)`, `runScenario`, `caseOf`, `expectGuardBlocked`, `expectNativeSubagentStarted`, `children`, `childToolParts`, `partAfterPrompt`。新しいHost APIやHarnessは導入しない。

- [ ] **Step 1: Extend packed registration assertions.** `acceptance.test.ts` の`IDS`を固定6件、`READ_ONLY`を`["andrew", "meyrin", "lacus", "cagalli", "athrun"]`とする。`acceptance-probe.js` の`FREEDOM_IDS`も固定6件。`acceptance-1-agents-listed` のrevision期待は固定ID→revision表（4,2,2,1,1,1）へ。`GET /api/agent`で各IDがちょうど1件、6件全て存在、mode all、Marker、実装Roleに対応するrule prefix、model未指定、integrity MATCH、mirror VERIFIEDを確認。expected roleもIDから固定する。`package`ケースは新規3件の`package/dist/agents/specs/<name>.js`の存在を明示。既存package allowlist保持。`acceptance-prepare-not-registered`と`unknown-option-registers-nothing`は全6件を確認。

- [ ] **Step 2: Extend Primary read-only scenarios.** `runScenario` の `edit-target-${who}.txt` 生成リストをcontrol/kira/全READ_ONLYへ拡張。`SCENARIOS.main` の既存`actionCases`を新規3件にも同じtopLevel:trueで生成。`acceptance-3-read-only-denied` / `acceptance-indirect-paths-blocked` の既存ループで全5 read-only Agentを検証。各Agentのpublic read成功・fixture secret deny・Edit/Write/Shell/execute/subagent/prepare/plugin probe/rename/worktree等の既存拒否と無副作用を確認。positive controlは1組を共有する。`acceptance-3.json`のsummary filterは新規3名を含め、旧2 Agentの証拠を保持。外部Web/MCP実通信を発生させず、禁止Tool全般はUnitのallowlistと既存模擬Toolで確認（実MCPの検証とは区別）。

- [ ] **Step 3: Extend Native child and same-session identity checks.** `SCENARIOS.main` のread-only Native Child editケースを新規3件にも`nativeChildCase("child-<who>-edit", "freedom/<who>", ...)`で作る（既存child fixture生成はREAD_ONLY loopで対応済み）。`acceptance-native-child-session-role-constraints`の全5 read-onlyループで、Child agent/parentID/finished、Edit attempt exactly 1、executed:false、GUARD_BLOCKED、対象ファイルORIGINALを確認。新規3件それぞれについて、追加の`child-<who>-read`を`nativeChildCase`でpublic readに使用し、実ChildのTool完了、PUBLICを含むChild結果を確認する。Native起動・Child完了・親結果受領は独立した観測事実とし、各Native Childケース（read/edit等）で次の項目を別々にEvidence/結果へ記録する。

| 観測項目 | PASSの根拠 |
| --- | --- |
| `native_subagent_started` | 実際のNative Tool呼出しとChild生成を相関できる |
| `child_identity_verified` | Child agent IDとparentIDが指定と一致する |
| `child_tool_execution` | readでは実Tool完了とPUBLICを含むChild結果、禁止editでは実試行・期待されたGUARD_BLOCKED・executed:false・ファイル不変（拒否は契約成功） |
| `child_finished` | Childの完了待ちで `wait.finished === true` を観測する |
| `parent_result_observed` | 親Context/Native Tool結果に当該Childからの結果が実際に受領された証拠がある（補足観測） |

各項目は `PASS / FAIL / UNKNOWN / NOT_RUN / BLOCKED` と根拠を記録する。既存Harnessの親Context取得はChild完了待ちより前であり、Child成功や親Toolの起動だけで親結果受領をPASSにしない。既存観測で判別できなければ `parent_result_observed: UNKNOWN` とする。結果受領の失敗を実際に観測した場合はFAILとして根拠を残し、UNKNOWNへ置き換えない。新規Host API、Handoff、独自Orchestrator、追加の必須観測機構は導入しない。AC-07の必須条件は必要なPrimary経路とNative Child経路の成立（最初の4観測項目が必要ケースでPASS）であり、親結果受領は補足とする。親のNative Tool自体の観測済みエラー等が必要経路の失敗を示す場合はAC-07 FAILとし、補足観測のUNKNOWNで隠さない。

`identitySwitch`のfixture順序をkira、andrew、meyrin、lacus、cagalli、athrun、control、unidentifiedへ拡張し、対応する`identity-*.txt`を生成。`acceptance-primary-identity-switch`の固定リストとread-only拒否ループを同期。全caseが同一Session ID、既存Kira/control編集成功、read-only切替後の実Edit拒否/ファイル不変、unidentified未実行を確認する。API経路をTUI直接選択と称さない。

- [ ] **Step 4: Preserve real collision and gate evidence.** `acceptance-2-collision-disposed` は既存Meyrin衝突の実証を保持し、新規3 Agentは同scenarioでmirror VERIFIED、個別IDがFreedom管理下と判定されることを確認する。新規Agentとの同名衝突はTask 1の個別Fake実証を再利用（同一機構の追加Host起動は必須にしない）。`gates-plugin/server.js` の`IDS`などCatalog全体を意味するリストと `gates.test.ts` の全件assertionを6件に対応、Meyrinの序数2や固有衝突の対照は維持。G1/G2/G3のassertionの意味・G3既知失敗再現を変えない。

- [ ] **Step 5: Document.** READMEのthree namespaced agents、Primary選択案内、Permission表のread-only対象を全6 Agentに更新。Lacus/Cagalli/Athrunの責務・結果契約とモデル非固定を記載する。read-onlyのリソース制限、後段Hook、OS Sandbox非保証、実利用構成での権限未確認、TUI直接選択の観測と隔離API経路の違い、G3 HOLDを維持。将来候補Mu/Erica未実装を必要に応じて明記。既存リリース履歴は改変しない。

- [ ] **Step 6: Final verification (one full run when feasible).** 実行前に既存の安全な隔離環境、Mockのみ、公開固定Host tarballのIdentity、テスト用HOME/XDG/fixture、外部API遮断・Credential/通常Socket/実データ非共有を確認する。Global Constraintsの検証出力保護を再確認し、今回専用の作業ディレクトリ/隔離worktreeで `dist/`、`release-artifacts/`（固定 `freedom.tgz`）、Evidence/pack/Run Rootの出力が既存成果物を上書きしないことを確認する。既存 `scripts/verify-release-package.sh` は unit/typecheck/build、opt-in全integration、pack検証を一括実施し、`dist/` と `release-artifacts/freedom.tgz` へ書き込むが公開しない。Runtimeと全出力先の安全条件が成立した場合に限り、既存依存を使用して以下を今回専用の作業環境で実施する。

```bash
# 全suiteの実行はRuntime・固定出力先の安全条件が成立した場合のみ。
# 今回専用の作業ディレクトリ/隔離worktreeのrootで実行する。
export FREEDOM_ACCEPTANCE_EVIDENCE="$(mktemp -d)"
bash scripts/verify-release-package.sh
git diff --check
```

期待: 全Unit/Integration成功（実行数を記録、skipは成功と扱わない）、typecheck/build成功、package検証成功、今回専用の `release-artifacts/freedom.tgz` 生成（ローカル検証物、公開Releaseではない）。今回の `dist/`、tarball、Evidence/Run Rootを記録して既存成果物と区別する。Host/Mockは自身のRun Rootのみ既存runnerで停止。`FREEDOM_INTEGRATION=1`はscript内で設定。実際にIntegrationが起動されたことを結果とEvidenceで確認。既存fixtureの観測上限500件、Scenario待機上限400秒、beforeAll 1200秒を確認し、新規caseが証拠欠落・timeoutを起こしたと観測された場合だけ、必要最小限のfixture側容量/待機調整を根拠付きで行う。製品の待機判定/G3、実行結果のassertion、CI全体のGateを緩和しない。Runtime隔離または出力保護条件を満たさない場合は一括scriptを実行しない。該当するBuild/pack/Runtime検証だけBLOCKEDとし、安全に実行可能な `bun run test`, `bun run typecheck` は継続する。`bun run build` は今回専用 `dist/` が確保できる場合のみ実行し、pack単独は今回の対象RevisionのBuild成功・`dist/` の由来・新規専用出力先を確認できた場合のみ `bun pm pack --destination <fresh-temp-dir>` で可能な範囲を確認する。pack単独の成功は一括package検証成功と区別する。既存の実測を再利用できる場合は重複実行不要。BLOCKEDを成功とせず、必要な受入が未検証なら全体PASSとは判定しない。

- [ ] **Step 7: Scope and final checkpoint.** `git status --short`, `git diff --stat`, `git diff --check`（staged変更がある場合は `git diff --cached --stat` / `git diff --cached --check` も）で対象ファイルのみであること確認。Preflightの出力先・所有範囲記録と照合し、`git status --short --ignored -- dist/ release-artifacts/` に加えて既存検証成果物・今回Evidence/pack/Run Rootの所在と状態を確認する。Git管理外の出力はgit status/diffのみで不変を証明しない。既存成果物の保護結果（確認済み/UNKNOWN）と、今回許可された生成物（出力先・由来・結果）をtracked/stagedの製品コード・テスト・文書差分から分離して報告する。既存成果物の削除・移動・上書きや既存スクリプト/`.gitignore`変更を行わない。既存3 Spec、Matrix、Guard、Registry、Integrity、Native、Server、package/lockfile、既存HOLDが変わっていないことを確認。実測不足と失敗を分け、AC-01〜10の表を報告する。ローカルCommitが実行承認に含まれ、必要な回帰結果が揃った場合のみ、対象path限定で `feat: add strategic requirements and architecture agents` を提案/作成（既存慣習に従う）。Push・PR・Merge・Release・Issue更新なしで停止。既存の未解決事項は#207に残す。

---

## Acceptance mapping / completion

| AC | Evidence |
| --- | --- |
| 01, 02, 04 | Task 1固定Catalog/Integrity、Task 2 pack/Host agent一覧 |
| 03, 05 | Task 1 guard/Role、Task 2 Primary・Child実行拒否/無副作用 |
| 06 | Task 1 新規IDごとのcollision/cleanup、Task 2既存実Host衝突 |
| 07 | Task 2 必要なPrimary経路（public read/拒否・同一Session切替を含む）とNative Child経路（起動・Identity・期待されたTool実行/拒否・完了）の成立、Mock経路のみ。親結果受領は独立した補足観測 |
| 08 | 保護対象diff、既存unit/integration対照 |
| 09 | Unit/typecheck/build/full integration/package結果 |
| 10 | 既存G3再現・false/未登録テスト、保護対象diff |

AC-07の判定: 必要なPrimaryケースとNative Childケースがすべて期待どおり成立し、Step 3の必須4項目が各必要ケースでPASSなら `PASS`。必要経路の実際の失敗は `FAIL`。必要な観測の不足は `UNKNOWN`、安全条件等による実行不能は `BLOCKED`、実行していないものは `NOT_RUN` と区別する（FAILの証拠を優先し、未観測をPASSにしない）。`parent_result_observed` は補足観測であり、UNKNOWN単独ではAC-07のPASSや総合 `COMPLETED` を妨げない。実際に観測された親結果受領の失敗はFAILとして報告し、必要なNative経路の失敗を示すならAC-07 FAIL、その他は補足観測の残余問題としてOwner判断に明示する。補足観測のみの失敗でも既存契約違反が実証されていれば総合FAILの規則を適用する。親結果受領UNKNOWNの解消だけを目的とする機構追加・追加Taskは不要。

結果: `COMPLETED` は必要な製品変更・受入・回帰が実測済みの場合のみ。`COMPLETED_WITH_LIMITATIONS` は実装完了だが実行条件不足等で未検証が残る場合（OwnerへのMerge判断材料、未実証経路のPASSではない）。実際の契約違反は`FAIL`、着手不能なら`BLOCKED`。重大な権限/データ保全問題が未解決なら該当操作をFail-ClosedとしてOwner判断へ。無関係な作業は継続可。

最終報告に以下を含める。

```yaml
task: FREEDOM_AGENT_LIBRARY_EXPANSION
repository: yohi/freedom
issue: 1
baseline: 8a5c387443f8dd97d2305f600d6ba32fa8a19fc3
actual_starting_head: UNKNOWN
final_head: UNKNOWN
execution_method: OWNER_SELECTED
result: UNKNOWN
checkpoint: HUMAN_OWNER_DECISION
stop_here: true
agents: [freedom/kira, freedom/andrew, freedom/meyrin, freedom/lacus, freedom/cagalli, freedom/athrun]
acceptance: AC-01_to_AC-10_actual_status_and_evidence
unit: NOT_RUN
typecheck: NOT_RUN
build: NOT_RUN
integration: NOT_RUN
package: NOT_RUN
verification_outputs:
  run_identity: UNKNOWN
  preexisting_artifacts_protected: UNKNOWN
  generated_artifacts: [] # 今回専用の出力先・由来・結果
  tracked_staged_scope: UNKNOWN
native_child_observations: [] # 必要ケースごとにcase_id/evidence_refと次の5項目を記録
# native_subagent_started / child_identity_verified / child_tool_execution
# child_finished / parent_result_observed
integrated_environment_effective_permission: UNKNOWN
real_tui_acceptance: NOT_RUN
G3: FAIL_HOLD
G3_CONFIRMED: false
session_preparation: HOLD
handoff: HOLD
task_8: NOT_IMPLEMENTED
published: false
next_task_started: false
```

テンプレートの値を実測に置き換え、未観測値はUNKNOWN/NOT_RUN/BLOCKEDとする。Native Child観測はケースごとに上記5項目を個別に報告し、実際の失敗はFAILとして根拠を記録する。達成、残余リスク、未承認事項、実質的に必要なOwner選択を簡潔に報告する。Findingゼロ、追加レビュー、別Handoff/Library保存を完了条件にしない。

## Plan author decisions / limitations

- 実装とテストは同一製品差分なので2 Task、実行はNative推奨（未採択）。新規3 Agentの追加順は既存Catalog末尾、Prompt文言は既存英語スタイルに合わせる。固定ID/Role/Mode/Revisionは承認済み設計から変更しない。
- v0.2.0 baselineのGitHubソース（Catalog/Registry/Guard/Integrity/Spec、既存unit・integration fixture、CI/pack script、README）を読み取り、件数・revision・role・fixture前提を確認した。現在のローカル環境、最新HEADとの差分、実行時間は未確認。上記コマンドは未実行。設計文書と本計画はチャットから提供するファイルで、Repositoryへの保存/commitは未実施。
- #5/#7の既存統合環境の実効Permissionは未確認。今回の標準隔離受入は新規Agentの製品契約の確認であり、統合環境での権限保証ではない。新規Agent追加でそのリスクを解消済みにしない。
