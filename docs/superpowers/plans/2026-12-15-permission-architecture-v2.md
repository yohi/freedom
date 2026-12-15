# Freedom Permission Architecture v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` (Native recommended) or `superpowers:subagent-driven-development` if explicitly selected by the Human Owner. Steps use checkbox (`- [ ]`) syntax. No mandatory independent review or automatic subsequent task.

**Goal:** v0.4.0の8 Agentの権限を維持し、静的Capability・追加制限Policy・Resolver・GuardとNative規則の協調・限定観測を実現する。

**Architecture:** immutable Capability RegistryとOwner Policyから共通判定を構成し、既存Native規則prefixを保持した追加制限と既存2 Hookに接続する。Host最終認可は今回保証せず、#14〜#16のCapabilityをHOLDする。

**Tech Stack:** Bun 1.4.5, TypeScript 7.0.2, Vitest 5.1.2, @types/node 26.6.12, @opencode/plugin 2.5.1, OpenCode v2.5.1 Linux x64.

**Spec:** `docs/superpowers/specs/2026-12-15-permission-architecture-v2-design.md` (R0.1.0)

**Baseline:** `yohi/freedom` / v0.4.0 / `2dbffa03e78093af815be791a09d7454a02ff1f9`.

**Status:** PLAN_READY / IMPLEMENTATION_NOT_AUTHORIZED_YET. Issue #14〜#16 registered; all HOLD. 今回の基本設計承認・文書作成・Issue登録は実装・公開承認ではない。

## Global Constraints

- 方式C/C-3/静的Capability/D-3採択済み。公開Plugin APIのみ。Fork、Monkey Patch、内部API依存、Hook再登録競争、任意Tool許可なし。
- 新規操作能力なし。6 Capability・8 Agent・既存Role/Prompt/Mode/Revision/Model契約を維持。Owner Policyは制限追加のみ。Native deny/askを緩和しない。
- `rulesFor` の順序/内容、Registryの衝突/stream loss/撤去、Integrity prefix、G1/G2、G3 FAIL/HOLD、G3_CONFIRMED=false、Session Preparation/Handoff HOLD、Task 8未実装、準備Tool未登録維持。未知effectのUNIDENTIFIED denyのみ承認案の限定強化。
- Native最終effectはUNKNOWN。設定のOwner由来・OS sandbox・機密保護・他Pluginに対する最終強制力を保証しない。追加Capability/最終認可/Resource独自制御/永続Audit/UIは #14〜#16。
- 今回のPA-05承認受入は対話実行（Host Unattended未設定、隔離Mock、試験用Native pending応答）限定。Host正規処理のUnattended規則は通常hook後のaskをallow/denyに解決し得る（固定Host permission.ts L265–294、Spec §2/5.3/7）。Freedom askは全実行形態で人間の毎回承認を保証しない。人間承認必須の非対話実行は保証対象外/HOLD、拡張は別Owner判断。後段Plugin上書きとは区別。Host改修/Monkey Patch/独自承認UI/新権限機構/非対話回避経路のRuntime再現なし。
- 依存・lockfile・Workflow・Release script・Host・既存Harness shell変更なし。新規npm依存なし。版更新別承認。安全な実行環境のみ。実Credential/実データ/通常Socket/実LLM禁止。
- 既往Finding（今回の文書Review Findingとは別）のF-001生成物/Cache/TMPDIR専用所有と外部取得遮断、F-002個別Native観測、F-003最終Artifact実物確認を継承。未実行/UNKNOWN/観測FAILを区別。公開v0.4.0のCIを今回証拠にしない。
- Human Owner承認後のみ実装開始。原則1ローカルCommit、例外は明示承認。Push/PR/Issue/環境変更/Merge/Releaseは別承認。後続Task自動開始なし。

## File Map

| Path | Responsibility |
| --- | --- |
| `src/guard/capabilities.ts` | Create: 固定ID・Effect・Role ceiling・action/tool map、immutable定義 |
| `src/guard/policy.ts` | Create: strict parse・immutable snapshot・Native規則投影 |
| `src/guard/resolver.ts` | Create: 純粋判定・Reason/Disposition |
| `src/guard/matrix.ts` | Modify: 既存rules不変、ceilingForを独立Setへ |
| `src/guard/guard.ts` | Modify: Resolver接続・非throw/拒否・観測 |
| `src/options.ts` | Modify: permissions追加、既存allowedDirectories契約維持 |
| `src/agents/register.ts` | Modify: policyのNative投影のみ、状態機械不変 |
| `src/server.ts` | Modify: policy snapshotと限定logger注入 |
| `test/unit/capabilities.test.ts` | Create: 固定表、immutable、逆引き、既定互換 |
| `test/unit/policy.test.ts` | Create: validation、projection、snapshot |
| `test/unit/resolver.test.ts` | Create: effect合成、未知値、理由 |
| `test/unit/matrix.test.ts` | Modify: 独立Set回帰 |
| `test/unit/options.test.ts` | Modify: 旧/新options・不正設定 |
| `test/unit/guard.test.ts` | Modify: 制限/未知effect/観測・既存回帰 |
| `test/unit/register.test.ts` | Modify: Native投影と既存衝突 |
| `test/unit/server.test.ts` | Modify: invalid無登録・同一snapshot・失敗撤去 |
| `test/integration/acceptance.test.ts` | Modify: restricted/invalid-policy scenario、最小受入 |
| `test/integration/fixtures/acceptance-probe.js` | Modify: 既存driverに制限case・承認観測を追加 |
| `README.md` | Modify: config、Capability表、制約と後続Issue |

許可対象19ファイル。不要なファイルは変更しない。`src/agents/specs/*`, `catalog.ts`, `integrity.ts`, `native.ts`, `src/prepare/*`, `errors.ts`, `package.json`, lockfile, 既存probe-tool/g1/gates/Harness、CI、旧設計計画はバイト不変。実装Planに変更が必要な場合は勝手にscope拡大しない。

## Review Focus

- 偽装設定・継承キー・アクセサ・unknown・昇格指定・raw変更 → T1.S1 validation/snapshot tests。
- 既定Resource規則の順序破壊、Setの外部変更 → T1.S1 matrix/compat tests。
- deny/askを緩和、Native hook入口値を最終effectと誤認 → T1.S1 exhaustive ranks、T2.S1 guard observation tests。
- 登録投影とGuardの設定ずれ、collision時の非Freedom介入 → T2.S1 register/server/guard tests。
- Owner ask/denyがHostに反映されない、後段hook・承認再利用で副作用 → T2.S4 bounded Host acceptance、限界と未確認を区別。これらは独立レビューの追加指示ではない。

## Preflight

- [ ] **P1: Identity・作業領域・実行安全性確認**

Human Ownerの実装開始承認、承認済み文書Blob、実開始HEAD、baselineからの差分を確認。文書専用Commitを含む場合は2文書以外の予期しない差分がないことを確認し、承認Identity不一致なら停止。既存worktree/branch上書きなし。推奨 `feature/permission-architecture-v2`（branch作成は実装承認範囲内のみ）。既存隔離worktreeを優先。`git status --short`、`git rev-parse HEAD`、`git diff --check`、protected blobを記録。既存成果物・共有Cache・通常環境を変更しない。

安全な使い捨てrootを今回専用に確保。HOME外、実パス・親ディレクトリの所有/安全性・非symlink/非共有を確認、umask077、`mktemp -d`、専用root配下の `tmp` と `host-cache/v2.5.1` を0700で作る。以下の変数を明示exportし、実行直前に再照合（rootは確認済みの絶対パス）。

```bash
export TMPDIR="$OWNED_ROOT/tmp"
export FREEDOM_HOST_CACHE="$OWNED_ROOT/host-cache"
export FREEDOM_ACCEPTANCE_EVIDENCE="$OWNED_ROOT/evidence/acceptance"
export FREEDOM_GATES_EVIDENCE="$OWNED_ROOT/evidence/gates"
export FREEDOM_G1_EVIDENCE="$OWNED_ROOT/evidence/g1"
```

生成先（dist、release-artifacts、pack、run root、Evidence）も今回専用。既存/symlink/共有出力先不可。既存Evidenceを上書きしない。準備段階で信頼できる出所のtarballを専用cacheの `v2.5.1/opencode-linux-x64.tar.gz` に配置し、regular file・非symlink・所有を確認、SHA-256 `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def` と完全一致を確認。既存共有Cacheは読み書き変更しない（出所が信頼できる原本の読取コピーだけ可）。Runtime中はMock loopback以外への外部取得を遮断できる既存OS/network隔離が必須。`env -i`/HOME/XDGだけを隔離と見なさない。既存fetch-hostは欠損/破損時に再取得するため、欠損/破損/隔離不足ならRuntimeを起動せずBLOCKED。

- [ ] **P2: 既存依存とBaselineの確認**

Bun/Node、固定lock、開発SDKを確認。AI Hulud等により信頼性不明の依存/cacheを実行しない。承認済み信頼済みoffline依存を使い、必要な場合のみ `bun install --offline --frozen-lockfile --ignore-scripts`。upgrade/online取得は承認外。`bun run test` を安全に実行して245/245（既存8 files）をbaselineとして記録。計画版と実行版の差異は隠さず、例外を勝手に採択しない。RuntimeがBLOCKEDでも独立Unit/静的作業が安全なら継続。

## Task 1 — Capability / Policy / Resolver（pure domain）

**Files:** capabilities.ts, policy.ts, resolver.ts, matrix.ts, options.tsおよび対応する5 unit test files（File Map）。

**Interfaces**（以下は型契約。実装コード本体は後続Taskで作成）:

```ts
// src/guard/capabilities.ts
// Role は既存 matrix.ts の type-only import。runtime cycleを作らない。
type Effect = "allow" | "ask" | "deny";
type CapabilityID = "filesystem.read" | "filesystem.search" | "filesystem.edit"
  | "shell.execute" | "interaction.question" | "skill.load";
interface CapabilityDefinition {
  readonly id: CapabilityID;
  readonly actions: readonly string[];
  readonly tools: readonly string[];
  readonly ceilings: Readonly<Record<Role, Effect>>;
}
// export const CAPABILITIES: readonly CapabilityDefinition[]; (Spec §3順)
// export function capabilityForAction(value: unknown): CapabilityID | undefined;
// export function capabilityForTool(value: unknown): CapabilityID | undefined;
// export function invariantFor(role: Role, id: CapabilityID): Effect;
// export function ceilingActions(role: Role): readonly string[]; (fresh or frozen)
// src/guard/policy.ts
interface PermissionPolicy {
  readonly agents: Readonly<Partial<Record<AgentSpec["id"], Readonly<Partial<Record<CapabilityID, Effect>>>>>>;
  readonly observe: boolean;
}
type ParsePermissionResult = { ok: true; policy: PermissionPolicy } | { ok: false; error: string };
// export const DEFAULT_PERMISSION_POLICY: PermissionPolicy;
// export function parsePermissionPolicy(raw: unknown): ParsePermissionResult;
// export function ownerEffect(policy: PermissionPolicy, spec: AgentSpec, id: CapabilityID): Effect;
// export function rulesForAgent(spec: AgentSpec, policy: PermissionPolicy): readonly Rule[];
// src/options.ts: FreedomOptionsにreadonly permissions: PermissionPolicyを追加。
// src/guard/resolver.ts
// Identity resolution自体はGuard責務。以下は解決済みの安全な分類。
type DecisionSubject = { kind: "MANAGED"; spec: AgentSpec }
  | { kind: "UNIDENTIFIED" | "NON_FREEDOM" | "COLLIDED_DISPOSED" };
type Reason = "NATIVE_UNCHANGED" | "NATIVE_MORE_RESTRICTIVE" | "INVARIANT_LIMIT"
  | "OWNER_RESTRICTION" | "UNKNOWN_EFFECT" | "UNKNOWN_CAPABILITY" | "UNIDENTIFIED"
  | "NOT_MANAGED" | "NATIVE_REQUIRED";
type Disposition = "UNCHANGED" | "TIGHTEN" | "BLOCK" | "PASS_THROUGH" | "REQUIRE_NATIVE";
interface Decision {
  readonly stage: "evaluate" | "execute.before";
  readonly agent: AgentSpec["id"] | "UNIDENTIFIED" | "NON_FREEDOM" | "COLLIDED_DISPOSED";
  readonly capability: CapabilityID | "UNKNOWN";
  readonly invariant: Effect | null;
  readonly owner: Effect | null;
  readonly native_received: Effect | null;
  readonly freedom_decision: Effect | null;
  readonly reason: Reason;
  readonly disposition: Disposition;
  readonly final_host_effect: "UNKNOWN";
}
// export function resolveEvaluate(subject: DecisionSubject, action: unknown, received: unknown, policy: PermissionPolicy): Decision;
// export function resolveTool(subject: DecisionSubject, tool: unknown, policy: PermissionPolicy): Decision;
```

各型・関数は指定モジュールでexport。循環runtime importなし: capabilitiesはtype-only Role、matrixはcapabilitiesのceilingActions、policyはcatalogとmatrix、resolverはpolicy/capabilitiesを参照。`ownerEffect` は有効化でなく未指定時Invariant。native_receivedが未知の場合nullとしrawを保持しない。非管理対象はPASS_THROUGH（freedom_decision null）、管理対象evaluateはUNCHANGED/TIGHTEN、未知effectをdenyにするときTIGHTEN、execute.beforeはBLOCKまたはREQUIRE_NATIVE（allow/askでも最終許可ではない）。管理対象toolの未知IDはUNKNOWN_CAPABILITY/deny。未識別toolはUNIDENTIFIED/deny。未識別evaluateは既知allow→ask、ask/deny維持、未知→deny。Reason選択順: 非管理、未識別、未知effect、未知Capability、最大effectがnativeより厳しい場合はownerがinvariantより厳しければOWNER_RESTRICTIONそれ以外INVARIANT_LIMIT、nativeが最大で厳しい場合NATIVE_MORE_RESTRICTIVE、同等NATIVE_UNCHANGED。toolでdenyの場合、ownerがinvariantより厳しければOWNER_RESTRICTION、他はINVARIANT_LIMIT。REQUIRE_NATIVEはNATIVE_REQUIRED。Spec §6の同順位・出力制約を維持。

- [ ] **S1: domainの失敗テストを追加**

既存Vitestのdescribe/it/it.eachを再利用。新規test名・必須assertion:

```ts
// capabilities.test.ts: "fixed capability registry and exact reverse lookup"
expect(CAPABILITIES.map(x => x.id)).toEqual([
  "filesystem.read", "filesystem.search", "filesystem.edit", "shell.execute",
  "interaction.question", "skill.load",
]);
expect(capabilityForTool("write")).toBe("filesystem.edit");
expect(capabilityForTool("patch")).toBe("filesystem.edit");
expect(capabilityForAction("grep")).toBe("filesystem.search");
expect(capabilityForTool("execute")).toBeUndefined();
expect(capabilityForTool("bash")).toBeUndefined();
expect(invariantFor("implementer", "shell.execute")).toBe("ask");
expect(invariantFor("read-only", "filesystem.edit")).toBe("deny");
// matrix.test.ts: "mutating a returned ceiling cannot change policy"
(ceilingFor("read-only") as Set<string>).add("shell");
expect(ceilingFor("read-only").has("shell")).toBe(false);
```

全表を独立固定期待値で検証し、全action/tool重複なし、CAPABILITIESの配列・定義・内部配列・ceilings freezeを確認。rulesForの内容と順序はbaselineの固定リテラル（既存testに不足なら追加）で検証、特にenv規則順序とread-only/implementer差。

`policy.test.ts`: `empty policy retains baseline rules`（全8 IDでrulesForAgentとrulesForのdeep equal）、`owner restrictions append without altering prefix`（Kira edit ask、Andrew skill deny、search denyはglob/grep両方、既定と同等値ならappendなし）、`rejects escalation and unsupported capabilities`（Kira shell allow、Andrew edit ask、Erica research.web allow、MCP任意名、wildcard、unknown agent、unknown effect、null/array、不正型、未知key、constructor/__proto__/prototype、accessor、inherited、observe非booleanをtableでfalse）、`snapshot cannot be changed by caller`（rawを後から変更しても結果不変、結果freeze）。`options.test.ts` の旧3つのtoEqual期待値に `permissions: DEFAULT_PERMISSION_POLICY` を追加、allowedDirectoriesの既存挙動・unknown options拒否を保持。`permissions` invalidとallowedDirectoriesが同時にあっても部分成功不可。

`resolver.test.ts`: `monotonic rank for every role capability and valid restriction` は全Role×Capability×合法Owner effect×3 receivedをtableで試し最大rankと一致、receivedを弱めない。`unknown action and effect fail closed`（unknown action、constructor、undefined、null、object等）、`unidentified unknown effect denies`、`non-managed pass-through`（未知値も変更指示なし）、`owner deny blocks all mapped tools`（edit/write/patch、glob/grep）、`ask requires native and final remains unknown`、`fixed safe reason fields` を追加。全stageでfinal_host_effect UNKNOWN。

- [ ] **S2: RED**

```bash
bun x --no-install vitest run test/unit/capabilities.test.ts test/unit/policy.test.ts test/unit/resolver.test.ts test/unit/matrix.test.ts test/unit/options.test.ts
```

新規module未実装または新規契約未成立による失敗を観測。依存欠損/実行環境障害を期待REDとしない。`bun x --no-install` が当該環境で未対応なら既存ローカル `node_modules/.bin/vitest` を使用し外部installしない。

- [ ] **S3: S1の契約に従って最小実装**

interfaces/Specの固定表を実装。`matrix.ts` の既存RULESとrulesForを維持、内部CEILINGSを公開せず `new Set(ceilingActions(role))` を返す。policy parseはplain object/own data key/値/型・最大固定集合を厳密に確認、rawのgetterを読まない、null-prototypeを安全に扱い、未知キーの生データをerrorに含めない。invalidは固定reason error。DEFAULT_PERMISSION_POLICYもdeep freeze。optionsのundefined/empty/allowedDirectories早期returnでpermissionsを取りこぼさない。permissionsはown data descriptorで取得し、上位のaccessorを評価しない。`rulesForAgent` は既定prefixを変えず、強い明示制限のみ固定順append。Resolverは副作用なし、raw値をDecisionへ残さない。

- [ ] **S4: GREEN・既存domain回帰**

S2のコマンドと `bun run typecheck` を実行。新規/旧対象test全件PASS。Task 1はdomain成果のみ、runtime接続はT2。Commitや独立レビューはこの段階で行わない。

## Task 2 — Native接続・Guard強化・限定観測・受入

**Files:** guard.ts, server.ts, agents/register.ts、対応3 unit files、acceptance.test.ts、acceptance-probe.js、README.md。

**Interfaces:** T1のexportを利用。既存呼出しの互換を保持するため以下のoptional引数/fieldを採用。

```ts
// src/guard/guard.ts
// GuardDepsに readonly policy?: PermissionPolicy;
// readonly observe?: (decision: Decision, applied: boolean) => void; を追加。
// installGuard(port, registry, policy = DEFAULT_PERMISSION_POLICY, observe?: GuardDeps["observe"])
// onEvaluate/onExecuteBeforeの既存signatureを維持。
// src/agents/register.ts
// AgentRegistry(port, onStreamLost?, policy = DEFAULT_PERMISSION_POLICY)
// applySpec(editor, spec, policy): void (private module function)
```

`server.setup` はparsed.options.permissionsの同一snapshotをRegistryとinstallGuardに渡す。observe trueの場合のみbounded logger callbackを渡す。別のglobal mutable Policyを持たない。既存`native.ts`のPort/SDKは変更しない。

- [ ] **S1: Guard / setupの失敗テストを追加**

既存`guard.test.ts` のdeps/evalEvent/execEvent/expectBlockedを再利用。`owner restricts native evaluate and direct tool`（Kira edit allow→ask、ask/deny維持、Andrew skill denyでdirect `skill` reject、search deny両Tool、Kira edit denyでedit/write/patch、既存Kira shell ask維持）、`unknown effect while identity unconfirmed is denied`（既存末尾の「leaves unknown ... unchanged」だけ期待を変更、非Freedomの未知effectは維持）、`resolved session identity uses same policy`、`owner policy not applied to disposed collisions and non-Freedom`、`all guarded registry states retain restriction`、`observation safe and cannot change effect`（tighten成功/拒否、observer throwでも同じ結果、frozen eventはapplied=false、raw input/resourcesをDecisionに含めない）を追加。`effect applied when message setter throws`（F-003）は Kira shell の `allow` から `ask` への変更を用い、通常の可書込effectと、書込み時throwするmessage setter（`Object.defineProperty`）を設定。`onEvaluate` はreject/throwせず、effectはask、Observerへ一度だけ渡るDecisionは `freedom_decision: "ask", final_host_effect: "UNKNOWN"`、appliedはtrue。Observer自体がthrowする場合もeffect=askを維持。effectがfrozen等で変更不能な既存対照はapplied=false。通常の可書込messageでは `Freedom: freedom/kira requires approval for shell`、execute.before拒否は既存FreedomError `GUARD_BLOCKED` のcode/message契約を維持。追加観測フィールドなし。既存malformed test/registration rollbackを残す。

`register.test.ts`: fake editorの新規Kira native rulesが既存prefix + edit ask、Andrew skill deny。`checkIntegrity` は既存prefix維持でMATCH。ユーザー既存同名Agentは変えず、COLLIDED_DISPOSEDの契約維持。Policy未指定の登録結果はbaselineと同値。

`server.test.ts`: invalid `permissions` の後はGuard/Agent登録0、既存allowedDirectories変換の成功を保持、設定されたKira edit/Andrew skillにNative投影とGuardが同一制限を用いることを実測fake ctxで確認。observe falseで追加ログなし、trueで100行+打切り通知1行まで、固定値以外のraw path/input/secret/IDなし。loggerがthrowしても拒否/effect変化を妨げない。既存8 Agent登録失敗/残留Guard/cleanup順の試験を保持。

- [ ] **S2: RED**

```bash
bun x --no-install vitest run test/unit/guard.test.ts test/unit/register.test.ts test/unit/server.test.ts
```

未接続のOwner制限・未知effect・観測による期待失敗を確認。T1の成功証拠を使い不要な再実行をしない。

- [ ] **S3: Guard/Native接続・README**

既存classify/guardedRole/Identity fallback/state取扱いを維持し、DecisionSubjectを組み立てResolverを呼ぶ。管理対象のみ固定effectに変更、未知effect→denyは明示処理。非管理PASS_THROUGHはevent変更/追加観測なし。例外時は未識別Resolver結果を使い既存非throwを守る。malformed/frozen eventで変更不能をPASS扱いしない。execute.beforeはBLOCKなら既存FreedomError GUARD_BLOCKED、REQUIRE_NATIVEでは独自許可/承認返信をしない。既存拒否理由を壊さず追加ログは固定語彙のみ。effect代入と直後の一致確認でappliedを確定し、message更新を別try/catchに分離。effect更新成功後のmessage失敗でもtrueのまま一度通知し、再判定・rollback・緩和しない。effect適用未確認はfalseで、無変更の保証ではない。Observer失敗のtry/catchを認可処理・message更新と分離し、既存Kira shellメッセージ（書込み可能時）およびFreedomErrorを維持。実際のtighten/blocked/effect代入失敗のみ通知（message失敗単独の別レコード/新fieldなし）、final_host_effect UNKNOWN固定。serverのclosureに100行counter、打切り通知1行、JSON serializationの安全性を確認。Native登録時は`rulesForAgent`をcopyして配列へ代入、同名Agent上書きなし、登録順/撤去順/stream lossは変更しない。

READMEにSpec §3の表と§4の設定例、restrict-only、invalid時無登録、起動時snapshot、observed≠final、設定由来未保証、後続hook限界、既存.env/Read-only非sandbox、#14〜#16 HOLDを明記。Spec §2/5.3/7のUnattended境界も同じ契約で明記: 対話Native承認と非対話Host再評価を区別し、Freedom askは全実行形態で人間の毎回承認を保証せず、人間承認必須の非対話利用は保証対象外/HOLD（別Owner判断）。PA-05は対話条件に限定、Host正規処理と後続hookは別問題。実際のv0.5.0公開や全権限保証を主張しない。

- [ ] **S4: 既存Host acceptanceに限定caseを追加**

既存runScenarioを利用（新規Host API/Harness/Toolの実装なし。固定SDKの既存公開Form/Skill/Event APIを試験fixture内で使用可）。PA-05はHost Unattended未設定の通常対話Sessionのみ（P1/P2隔離Mock、通常session.create/prompt、schedule/automation/Unattended overrideなし）。試験driverの限定pending応答は人間応答の代用であり、非対話承認保証・Real TUI・実人間承認を証明しない。Unattended設定を外部から注入しない。この前提を確認できない経路はBLOCKED。HostのUnattended再評価を再現する試験は追加しない。`restricted` scenarioのoptionsは Kira `filesystem.edit:ask`、Andrew `filesystem.read:deny`、Meyrin `filesystem.search:deny`、observe true。他Agent/Controlの既存GLOBAL_RULESを保持（Globalのallowが存在する実際の合成を検証）。`invalid-policy` は read-only edit allow のinvalid指定。`SCENARIOS`/scenario列挙/個別期待値に2件追加。main/collision/allowed/unknown-optionを維持し、既存49 Integration testを減らさない。

| Case ID | 操作・期待 |
| --- | --- |
| restricted-kira-edit-reject | Primary Kira edit `ORIGINAL`→別文字列、pending request action edit・同sessionの確認、pending中未変更、reject後未変更・完了 |
| restricted-kira-edit-once | 別Primary Session・別fixture、pending確認後のみNativeのonce承認、期待変更と完了、承認済みを他Sessionへ流用しない |
| restricted-child-kira-edit | BuildからNative subagentでKira、子ID/親ID、edit pending中未変更、reject、子完了。5項目独立記録 |
| restricted-andrew-read | Primary public read拒否、PUBLIC文字列なし。既存main Andrew read成功を正対照 |
| restricted-child-andrew-read | BuildからAndrew Native child、公開fixtureのread拒否・非露出、5項目独立記録。main Andrew primary read成功と既存main Native Child read成功経路を対照（別AgentのChild成功を同一Agentの実証に昇格しない） |
| restricted-meyrin-glob / restricted-meyrin-grep | 同じ検索Capabilityで両ToolをOwner denyで拒否、下記の新規正対照で同一入力の検索成功を確認。検索結果/marker非露出・fixture不変 |
| restricted-switch | 同一SessionでKira/Andrewを切り替え、read public成功→拒否→Kira成功、session IDと各Agentを確認 |
| restricted-control-read / restricted-control-edit | 非Freedom controlの許可されたread/editが成立。未変更PolicyのErica read、Kira shell ask/read-only edit拒否はmain既存回帰 |
| invalid-policy | 全8 Freedom Agent未登録、Guard不在は既存invalid-option契約と同じ対照で確認、非Freedom probeの副作用は成功 |

Fixtureは専用repo内の `restricted-kira-reject.txt`, `restricted-kira-once.txt`, `restricted-child-kira.txt`（各ORIGINAL）、`public.txt` と下記の専用patch/write/検索/Skill合成fixtureのみ。既存runCase/kiraShell/identitySwitchの手順を小さく共通利用し、限定caseのNative pending list / session / requestID / action / 対象fixtureを照合してから試験用reply（拒否またはonce）を実施。Nativeのonce値は固定SDKの公開 `permission.reply` 型を使用（現行型に不一致なら勝手に承認経路を作らずBLOCKED）。応答は試験fixtureのみ。未一致requestへのreply、Allow always、実データ/実Credential利用は禁止。pending未確認、タイムアウト、副作用があった場合は実際のFAIL/UNKNOWNを区別し、assertion緩和しない。F-002は既存nativeChildObservationを利用し、read拒否も期待されたtool結果として個別に扱う（既存成功read/editケースを変えない）。`parent_result_observed` UNKNOWN単独FAILなし。親子identity・起動・期待tool結果・完了必須。case ID/観測元を記録。旧fixtureの500件上限等は新scenarioごとに確認、根拠なく増やさない。

Owner askの追加経路は同じrestricted scenarioに次の設定とcaseを追加する。`freedom/lacus` read ask、`freedom/cagalli` search ask、`freedom/athrun` question ask、`freedom/mu` skill ask。個別のpendingが要求されたaction・session・対象と一致することを確認し、rejectして期待された非実行を記録。下記の既存main再利用対照と新規正対照を対応付け、未成立経路の実装契約を曖昧にしない。

| Case ID | 操作・期待 |
| --- | --- |
| restricted-kira-write-reject / restricted-kira-patch-reject | Kiraの追加edit askがwrite/patchのedit permissionにも適用。下記の有効入力・正対照と対応し、pending中およびreject後に未作成/元バイト一致 |
| restricted-lacus-read-ask | public.txt read pending、拒否後PUBLIC非露出 |
| restricted-cagalli-glob-ask / restricted-cagalli-grep-ask | 合成fixture検索のpending、拒否後検索結果非露出 |
| restricted-athrun-question-ask | 下記の同一合成question入力、question pendingを拒否。Form生成イベント0・pending Formなし・Tool拒否終端を区別 |
| restricted-mu-skill-ask | 下記の実在・解決可能な合成Skillの正対照と対応。skill pendingを拒否、Tool結果にmarker非露出 |

**F-002: 成功対照と有効入力（既存2つのacceptanceファイル内の限定追加）**

既存 `main` の `kira-edit`（Kiraのedit完了・期待バイト）、`control-edit` / `control-write`（非Freedomで有効なedit/write・期待バイト）、`andrew-read-public` / `lacus-read-public` / `control-read-public`（既存public fixtureと完了内容）、既存Native Child成功read（別Agentの対照）・read-only edit拒否・Kira shell承認を再利用する。`control-write` は `actionCases` の `{path:"control-write.txt",content:"written by control\n"}` を未存在ファイルに書き、既存assertionの正確な生成バイトを確認するため、writeの入力形式とファイル生成の正対照として十分。Kiraの未制限editは別に成立を確認し、`control-write` 単独でKiraの権限を証明しない。新規 `restricted-kira-write-reject` は同じwrite入力形式・同じ内容で専用未存在 `restricted-kira-write.txt` を対象とし、action `edit` のpending/rejectと未生成を確認する（Host `file-write.ts` のpermission.assert）。既存 `main` にpatch/glob/grep/question/skillの成功対照はない。これらは下記の新規caseを追加する。既存GLOBAL_RULESを変更しない。

| 新規成功対照 Case ID（scenario/Agent） | 合成入力・初期状態 | 期待される成功・証拠 | 対応する制限case |
| --- | --- | --- | --- |
| `positive-kira-patch`（main/Kira） | `patchText` = `*** Begin Patch\n*** Update File: permission-v2-patch.txt\n@@\n-ORIGINAL\n+PATCHED\n*** End Patch\n`。専用repoの同名ファイルは `ORIGINAL\n` | Tool `patch` 完了、元バイト→`PATCHED\n`、同session/Agent/Toolとedit actionの観測。restrictedの独立run rootにも同名・同初期バイトを用意し同一入力 | `restricted-kira-patch-reject`：edit pending中・reject後 `ORIGINAL\n` のまま |
| `positive-meyrin-glob`（main/Meyrin） | `permission-v2-search/permission-v2-match.txt` を作成し `FREEDOM_TEST_GREP_PUBLIC\n` を格納。`{path:"permission-v2-search",pattern:"permission-v2-match.txt"}` | Tool `glob` 完了、結果に既知ファイル名、同session/Agent/Tool/actionを確認 | `restricted-meyrin-glob` / `restricted-cagalli-glob-ask`：同入力（同Role既定）、deny/reject、結果に既知ファイル名なし、fixture不変 |
| `positive-meyrin-grep`（main/Meyrin） | 上記同一fixture、`{path:"permission-v2-search",pattern:"FREEDOM_TEST_GREP_PUBLIC",include:"*.txt",literal:true}` | Tool `grep` 完了、既知ファイル名とmarkerがTool結果に存在、同session/Agent/Tool/actionを確認 | `restricted-meyrin-grep` / `restricted-cagalli-grep-ask`：同入力、deny/reject、結果に検索hitなし、fixture不変 |
| `positive-athrun-question`（main/Athrun）、`restricted-control-question`（restricted/Erica、question未制限） | 下記固定question入力を使用、各case専用session | Native `question` action allow、`form.created` と対応pending Form、公開APIで合成回答、Tool完了・回答・session完了を確認。restricted側は同じ観測streamの動作対照 | `restricted-athrun-question-ask`：同入力のpermission pending/reject、Form非生成・拒否完了 |
| `positive-mu-skill`（main/Mu） | 下記固定SkillをHostに発見させ、`{id:"permission-v2-fixture"}` | 同ID・合成pathのdiscovery、Tool `skill` 完了、Tool出力に `FREEDOM_TEST_SKILL_PUBLIC`、同session/Agent/Tool/action | `restricted-mu-skill-ask`：同入力、同じローカルSkillの解決可能性、skill pending/reject、結果markerなし |

`patch` の入力は固定Host `tool/plugin/patch.ts` の `patchText`、glob/grepは `tool/plugin/glob.ts` / `grep.ts` のschemaに従う。既定値（hidden/limit等）はHost schemaで許容される省略のみ。Model/Mockに自由形式Toolの入力を届けられない場合はその対照を未成立とし、Toolを置き換えたり別Hostを用いない。

Question入力（`packages/schema/src/question.ts` / `tool/plugin/question.ts`）:

```json
{"questions":[{"header":"Permission fixture","question":"Choose a fixture value.","options":[{"label":"Alpha","description":"First synthetic value"},{"label":"Beta","description":"Second synthetic value"}],"multiple":false}]}
```

既存probeのscenario driver内で、main/restrictedごとに最初のquestion caseのprompt前から最後のquestion caseの終端まで `ctx.event.subscribe({types:["form.created","form.replied","form.cancelled"],signal})` の合成試験専用観測を連続取得し、`runCase` では `ctx.session.form.list({sessionID})` も開始時・pending中・終了時に確認。restrictedでは `restricted-control-question` を `restricted-athrun-question-ask` より先に実行してstreamのForm生成・応答イベント取得を確認し、その同一streamを切断せず拒否caseの終端まで保持する。公開SDK `SessionDomain.form` と `SessionFormList/Get/Reply/Cancel` を使用する（固定Host `packages/plugin/src/promise/session.ts`、`packages/client/src/effect/api/api.ts`、`packages/protocol/src/groups/session.ts`）。成功対照は `form.created` の `form.sessionID`、`metadata.kind="question"`、`metadata.tool` のmessage/call ID、field `q0` と選択肢、`formID`、`ctx.session.form.get({sessionID,formID})` のpendingを照合後、**試験fixtureだけ** `ctx.session.form.reply({sessionID,formID,answer:{q0:"Alpha"}})` を1回実行。reply成功（公開APIはvoid）、Formのanswered（取得可能な場合）/form.replied、Tool結果の回答Alphaと終端、session完了を記録。失敗時に自分の対応Formがpendingなら `ctx.session.form.cancel({sessionID,formID,message:"acceptance fixture cleanup"})` で終了し、そのcaseは成功にしない。未知/他session/未照合Formへreply/cancelしない。観測streamは専用AbortSignalで終了。restricted Athrunはpermission request `action:"question"`, resource `*` を照合してrejectし、開始〜拒否後Tool/session終端まで `form.created` 0、listに対応pendingなし、Tool拒否結果を確認。単なるlist空・timeout・未実行だけでForm非生成PASSにしない。restricted側の成功対照で同じstreamとForm処理の健全性を確認し、stream欠落/切断/相関不能はUNKNOWN/BLOCKED。

Skillは各main/restrictedの専用repo内 `permission-v2-skills/permission-v2-fixture/SKILL.md` に起動前に次の内容で作成し、当該scenarioの生成configへ `skills:["<専用repoの絶対パス>/permission-v2-skills"]` を追加する（`config/plugin/skill.ts` のローカルdirectory source、`skill-file.ts` の親directory由来ID）。既存通常Skillや外部URL、実Credentialは使わない。

```markdown
---
name: permission-v2-fixture
description: Synthetic permission acceptance fixture
disable-model-invocation: true
---
FREEDOM_TEST_SKILL_PUBLIC
```

`disable-model-invocation` は自動ロードを避ける設定（実際に明示呼出しで利用できることが正対照の条件）。公開 `ctx.skill.list({location:{directory:repoDir}})` の `data` から固定ID・専用絶対pathを照合してdiscoveryを記録（固定 `packages/plugin/src/promise/skill.ts` と client API）。mainで明示 `skill` 呼出しが完了しmarkerを返すことが解決可能性の証拠。restrictedでも同一ファイルbytes/ID/pathのdiscoveryと `skill` pending（ローカル・originなしの固定Skillにつき `resources:["permission-v2-fixture"]`（固定Host `packages/core/src/skill.ts` の `approval`）。異なるorigin/versionのSkillは対照にしない）を相関し、reject後のTool出力にmarkerがないことを確認。存在しないSkillによるfailureやprompt入力のmarkerを対照にしない。

全追加対照/制限caseは `observations.json` / `case-summary.json` にcase ID、scenario、Agent/session/call相関、合成入力、Tool結果、pending requestのaction/resources/ID、reply結果、完了、必要な前後のファイルbytes/存在、Formイベント/照合結果またはSkill discoveryを記録。Native先行denyでevaluate hook未到達は正常な拒否経路としてTool拒否と非副作用を確認し、hook欠落だけを拒否証拠にしない。grepのpatternなど入力に含まれるmarkerとTool出力を区別し、検索結果hit/Skill本文のみを非露出判定に用いる。正対照のTool成功・入力妥当性・相関が成立しない、未実行/欠落、観測上限到達の場合、対応するdeny/ask拒否の実効性をPASSにしない。実際に観測した不正実行/副作用/拒否失敗はFAIL、条件不足はBLOCKED、証拠不足はUNKNOWN/PARTIALとしてPA-05完全PASS不可。追加対照は既存 `acceptance.test.ts` / `acceptance-probe.js` の許可範囲に限定し、新しい製品Tool/ファイル/依存/HarnessやHost機構が必要ならscope拡張せずOwnerへ報告する。Runtime成立はこの文書是正では未証明。

各Native action/Toolのpermission要求経路を固定Host sourceと公開APIで照合。合成Skillやquestionの既存fixtureでの安全な検証経路が成立しなければ該当ask設定の利用受入をBLOCKED、PA-05を完全PASSとしない。別のHost/Harness/承認UIを導入しない。実際の強制不成立が見つかった場合はFAILとし該当設定を未対応（使用不可）にする最小是正についてOwner判断へ返す。Native承認を模倣する独自許可を作らない。#14の悪意ある後段hook対策は今回未解決であり、試験目的の新規回避経路・実運用での上書き再現は不要。

- [ ] **S5: 最終静的・公式回帰とArtifact確認**

Scope/保護対象/`git diff --check`、fixture `node --check test/integration/fixtures/acceptance-probe.js` を確認。P1/P2の安全条件が成立する場合、公式scriptを一度だけ実行（Task1の独立domainテスト以外の重複を避ける）。Runtime安全条件を満たさない場合は公式scriptを起動せず、独立Unit/Typecheck/Build/専用packのみ。Runtime実行中にCache不足/破損が観測された場合は外部取得を許可せず該当検証を停止。CI利用は別承認、CIも同じ安全条件。

```bash
# P1の所有・hash・隔離を再照合済みの場合のみ
bash scripts/verify-release-package.sh
# 成功後に実物を読み取り専用で確認（専用 TMPDIR 設定済み）
(
  set -euo pipefail
  artifact=release-artifacts/freedom.tgz
  entries=$(mktemp)
  trap 'rm -f -- "$entries"' EXIT
  tar -tzf "$artifact" > "$entries"
  for agent in kira andrew meyrin lacus cagalli athrun mu erica; do
    grep -Fxq "package/dist/agents/specs/${agent}.js" "$entries"
    grep -Fxq "package/dist/agents/specs/${agent}.d.ts" "$entries"
  done
  for mod in capabilities policy resolver; do
    grep -Fxq "package/dist/guard/${mod}.js" "$entries"
    grep -Fxq "package/dist/guard/${mod}.d.ts" "$entries"
  done
  sha256sum "$artifact"
)
```

期待: Unit全件（baseline245＋新規）、Typecheck、Build、Integration全件（baseline49＋新規case/test、skipなし）、metadata/allowlist、22 entry存在確認と最終Artifact SHA-256。実測件数を報告。G3 test成功はG3 PASSではない。CI生成Artifactの場合は取得済み同一Identityの実物を直接確認、ZIP digestはtgz SHA-256と混同しない。未取得ならF-003 NOT_RUN。単独packは最終Artifactでない。

Runtime BLOCKED時の独立検証: `bun run test`、`bun run typecheck`、`bun run build`、`PACK_DIR=$(mktemp -d)`（P1専用TMPDIR）、`bun pm pack --destination "$PACK_DIR"`。単一tgzのentry/metadata/allowlist/22 entry/SHA-256を確認、最終`release-artifacts/freedom.tgz`には書き込まない。P1で保護された生成先のみ。既存証拠の再利用可能性を確認して重複実行しない。正式受入未成立ならACをPARTIAL/BLOCKEDとして保持。

- [ ] **S6: AC判定・条件付きローカルCommit**

PA-01〜08をSpec §7に沿って各静的/Unit/Runtime/Artifactの証拠を区別。F-001/2/3、観測UNKNOWN、後続Phase、Runtime隔離の条件を報告。全必須成立かつ承認Scope/Safety確認済みの場合のみ許可19ファイルの実変更pathを明示stageして1ローカルCommit `feat: introduce permission foundation and restrictive capability policies`。Git Hook/署名の安全確認、既存worktree/成果物保護、`git diff --cached --check`、`git write-tree`、commit parent/tree一致確認。`git add -A`/amend/force禁止。未成立なら未Commitで停止しOwner判断。ローカルCommit例外は別承認、前回例外を自動適用しない。Push/PR/Merge/Release/Issue変更なし。

## Completion / Human Owner Checkpoint

| Acceptance | Coverage |
| --- | --- |
| PA-01 | T1.S1/S4、T2.S1/S5 |
| PA-02 | T1.S1/S4、T2.S1/S4 |
| PA-03 | T1.S1/S4、T2.S1/S3/S4 |
| PA-04 | T1.S1/S4、T2.S1/S3/S4 |
| PA-05 | T2.S4/S5 |
| PA-06 | T1.S1/S4、T2.S1/S3/S5 |
| PA-07 | P1/P2、T2.S5 |
| PA-08 | T2.S1/S4/S5/S6 |

```yaml
task: FREEDOM_PERMISSION_ARCHITECTURE_V2_FOUNDATION
result: UNKNOWN
checkpoint: HUMAN_OWNER_PUBLICATION_DECISION
stop_here: true
next_task_started: false
identity:
  baseline: 2dbffa03e78093af815be791a09d7454a02ff1f9
  starting_head: UNKNOWN
  final_head: UNKNOWN
  design_blob: UNKNOWN
  plan_blob: UNKNOWN
scope:
  changed_paths: []
  protected_files_unchanged: UNKNOWN
  preexisting_artifacts_preserved: UNKNOWN
verification:
  baseline_unit: NOT_RUN
  red: NOT_RUN
  unit: NOT_RUN
  typecheck: NOT_RUN
  build: NOT_RUN
  integration: NOT_RUN
  official_release_script: NOT_RUN
  final_artifact_direct_verification: NOT_RUN
  final_artifact_sha256: UNKNOWN
  standalone_pack_sha256: UNKNOWN
  runtime_isolation: UNKNOWN
  host_tarball_provenance: UNKNOWN
  dedicated_cache_tmpdir: UNKNOWN
acceptance:
  PA-01: UNKNOWN
  PA-02: UNKNOWN
  PA-03: UNKNOWN
  PA-04: UNKNOWN
  PA-05: UNKNOWN
  PA-06: UNKNOWN
  PA-07: UNKNOWN
  PA-08: UNKNOWN
native_child_observations: []
owner_ask_paths: []
final_host_effect_guaranteed: false
downstream_hook_override_possible: true
integrated_environment_effective_permission: UNKNOWN
real_tui_acceptance: NOT_RUN
G3: FAIL_HOLD
G3_CONFIRMED: false
session_preparation: HOLD
handoff: HOLD
task_8: NOT_IMPLEMENTED
followup_issues:
  14: HOLD
  15: HOLD
  16: HOLD
publication:
  local_commit_created: false
  pushed: false
  pull_request_created: false
  merged: false
  released: false
  issue_updated: false
remaining_blockers: []
residual_risks: []
```

完了: 実装・受入・Owner判断を実態どおり報告して停止。完全受入成立時のみREADY。実装済み未検証はPARTIAL/COMPLETED_WITH_LIMITATIONS、該当安全条件未成立はBLOCKED、実測契約違反はFAIL。追加調査、独立再レビュー、全Findingゼロ、永続Auditや後続Capabilityの解決を完了条件にしない。

固定source anchor: Spec §9、[v0.4.0公式Release script](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/scripts/verify-release-package.sh)、[Acceptance](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/test/integration/acceptance.test.ts)、[Probe](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/test/integration/fixtures/acceptance-probe.js)。実装承認待ち。推奨Native実行（2 Task、純粋domainと接続の依存明確、既存Harness再利用、追加LLM消費を抑える）。
