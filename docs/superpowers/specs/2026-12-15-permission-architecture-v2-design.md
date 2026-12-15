# Freedom Permission Architecture v2 — Permission Foundation 設計書

- Revision: R0.1.0 / As-of: 2026-12-15 JST
- 限定文書是正: F-001 Unattended / F-002 正の対照 / F-003 観測部分適用（設計採択・Revision・実装範囲不変）
- Repository: `yohi/freedom`
- Baseline: v0.4.0, master `2dbffa03e78093af815be791a09d7454a02ff1f9`（公開Release確認済み）
- Target: v0.5.0候補。バージョン更新・公開は別承認。
- Status: 基本設計採択済み、詳細文書提示。実装開始はHuman Owner承認待ち。

## 1. 目的・採択方式

初期8 Agentを安全に委譲できる基盤へ進める。権限を追加すること自体ではなく、既存権限の上限を明確にし、利用者がより狭く設定でき、判定の根拠と強制可能範囲を区別できることを今回の成果とする。方式C（強制力と柔軟性）、C-3（固定安全境界＋明示Opt-in）、静的Capability、D-3（公開Plugin API優先、Host不足はUpstream課題に分離）はOwner採択済み。

| 方式 | 評価 |
| --- | --- |
| Freedom完結型 | 小さな改善は可能。後続hookを制御できず最終認可の保証は不可能 |
| Native協調型＋Upstream課題分離（採択） | Native Agent規則と既存Guardを協調させ、制限の合成を一元化。現行APIで未保証の経路は明示し、追加能力はHOLD |
| Host改修/Fork/Monkey Patch | 保守と互換性リスクが大きい。今回不採択 |

非目標: 任意Tool追加、権限昇格、Web/MCP/診断/再委譲の有効化、Resource独自認可・OS sandbox・新規Tool・永続Audit・Dashboard・Host改修、既存Agentの追加・Prompt改変、G3再調査、他Repository/通常環境変更。設計の完成を安全性の証明としない。

## 2. 現行境界と脅威モデル

固定Host OpenCode v2.5.1では、`permission/policy.ts` のoverrideはlast-match-wins、複数Resourceの評価はdeny > ask > allow。`config/plugin/agent.ts` はAgentのpermissionsへGlobal規則等をappendし、`permission.ts` はAgent/Sessionを合成する。Native base denyとManaged Policy denyはevaluate hook前に確定し、Managed Policy由来の必須askはhook後にも適用される。一方 `plugin/hooks.ts` は同じeventを登録順にcallbackへ渡し、通常hookのeffectは後続hookで変更可能。`tool.ts` はexecute.before後のevent.tool/inputで実行対象を選択する。Managed Policy `tool.use` はaction:resourceでありAgent selectorは現行schemaで確認できない。

従って、NativeルールとGuardの二重化は防御の改善だが、最終強制点ではない。Freedomの判定後のhook改変、Toolの実装差し替え、permission非経由Tool、同一プロセス/OSユーザーの悪意あるコード、設定の事前上書きはTrust Boundary外または未保証。FreedomはHostと採用Pluginの信頼を前提とする。実効権限逸脱は現時点で未観測で、未実証と観測された失敗を区別する。実機で機密/実データの保護をFreedom単体に依存させない。既存#5/#7・dotfiles-ai#207の残余受入を維持。

**Unattended境界（F-001）:** 固定Host [permission.ts L265–294](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/permission.ts#L265-L294) の `evaluateInput` は、対話実行（`Unattended === undefined`）では通常hookのaskをNative承認に渡す一方、非対話実行（`Unattended !== undefined`）では通常hook後のaskをHostのUnattended規則で再評価し、条件成立時にallow、成立しなければdenyへ解決する。hookがallowをaskへ厳格化した場合も、明示的Unattended allow等の条件でallowに解決可能。Managed Policy由来の必須askは別経路で、無人実行時denyとなる。これは後続Pluginによる上書きとは別のHost正規処理。Freedomのaskは全実行形態で人間の毎回承認を保証しない。人間の承認を必須とする非対話/無人実行への適用は今回の保証対象外・HOLD（別途Human Owner判断）。Host改修・Monkey Patch・独自承認UI・新権限機構は導入せず、この経路のRuntime再現も今回要求しない。

## 3. Domain Contract

AgentSpec、固定Catalog順、role、revision、description、system、mode all、model非固定を変更しない。Roleは互換の権限プロファイル名（`implementer` / `read-only`）、Capabilityは操作能力、Invariantは製品が定める最大effect、Owner Policyは追加制限、ResolverはFreedom内判定を担当する。`Effect = "allow" | "ask" | "deny"`、厳しさを0/1/2とする。

| Capability ID | Native action | Tool名 | Kira ceiling | 他7名 ceiling |
| --- | --- | --- | --- | --- |
| filesystem.read | read | read | allow | allow |
| filesystem.search | glob, grep | glob, grep | allow | allow |
| filesystem.edit | edit | edit, write, patch | allow | deny |
| shell.execute | shell | shell | ask | deny |
| interaction.question | question | question | allow | allow |
| skill.load | skill | skill | allow | allow |

Capability Registryは固定・deep immutable。各action/toolは一意に逆引き。未知action/toolはFreedom管理対象でdeny。`external_directory`, `execute`, `subagent`, `freedom_prepare_session`, `webfetch`, `websearch`, MCP、任意Plugin Tool、未知Toolは引き続き禁止。Code Modeの禁止は維持しnested callにも同じGuard。`bash` aliasを追加許可しない。上記6 Capability以外は初期Registryに含めず、設定指定も拒否する。

既存 `rulesFor(role)` の規則内容・順序（deny-all、read、glob、grep、.env ask/.env.* ask/.env.example allow、question/skill、edit/shell、明示deny）を維持。既定のResource規則は現行互換で、.env askは不変の強制拒否ではない。`ceilingFor(role)` のAPIを保持しつつ毎回独立Setを返し、呼出側の変更が内部定義に影響しない。Capability表と既存Native規則の整合をテストで固定する。

## 4. Configuration Contract

既存Plugin `options` の `allowedDirectories` は検証仕様も含め維持し、Session Preparationを有効化しない。新規の任意 `permissions` は次の形に限定する。

```jsonc
{
  "package": "@yohi/freedom@0.5.0",
  "options": {
    "permissions": {
      "agents": {
        "freedom/kira": { "capabilities": { "filesystem.edit": "ask" } },
        "freedom/andrew": { "capabilities": { "skill.load": "deny" } }
      },
      "observe": false
    }
  }
}
```

版は候補例。`permissions` なし、`{}`、`agents:{}`、空capabilitiesは既定と等価。`observe` はoptional boolean（既定false）。8固定IDのみ、各agentオブジェクトはcapabilities必須、値は6固定IDと3 effectのみ。Owner effectは当該AgentのInvariantと同等またはより厳しいものだけ許可。例: Kira shell allow、Andrew edit ask、Erica research.web allowは設定全体をinvalidとして拒否。denyの再指定は許可。未指定はInvariant。`filesystem.search` はglob/grep両方、`filesystem.edit` はedit actionおよびedit/write/patch全体を対象とする。Resource個別指定、Tool名、wildcard、動的Capability、Agent default/role overrideは禁止。

新規permissionsの各階層はplain data object（Object.prototypeまたはnull prototype）、own enumerable string-keyed data propertyのみ。上位optionsからpermissionsを取り出す際もown data descriptorを確認し、アクセサを実行しない。null/配列/非plain/アクセサ/継承キー/未知キー/不正型、prototype関連キーを拒否し、rawを保持・変更しない。最大8 Agent×6 Capability、階層固定、任意文字列をログに出さない。parse結果のPolicyは新規コピーをdeep freeze。JSON重複キーなどHost parserが既に失った情報、悪意ある同一プロセスProxy/コードによる干渉は検出保証外。起動時snapshotとしhot reloadなし。適用元がOwnerの信頼済み設定であることをPlugin optionsだけでは証明できない。既存allowedDirectoriesの解析を変更する必要はない。project等による設定全体の差し替えを防ぐ機構ではない。今回制限追加のみとし、権限拡張を一切許可しない。

設定invalidは既存 `parseOptions` 契約どおりsetup前に失敗し、FreedomによるAgent/Guardを登録しない。部分適用・既定へのsilent fallbackなし。他Pluginや利用者定義の同名Agentまで停止できるという保証ではない。invalid/未ロードのFreedomを保護境界として使用しない。

## 5. Resolver / Enforcement Contract

新規 `src/guard/capabilities.ts` が固定Capability ID、action/tool map、Role ceilingを持つ。`src/guard/policy.ts` がparse、immutable policy、Native規則投影、effect lookupを持つ。`src/guard/resolver.ts` がpure decisionを作る。詳細signatureは計画のInterfacesと一致させる。既存`matrix.ts` は互換規則、`guard.ts` はIdentity/Host event接続、`server.ts` は同一policy snapshotをRegistry/Guardに渡す責務とする。

### 5.1 Native投影

`rulesForAgent(spec, policy)` は `rulesFor(spec.role)` の全規則を同順でprefix保持し、明示的Owner制限がInvariantより厳しいactionにのみ `{action, resource:"*", effect:restriction}` を固定Capability/action順で追加する。新規allow規則は生成しない。askは元々allowのCapabilityにだけ追加し、既存deny（禁止action）をoverrideしない。既存Native Agent/Global/Project/Session/Managed規則は消去・並べ替えない。Hostの最終合成はFreedomの支配外。Native先行denyはGuardへ来ないことがある。

AgentRegistryは新規Agent contributionに上記を設定するだけ。同名既存Agentを上書きしない。既存 `checkIntegrity` / `hasFreedomTrace` は基準role prefix・definitionの確認のまま保持し、Owner制限の最終成立や作成元の認証を意味しない。Permission-only collision・同名所有権の認証は未解決（#5/#14）。GuardはNative投影の成功/VERIFIEDだけに依存しない。登録・撤去・stream loss・COLLIDED_DISPOSEDの既存契約を変更しない。

### 5.2 Permission evaluate

Identityは既存のevent.agent優先、欠落時のみsessionAgent lookup。未識別のままなら既知allow→ask、ask/denyは維持、未知effect→deny（今回の限定強化）。Freedom管理IDはCOLLIDED_DISPOSED以外でGuard継続。state取得失敗はUNKNOWN扱い。非Freedomと撤去確認済み衝突Agentはeffect不変（未知effectも変更しない）。管理対象では未知action/effectをdeny。正常時 `max(rank(invariant),rank(owner-or-invariant),rank(native_received))` をFreedom決定とする。Nativeのdeny/askをallowにしない。Policyの制限はNativeの既定Resource制約に追加するので、既定Resourceルールを書き直す独自評価器を作らない。

`onEvaluate` は既存非throw契約。malformed/frozen eventへ代入不能なら強制成功と報告しない。unknown effectをdenyにする処理は既知3値の単純順位比較で落とさない。effect適用（代入と直後の一致確認）とmessage更新は分離し、effect適用成功後にmessageの更新が失敗してもeffectを戻さず、`applied=true` のまま観測する（§6）。effect適用を確認できなければ `applied=false`（未確認であり無変更の保証ではない）。message/Observer失敗で再判定・緩和しない。既存Kira shellの承認メッセージ `Freedom: freedom/kira requires approval for shell`（message書込み可能時）を維持。Freedomの判定を他pluginまたはHostの最終判定と同一視しない。

### 5.3 Tool execute.before

既存の直接event.agentのみ使用（欠落/不正はreject、session fallbackなし）。固定Tool mapからCapabilityを引き、Invariant/OwnerのdenyならFreedomError `GUARD_BLOCKED` で処理前拒否。未知Toolもreject。allow/askはこのhookだけで許可決定しない。askはNative規則とevaluate hookで要求し、対話実行（Unattended未設定、隔離Mock、Native pendingを照合して試験用応答）でNative承認が実際に必要なTool経路であることを受入で確認する。非対話実行では§2のHost再評価があり、人間による毎回の承認は保証しない。人間承認必須の非対話利用はHOLD。`permission.assert` を呼ばないToolへaskを擬似適用しない。現行6 CapabilityのNative action対応経路で承認の成立が示せないものは当該Owner ask設定の利用受入をBLOCKEDとし、安全な拒否または別Owner判断まで未対応として扱う。追加の独自承認UIや承認の自動返信は導入しない。後続hookのtool/input書換え・effect緩和を本方式で根絶したとは主張しない。`guardedRole`、既存error code、非Freedom非干渉、G1/G2、登録順/撤去順を維持。

## 6. Decision / Observation

純粋な判定は `Decision` を返し、`stage` (evaluate / execute.before)、`agent`（固定IDまたはUNIDENTIFIED/NON_FREEDOM/COLLIDED_DISPOSED）、`capability`（固定IDまたはUNKNOWN）、`invariant`/`owner`/`native_received`（既知effectまたはnull）、`freedom_decision`（effectまたはnull）、`reason`（固定enum）、`disposition`（UNCHANGED/TIGHTEN/BLOCK/PASS_THROUGH/REQUIRE_NATIVE）、`final_host_effect: "UNKNOWN"` を保持。execute.beforeのREQUIRE_NATIVEは承認済みを意味しない。固定reason: NATIVE_UNCHANGED, NATIVE_MORE_RESTRICTIVE, INVARIANT_LIMIT, OWNER_RESTRICTION, UNKNOWN_EFFECT, UNKNOWN_CAPABILITY, UNIDENTIFIED, NOT_MANAGED, NATIVE_REQUIRED。Reasonの優先順位は非管理、未識別、未知effect、未知Capabilityの順。正常evaluateでは受領値より厳しい決定でownerがinvariantより厳しければOWNER_RESTRICTION、それ以外はINVARIANT_LIMIT。受領値が両者より厳しければNATIVE_MORE_RESTRICTIVE、同順位ならNATIVE_UNCHANGED。toolのdenyはownerがinvariantより厳しければOWNER_RESTRICTION、それ以外はINVARIANT_LIMIT。allow/askをNativeへ委ねる場合はNATIVE_REQUIRED。native_receivedは当該hook入口の値でありNative規則そのものの出典ではない。

`observe:true` の場合、実際にtightenに成功したevaluate、execute.beforeでのBLOCK、代入失敗の限定診断を既存loggerへJSON 1行で出す。固定語彙のみ、ログにはsession/message/call ID、raw agent/tool名、input/resources、Prompt、Credential、path、error生文字列を含めない。`applied` (true/false) はevaluateではeffect変更の適用結果のみ（代入後に期待effectとの一致を確認できればtrue、未確認はfalse）、execute.beforeのBLOCKでは既存 `GUARD_BLOCKED` による拒否適用を表す。effect適用成功後のmessage更新失敗はtrueを維持し、Observer失敗とともに認可結果とは独立に扱う。effectの部分成功を未適用とせず、`final_host_effect: "UNKNOWN"` を変更しない。追加観測フィールドは作らない。ログ失敗は判定・拒否例外に影響させない。setupごと最大100行、その後固定の打切り通知1行まで（全観測を保証しない）。既定無効、永続ストア・新Tool/APIなし。非Freedom・撤去済み衝突Agentは観測しない。拒否例外の既存メッセージ契約は維持、今回追加する観測/設定エラーに生データを含めない。

## 7. 安全条件と受入

| ID | 必須受入条件 |
| --- | --- |
| PA-01 | 8 AgentのSpec/順序/権限既定を維持、6 Capabilityとaction/tool対応一意、変更したSetから内部定義を変更不能 |
| PA-02 | 空/既存options互換、追加制限のみ、無効設定は登録0、未知/不正/昇格/動的Capabilityを拒否、snapshot不変 |
| PA-03 | Resolverの全effect合成、未知effect/action、Identity/Registry各状態、Native非緩和、既存非Freedom/衝突非干渉 |
| PA-04 | Native既定prefix同一、制限規則の追加、同一snapshotをGuardへ注入、登録失敗/撤去/stream loss契約維持 |
| PA-05 | 対話実行（Unattended未設定）の実Host/MockのPrimary・Native Child・同一Session切替、Kira edit ask/reject/承認、Owner deny、read-only禁止、正の対照と副作用確認、無効options無登録。非対話の承認保証は対象外/HOLD。既存mainのedit/write/read等の成功対照と、追加するpatch/glob/grep/question/skillの成功対照を区別し、各制限caseの入力・実行主体・期待effect・Tool/Form結果・副作用/非露出へ追跡可能にする（Plan T2.S4）。有効な成功対照が成立しなければ該当受入をPASSにしない |
| PA-06 | 構造化Reason/観測、no secret、上限、effect適用成功・message更新失敗の部分成功、観測失敗非干渉、final_host_effect UNKNOWN。後段hookの限界は仕様上明示、実機安全性を誇張しない |
| PA-07 | 既存Unit/Typecheck/Build/Integration（非skip）/Package成功、最終tgz実物の8 Spec js/d.tsと新規3モジュール js/d.ts、metadata/allowlist、SHA-256記録 |
| PA-08 | G1/G2既存契約、G3 FAIL/HOLD、G3_CONFIRMED=false、Session Preparation/Handoff HOLD、Task 8未実装、Tool未登録。#14〜#16 HOLD、通常環境未変更 |

PA-05/07の実行が安全条件を満たさない場合は該当部分BLOCKED、他の安全な独立作業継続。旧v0.4.0 CI Unit245/245・Integration49/49はbaselineで今回の成功証拠ではない。RuntimeはBun 1.4.5 / TypeScript 7.0.2 / Vitest 5.1.2 / @types/node 26.6.12 / @opencode/plugin 2.5.1 / OpenCode v2.5.1 Linux x64固定。依存追加・upgradeなし。Runtime中の外部取得遮断は既存安全隔離で実証、共有Cache/実Credential/通常Socket/実データ不使用。固定Host tarball SHA-256 `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def` を事前確認し、専用FREEDOM_HOST_CACHE/TMPDIR/作業領域へ。Cache欠損/破損/隔離不明はBLOCKED（fetch-hostの自動再取得を許容しない）。既存Harness・CIを再利用、CIも条件同じ、Push/PR/環境変更は別承認。F-002個別Native観測（started/identity/tool/finished/parent result）、親結果UNKNOWN単独FAIL禁止、実測FAILをUNKNOWNにしない。F-003は公式scriptが生成した最終Artifactを直接読み、単独packと区別。Bun版差や未実行は正確に報告。

## 8. 後続Phase（Issueに登録済み）

- Phase 2: [#14 Host最終認可・Managed Policy・Permission provenance](https://github.com/yohi/freedom/issues/14)。Agent-scoped policy、monotonic hook、最終tool/input authorization、provenance。Upstreamへの実投稿は別承認。Host修正待ちをv0.5.0完了条件にしない。
- Phase 3: [#15 Resource-level Protection・Permission Audit](https://github.com/yohi/freedom/issues/15)。機密/Resource/外部送信・隔離、永続Audit/UIは必要性次第。
- Phase 3: [#16 静的Capability拡張](https://github.com/yohi/freedom/issues/16)。research.web / codegraph.query / knowledge.search / diagnostics.execute / agent.delegate / mcp.read / mcp.write。静的な固定契約・Owner設定由来・必要強制境界の確認後に個別採択。今回すべてHOLDで設定も拒否。

## 9. 停止条件・根拠

今回の文書・Issue登録Taskは成果物提示で終了。次はHuman Ownerの実装判断。実装Taskは2 Taskを基本、原則1ローカルCommit。正式受入未成立ならPARTIAL/BLOCKED等で停止、例外Commitは別Owner承認。追加レビューやFindingゼロ、全Backlog解消を完了条件にしない。Push/PR/Merge/Release、dotfiles-ai更新、Upstream投稿、Issue閉鎖は別承認。

根拠: [Freedom baseline](https://github.com/yohi/freedom/tree/2dbffa03e78093af815be791a09d7454a02ff1f9)、[v0.4.0](https://github.com/yohi/freedom/releases/tag/v0.4.0)、[Guard](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/src/guard/guard.ts)、[Matrix](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/src/guard/matrix.ts)、[Options](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/src/options.ts)、[Registry](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/src/agents/register.ts)、[Integrity](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/src/agents/integrity.ts)、[Native](https://github.com/yohi/freedom/blob/2dbffa03e78093af815be791a09d7454a02ff1f9/src/native.ts)。Host [permission.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/permission.ts)、[permission/policy.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/permission/policy.ts)、[hooks.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/plugin/hooks.ts)、[tool.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/tool.ts)、[config/plugin/agent.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/config/plugin/agent.ts)、[managed-policy.ts](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/core/src/managed-policy.ts)、[policy schema](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/schema/src/config/policy.ts)。公開Plugin APIの範囲のみ使用し、内部コードの観測は安定した契約とはみなさない。
