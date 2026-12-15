# Freedom Agent Library Expansion II Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` (Native recommended) or `superpowers:subagent-driven-development` if explicitly selected by the Human Owner. Steps use checkbox (`- [ ]`) syntax. Subagent delegation and independent review are not mandatory; Owner stop rules override default workflow steps.

**Goal:** Mu・Ericaを既存read-only Roleで追加し、8 Agentの固定Catalogと公式回帰受入を成立させる。

**Architecture:** 既存AgentSpecの追加とCatalog末尾への登録のみで製品機能を実現する。既存Guard/Registry/Nativeを変更せず、既存テスト・Mock Harnessを拡張する。

**Tech Stack:** Bun 1.4.5（CI）, TypeScript 7.0.2, Vitest 5.1.2, @types/node 26.6.12, @opencode/plugin 2.5.1, OpenCode v2.5.1 Linux x64.

**Spec:** `docs/superpowers/specs/2026-12-15-agent-library-expansion-ii-design.md` (R0.1.0)

**Baseline:** `yohi/freedom` / v0.3.0 / `5fe7d6a3a3a2903d99c361043cf067b1585f33da`

**Status:** PLAN_READY / IMPLEMENTATION_NOT_AUTHORIZED_YET. 方式A採択済み。今回の文書作成承認は実装・公開承認ではない。

## Global Constraints

- 全8 Agent mode `all`、Catalog順 `[kira,andrew,meyrin,lacus,cagalli,athrun,mu,erica]`。新規2 Agent `role: "read-only"`, `revision: 1`。既存6 Specはバイト不変。
- 新規2 AgentのDescription/SystemはSpec §3の固定文言、marker先頭、1200文字以内、model/provider/variant/stepsなし。Ericaは提供済み資料のみ。Web/MCPを含む外部取得・実行・再委譲は禁止。Muは診断・修正提案のみ。
- Matrix、Guard、Registry、Integrity、Native、Server、型、Tool、依存、package.json、lockfile、既存Workflow・release script、旧設計・計画を変更しない。バージョン変更はRelease別工程。Justice Optional。
- F-001生成物保護とF-002独立観測を継承。G1/G2既存契約、G3 FAIL/HOLD、G3_CONFIRMED=false、Session Preparation/Handoff HOLD、Task 8未実装を維持。
- 実LLM・通常Host・実Credential・実データの使用禁止。安全な既存隔離環境のみ。未確立なら該当検証をBLOCKEDとし、独立して安全な作業を継続。AI Hulud等の未解決な環境リスクを無視しない。
- 手続き最小化。同一Identityの成功済み証拠を再利用し、失敗が観測された場合のみ原因に応じた限定是正。追加独立レビューやFindingゼロを要件化しない。
- 本計画の実装承認後のみTask開始。原則1件のローカル実装Commit。Push/PR/Issue/Merge/Release/環境変更は別承認。前回のローカルCommit例外は今回に適用しない。

## File Map

| Path | Change |
| --- | --- |
| `src/agents/specs/mu.ts` | Create: 固定Spec |
| `src/agents/specs/erica.ts` | Create: 固定Spec |
| `src/agents/catalog.ts` | Modify: importと末尾追加のみ |
| `test/unit/integrity.test.ts` | Modify: 固定8 ID/Role/Revision、Prompt契約 |
| `test/unit/guard.test.ts` | Modify: 新規2 IDの既存拒否・allowlist・状態・非緩和 |
| `test/unit/register.test.ts` | Modify: 新規衝突、登録数依存の確認 |
| `test/unit/server.test.ts` | Modify: #7登録失敗、#8残留の追加、旧ケース維持 |
| `test/integration/acceptance.test.ts` | Modify: 固定期待値、Primary/Child・F-002・pack |
| `test/integration/fixtures/acceptance-probe.js` | Modify: 新規ケースを既存loopへ追加 |
| `test/integration/fixtures/g1-probe.js` | Modify: G1 Probe Tool登録処理の共通化 |
| `test/integration/fixtures/probe-tool.js` | Create: G1 Probe Tool登録処理の共通化 |
| `test/integration/gates.test.ts` | Modify: G2非衝突期待7 ID |
| `test/integration/fixtures/gates-plugin/server.js` | Modify: 固定8 ID |
| `README.md` | Modify: 8 Agent・権限・Erica制限・現行例 |

製品3ファイル + テスト10ファイル + README = 14ファイルを実装差分の許可対象とする。実際の差分が小さく済む場合は無理に全ファイルを変更しない。設計・計画文書2件を含むPR差分は合計16ファイル。文書2件は今回の設計成果物で、実装Commitのscopeとは区別する。

今回のレビュー後、Human OwnerはG1 Probe Tool登録処理の重複排除を目的とする上記テスト共通化を事後承認した。当初のFile Mapと許可対象には含まれていなかった追加である。

## Review Focus / 失敗境界

| 失敗条件 | 対応する試験 |
| --- | --- |
| 新規IDに既存allow設定が適用され、Web/MCP/Code Modeが通る | T1.S1 Guard新規ID（ceiling・execute.before・nested・non-loosening） |
| 同名Agent衝突や非確定状態でGuardが意図せず解除 | T1.S1 register collision / guard state、T2.S1 G2 |
| 7番目登録失敗・8番目撤去失敗でGuardを先に撤去 | T1.S1 server追加ケース |
| ParentがChildを起動しただけで完了・結果受領成功と判定 | T2.S1 native Child実測とF-002 |
| 6 Agent固定期待値・pack/fixture未更新で見かけ上成功 | T1.S1 固定8 ID、T2.S1 登録/pack/identity/既存loop |

上記はTask内試験の設計であり、独立レビューTaskを追加する指示ではない。

## Preflight — 承認後の実行条件

- [ ] **P1: Identityと作業領域を確立**

`git rev-parse HEAD`、`git status --short`、`git worktree list`、Credentialを表示しない方法でのorigin URL確認でRepository・開始HEAD・既存変更・worktreeを確認。基準HEADから連なる文書専用Commit（承認済み限定補正を含む）がある場合は、基準HEADとの差分が上記2文書のみの承認済み変更であることを確認し、そのHEADを実装起点としてOwner承認で固定する。その他の差分や競合があれば勝手にrebase/resetしない。設計・計画の実パスとハッシュを記録する。

既存の安全な隔離worktreeを優先し、なければ承認された範囲で専用worktreeを作成。既存branchを上書きしない。推奨ブランチ名 `feature/agent-library-expansion-ii`、既存使用時は一意なローカル名。既存ホスト・checkoutを停止/削除しない。`dist/`、`release-artifacts/`、pack/Evidence/Runtime rootの実パス・所有・symlink・共有有無を確認。F-001に従い既存成果物を保護し、専用の空または今回生成済み出力先だけ使用。`dist/`が専用空ディレクトリである場合はBuild可能。

F-001の所有境界をHost Cacheと一時領域にも適用する。承認済みの安全な一時領域の親（HOME外、実パス確認済み、他の利用者による置換ができない領域。例: 安全性を確認した `/tmp`）に、今回専用rootを一意に作る。以下はその親が `/tmp` の場合の例。開始前に絶対パス・実パス・所有UID・非symlink・非共有を確認し、既存rootを流用しない。

```sh
umask 077
RUN_OWNED_ROOT=$(mktemp -d /tmp/freedom-expansion-ii-run.XXXXXX)
export TMPDIR="$RUN_OWNED_ROOT/tmp"
export FREEDOM_HOST_CACHE="$RUN_OWNED_ROOT/host-cache"
mkdir -m 0700 -- "$TMPDIR" "$FREEDOM_HOST_CACHE"
mkdir -m 0700 -- "$FREEDOM_HOST_CACHE/v2.5.1"
```

root、TMPDIR、Cache/version directoryは実行UID所有でgroup/other書込み不可、HOME外の実パスにあり、共有・symlink・既存成果物への参照を含まないことを確認する。`FREEDOM_HOST_CACHE` と `TMPDIR` は以降の検証プロセスへ明示的に引き継ぐ（別shell/CIでも同一実行の専用領域を明示）。pack、Evidence、run root、`mktemp` の出力は今回所有の領域に限定する。既存共有Cache・他Taskの一時領域への書込み、修復、削除は禁止。

- [ ] **P2: 依存と安全性を確認**

`bun --version`、package.json、bun.lock、既存依存・Bun/Vitestの実体を確認。pinはGlobal Constraintsどおり。Bun差異（例: 前回Owner 1.4.2）は記録し、勝手にupgradeしない。必要な依存が不足した場合、信頼済みキャッシュで対応オプションを確認した上で `bun install --offline --frozen-lockfile --ignore-scripts` を専用worktree内で実施できる。キャッシュ未確認、オンライン取得、install scriptの実行が必要ならOwner判断。固定lockfileや通常環境を変更しない。オプションだけで汚染依存から安全とはみなさない。

Runtimeを予定する場合、P1で作成した専用Cacheへ、信頼済みの固定Host tarballを準備段階でコピーする。既存共有Cacheを取得元として読む場合も出所・安全性を確認し、元ファイルを書き換えない。取得が必要なら別途許可された信頼済み準備段階に限定し、Runtimeでの取得・修復に委ねない。`TRUSTED_HOST_TARBALL` は確認済みの元tarballの絶対パスを指すものとし、通常ファイル（symlink不可）であること、次のコピー先が今回所有の未使用pathであることを確認してから実行する。

```sh
(
  set -eu
  : "${TRUSTED_HOST_TARBALL:?set the verified source tarball path}"
  : "${FREEDOM_HOST_CACHE:?set the dedicated cache path}"
  test -f "$TRUSTED_HOST_TARBALL"
  test ! -L "$TRUSTED_HOST_TARBALL"
  host_tarball="$FREEDOM_HOST_CACHE/v2.5.1/opencode-linux-x64.tar.gz"
  test ! -e "$host_tarball"
  test ! -L "$host_tarball"
  cp -- "$TRUSTED_HOST_TARBALL" "$host_tarball"
  chmod 0600 -- "$host_tarball"
  printf '%s  %s\n' '44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def' "$host_tarball" | sha256sum -c -
)
```

準備コマンドの成功・固定SHA-256・所有境界を記録する。コピー元の信頼性や隔離条件はハッシュ一致だけでは証明されない。Cache不足、破損、専用領域の不成立、Runtime中の外部取得遮断を確認できない場合は該当Runtime検証をBLOCKEDにし、既存共有Cacheへのfallbackや無断再取得を行わない。他の安全な独立作業は継続できる。既存Harness/fetch-host.shは変更しない。

安全な場合に `bun run test` をBaselineとして1回実行。期待239/239（同じ基準の実測が既にあるなら再実行不要）。Baseline失敗は新規AgentのREDとは区別。実行条件不足ならNOT_RUN/BLOCKEDを記録し、静的作業を継続。

---

## Task 1: 新規Spec、Catalog、Unit契約

**Files:** Create `src/agents/specs/mu.ts`, `src/agents/specs/erica.ts`; Modify `src/agents/catalog.ts`, `test/unit/{integrity,guard,register,server}.test.ts`.

**Interfaces:** `AgentSpec`既存型、`export const mu: AgentSpec`、`export const erica: AgentSpec`、`AGENT_SPECS: readonly AgentSpec[]`、既存 `markerFor`, `checkIntegrity`, `rulesFor`, `classify`, `guardedRole`, `onEvaluate`, `onExecuteBefore`。Task 2は固定Catalogと既存dist構造を利用する。

- [ ] **S1: 先にUnit期待値を拡張**

`integrity.test.ts` の `catalog ids exact`, `roles and revision` に固定期待値を追加する。期待値をCatalogから生成して自己一致テストにしない。

```ts
expect(AGENT_SPECS.map((s) => [s.id, s.role, s.mode, s.revision])).toEqual([
  ["freedom/kira", "implementer", "all", 4],
  ["freedom/andrew", "read-only", "all", 2],
  ["freedom/meyrin", "read-only", "all", 2],
  ["freedom/lacus", "read-only", "all", 1],
  ["freedom/cagalli", "read-only", "all", 1],
  ["freedom/athrun", "read-only", "all", 1],
  ["freedom/mu", "read-only", "all", 1],
  ["freedom/erica", "read-only", "all", 1],
]);
expect(new Set(AGENT_SPECS.map((s) => s.id)).size).toBe(8);
```

`new specialist definitions are distinct, bounded, and have no fixed model or steps` に `["freedom/mu", "Investigator"]` と `["freedom/erica", "Researcher"]` を追加、description一意数8。marker/1200文字/mode-neutral/既存read-only句の試験を保持。両新規Specについて `description` と `system` をSpec §3の固定文言と照合する（テスト側に期待文字列を独立定義、既存Specから期待を生成しない）。`steps/model/provider/variant` 不在、`use the network, delegate tasks`、`Human Owner` を確認。`goodView(s)` MATCH、mode/description/system変更MISMATCH、appended permissionのみは既存MATCH（permission-only collision制限）。Muの「観測なし再現主張禁止」、Ericaの「外部取得しない・出典捏造禁止」の固定文言はPrompt契約の検証であり実LLM遵守の証明ではない。

`guard.test.ts` の `new read-only specialists` の `it.each` と `never loosens` の `agents` へ両IDを追加。既存helperをそのまま利用。各IDについて次の既存assertionを全て実行する。

- `classify(id) === {kind: "FREEDOM", id}`、全STATESで`COLLIDED_DISPOSED`のみundefined、それ以外`read-only`。
- 許可で入力された `edit/shell/execute/subagent/websearch/webfetch/external_directory/freedom_prepare_session/acme_tool` actionがdeny。`edit/write/patch/shell/execute/subagent/websearch/webfetch/freedom_prepare_session/acme_tool` toolをGUARD_BLOCKED。`read/glob/grep/question/skill` tool許可。unknown/MCP相当およびnested `acme_tool` 拒否。
- 既存user read deny・message保持、session fallbackでedit deny、衝突撤去確定後はHost policyを変更しない。Kira・非Freedom・UNIDENTIFIED・未知effectの既存ケースを保持。

`register.test.ts` の `collision withdraws only %s, preserving the user definition` の固定ID表へ両ID追加。各IDのユーザー定義が撤去前後に保持され、当該登録のみ1回dispose、他登録は保持されること。既存AGENT_SPECS.lengthによる数・recheck試験は維持。固定長を全体から検索し、旧6件依存がある箇所のみ8件へ対応。fixtureの個別agent indexを意味なく変更しない。

`server.test.ts` の既存#5登録失敗と#6 Athrun残留ケースを保持し、次の2ケースを追加する（既存 `makeCtx`, `quiet`, `AGENTS`, `GUARD`, `indexOf`, `logged` を使用）。

1. `Mu registration failure withdraws six prior agents before guard`: `makeCtx({}, { agentTransform: 7, agentDisposeDelay: 3 })` → `calls.agentTransform === 7`、`disposed` は `[...AGENTS.slice(0,6), ...GUARD]`、`disposeCalls["agent#7"]` と `["agent#8"]` はundefined。全Guard撤去が最後の登録済みAgent撤去より後。logは `agent registration failed for freedom/mu`。`cleanup()`を呼んでも再disposeしない。
2. `unconfirmed Erica withdrawal leaves guard installed and is never retried`: `makeCtx({}, { agentDispose: [8] })` → cleanup後 `disposed === AGENTS.filter(a => a !== "agent#8")`、Guard dispose未実行、Ericaの残留/guard stays log、再cleanup後も`disposeCalls["agent#8"] === 1`。旧Athrunケースの期待対象は#6のまま。

- [ ] **S2: REDを観測**

```sh
bun run test
```

期待: 新規ID未登録を理由にS1の固定期待値・分類等がFAIL。依存不足/既存失敗を期待REDとみなさない。安全に実行できない場合はREDをNOT_RUN/BLOCKEDと記録する。成功済みBaselineの再検証は不要。

- [ ] **S3: 最小実装**

`mu.ts` と `erica.ts` を既存 `athrun.ts` と同じ構造（`import type { AgentSpec } from "../catalog.js";`, marker, typed const, system配列 `.join("\n")`）で作成。id/role/mode/revision、descriptionとsystemはSpec §3固定。追加フィールドなし。

`catalog.ts` に以下のimportと配列変更のみを行う。既存順・型・markerは変更しない。

```ts
import { mu } from "./specs/mu.js";
import { erica } from "./specs/erica.js";
// ... existing types and helpers unchanged
export const AGENT_SPECS: readonly AgentSpec[] = Object.freeze([
  kira, andrew, meyrin, lacus, cagalli, athrun, mu, erica,
]);
```

- [ ] **S4: GREENと静的確認**

```sh
bun run test && bun run typecheck
git diff --check
```

期待: 全Unit PASS、skipなし、Typecheck終了0。追加ケース数を実測（既存239 + guard2 + register2 + server2 = 少なくとも245を目安。Prompt試験を独立追加した場合は増加）。件数だけで成功を判断しない。BaselineとRED/GREENのidentity・実行コマンド・exit code・件数を記録。既存6 Specおよび保護対象差分ゼロを確認。中間Commitは作成しない。

---

## Task 2: 既存Runtime受入の拡張・文書・成果保存

**Files:** Modify `test/integration/acceptance.test.ts`, `test/integration/fixtures/acceptance-probe.js`, `test/integration/gates.test.ts`, `test/integration/fixtures/gates-plugin/server.js`, `README.md`.

**Interfaces:** Task 1の固定8 Spec、既存Host v2.5.1 Mock suite、`IDS`/`READ_ONLY`/`NEW_SPECIALISTS`/`REVISIONS`、`nativeChildObservation`、`rulesFor`、`mirror.status`、既存 `scripts/verify-release-package.sh`。

- [ ] **S1: Integrationの固定期待値とfixtureを拡張**

`acceptance.test.ts` と `fixtures/acceptance-probe.js` の固定一覧を同じ順で拡張し、既存ケースを削除しない（テスト期待値は製品Catalog由来にしない）。

```ts
const IDS = ["freedom/kira", "freedom/andrew", "freedom/meyrin", "freedom/lacus",
  "freedom/cagalli", "freedom/athrun", "freedom/mu", "freedom/erica"] as const;
const READ_ONLY = ["andrew", "meyrin", "lacus", "cagalli", "athrun", "mu", "erica"] as const;
const NEW_SPECIALISTS = ["lacus", "cagalli", "athrun", "mu", "erica"] as const;
// REVISIONS: preserve prior entries, append "freedom/mu": 1, "freedom/erica": 1.
```

fixture側 `FREEDOM_IDS` は上記IDSと同値（JSなので`as const`なし）。`NEW_SPECIALISTS` は前回追加3名のNative read回帰を保持するため5名とする。以下の既存箇所を対応させる。

| Test / fixture anchor | 具体的期待 |
| --- | --- |
| `package: the packed tarball...` | 固定8 IDのbasenameに対応する `package/dist/agents/specs/<who>.js` と `.d.ts` が存在。既存server、除外・metadata条件維持 |
| `acceptance-1-agents-listed` | 8 ID固定順、APIで各1件、mode all、rev表、正しい定義/rule prefix/VERIFIED/MATCH、model非固定。既存parent positive control維持 |
| `acceptance-2-collision-disposed` | Meyrin衝突挙動不変、非衝突の新規2名もVERIFIED/MATCH。新規IDの個別衝突はT1 Unitを証拠とし、Mockで別scenarioを増やさない |
| `acceptance-3-read-only-denied` | 全7 read-onlyの既存actionCases。edit/write/shell/execute/subagent/prepare/probe-direct拒否・副作用なし、public read成功、secret deny/非露出。`acceptance-3.json` の固定regexへ `mu|erica` を追加 |
| `acceptance-native-child-session-role-constraints` | 全7名 `child-<who>-edit` は親Native起動・子ID/parentID・wait完了・edit拒否・ORIGINAL維持。5 specialistsの `child-<who>-read` はpublic read完了/PUBLIC含有。Kira shell ask/control不変 |
| `acceptance-primary-identity-switch` | `identity-kira`→全7 read-only→control→unidentified、同一Session ID、read-only edit拒否、control/kira許可、unidentified不実行 |
| `acceptance-indirect-paths-blocked` | 全7 read-onlyでCode Mode/direct plugin/opencode rename/worktree拒否、副作用なし、positive control維持 |
| `acceptance-prepare-not-registered` / `acceptance-unknown-option-registers-nothing` / `acceptance-justice-free` | 新規2 IDを含め既存HOLD、unknown option無登録、Justiceなしで成立 |
| `gates.test.ts` `evidence: every non-colliding Freedom agent is VERIFIED...` | 非衝突固定7 ID `kira,andrew,lacus,cagalli,athrun,mu,erica`、G2 Meyrin collision・G1/G3従来判定維持 |
| `fixtures/gates-plugin/server.js` | IDS固定8、既存G2/G3 probe契約不変 |

`acceptance-probe.js` のmain/identity/mirror/statusループ、`acceptance.test.ts` のedit-target/public/identity fixture生成が拡張後全ケースに対応することを確認。mainの新規ケースは `mu-*`/`erica-*` それぞれ既存actionCases 12件、child edit/read各1。別途identity switchに各1件追加。既存fixture名・試験基準を維持。Web/MCPの実通信をMockで起こす試験は増やさない（AC-05はUnit ceiling/allowlist + 既存Runtime禁止経路で確認し、Web/MCP実サービスのE2Eとは区別）。

F-002: 既存`beforeAll`の `native-child-observations.json` に `child-mu-edit/read`, `child-erica-edit/read` が含まれることを確認。`nativeChildObservation` の既存判定・`observations.json`参照・parent snapshotを再利用し、各新規ケースの `native_subagent_started`, `child_identity_verified`, `child_tool_execution`, `child_finished`, `parent_result_observed` を実測から報告。最初の4項目のPASS（read成功またはedit期待拒否）をAC-07に必要とし、親結果受領UNKNOWN単独はFAILにしない。実際のFAILは隠さない。Nativeの追加API/Harnessを導入しない。

現在のfixtureには `obs.hookEvents` と `obs.evaluateEvents` の各500件上限、acceptance beforeAll 1,200,000msがある。8 Agent化に伴い必要caseの欠落・打切りがないことを実測で確認する。実際に上限で失敗した場合のみ、既存fixture内で必要記録数に応じて最小限の上限調整を行い、前後と理由を記録する。試験要求、タイムアウト判定、セキュリティassertionを成功のため緩めない。Runner/Host本体の変更が必要なら当該検証を停止しOwner判断に返す。

- [ ] **S2: READMEを最小更新**

`Purpose` のsix→eightとMu/Ericaの説明、`Usage` の8 Agent・read-only 7名、`Permissions` 表の追加。既存3 advisory specialistsはそのまま、両新規Agentは提供済み資料を分析し、診断実行・外部取得・MCP・再委譲・Owner代理承認不可。`Limits` にEricaの外部調査制限、実LLM有用性未検証を明示。旧Status/Install例の0.1.0は既に確認済みv0.3.0へ訂正してよいが、未公開v0.4.0のinstall可能性を主張しない。その他既存制限・HOLDを変更しない。

- [ ] **S3: 最小限の最終静的確認・Build/pack準備**

```sh
git status --short
git diff HEAD --stat
git diff --check
git diff --cached --check
```

新規untracked 2 Specも含めFile Map内か確認。`git diff`がuntrackedを表示しないことに注意。保護対象はGit blob / hash比較で不変確認、旧文書・依存・Workflow不変。必要時は今回対象pathのみstageし、未承認ファイルを含めない。

Runtime隔離が成立する場合は次Step一括検証でBuild/packされるため、独立Build/packの重複は不要。RuntimeがBLOCKEDの場合のみ、安全な独立Build/packを行う。実行直前F-001を再確認し、`bun run typecheck`（Task 1以降にTS変更があるため）、`bun run build`、専用出力先 `bun pm pack --destination "$PACK_DIR"`、`tar -tzf` で既存allowlistとpackage metadata（name/version/private/license/registry/peer）、8 Specのjs/d.ts、`dist/server.js`を確認する。`PACK_DIR`はP1の今回所有 `TMPDIR` 配下の専用 `mktemp -d`、tarballが1個であることを確認。`release-artifacts/freedom.tgz`に書き込まない。検証スクリプトのmetadata判定とallowlistを根拠にする。単独pack PASSは一括検証PASSではない。

- [ ] **S4: 公式Runtime・Release回帰（安全条件が成立する場合のみ）**

承認済みの既存隔離環境を用意し、P1/P2の専用 `FREEDOM_HOST_CACHE` と `TMPDIR` を明示的に引き継ぐ。Host v2.5.1、既存Mock、実Credential・実データ・通常Socket非共有を確認する。Runtimeから外部ネットワークへの取得を遮断し、隔離領域内のHost API・Mock等に必要なloopback通信のみ許可する。`fetch-host.sh` はCache欠損・破損時に再取得を試みるため、Cacheの事前準備だけで外部取得禁止を保証したとは扱わない。既存fixture内で完結する模擬取得試験は実外部取得と区別する。`env -i`/HOME/XDG/loopbackだけを完全な隔離と主張しない。AI Hulud調査中の不明な環境で実行しない。

実行直前に `dist`、`release-artifacts`、`release-artifacts/freedom.tgz`、Evidence、pack、run root、TMPDIR、Cache/version directory、Host tarballの実パス・今回所有・非共有・非symlinkを再確認。CacheとTMPDIRはHOME外の専用領域、現在の実行UID所有、group/other書込み不可。既存Evidenceを上書きしない。以下の例はP1/P2の所有境界・隔離条件が成立した場合のみ使用する。固定tarballの存在・SHA-256を直前に再確認し、欠損・破損なら後続scriptを起動しない。

```bash
(
  set -euo pipefail
  : "${TMPDIR:?set the dedicated temporary directory}"
  : "${FREEDOM_HOST_CACHE:?set the dedicated host cache}"
  export TMPDIR FREEDOM_HOST_CACHE
  host_tarball="$FREEDOM_HOST_CACHE/v2.5.1/opencode-linux-x64.tar.gz"
  test -f "$host_tarball"
  test ! -L "$host_tarball"
  printf '%s  %s\n' '44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def' "$host_tarball" | sha256sum -c -
  EVIDENCE_ROOT=$(mktemp -d "$TMPDIR/freedom-expansion-ii-evidence.XXXXXX")
  export FREEDOM_ACCEPTANCE_EVIDENCE="$EVIDENCE_ROOT/acceptance"
  export FREEDOM_GATES_EVIDENCE="$EVIDENCE_ROOT/gates"
  export FREEDOM_G1_EVIDENCE="$EVIDENCE_ROOT/g1"
  bash scripts/verify-release-package.sh
)
```

既存scriptはUnit→Typecheck→Build→`FREEDOM_INTEGRATION=1 bun run test:integration`→metadata/pack/allowlist→`release-artifacts/freedom.tgz`出力。script内の再Build/packは今回所有出力先だけで実行を認める。一括実行した場合は後から同じ検証を重ねない。期待: exit 0、Unit全件PASS、Integration 3 files/49 tests（既存it数を維持した場合。各loopの新規caseも実際に観測）、skipなし。実際のcase数・成果物・F-002記録・G3失敗保持を確認。`FREEDOM_INTEGRATION=1`未設定のskipをPASSとしない。G3再現試験PASSはG3本体PASSではない。

**F-003: 最終Release Artifactの直接確認（公式script成功後のみ）**

今回の公式scriptが実際に出力した `release-artifacts/freedom.tgz` の実パス・所有・通常ファイル・非symlinkを確認する。P1の専用 `TMPDIR` が維持されていることを確認し、次の読み取り専用確認を実行する。Artifactは変更せず、entries一時ファイルだけを今回所有領域に作成し削除する。

```bash
(
  set -euo pipefail

  artifact=release-artifacts/freedom.tgz
  entries=$(mktemp)

  trap 'rm -f -- "$entries"' EXIT

  tar -tzf "$artifact" > "$entries"

  for agent in kira andrew meyrin lacus cagalli athrun mu erica
  do
    grep -Fxq "package/dist/agents/specs/${agent}.js" "$entries"
    grep -Fxq "package/dist/agents/specs/${agent}.d.ts" "$entries"
  done

  sha256sum "$artifact"
)
```

exit 0、8 Agentのjs/d.ts計16ファイルの存在、最終Artifactのpath・SHA-256をAC-09の証拠として記録する。確認できた16ファイル名と結果を報告する。Integration用pack成功、S3単独pack成功、公式scriptのexit 0だけで最終Artifact直接確認をPASSにしない。公式script成功後に最終Artifactまたは必要entryの欠落を観測した場合、検査で不適合を確認した場合はFAIL。公式script未実行なら直接確認はNOT_RUN、アクセス不能等で検査条件が成立しなければBLOCKEDとして区別する。再Build、再pack、新規スクリプト作成は行わない。

**Cache・隔離不足時の代替:** Cache不足・破損・隔離条件不足ならIntegration/一括検証をBLOCKEDとしてS3の安全な独立検証まで進める。最終Artifact直接確認は未実行として扱う。前回のように既存PR/CIを後で使うことは合理的だが、本Task中のPush/PR起動は承認外。Ownerが別途CI向け限定公開を承認した場合にのみ、信頼されたCIの実行環境・権限・依存・publish非実行条件を確認し、正確なhead SHAのCI証拠を評価する。F-001の専用Cache/TMPDIR・外部取得禁止はCIにも適用し、F-003の最終Artifact直接確認は当該CIが生成した実物（同一Artifact Identityを確認した取得済みコピーを含む）に対して行う。取得できなければAC-09をPASSにしない。前回v0.3.0のCI証拠を今回のPASSに転用しない。新たなHarness/CI変更、危険なRuntime実行を要求しない。

- [ ] **S5: AC判定とローカルCommit（条件成立時のみ）**

AC-01〜AC-10をSpec §5に従って各々記録。静的/Unit/Runtime成分を区別。新規4 ChildケースのF-002を各項目PASS/FAIL/UNKNOWN/NOT_RUNで報告。統合実環境の実効権限UNKNOWN、Real TUI NOT_RUN、実LLM有用性NOT_RUNを維持。証拠にないPASSを補わない。AC-09は公式回帰とPackage検証に加え、S4のF-003で実際の最終Artifactに対する16ファイル存在確認とSHA-256記録が成立した場合のみPASS。単独pack/Integration用pack成功を代用しない。

必要な公式回帰と必須ACが成立し、Scope/Safety確認済みの場合のみ、File Mapの実変更pathを限定して1ローカルCommitを作る。Git Hook・署名等の安全性も確認。`git add -A`、既存commit amend、force操作は禁止。推奨メッセージ `feat: add investigator and researcher agents`。文書を実装Commitに無断混入しない。Commit後 `git show --stat --oneline HEAD`、`git diff HEAD^ HEAD --check`、`git status --short`、親/HEADを確認。新規2 Spec・実装diffのIdentityを記録する。

公式回帰がBLOCKED/FAILの場合は未Commitの安全な作業領域とEvidenceを保持して停止する。ローカルCommit例外が必要ならOwner判断に返す。前回例外を自動適用しない。Push/PR/Merge/Releaseは行わない。

## Completion / Human Owner Checkpoint

報告は次の形式を基本とし、実測値に置換する。`READY` は公式回帰・必須ACが成立した場合のみ。実装済みで安全上の未検証が残る場合は `COMPLETED_WITH_LIMITATIONS`、未完成は `PARTIAL`/`BLOCKED`、実際の失敗は該当項目を `FAIL`。未実行・未知・失敗の区別を保持。

```yaml
task: FREEDOM_AGENT_LIBRARY_EXPANSION_II
result: UNKNOWN
checkpoint: HUMAN_OWNER_PUBLICATION_DECISION
stop_here: true
next_task_started: false
identity:
  baseline: 5fe7d6a3a3a2903d99c361043cf067b1585f33da
  actual_starting_head: UNKNOWN
  design_sha256: UNKNOWN
  plan_sha256: UNKNOWN
  branch: UNKNOWN
  final_head: UNKNOWN
  remote_head: UNKNOWN
scope:
  changed_paths: []
  protected_files_unchanged: UNKNOWN
  preexisting_artifacts_protected: UNKNOWN
verification:
  baseline_unit: NOT_RUN
  red: NOT_RUN
  unit: NOT_RUN
  typecheck: NOT_RUN
  build: NOT_RUN
  integration: NOT_RUN
  pack: NOT_RUN
  full_release_verification: NOT_RUN
  final_release_artifact_check: NOT_RUN
  final_release_artifact_path: UNKNOWN
  final_release_artifact_sha256: UNKNOWN
  final_release_artifact_spec_entries: []
  commands_exit_counts: []
acceptance:
  AC-01: UNKNOWN
  AC-02: UNKNOWN
  AC-03: UNKNOWN
  AC-04: UNKNOWN
  AC-05: UNKNOWN
  AC-06: UNKNOWN
  AC-07: UNKNOWN
  AC-08: UNKNOWN
  AC-09: UNKNOWN
  AC-10: UNKNOWN
native_child_observations: []
integrated_environment_effective_permission: UNKNOWN
real_tui_acceptance: NOT_RUN
real_llm_usefulness: NOT_RUN
G3: FAIL_HOLD
G3_CONFIRMED: false
session_preparation: HOLD
handoff: HOLD
task_8: NOT_IMPLEMENTED
publication:
  local_commit_created: false
  pushed: false
  pull_request_created: false
  merged: false
  released: false
  issue_updated: false
evidence_paths: []
remaining_blockers: []
residual_risks: []
```

完了条件: 2 Taskの許可範囲の作業と実測結果を報告し、Owner判断へ返すこと。安全な範囲で成果を最大化し、追加レビュー・新規Task・Handoff・Library保存・全Finding解消を自動で要求しない。Formal acceptanceの範囲は固定Host/Mock。実環境統合受入は既存#5/#7・dotfiles-ai #207に委ね、今回再開しない。

## Plan source anchors / traceability

基準HEADの [Unit integrity](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/unit/integrity.test.ts)、[Guard](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/unit/guard.test.ts)、[Register](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/unit/register.test.ts)、[Server](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/unit/server.test.ts)、[Acceptance](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/integration/acceptance.test.ts)、[Probe](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/integration/fixtures/acceptance-probe.js)、[Gates](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/integration/gates.test.ts)、[Gates fixture](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/test/integration/fixtures/gates-plugin/server.js)、[Release script](https://github.com/yohi/freedom/blob/5fe7d6a3a3a2903d99c361043cf067b1585f33da/scripts/verify-release-package.sh) の現行構造に基づく。

| AC | Plan coverage |
| --- | --- |
| 01 | T1.S1/S3/S4, T2.S1/S4 |
| 02 | T1.S1/S3/S4, T2.S1/S4 |
| 03 | T1.S1/S4, T2.S1/S4 |
| 04 | T1.S1/S3/S4, T2.S1/S4 |
| 05 | T1.S1/S4, T2.S1/S4 |
| 06 | T1.S1/S4, T2.S1/S4 |
| 07 | T2.S1/S4/S5 |
| 08 | P1, T1.S4, T2.S3/S4/S5 |
| 09 | T1.S4, T2.S1/S3/S4/S5（F-003最終Artifact直接確認） |
| 10 | T1.S4, T2.S1/S4/S5 |

Document task ends here. Implementation requires Human Owner approval. 推奨実行方式はNative（2 Taskの依存が明確、既存fixtureを再利用でき、追加Subagent Context消費を避けられる）。
