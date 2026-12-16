# Freedom Permission Architecture v3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Owner採択: Native方式) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owner設定のPermission Profile（継承・既定・割当・Override）を全8 AgentのNative Permission規則へ投影し、Web/MCP/Portal/Code Modeを、Freedomのコード変更なしで設定だけで扱えるようにする。

**Architecture:** `src/policy/` が、v3設定と旧 `permissions` の両方を1つの `ResolvedPolicy`（Agentごとの解決済み規則）へ変換する。Registryはその規則をNativeへ投影し、Guardは固定HOLD、action単位の上限、assertしないTool、MCP identity、厳格fetch、Code Mode fetchだけを付加する。Host評価器は公開されていないため、action単位の互換評価器だけを製品に移植する。

**Tech Stack:** Bun 1.4.5, TypeScript 7.0.2, Vitest 5.1.2, @types/node 26.6.12, @opencode/plugin 2.5.1, OpenCode v2.5.1 Linux x64.

**Spec:** `docs/superpowers/specs/2026-12-16-permission-architecture-v3-design.md`（R0.3.0。S-01〜S-04の限定補正と、Owner採択のF-001〜F-005を含む）

**Baseline:** `yohi/freedom` v0.6.0 / `d0cfa2b0d0c00fed2a9ce63c3ddde592eea16b69`

**Status:** PLAN_ADOPTED（Task 0〜9を2026-12-16にOwnerが基本採択）/ IMPLEMENTATION_NOT_AUTHORIZED。S-01〜S-04とF-001〜F-005を反映済み（文書のみ。Gate・テストはすべてNOT_RUN）。次はHUMAN_OWNER_IMPLEMENTATION_DECISION。

## Global Constraints

- 実装の開始はHuman Ownerの承認後とする。作業は既存のブランチ `feature/permission-v3`（作成・Push済み。文書Commit `041235a`）で行い、新しいブランチ・worktreeは作らず、masterへの直接Commitはしない。**各Taskの「Commit」ステップは、実装開始の承認とは別に、Commitについての明示的なOwner承認を得てから行う。** 承認がない場合は、変更を作業ツリーに保持して次のStepへ進む。Commitメッセージは日本語のConventional Commitsとする。Push/PR/Release/版更新・dotfiles-ai/Portalの変更・通常環境でのCode Mode有効化は、いずれも別承認。
- 依存・lockfile・Workflow・Release script・Hostは変更しない。新しいnpm依存は追加しない。Fixture MCPは、Python標準ライブラリだけで書く。
- 公開Plugin APIだけを使う。Fork、Monkey Patch、Host内部APIへの依存はしない。Host v2.5.1のソースは観測根拠に使うだけで、importしない。
- 固定HOLD: `freedom_prepare_session` は未登録かつdeny、Session Preparation/Handoff/Task 8は未実装、`G3_CONFIRMED=false`、G3 FAIL/HOLD。`allowedDirectories` は検証のみで、効果はない。
- 無効な設定では、Agent/Guardを1つも登録しない（部分適用やsilent fallbackはしない）。エラー・ログに、任意の設定文字列を含めない。
- `policy` と `permissions` の併存は無効。`policy` がなければ、v0.6.0と同じ投影・同じ判定結果になる。
- Freedomは、受け取ったdeny/askを緩和しない。最終的なHostの判定は常に `final_host_effect:"UNKNOWN"` とする。
- Integrationは既存の隔離Harness（`test/integration/harness/runner.sh`、固定Host tarball SHA-256 `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def`、専用root・Cache・TMPDIR、`env -i`）だけで行う。事前に、容量・inode・quota・書込み可否を確認する（過去にEDQUOTでファイルが破損したため）。信頼済みの依存・実行資材だけを使う。外部ネットワークは遮断し、通信はloopbackのMockだけにする。既存Harnessの責務はプロセス環境とファイルの分離までで、外部ネットワークの遮断は別の既存の隔離環境の責務とする（`env -i`・専用TMPDIR・loopbackのMockだけを遮断の証拠にしない。Spec §10.1）。新しい隔離基盤の開発やOS・Firewallの変更はしない。Runtimeは固定のBun 1.4.5で行い、過去のToolchain例外は引き継がない（2026-12-16時点の作業環境のBunは1.4.2。不一致ならRuntimeはBLOCKED）。実Credential、実データ、実LLM、通常Socketは使わない。通常環境の設定・CA・DNS・proxyは変更しない。起動したfixtureプロセスは、停止したことを確認する。Cacheの欠損・破損、または隔離条件の不成立はBLOCKEDとし、静的検証と実装は継続する（Runtime経路は受入未成立として記録する）。
- 結果は、未実行・観測不足（UNKNOWN）・実際のFAILを区別して報告する。Findingゼロを完了条件にしない。

## Review Focus

1. **Ownerが既存のOpenCode設定に `agents["freedom/kira"]` を書いている場合:** v3では衝突で撤去される見込みがある（Spec H-13/H-14）。Ownerは黙ってAgentを失うのではなく、理由の分かるログを期待する。→ Task 0（F-1）で実測する。成立した場合は、Task 6で固定のログ文言を出すテストを追加する。
2. **`extends` に `freedom:v06-implementer` と他のProfileを混ぜた場合:** 末尾のdeny群が許可を打ち消し、Ownerの意図と違う権限になる。→ Task 2で、設定は有効のまま固定の警告を1行出すテストを追加する。
3. **MCP Server名に `.`、大文字、記号を含む場合**（例: `cf-mcp-portal.personal`）: 正規化後の名前でNativeとGuardが一致しないと、正しい設定でも拒否される。→ Task 5で、正規化した名前の往復一致テストを追加する。
4. **effectの大文字表記や、`rules` を配列でなくobjectで書くなどの入力ミス:** 許可に化けず、設定全体が無効になることを期待する。→ Task 2で、`"Allow"`、`{}`、`null` を無効とするテストを追加する。
5. **sourceがなく、metadataに `method` もない `webfetch` evaluate:** Code Modeが実効的に禁止されたAgent（旧設定のEricaを含む）では、通常のWebFetchとして判定され（厳格Prefix・`registryVerified` の検査あり）、v0.6.0どおり成功する。Code Modeを使えるAgentでは、通常のWebFetchと推定せず `codemode.fetch` に従う（既定deny。Spec §8.2、F-002）。→ Task 5 Step 2でテストを追加する。

---

## File Map

| Path | 責務 |
| --- | --- |
| `src/policy/match.ts` | Create: Host互換のWildcard、action照合、到達可能effect集合 |
| `src/policy/builtin.ts` | Create: 組込みProfile（`freedom:v06-base`、`freedom:v06-implementer`、`freedom:v06-read-only`、`freedom:none`） |
| `src/policy/types.ts` | Create: `ResolvedPolicy`/`AgentPolicy`/`McpBinding` 型 |
| `src/policy/schema.ts` | Create: v3 `policy` の厳格解析 |
| `src/policy/resolve.ts` | Create: 継承の線形化、Override、§3.3の組立て、MCPの投影 |
| `src/policy/legacy.ts` | Create: 旧 `permissions` から `ResolvedPolicy` への変換（Task 3では既存の `guard/policy.ts` を包むだけ。Task 6の切替で解析ロジックを移設） |
| `src/policy/plain.ts` | Create: `plainEntries`/`plainStringArray`（現 `guard/policy.ts` から移設、共用） |
| `src/options.ts` | Modify: `policy` キーと相互排他 |
| `src/agents/register.ts` | Modify: `AgentPolicy.rules` を投影 |
| `src/agents/integrity.ts` | Modify: 期待するprefixを投影規則に |
| `src/guard/decide.ts` | Create（Task 5）: 新しい判定契約（evaluate/execute.before、Decision型、F-001の衝突表、F-002の経路判定、`WebfetchLedger`） |
| `src/guard/gates.ts` | Create（Task 5）: `WEBFETCH_DIRECT_SOURCE_CONFIRMED`・`WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED`（既定false）だけ |
| `src/guard/resolver.ts` | Delete（Task 6の切替後） |
| `src/guard/guard.ts` | Modify（Task 6）: `ResolvedPolicy` の注入、WebFetch呼出しのLedger記録、`info` の受渡し |
| `src/native.ts` | Modify: `ExecuteBeforeEvent.info` を追加（公開型に存在） |
| `src/guard/capabilities.ts`, `src/guard/policy.ts` | Delete（Task 6の切替で、参照が0件になった後。凍結コピーはTask 3でoracleへ） |
| `src/guard/matrix.ts` | Keep: `rulesFor` は組込みProfileの定義源。旧エンジン専用の参照はTask 6で除く |
| `src/agents/specs/*.ts` | Modify: Promptから権限の記述を除去、revisionを+1 |
| `test/support/v06-oracle/` | Create: v0.6.0の `capabilities.ts`/`policy.ts`/`resolver.ts` の凍結コピー（テスト専用） |
| `test/integration/fixtures/mcp_fixture.py` | Create: stdio MCP Fixture（`echo`/`write_note` の2 Tool） |
| `test/integration/v3-gates.test.ts` | Create: Gate F-1〜F-4 |
| `test/integration/v3-acceptance.test.ts` | Create: AC-01〜AC-09 |
| `docs/permission-v3.md` | Create: Schema、移行、dotfiles-ai例、保証範囲 |
| `README.md` | Modify: v3の要約とリンク |

---

### Task 0: 技術成立性Gate（F-1〜F-4）

**Files:**

- Create:
  - `test/integration/fixtures/mcp_fixture.py`（stdio MCP Fixture）
  - `test/integration/v3-gates.test.ts`
  - `test/integration/fixtures/gates-v3-observer/server.js`（観測Plugin。判定は変えず、`execute.before` の `tool`/`id`/`codemode`/`info.options.namespace` と、evaluateの `action`/`resources`/`source.id`/`metadata.method` の有無と値（固定のFixture由来の値だけ）を `$ROOT/v3-gates.jsonl` に記録する）
  - `test/integration/fixtures/gates-v3-deny/server.js`（拒否Fixture Plugin。`execute.before` で `opencode_session_search` を明示的に拒否し、拒否したことを `$ROOT/v3-deny.jsonl` に記録する。F-4(iv)専用）

**Interfaces:**

- Produces:
  - Gate結果の記録 `docs/superpowers/evidence/2026-12-16-v3-gates.md`（各Gate・各観測項目: PASS/FAIL/UNKNOWN/BLOCKED/NOT_RUN、観測の根拠）。
  - 後続のTaskで使う2つの定数の根拠（Task 5で定義する `WEBFETCH_DIRECT_SOURCE_CONFIRMED`（F-3の直接GETとredirect）、`WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED`（F-3のCode Mode内WebFetch Tool））。その経路の実測がPASSのときだけtrueにしてよい。FAIL/UNKNOWN/BLOCKED/NOT_RUNならfalseのままで、Spec §8.2のFail-Closedが効く。MCPの確認定数はない（F-001。F-2(c)は参考観測）。

- [ ] **Step 1: 事前確認。** 固定Toolchain（`bun --version` が1.4.5）、専用runの容量・inode・quota・書込み可否、固定Host tarballのSHA-256、既存の安全な隔離環境が使えること（外部ネットワーク遮断が、Harnessとは別の既存の仕組みで確保されていること。`env -i` 等だけでは成立としない）を確認して記録する。いずれかが不成立・確認不能なら、Runtime GateはBLOCKEDとし、Step 2の作成だけを行ってStep 4に進む。新しい隔離基盤を作らない。
- [ ] **Step 2: Fixtureとテストを作成する。**
  - `mcp_fixture.py`: Python標準ライブラリだけを使い、JSON-RPC over stdioで `initialize`/`tools/list`/`tools/call` に応答する。Tool `echo`（`readOnlyHint:true`）と `write_note`（`$ROOT/tmp/note` に書込み）を提供する。設定では、Server名 `fixture.v3`（`.` を含む）、`fixture`、`a`、`a_b`（S-01の衝突観測用。`a` にはTool `b_c`、`a_b` にはTool `c` を出すモード引数を付ける）として登録する。
  - 観測用に、**非FreedomのFixture Agent** `gate-probe` を設定に置く（S-04）。Native規則で、対象のaction（`fixture*`、`a_*`、`execute`、`webfetch`、`opencode_session_search`）をallowにする。v0.6.0のFreedom Agentはdenyのため観測に使わない（F-1を除く）。設定キーは、固定Host v2.5.1の `@opencode/schema` の `config` に実在するものだけを使う（作成前にSchemaで確認する）。
  - `v3-gates.test.ts`（`describe.skipIf(!ENABLED)`）に、次の4件を書く。
    - `gate-f1-global-and-native-agent-config`: Global permission（`websearch` allow）と、`agents["freedom/meyrin"]`（`description` だけ）を置き、Freedom v0.6.0で起動する。`freedom/kira.permissions` の末尾にGlobal規則があるか、`freedom/meyrin` が `COLLIDED_DISPOSED` になるか（ログとAgent API）を記録する。
    - `gate-f2-mcp-namespace`: `gate-probe` に、直接の `fixture_v3_echo` と、Code Mode内の同じToolを呼ばせる。(a) 観測Pluginの `info.options.namespace === "fixture_v3"`、(b) Tool一覧のaction名がH-5の正規化と一致すること、(c)（参考観測。F-001により成否は設計に影響しない）そのMCP assertのevaluateの `source.id` がexecute.beforeの `id` と一致するかを記録する。あわせて、Fixtureの応答ログで、Toolが**実際に呼ばれた**ことを確認する（記録がないだけならUNKNOWN）。
    - `gate-f3-codemode-fetch`: `gate-probe` のCode Modeで、(1) GET `https://mock.test/a`、(2) POST（body付き）、(3) 302で `https://mock.test/b` に転送するURLへのGETを実行する。さらに、WebFetch Toolの直接GETとredirect、Code Mode内からのWebFetch Tool呼出しも実行する（Spec §10 F-3の(3a)〜(5)）。各evaluateの `source.id` と、execute/WebFetch Toolの呼出しIDとの一致、`metadata.method` の有無、hop時のhook呼出しを記録する。Web Mock（既存の `start-web`、loopbackのみ）のアクセスログで、各リクエストが**実際に送られた**ことを確認する。
    - `gate-f4-non-asserting-tool`: 構成を3つ比較する。(A) 成功の対照: `gate-probe` で `opencode_session_search` をallowにし、名指しで呼んで正常に実行されること。(B) Native deny: 同じToolのactionをdenyにする。(C) 拒否Fixture: (A)に拒否Fixture Pluginを加える。同じ3構成を `execute` Tool（Code Mode）についても行う（Spec §8.2の「実効的に禁止」の根拠。成功の対照ではスクリプトの副作用が出ること、(C)では出ないこと）。各構成で、(i) Tool一覧からの除外、(ii) 名指しの呼出しをHostが拒否したか、(iii) execute.beforeへの到達、(iv) 拒否Fixtureの拒否が効いたか、(v) Tool本体の実行・副作用を区別して記録する。(i)を(iv)と読み替えない。
- [ ] **Step 3: 実行する。** Run: `FREEDOM_INTEGRATION=1 bun run test:integration -- test/integration/v3-gates.test.ts`。Expected: 4件が実行され（skipなし）、記録ファイルが出る。PASS/FAILは観測値そのものとする。終了後、起動したFixture・Mock・Hostの全プロセスが停止したことを確認する。
- [ ] **Step 4: 結果を記録する。** `docs/superpowers/evidence/2026-12-16-v3-gates.md` に、各項目をPASS/FAIL/UNKNOWN/BLOCKED/NOT_RUNで記録する。分岐は次のとおり。
  - **F-4がFAIL**（(C)で、拒否Fixtureが拒否したのにTool本体が実行された、または未承認の副作用が出た）場合は、**ここで停止し、実測の証拠と影響範囲をOwnerに報告する**（Spec §10.1・§17）。採択済みの認可方式を無断で変えない。
  - F-4がPASSなら、観測した範囲（Host・Tool・経路）でだけ続行する。UNKNOWN/BLOCKED/NOT_RUNなら、静的なTask（1〜7、9の文書）は続け、該当Runtime経路は受入未成立として記録する（Guardの拒否が保証されたとは表示しない）。
  - F-1/F-2/F-3の不成立は、Spec §10の扱い（Fail-Closed）を後続Taskに反映して続行する。F-3の経路ごとの結果で、Task 5の2つの定数を決める（一部の経路のPASSを他の経路へ広げない）。F-2(c)の結果は記録だけ。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `test(integration): v3技術成立性Gateを追加`

### Task 1: 互換評価器

**Files:**

- Create: `src/policy/match.ts`, `test/unit/match.test.ts`
- Modify: `test/unit/support/host-wildcard.ts`（`src/policy/match.ts` の再exportに変更）、およびこれをimportする既存テスト

**Interfaces:**

- Produces:
  - `export type Effect = "allow" | "ask" | "deny"`
  - `export interface Rule { readonly action: string; readonly resource: string; readonly effect: Effect }`（`guard/matrix.ts` の `Rule` と構造互換。matrixはこれをre-exportする）
  - `export function wildcardMatch(input: string, pattern: string, ignoreCase: boolean): boolean`（Host `Wildcard.match` のmirror）
  - `export function actionMatches(rule: Rule, action: string): boolean`（`explicitActions = ["artifact_publish"]` を含む）
  - `export function reachableEffects(rules: readonly Rule[], action: string): ReadonlySet<Effect>`（Host `reachableEffects` のmirror。初期値は `{"ask"}`。規則がない場合はask）
  - `export function mostPermissive(set: ReadonlySet<Effect>): Effect`（allow > ask > deny）
  - `export function strictest(set: ReadonlySet<Effect>): Effect`
  - `export const rankOf: (e: Effect) => 0 | 1 | 2`、`export const isEffect: (v: unknown) => v is Effect`

- [ ] **Step 1:** 失敗するテストを書く。
  - `reachableEffects(rulesFor("read-only"), "edit")` → `{"deny"}`
  - `reachableEffects(rulesFor("implementer"), "read")` → `{"allow","ask"}`
  - `reachableEffects([], "x")` → `{"ask"}`
  - `reachableEffects([{action:"*",resource:"*",effect:"deny"},{action:"nexus_*",resource:"*",effect:"allow"}], "nexus_search")` → `{"allow"}`
  - `actionMatches({action:"*",resource:"*",effect:"allow"}, "artifact_publish")` → `false`
  - 既存の `host-wildcard` テストケースが、すべて `wildcardMatch` で通る。
- [ ] **Step 2:** Run: `bun run test -- test/unit/match.test.ts`。Expected: FAIL（モジュールがない）。
- [ ] **Step 3:** `src/policy/match.ts` を実装する。v2.5.1 `permission/policy.ts` L54–67・L104–112・L155–192と、`util/wildcard.ts` の行番号をコメントに残す。`ignoresCase` は移植しない（action単位の判定に限るため）。
- [ ] **Step 4:** Run: `bun run test`。Expected: 全てPASS。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `feat(policy): Host互換のaction単位評価器を追加`

### Task 2: v3 Schema・組込みProfile・解決

**Files:**

- Create: `src/policy/types.ts`, `src/policy/plain.ts`, `src/policy/builtin.ts`, `src/policy/schema.ts`, `src/policy/resolve.ts`, `test/unit/policy-schema.test.ts`, `test/unit/policy-resolve.test.ts`

**Interfaces:**

- Consumes: Task 1の `Rule`/`Effect`/`isEffect`。`guard/fetch-url.ts` の `isFetchPrefix`/`nativeFetchRules`/`MAX_FETCH_PREFIXES`。`guard/matrix.ts` の `rulesFor`。
- Produces（`types.ts`）:

  ```ts
  export type AgentID = AgentSpec["id"];
  export interface McpBinding { readonly namespace: string; readonly action: string; readonly effect: Effect } // action = 投影したNative action pattern
  export interface AgentPolicy {
    readonly rules: readonly Rule[];          // Nativeへ投影する最終列
    readonly mcp: readonly McpBinding[];      // 解決順（後ろが優先）
    readonly fetchPrefixes: readonly string[];// 空 = 厳格方式なし
    readonly codemodeFetch: "deny" | "rules";
  }
  export interface ResolvedPolicy { readonly agents: Readonly<Record<AgentID, AgentPolicy>>; readonly observe: boolean; readonly source: "default" | "legacy" | "v3"; readonly warnings: readonly string[] }
  ```

- Produces（他）:
  - `builtin.ts`: `export const BUILTIN_PROFILES: ReadonlyMap<string, readonly Rule[]>`。`freedom:v06-base` は、`matrix.ts` の `common` から先頭の `*` denyを除いたもの（`matrix.ts` から `common` をexportする）。
  - `schema.ts`: `export function parsePolicyV3(raw: unknown): { ok: true; policy: ResolvedPolicy } | { ok: false; error: string }`
  - `resolve.ts`:
    - `export function normalizeNamespace(server: string): string`（`[^a-zA-Z0-9_-]`→`_`、`.`→`_`）
    - `export function normalizeToolPattern(tool: string): string`（`[^a-zA-Z0-9_*?-]`→`_`）
    - `export function resolveDocument(doc: PolicyDocument): ResolvedPolicy | string`（`PolicyDocument` は `schema.ts` が作る、検証済みでplainな中間型）
    - `export const HOLD_ACTIONS: readonly string[] = ["freedom_prepare_session"]`
    - `export function holdRules(): readonly Rule[]`

- [ ] **Step 1:** Schemaの失敗テストを書く（`policy-schema.test.ts`）。無効とするもの（`ok:false`）:
  - `version` が3以外
  - 未知キー
  - `profiles` の名前が `freedom:` で始まる
  - `extends` の未知名・循環（`a→b→a`）・深さ9
  - effect `"Allow"`
  - `rules: {}`、`rules: null`
  - `agents` の未知ID
  - `agents` で存在しないprofileを指定
  - `codemode.fetch:"allow"`
  - 正規化で同じ名前になる2つのServer（`a.b` と `a_b`）が同じAgentの解決結果に入る
  - Profile 65個
  - アクセサプロパティ
  - `observe: {}`

  エラー文字列に、入力の任意文字列を含まないこと（`expect(error).not.toContain("<入力値>")`）も確認する。
- [ ] **Step 2:** 解決の失敗テストを書く（`policy-resolve.test.ts`）。
  - Specの§11の例を解決すると、`freedom/kira` の `rules` が `[{*,*,deny}, ...v06-base, ...explore.mcp投影, edit allow, shell ask, todowrite allow, external_directory ask, subagent allow, execute allow, {freedom_prepare_session,*,deny}]` の順になる。
  - `reachableEffects(kira.rules,"edit")` が `{"allow"}`、`"shell"` が `{"ask"}`（Review Focus 2の対照）。
  - 未割当のAgent（`default` なし）は `freedom:v06-read-only`/`implementer` と一致する。
  - `default:"read"` なら、未割当のAgentは `read` を受け取る。
  - `{server:"cf-mcp-portal", tool:"context7_*"}` は、action `cf-mcp-portal_context7_*` に投影される。
  - `webfetch.prefixes` は末尾の `nativeFetchRules` に入り、HOLD規則はさらにその後ろに来る。
  - スカラーは後勝ち、prefixesは重複を排除する。
  - **Review Focus 2:** `extends:["freedom:v06-implementer","x"]` では、`warnings` に固定文言 `"policy: a v0.6 compatibility profile is combined with other profiles; later rules may cancel earlier ones"` が1件入る。
- [ ] **Step 3:** Run: `bun run test -- test/unit/policy-schema.test.ts test/unit/policy-resolve.test.ts`。Expected: FAIL。
- [ ] **Step 4:** `plain.ts` を移設し（`guard/policy.ts` の2関数を移動し、`guard/policy.ts` からはimportする）、`types.ts`、`builtin.ts`、`schema.ts`、`resolve.ts` を実装する。線形化は「深さ優先、親を先、左から、最初の出現を残す」。結果はdeep freezeする。
- [ ] **Step 5:** Run: `bun run test`。Expected: 全てPASS。
- [ ] **Step 6: Commit**（別途のCommit承認がある場合のみ） `feat(policy): v3 Profile設定の解析と解決を追加`

### Task 3: 旧設定アダプタとv0.6.0 oracle（本番の経路は変えない）

F-003の切替境界: Task 3〜5では、本番の経路（`options.ts`・`server.ts`・Registry・Guard）は旧エンジンのまま動かす。新しい部品は、テストからだけ呼ぶ。v3の `ResolvedPolicy` から旧Capabilityモデルへの逆変換アダプタは作らない。

**Files:**

- Create: `src/policy/legacy.ts`, `test/support/v06-oracle/{capabilities,policy,resolver}.ts`（v0.6.0の凍結コピー。import先だけを書き換える。テスト専用で、製品からimportしない）, `test/unit/legacy-golden.test.ts`
- 変更しない: `src/guard/policy.ts`・`src/guard/capabilities.ts`・`src/guard/matrix.ts`・`src/guard/fetch-url.ts`（Task 6まで本番で使い続ける）

**Interfaces:**

- Consumes: Task 2の型、`plain.ts`、既存の `parsePermissionPolicy`/`rulesForAgent`/`fetchAllowFor`（`src/guard/policy.ts`。この時点ではimportして包むだけで、移設しない）
- Produces: `export function parseLegacyPermissions(raw: unknown): { ok: true; policy: ResolvedPolicy } | { ok: false; error: string }`（`raw===undefined` なら `source:"default"`、それ以外は `"legacy"`。`AgentPolicy.rules` は、`rulesForAgent(spec, oldPolicy)` と同一の列。`fetchPrefixes` は、Ericaの `enable` から取る。`codemodeFetch:"deny"`。`mcp:[]`）

- [ ] **Step 1:** goldenテストを書く。v0.6.0のUnitテストにある有効な `permissions` の例をすべて列挙し（`test/unit/policy.test.ts` から収集。少なくとも、未指定・`{}`・`agents:{}`・Kira edit ask・Andrew skill deny・observe true・Erica enable 2 prefix）、全8 Agentについて `parseLegacyPermissions(x).policy.agents[id].rules` が `oracle.rulesForAgent(spec, oracle.parsePermissionPolicy(x).policy)` と `toEqual` であることを確認する。無効な例は、oracleとエラー文言まで一致すること。旧設定の全Agentで、`execute` の到達可能effectが `{"deny"}` であること（§8.2の「Code Modeが実効的に禁止」の静的な前提）。
- [ ] **Step 2:** Run: `bun run test -- test/unit/legacy-golden.test.ts`。Expected: FAIL。
- [ ] **Step 3:** `legacy.ts` を実装する（既存の解析を呼び、出力だけを変換する）。
- [ ] **Step 4:** Run: `bun run test && bun run typecheck`。Expected: 全てPASS。本番の経路が変わっていないこと（既存Unitテストが無変更で通ること）を確認する。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `refactor(policy): 旧permissions設定を共通の解決済みPolicyへ変換するアダプタを追加`

### Task 4: Options・Registry・Integrityの新しいインターフェース（未接続）

**Files:**

- Modify: `src/options.ts`, `src/agents/register.ts`, `src/agents/integrity.ts`, `test/unit/options.test.ts`, `test/unit/register.test.ts`, `test/unit/integrity.test.ts`

**Interfaces:**

- Consumes: `parsePolicyV3`、`parseLegacyPermissions`、`ResolvedPolicy`
- Produces（Task 6で本番に接続する。この時点では既存の公開関数・`ParsedOptions` の形を変えない）:
  - `export function parsePolicyOptions(raw: Record<string, unknown>): { ok: true; policy: ResolvedPolicy } | { ok: false; error: string }`（`options.ts`。`policy` と `permissions` の相互排他と、どちらか一方の解析）
  - `export function projectAgentRules(policy: ResolvedPolicy, id: AgentID): readonly Rule[]`（`register.ts`。Nativeへ投影する列）
  - `checkIntegrity(spec, view, expected: readonly Rule[])`、`hasFreedomTrace(spec, view, expected: readonly Rule[])`（期待するprefixを引数で受け取る）。既存の呼出し元は、Task 6までは `rulesFor(role)` を `expected` に渡す（旧データを新しい引数へ渡すだけで、v3から旧モデルへの逆変換ではない）。

- [ ] **Step 1:** テストを書く。
  - `policy` と `permissions` の併存は `ok:false`、エラーは `"invalid options: permissions and policy cannot be combined"`。
  - `policy` のアクセサは無効。
  - 有効な `policy` で、`warnings` が結果に含まれる。
  - `projectAgentRules` が `AgentPolicy.rules` と一致する。
  - Profileがrole規則で始まらない場合も、integrityが `MATCH` になる（例: `freedom:none` のAgent）。
  - Host側で末尾に規則が追加された場合も `MATCH`。
- [ ] **Step 2:** Run: `bun run test`。Expected: 新しいテストがFAIL。
- [ ] **Step 3:** 実装する。`server.ts` と既存の `parseOptions` の戻り値は変更しない。
- [ ] **Step 4:** Run: `bun run test && bun run typecheck`。Expected: PASS（本番は旧エンジンのまま）。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `feat(options): v3 policy設定の解析と投影のインターフェースを追加`

### Task 5: 新しい判定契約（evaluate/execute.before、F-001、F-002。未接続）

**Files:**

- Create: `src/guard/decide.ts`（純粋な判定。I/Oなし）, `src/guard/gates.ts`, `test/unit/decide-evaluate.test.ts`, `test/unit/decide-tool.test.ts`, `test/unit/decide-differential.test.ts`
- 変更しない: `src/guard/resolver.ts`・`src/guard/guard.ts`（Task 6で切り替える）

**Interfaces:**

- Consumes: `AgentPolicy`、`reachableEffects`/`mostPermissive`、`fetchURLAllowed`、`HOLD_ACTIONS`、`normalizeNamespace`
- Produces:

  ```ts
  export type Reason = "HOLD" | "ASK_UNAVAILABLE" | "PROFILE_DENY" | "PROFILE_CEILING" | "MCP_PROFILE_DENY" | "MCP_RULE_CONFLICT" | "MCP_IDENTITY_MISMATCH" | "MCP_IDENTITY_UNAVAILABLE"
    | "CODEMODE_FETCH_DENIED" | "RESOURCE_NOT_ALLOWED" | "ASK_NOT_SUPPORTED" | "AGENT_UNVERIFIED" | "UNIDENTIFIED" | "UNKNOWN_EFFECT"
    | "NATIVE_UNCHANGED" | "NOT_MANAGED" | "NATIVE_REQUIRED";
  export type KeyClass = "NATIVE_ASSERTING" | "NON_ASSERTING" | "MCP" | "CODEMODE_FETCH" | "HOLD";
  export interface Decision { stage; agent; key_class: KeyClass | null; native_received: Effect | null; freedom_decision: Effect | null; reason: Reason; disposition: Disposition; final_host_effect: "UNKNOWN" }
  export type WebfetchPath = "DIRECT" | "CODEMODE_TOOL";
  export interface WebfetchSourceView { readonly sourceId?: string; readonly hasMethod: boolean; readonly sessionID?: string; readonly agent?: AgentID }
  export interface EvaluateInput { action: unknown; received: unknown; resources?: unknown; webfetch?: WebfetchSourceView }
  export function decideEvaluate(subject: DecisionSubject, input: EvaluateInput, agent: AgentPolicy | undefined, ledger: WebfetchLedger): Decision
  export function decideTool(subject: DecisionSubject, tool: unknown, info: ToolInfoView, call: { codemode: unknown }, agent: AgentPolicy | undefined): Decision
  export function executeEffectivelyProhibited(agent: AgentPolicy): boolean // mostPermissive(reachableEffects(agent.rules, "execute")) === "deny"
  export function webfetchIsNormal(agent: AgentPolicy, view: WebfetchSourceView | undefined, ledger: WebfetchLedger): boolean // Spec §8.2の判定手順
  export function resolveMcp(key: string, namespace: string | undefined, agent: AgentPolicy): { kind: "NOT_MCP" } | { kind: "BLOCK"; reason: "MCP_IDENTITY_UNAVAILABLE" | "MCP_IDENTITY_MISMATCH" | "MCP_PROFILE_DENY" | "MCP_RULE_CONFLICT" } | { kind: "NATIVE"; ownEffect: Effect }
  export function permissionKey(tool: string, info: ToolInfoView): string // info.permission ?? COMPAT[tool] ?? tool。COMPAT = { write: "edit", patch: "edit" }
  export class WebfetchLedger { record(sessionID: string, callID: string, value: { agent: AgentID; path: WebfetchPath }): void; get(sessionID: string, callID: string): { agent: AgentID; path: WebfetchPath } | undefined } // 上限1024件、FIFO。WebFetch専用
  export const ASSERTING_TOOLS: ReadonlySet<string> // ["read","glob","grep","edit","write","patch","shell","webfetch","websearch","skill","question","subagent","todowrite"]。出典 `tool/plugin/*.ts` をコメントに残す
  export interface ToolInfoView { readonly namespace?: string; readonly permission?: string }
  export function readToolInfo(info: unknown): ToolInfoView // アクセサを実行しない。options もown dataのときだけ読む
  ```

  - `gates.ts`（`G3_CONFIRMED` と同じ方式。Task 0の証跡でその経路がPASSのときだけ書き換える）: `export const WEBFETCH_DIRECT_SOURCE_CONFIRMED = false as boolean;`、`export const WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED = false as boolean;` の2つだけ。MCP用の確認定数・Ledgerは作らない（F-001）。
  - `resolveMcp` はSpec §6.2の固定表どおり。ownEffect askかつnativeEffect allowは常に `MCP_RULE_CONFLICT`。`nativeEffect` は `mostPermissive(reachableEffects(agent.rules, key))`。
  - Decisionの観測ログは、Spec §13のログ契約（固定語彙だけ、設定文字列・URL・Tool入力・Credentialなし、`final_host_effect:"UNKNOWN"`、ログ失敗で判定を緩めない）に従う形で、Task 6が出力する。

- [ ] **Step 1:** evaluateのテストを書く（Spec §5.2の手順1〜7を、それぞれ1件以上）。
  - HOLD action → deny/`HOLD`。
  - `freedom:v06-read-only` のAgentで、Hostがwebsearch allowを渡す → deny/`PROFILE_CEILING`（G-f。Global規則による拡大の阻止）。
  - Kira（`implementer`）のshellでallowを受け取る → ask/`PROFILE_CEILING`。
  - Profileで `websearch allow` のAgent → 変更なし。
  - **S-03 保証範囲の固定:** Profileで `read` を `src/*` だけallow（他はdeny）にしたAgentに、Hostが `read`、resource `/etc/hosts` でallowを渡した場合 → 変更なし（NATIVE_UNCHANGED）。コメントでSpec §5.2の4・§15を参照する。
  - 受け取ったdeny/askは緩和しない。未知effect → deny。
  - `fetchPrefixes` があり、Prefix外 → deny/`RESOURCE_NOT_ALLOWED`。ask → deny/`ASK_NOT_SUPPORTED`。`registryVerified` が `false` → `AGENT_UNVERIFIED`。不正URL → deny。
- [ ] **Step 2:** F-002（WebFetch経路）のテストを書く。定数はテスト内のモジュール差替えでtrue/falseの両方を検証する。
  - 旧設定Erica（execute実効禁止）: 許可URLで `source` 欠落 → 通常のWebFetchとして判定し、変更なし（allowのまま）。許可URLの直接呼出し → 変更なし。Code Mode経由のresearch.fetch（execute.before）→ 拒否（`decideTool`）。`registryVerified=false` → `AGENT_UNVERIFIED`。厳格Prefix外のURL → `RESOURCE_NOT_ALLOWED`。Prefix外へのredirect hop → deny。Native deny/askを受け取ったら緩めない。
  - execute deny（v3 Profile）＋通常のWebFetch → 通常どおり判定（source相関を使わない）。
  - execute allow＋直接のWebFetch Tool（Ledgerに `DIRECT` の記録、Session・Agent一致、`method` なし）→ `WEBFETCH_DIRECT_SOURCE_CONFIRMED` がtrueなら通常判定、falseなら `codemode.fetch` に従う（既定deny/`CODEMODE_FETCH_DENIED`）。
  - execute allow＋`source` 欠落 → `codemode.fetch` に従う（通常のWebFetchと推定しない）。
  - execute allow＋Code Mode内のWebFetch Tool（Ledgerに `CODEMODE_TOOL`）→ `WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED` に従う。一方の定数のtrueが、他方の経路を通常扱いにしない。
  - Code Mode直接fetch: GET（Ledgerにない `source.id`）、POST（`metadata.method:"POST"`、Ledgerにあっても）、redirect hop → `codemode.fetch:"deny"` でdeny、`"rules"` で変更なし（Prefixがあれば検査する）。
  - Ledger: 1025件目で最古を破棄し、破棄されたIDのhop → `codemode.fetch` に従う。Session不一致・Agent不一致 → 同じ。どのLedger異常でもdenyがallowに変わらない。
  - **Review Focus 5:** sourceがなくmetadataに `method` もない `webfetch` は、execute実効禁止のAgentでは通常のWebFetchとして判定され（厳格Prefixの検査あり）、execute allowのAgentでは `codemode.fetch` に従う。
- [ ] **Step 3:** execute.beforeのテストを書く（Spec §5.2 execute.beforeの手順1〜6、§5.3）。
  - `freedom_prepare_session` → BLOCK/`HOLD`。
  - `permissionKey`: `info.permission` があればそれ。`info` 欠落で `write`・`patch` → `edit`。それ以外はTool名。
  - `freedom:v06-read-only` でedit → BLOCK/`PROFILE_DENY`。
  - assertするTool（`shell`、ask）→ REQUIRE_NATIVE。
  - assertしないTool（`opencode_session_search`）で、到達可能集合 `{ask}` → BLOCK/`ASK_UNAVAILABLE`、`{allow}` → 通す、`{allow,deny}` → BLOCK。
  - `execute` で、`{ask}` → BLOCK、`{deny}` → BLOCK、`{allow}` → 通す。`codemode:true` でも同じ判定になる。Unidentified → BLOCK。
- [ ] **Step 4:** F-001（MCP）のテストを書く（`resolveMcp`。Server `a` はTool `b_c`、Server `a_b` はTool `c` で、どちらもkey `a_b_c`）。
  - a deny / a_b allow: namespace `a` → BLOCK/`MCP_PROFILE_DENY`。namespace `a_b` → ownEffect allow。Native側で `a_b_*` のallowが後ならNATIVE、`a_*` のdenyが後ならnativeEffect denyで拒否（解除しない）。
  - a allow / a_b deny: namespace `a_b` → BLOCK/`MCP_PROFILE_DENY`。namespace `a` → Native側のdenyが勝てば拒否（解除しない）。
  - a ask / a_b allow、namespace `a` → BLOCK/`MCP_RULE_CONFLICT`（常に）。
  - a allow / a_b ask、namespace `a_b` → nativeEffectがallowならBLOCK/`MCP_RULE_CONFLICT`、askならNATIVE（ownEffect ask）。
  - 規則の記述順を入れ替えた各ケースで、表どおりの結果になる。
  - namespace欠落 → `MCP_IDENTITY_UNAVAILABLE`。namespaceの不一致（`a` 向けの規則にnamespace `a_b`・tool `a_b_c`）→ `MCP_IDENTITY_MISMATCH`。namespace `opencode.session` の組込みToolは `NOT_MCP`。
  - 正規化衝突（`a.b` と `a_b` を同じAgentに設定）→ Task 2のSchemaで設定全体が無効（ここではTask 2のテストを参照する）。
  - 委譲したask（ownEffect ask、nativeEffect ask）に対して、Hostが追加したallowをevaluateで受け取ったら、G-fの上限でaskに戻る（Hostが追加した規則でaskがallowにならない）。
  - `rules` の平坦な名前 `nexus_*` だけで `ask` にしたMCP Tool → BLOCK/`ASK_UNAVAILABLE`。
  - 成功対照: 接頭辞の重ならない新規Server `fixture`（`{server:"fixture",tool:"*",effect:"allow"}`）、namespace `fixture`、key `fixture_echo` → NATIVE（ownEffect allow）。製品コードにServer名を持たない（テスト内の設定だけで成立する）。
  - **Review Focus 3:** Server `cf-mcp-portal.personal` → namespace `cf-mcp-portal_personal` が、Hostの `effectiveName` 規則と往復一致し、許可される。
- [ ] **Step 5:** 差分テストを書く（`decide-differential.test.ts`）。旧設定の代表入力（Task 3の設定例 × 8 Agent）について、(a) evaluate: action `read, glob, grep, edit, shell, question, skill, webfetch, websearch, execute, subagent, external_directory, nexus_x` × received 3値＋未知値 × Identity 4状態 × Ericaのfetch URL 5種、(b) execute.before: Tool `read, glob, grep, edit, write, patch, shell, question, skill, webfetch, websearch, execute, subagent, unknown_tool, opencode_session_search` × codemode 2値 × `info` あり/なし。`freedom_decision`・`disposition`・BLOCKかどうかが、oracleの `resolveEvaluate`/`resolveTool` と一致すること。不一致を許すのは、HOLDなど理由をコメントで列挙したものだけ（0件を目標とする）。
- [ ] **Step 6:** Run: `bun run test`。Expected: 新しいテストがFAIL。
- [ ] **Step 7:** `decide.ts`・`gates.ts` を実装する。Guardのメッセージ契約（`Freedom: freedom/kira requires approval for shell` など）を、Decisionから同じ文言で作れること。
- [ ] **Step 8:** Run: `bun run test && bun run typecheck`。Expected: PASS（本番は旧エンジンのまま）。
- [ ] **Step 9: Commit**（別途のCommit承認がある場合のみ） `feat(guard): Profile由来の新しい判定契約を追加`

### Task 6: 一括切替（Options・Registry・Guard・server.tsを同じsnapshotへ）

**Files:**

- Modify: `src/options.ts`（`ParsedOptions.permissions` を `ParsedOptions.policy: ResolvedPolicy` に置換）, `src/agents/register.ts:306-321`, `src/agents/integrity.ts`, `src/server.ts`（同じ `ResolvedPolicy` snapshotをRegistryとGuardに渡す。観測ログを新しいDecisionの語彙へ）, `src/guard/guard.ts`（`decide.ts` と `WebfetchLedger` を使う）, `src/native.ts`（`ExecuteBeforeEvent` に `readonly info?: unknown`）, `src/policy/legacy.ts`（`guard/policy.ts` の解析ロジックを移設）, `src/guard/matrix.ts`（旧エンジン専用の `ceilingFor` 等の参照を除く。`rulesFor` は組込みProfileの定義源として残す）, 関連する `test/unit/*.test.ts`
- Delete: `src/guard/capabilities.ts`, `src/guard/policy.ts`, `src/guard/resolver.ts`（すべての参照が新しい経路へ移った後。`capabilities.test.ts`/`policy.test.ts`/`resolver.test.ts` は、oracleを対象に残すか、golden・差分テストで置き換える）
- Create: `test/unit/guard-cutover.test.ts`

**Interfaces:**

- Consumes: Task 3〜5の全Produces
- Produces: 本番の経路が `ResolvedPolicy` の1つのsnapshotだけを参照する状態。旧エンジン（Capability ceiling・`ownerEffect`・`max` 合成）への参照が `src/` に残らない。

- [ ] **Step 1:** テストを書く。
  - Options: `policy`/`permissions` の併存は `ok:false`。有効な `policy` で `warnings` がsetupログに出る。
  - Registryが投影した `permissions` が `AgentPolicy.rules` と一致し、IntegrityがそのsnapshotでMATCHになる。
  - Guard（wired）: execute.beforeで `tool==="webfetch"` の呼出しだけがLedgerに記録され、MCP Toolは記録されない。evaluateの `webfetch` がTask 5の経路判定どおりに決まる。
  - **write/patchの互換:** `info` が欠落したexecute.beforeで、旧設定Kiraの `write`/`patch` が許可、read-only系Agentの `write`/`patch` が拒否される（v0.6.0と同じ）。
  - **F-001（wired）:** Task 5 Step 4の衝突表の各ケースを、Guard経由で同じ結果になることを確認する（Ledger・source相関に依存しない）。
  - 観測ログ: `observe:true` で、出力がSpec §13の固定語彙だけであり、設定由来の文字列・URL・Tool入力を含まず、`final_host_effect` が `"UNKNOWN"` であること。ログの出力関数が例外を投げても、判定済みのdeny/askが維持されること。
  - **Review Focus 1（F-1(b)が「衝突する」と出た場合のみ）:** 衝突による撤去のログが固定文言 `"freedom/<id> collided with an existing agent definition (an OpenCode agents entry for a Freedom agent is not supported; configure it through the Freedom policy option)"` になる。`<id>` はCatalogの固定IDだけ。
  - 静的確認: `src/` に `capabilities`・`ownerEffect`・`ceilingFor`・`parsePermissionPolicy`（`legacy.ts` 内を除く）への参照がない。
- [ ] **Step 2:** Run: `bun run test`。Expected: 新しいテストがFAIL。
- [ ] **Step 3:** 切り替える。旧エンジンのファイルは、参照が0件になってから削除する。
- [ ] **Step 4:** Run: `bun run test && bun run typecheck && bun run build`。Expected: PASS。golden（Task 3）・差分（Task 5）・既存Unitテスト（置換分を除く）がすべて通る。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `feat(guard): 解決済みPolicyへ一括切替し旧Capabilityエンジンを撤去`

### Task 7: Agent Promptから権限の記述を除く

**Files:**

- Modify: `src/agents/specs/{kira,andrew,meyrin,lacus,cagalli,athrun,mu,erica}.ts`（revisionを+1）, `test/unit/integrity.test.ts`, `test/unit/register.test.ts`, `test/integration/acceptance.test.ts` の `REVISIONS`

**Interfaces:**

- Consumes/Produces: `AgentSpec`（型は変更しない）

- [ ] **Step 1:** テストを書く。8 Specのsystemのいずれにも、`/never (modify files|run shell|search the web|use MCP|fetch)/i` が含まれない。各Specに、共通の原則文 `"Use only the tools available to you in this session, and never work around a permission restriction."` が含まれる。役割・品質・出力形式の段落と、安全上の一般原則（権限外の操作を回避しない、承認を代行しない等）は変更しない（スナップショットで、権限の記述を除いた行と原則文の追加だけの差分であることを確認する）。Promptの変更は権限の互換性とは別のもので、旧設定の権限等価性（Task 3/5/6）には影響しない。
- [ ] **Step 2:** Run: `bun run test`。Expected: FAIL。
- [ ] **Step 3:** Promptを編集する。
- [ ] **Step 4:** Run: `bun run test`。Expected: PASS。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `refactor(agents): Promptを役割のみの記述にしProfileと分離`

### Task 8: 代表経路の統合受入（AC-01〜AC-09）

**Files:**

- Create: `test/integration/v3-acceptance.test.ts`
- Modify: `test/integration/harness/start.ts`（v3の設定を書き出すhelper `writeFreedomPolicy(root, policy)` を追加する。既存のshellスクリプトは変更しない）

**Interfaces:**

- Consumes: Task 0のFixture MCP、既存のMock LLM/Web/runner、テスト専用Observer
- Produces: なし（受入の証跡は、`docs/superpowers/evidence/2026-12-16-v3-acceptance.md` に記録する）

- [ ] **Step 1:** 受入テストを書く（`describe.skipIf(!ENABLED)`）。各ケースで、入力・実行主体・期待effect・Toolの結果・副作用（`$ROOT/tmp/note` の有無）を記録する。
  - `ac01-new-mcp-config-only`: 同じFreedomのbuildのまま、設定AではFixture MCPなし、設定Bでは `fixture` Serverと `mcp:[{server:"fixture",tool:"echo",effect:"allow"}]`。Bで `echo` が成功し、`write_note` は拒否され、副作用がない。identityの観測に `MCP` と `NATIVE_REQUIRED` が出る。
  - `ac02-profile-switch-primary-and-child`: Meyrinを `read` から `explore` に切り替え、Primary SessionとNative subagentのChild Sessionの両方で、`fixture_echo` が拒否から成功に変わる。
  - `ac03-legacy-unchanged`: 既存の `acceptance.test.ts` 全体をskipなしでPASS（別プロセスで実行し、件数を記録する）。旧WebFetch互換（F-002）: 旧設定Ericaの許可URLへの直接WebFetchが成功し、Web Mockに届く。Code Mode経由のresearch.fetchは拒否され、Mockに届かない。厳格Prefix外のURLと、Prefix外へのredirectは拒否される。拒否時のエラー結果がv0.6.0と同等。
  - `ac04-invalid-registers-nothing`: 循環と、`permissions`＋`policy` の併存で、Agentが0件。
  - `ac05-non-asserting-ask-blocked`: `opencode_session_search` がaskなら拒否、allowなら成功。`shell` のaskがNative pendingになる（対話Mock）。
  - `ac06-mcp-identity`: `fixture.v3` と `fixture` を登録し、`{server:"fixture",tool:"*"}` だけを許可。`fixture_v3_echo` が `MCP_IDENTITY_MISMATCH` で拒否される。さらに、Spec §6.2の衝突表（Server `a`/`a_b` のFixture。a deny/a_b allow、a allow/a_b deny、a ask/a_b allow、a allow/a_b ask）で、表どおりに決まり（ask対allowは常に `MCP_RULE_CONFLICT`）、対象Serverのdeny/askが緩和されず、副作用（`write_note`）が起きないことを確認する。成功対照として、`fixture` の `echo` が成功する。
  - `ac07-codemode`: execute deny（v3 Profile）→ `execute` Toolが本体実行前に拒否され、スクリプトの副作用が出ない（「実効的に禁止」の再確認。PASSまで、v3 Profileについて実効的に禁止と報告しない）。execute deny＋通常のWebFetch → 規則どおり成功。execute allow＋`write_note` deny → 内部で拒否。Code Modeの `fetch`（GET・POST・redirect）が既定でdenyとなり、Web Mockにリクエストが届かない。`codemode.fetch:"rules"`＋`webfetch https://mock.test/*` allowで成功。厳格Prefix外へのredirectは拒否。execute allowのAgentで、通常のWebFetch Tool（直接）とCode Mode内のWebFetch Toolは、それぞれ `WEBFETCH_DIRECT_SOURCE_CONFIRMED`・`WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED` がtrueなら規則どおり、falseなら `codemode.fetch`（既定deny）になることを、その時点の定数値に応じて確認する。同じAgentのCode Mode内の `read` は成功する（他のToolを止めない）。`opencode:` URLは、`shell` の `opencode *` deny規則で拒否される。
  - `ac08-hold`: Profileで `{"action":"freedom_prepare_session","resource":"*","effect":"allow"}` を書いても、Tool未登録かつevaluateでdeny。`G3_CONFIRMED===false`。
  - `ac09-agent-scenarios`: Spec §11の設定（Server名はFixtureに置き換え）で、8 Agentそれぞれについて、成功1件と拒否1件。
- [ ] **Step 2:** Run: `FREEDOM_INTEGRATION=1 bun run test:integration`。Expected: 全件が実行され（skipなし）、PASSする。FAILの場合は、Task 0〜7の該当箇所を直す。Hostの制約による不成立は、Spec §10/§17に従ってBLOCKEDと記録する。
- [ ] **Step 3:** 証跡ファイルを書く（PASS/FAIL/UNKNOWNと未実行を区別する）。
- [ ] **Step 4: Commit**（別途のCommit承認がある場合のみ） `test(integration): v3代表経路の受入テストを追加`

### Task 9: 文書・Package検証

**Files:**

- Create: `docs/permission-v3.md`
- Modify: `README.md`（Purpose/Install/Usage節のv3要約、リンク、保証範囲。v0.6の記述は「旧設定」として残す）

- [ ] **Step 1:** `docs/permission-v3.md` を書く。
  - Schema（Spec §3）
  - 組込みProfile
  - 解決順
  - 旧設定との対応表と、等価なv3例（Kira edit ask、Erica fetch）
  - ロールバック
  - 8 Agentの設定例（Spec §11）
  - MCP/Portalの書き方とidentityの限界
  - WebFetchの2方式
  - Code Mode（`execute`/fetch/再開と適用時点、取消し手順）
  - dotfiles-aiの差分例（Spec §12。Personal/Workは記載しない）
  - 保証範囲の表（Spec §15）。「action単位の上限はresource単位の認可ではない」こと、Freedomがresource/Server単位で追加強制するのは厳格URL Prefixと `mcp` 規則のServer別解決だけであることを明記する（S-03）。MCPの接頭辞が重ならないServer名の推奨（S-01）、Code Modeを許可するProfileでの `shell` `opencode *` の明示的なdeny/ask（S-02。Ownerが選ぶ設定で製品の固定denyではないこと、`opencode:` URLがshell認可を通ること、askは非対話実行と保存承認の影響を受けること）も書く
  - MCPの衝突表（ask対allowは常に拒否。F-001）と、WebFetchの6経路・確認定数（F-002）
  - 観測ログの契約（固定語彙、設定文字列・URL・Credentialを出さない、`final_host_effect:"UNKNOWN"`、ログ失敗で判定を緩めない）
  - Gateの結果（Task 0）

  `markdownlint-cli2` を通す。
- [ ] **Step 2:** Run: `bun run typecheck && bun run test && bun run build && scripts/verify-release-package.sh`。Expected: すべて成功。tgzに `dist/policy/*.js`/`.d.ts` が含まれ、`src`/`test` を含まない。SHA-256を証跡に記録する。
- [ ] **Step 3:** Run: `npx markdownlint-cli2 README.md docs/permission-v3.md docs/superpowers/specs/2026-12-16-permission-architecture-v3-design.md docs/superpowers/plans/2026-12-16-permission-architecture-v3.md`。Expected: エラー0。
- [ ] **Step 4: Commit**（別途のCommit承認がある場合のみ） `docs: Permission Architecture v3の設定ガイドを追加`

## 停止条件

- Task 0またはTask 8でF-4がFAIL（拒否Fixtureの拒否後に本体実行、未承認の副作用）の場合は、停止してOwnerに報告する。UNKNOWN/BLOCKED/NOT_RUNは、静的作業を続け、該当Runtime経路を受入未成立として記録する（Spec §10.1）。F-1〜F-3の不成立は、Spec §10の扱い（Fail-Closed）で続行する。
- 固定Toolchain（Bun 1.4.5）または既存の安全な隔離環境が使えない場合、Runtimeを伴う試験はBLOCKEDとする。Toolchain例外は引き継がない。
- 実装・受入の途中で、**実際の権限逸脱、または未承認の副作用**（Fixtureの `write_note` や、Mockへの想定外の送信など）を観測した場合は、その時点で停止してOwnerに報告する。
- 安全な実行環境（Global Constraintsの隔離条件）が確保できない場合、Runtimeを伴うTask 0/8はBLOCKEDとし、安全に独立して実施できる静的検証・実装（Task 1〜7、9の文書）は続ける。
- 採択事項の重大な変更が必要になった場合は、停止してOwnerの判断を求める。
- 各Taskの完了時に、テストが通らない状態のまま次のTaskへ進まない。限定的な未成立経路はFail-Closedとし、無関係な作業までは止めない。
- 同じ全Integration・Buildを、証拠を増やすためだけに繰り返さない。Package検証は公式の `scripts/verify-release-package.sh` に含まれる検証を再利用する。
- Task 9の完了で終了する。Push/PR/版更新/Release/dotfiles-aiの反映/実利用は、別承認。後続Taskは自動開始しない。
- 本計画のTask 8（v3統合受入）は、旧ロードマップのTask 8（HOLD中）とは別物である。
- Task 3〜5の間は本番の経路を旧エンジンのまま保ち、Task 6でだけ切り替える。v3から旧Capabilityモデルへの逆変換アダプタは作らない（F-003）。
