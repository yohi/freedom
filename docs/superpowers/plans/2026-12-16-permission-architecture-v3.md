# Freedom Permission Architecture v3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Owner採択: Native方式) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owner設定のPermission Profile（継承・既定・割当・Override）を全8 AgentのNative Permission規則へ投影し、Web/MCP/Portal/Code Modeを、Freedomのコード変更なしで設定だけで扱えるようにする。

**Architecture:** `src/policy/` が、v3設定と旧 `permissions` の両方を1つの `ResolvedPolicy`（Agentごとの解決済み規則）へ変換する。Registryはその規則をNativeへ投影し、Guardは固定HOLD、action単位の上限、assertしないTool、MCP identity、厳格fetch、Code Mode fetchだけを付加する。Host評価器は公開されていないため、action単位の互換評価器だけを製品に移植する。

**Tech Stack:** Bun 1.4.5, TypeScript 7.0.2, Vitest 5.1.2, @types/node 26.6.12, @opencode/plugin 2.5.1, OpenCode v2.5.1 Linux x64.

**Spec:** `docs/superpowers/specs/2026-12-16-permission-architecture-v3-design.md`（R0.2.0。S-01〜S-04の限定補正を含む）

**Baseline:** `yohi/freedom` v0.6.0 / `d0cfa2b0d0c00fed2a9ce63c3ddde592eea16b69`

**Status:** PLAN_ADOPTED（Task 0〜9を2026-12-16にOwnerが基本採択）/ IMPLEMENTATION_NOT_AUTHORIZED。S-01〜S-04を反映済み（文書のみ。Gate・テストはすべてNOT_RUN）。

## Global Constraints

- 実装の開始はHuman Ownerの承認後とする。作業はブランチ `feature/permission-v3`（実装承認後に作成）で行い、masterへの直接Commitはしない。**各Taskの「Commit」ステップは、実装開始の承認とは別に、Commitについての明示的なOwner承認を得てから行う。** 承認がない場合は、変更を作業ツリーに保持して次のStepへ進む。Commitメッセージは日本語のConventional Commitsとする。Push/PR/Release/版更新・dotfiles-ai/Portalの変更・通常環境でのCode Mode有効化は、いずれも別承認。
- 依存・lockfile・Workflow・Release script・Hostは変更しない。新しいnpm依存は追加しない。Fixture MCPは、Python標準ライブラリだけで書く。
- 公開Plugin APIだけを使う。Fork、Monkey Patch、Host内部APIへの依存はしない。Host v2.5.1のソースは観測根拠に使うだけで、importしない。
- 固定HOLD: `freedom_prepare_session` は未登録かつdeny、Session Preparation/Handoff/Task 8は未実装、`G3_CONFIRMED=false`、G3 FAIL/HOLD。`allowedDirectories` は検証のみで、効果はない。
- 無効な設定では、Agent/Guardを1つも登録しない（部分適用やsilent fallbackはしない）。エラー・ログに、任意の設定文字列を含めない。
- `policy` と `permissions` の併存は無効。`policy` がなければ、v0.6.0と同じ投影・同じ判定結果になる。
- Freedomは、受け取ったdeny/askを緩和しない。最終的なHostの判定は常に `final_host_effect:"UNKNOWN"` とする。
- Integrationは既存の隔離Harness（`test/integration/harness/runner.sh`、固定Host tarball SHA-256 `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def`、専用root・Cache・TMPDIR、`env -i`）だけで行う。事前に、容量・inode・quota・書込み可否を確認する（過去にEDQUOTでファイルが破損したため）。信頼済みの依存・実行資材だけを使う。外部ネットワークは遮断し、通信はloopbackのMockだけにする（`env -i` だけを隔離の証拠にしない）。実Credential、実データ、実LLM、通常Socketは使わない。通常環境の設定・CA・DNS・proxyは変更しない。起動したfixtureプロセスは、停止したことを確認する。Cacheの欠損・破損、または隔離条件の不成立はBLOCKEDとし、静的検証と実装は継続する。
- 結果は、未実行・観測不足（UNKNOWN）・実際のFAILを区別して報告する。Findingゼロを完了条件にしない。

## Review Focus

1. **Ownerが既存のOpenCode設定に `agents["freedom/kira"]` を書いている場合:** v3では衝突で撤去される見込みがある（Spec H-13/H-14）。Ownerは黙ってAgentを失うのではなく、理由の分かるログを期待する。→ Task 0（F-1）で実測する。成立した場合は、Task 4で固定のログ文言を出すテストを追加する。
2. **`extends` に `freedom:v06-implementer` と他のProfileを混ぜた場合:** 末尾のdeny群が許可を打ち消し、Ownerの意図と違う権限になる。→ Task 2で、設定は有効のまま固定の警告を1行出すテストを追加する。
3. **MCP Server名に `.`、大文字、記号を含む場合**（例: `cf-mcp-portal.personal`）: 正規化後の名前でNativeとGuardが一致しないと、正しい設定でも拒否される。→ Task 6で、正規化した名前の往復一致テストを追加する。
4. **effectの大文字表記や、`rules` を配列でなくobjectで書くなどの入力ミス:** 許可に化けず、設定全体が無効になることを期待する。→ Task 2で、`"Allow"`、`{}`、`null` を無効とするテストを追加する。
5. **sourceがなく、metadataに `method` もない `webfetch` evaluate**（Code Mode判定がどちらも外れる場合）: 通常のWebFetchとして扱われ、厳格Prefixがあれば、それでも検査されることを期待する。→ Task 5でテストを追加する。

---

## File Map

| Path | 責務 |
| --- | --- |
| `src/policy/match.ts` | Create: Host互換のWildcard、action照合、到達可能effect集合 |
| `src/policy/builtin.ts` | Create: 組込みProfile（`freedom:v06-base`、`freedom:v06-implementer`、`freedom:v06-read-only`、`freedom:none`） |
| `src/policy/types.ts` | Create: `ResolvedPolicy`/`AgentPolicy`/`McpBinding` 型 |
| `src/policy/schema.ts` | Create: v3 `policy` の厳格解析 |
| `src/policy/resolve.ts` | Create: 継承の線形化、Override、§3.3の組立て、MCPの投影 |
| `src/policy/legacy.ts` | Create: 旧 `permissions` の解析（現 `guard/policy.ts` から移設）から `ResolvedPolicy` への変換 |
| `src/policy/plain.ts` | Create: `plainEntries`/`plainStringArray`（現 `guard/policy.ts` から移設、共用） |
| `src/options.ts` | Modify: `policy` キーと相互排他 |
| `src/agents/register.ts` | Modify: `AgentPolicy.rules` を投影 |
| `src/agents/integrity.ts` | Modify: 期待するprefixを投影規則に |
| `src/guard/resolver.ts` | Rewrite: v3の判定（evaluate/tool） |
| `src/guard/guard.ts` | Modify: `ResolvedPolicy` の注入、execute呼出しIDの記録、`info` の受渡し |
| `src/native.ts` | Modify: `ExecuteBeforeEvent.info` を追加（公開型に存在） |
| `src/guard/capabilities.ts`, `src/guard/policy.ts` | Delete（oracleへ凍結コピー後） |
| `src/guard/matrix.ts` | Keep: `rulesFor` は組込みProfileの定義源 |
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
  - 後続のTaskで使う2つの定数の根拠（Task 5で定義する `MCP_SOURCE_CORRELATION_CONFIRMED`（F-2(c)）、`WEBFETCH_SOURCE_CONFIRMED`（F-3））。PASSのときだけtrueにしてよい。FAIL/UNKNOWN/BLOCKEDならfalseのまま、Spec §6.2手順6・§8.2のFail-Closedが効く。

- [ ] **Step 1: 事前確認。** 専用runの容量・inode・quota・書込み可否、固定Host tarballのSHA-256、外部ネットワーク遮断（loopback以外への接続が失敗すること）を確認して記録する。いずれかが不成立なら、Runtime GateはBLOCKEDとし、Step 2の作成だけを行ってStep 4に進む。
- [ ] **Step 2: Fixtureとテストを作成する。**
  - `mcp_fixture.py`: Python標準ライブラリだけを使い、JSON-RPC over stdioで `initialize`/`tools/list`/`tools/call` に応答する。Tool `echo`（`readOnlyHint:true`）と `write_note`（`$ROOT/tmp/note` に書込み）を提供する。設定では、Server名 `fixture.v3`（`.` を含む）、`fixture`、`a`、`a_b`（S-01の衝突観測用。`a` にはTool `b_c`、`a_b` にはTool `c` を出すモード引数を付ける）として登録する。
  - 観測用に、**非FreedomのFixture Agent** `gate-probe` を設定に置く（S-04）。Native規則で、対象のaction（`fixture*`、`a_*`、`execute`、`webfetch`、`opencode_session_search`）をallowにする。v0.6.0のFreedom Agentはdenyのため観測に使わない（F-1を除く）。設定キーは、固定Host v2.5.1の `@opencode/schema` の `config` に実在するものだけを使う（作成前にSchemaで確認する）。
  - `v3-gates.test.ts`（`describe.skipIf(!ENABLED)`）に、次の4件を書く。
    - `gate-f1-global-and-native-agent-config`: Global permission（`websearch` allow）と、`agents["freedom/meyrin"]`（`description` だけ）を置き、Freedom v0.6.0で起動する。`freedom/kira.permissions` の末尾にGlobal規則があるか、`freedom/meyrin` が `COLLIDED_DISPOSED` になるか（ログとAgent API）を記録する。
    - `gate-f2-mcp-namespace`: `gate-probe` に、直接の `fixture_v3_echo` と、Code Mode内の同じToolを呼ばせる。(a) 観測Pluginの `info.options.namespace === "fixture_v3"`、(b) Tool一覧のaction名がH-5の正規化と一致すること、(c) そのMCP assertのevaluateの `source.id` がexecute.beforeの `id` と一致することを記録する。あわせて、Fixtureの応答ログで、Toolが**実際に呼ばれた**ことを確認する（記録がないだけならUNKNOWN）。
    - `gate-f3-codemode-fetch`: `gate-probe` のCode Modeで、(1) GET `https://mock.test/a`、(2) POST（body付き）、(3) 302で `https://mock.test/b` に転送するURLへのGETを実行する。さらに、WebFetch Toolの直接GETとredirectも実行する。各evaluateの `source.id` と、execute/WebFetch Toolの呼出しIDとの一致、`metadata.method` の有無、hop時のhook呼出しを記録する。Web Mock（既存の `start-web`、loopbackのみ）のアクセスログで、各リクエストが**実際に送られた**ことを確認する。
    - `gate-f4-non-asserting-tool`: 構成を3つ比較する。(A) 成功の対照: `gate-probe` で `opencode_session_search` をallowにし、名指しで呼んで正常に実行されること。(B) Native deny: 同じToolのactionをdenyにする。(C) 拒否Fixture: (A)に拒否Fixture Pluginを加える。各構成で、(i) Tool一覧からの除外、(ii) 名指しの呼出しをHostが拒否したか、(iii) execute.beforeへの到達、(iv) 拒否Fixtureの拒否が効いたか、(v) Tool本体の実行・副作用を区別して記録する。(i)を(iv)と読み替えない。
- [ ] **Step 3: 実行する。** Run: `FREEDOM_INTEGRATION=1 bun run test:integration -- test/integration/v3-gates.test.ts`。Expected: 4件が実行され（skipなし）、記録ファイルが出る。PASS/FAILは観測値そのものとする。終了後、起動したFixture・Mock・Hostの全プロセスが停止したことを確認する。
- [ ] **Step 4: 結果を記録する。** `docs/superpowers/evidence/2026-12-16-v3-gates.md` に、各項目をPASS/FAIL/UNKNOWN/BLOCKED/NOT_RUNで記録する。分岐は次のとおり。
  - **F-4(iv)が成立しない**（(C)で、Tool本体が実行される、または副作用が出る）場合は、**ここで停止してOwnerに報告する**（Spec §17）。
  - F-1/F-2/F-3の不成立は、Spec §10の扱い（Fail-Closed）を後続Taskに反映して続行する。F-2(c)・F-3の結果で、Task 5の2つの定数を決める。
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

### Task 3: 旧設定アダプタとv0.6.0 oracle

**Files:**

- Create: `src/policy/legacy.ts`, `test/support/v06-oracle/{capabilities,policy,resolver}.ts`（v0.6.0の凍結コピー。import先だけを書き換える）, `test/unit/legacy-golden.test.ts`
- Modify: `src/guard/policy.ts`（`parsePermissionPolicy` を `legacy.ts` へ移し、互換re-exportだけを残す。Task 5で削除する）

**Interfaces:**

- Consumes: Task 2の型、`plain.ts`
- Produces: `export function parseLegacyPermissions(raw: unknown): { ok: true; policy: ResolvedPolicy } | { ok: false; error: string }`（`raw===undefined` なら `source:"default"`、それ以外は `"legacy"`。`AgentPolicy.rules` は、oracleの `rulesForAgent(spec, oldPolicy)` と同一の列。`fetchPrefixes` は、Ericaの `enable` から取る。`codemodeFetch:"deny"`。`mcp:[]`）

- [ ] **Step 1:** goldenテストを書く。v0.6.0のUnitテストにある有効な `permissions` の例をすべて列挙し（`test/unit/policy.test.ts` から収集。少なくとも、未指定・`{}`・`agents:{}`・Kira edit ask・Andrew skill deny・observe true・Erica enable 2 prefix）、全8 Agentについて `parseLegacyPermissions(x).policy.agents[id].rules` が `oracle.rulesForAgent(spec, oracle.parsePermissionPolicy(x).policy)` と `toEqual` であることを確認する。無効な例は、oracleとエラー文言まで一致すること。
- [ ] **Step 2:** Run: `bun run test -- test/unit/legacy-golden.test.ts`。Expected: FAIL。
- [ ] **Step 3:** `legacy.ts` を実装する（旧解析をそのまま移し、出力だけを変換する）。
- [ ] **Step 4:** Run: `bun run test`。Expected: 全てPASS。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `refactor(policy): 旧permissions設定を共通の解決済みPolicyへ変換`

### Task 4: Options・Registry・Integrityの接続

**Files:**

- Modify: `src/options.ts`, `src/agents/register.ts:306-321`, `src/agents/integrity.ts`, `src/server.ts`, `test/unit/options.test.ts`, `test/unit/register.test.ts`, `test/unit/integrity.test.ts`, `test/unit/server.test.ts`

**Interfaces:**

- Consumes: `parsePolicyV3`、`parseLegacyPermissions`、`ResolvedPolicy`
- Produces:
  - `ParsedOptions.permissions` を `ParsedOptions.policy: ResolvedPolicy` に置き換える。
  - `AgentRegistry` のコンストラクタの第3引数を `ResolvedPolicy` にする。
  - `checkIntegrity(spec, view, expected: readonly Rule[])`、`hasFreedomTrace(spec, view, expected: readonly Rule[])`（期待するprefixを引数で受け取る）。

- [ ] **Step 1:** テストを書く。
  - `policy` と `permissions` の併存は `ok:false`、エラーは `"invalid options: permissions and policy cannot be combined"`。
  - `policy` のアクセサは無効。
  - 有効な `policy` で、`warnings` がsetupログに出る。
  - Registryが投影した `permissions` が `AgentPolicy.rules` と一致する。
  - Profileがrole規則で始まらない場合も、integrityが `MATCH` になる（例: `freedom:none` のAgent）。
  - Host側で末尾に規則が追加された場合も `MATCH`。
  - **Review Focus 1（F-1(b)が「衝突する」と出た場合のみ）:** 衝突による撤去のログが固定文言 `"freedom/<id> collided with an existing agent definition (an OpenCode agents entry for a Freedom agent is not supported; configure it through the Freedom policy option)"` になる。`<id>` はCatalogの固定IDだけ。
- [ ] **Step 2:** Run: `bun run test`。Expected: 新しいテストがFAIL。
- [ ] **Step 3:** 実装する。`server.ts` は、同じ `ResolvedPolicy` snapshotをRegistryとGuardに渡す。
- [ ] **Step 4:** Run: `bun run test && bun run typecheck`。Expected: PASS（Guardは、Task 5の前の一時措置として、`ResolvedPolicy` からv0.6形式を引けるadapterを経由する）。
- [ ] **Step 5: Commit**（別途のCommit承認がある場合のみ） `feat(options): v3 policy設定をRegistryとIntegrityへ接続`

### Task 5: Guard evaluate経路（G-a/G-d/G-e/G-f）

**Files:**

- Modify: `src/guard/resolver.ts`（`resolveEvaluate` を書き直す）, `src/guard/guard.ts`, `test/unit/resolver.test.ts`, `test/unit/guard.test.ts`
- Create: `src/guard/gates.ts`, `test/unit/evaluate-differential.test.ts`
- Delete: `src/guard/capabilities.ts`, `src/guard/policy.ts`（参照がなくなった時点で。`capabilities.test.ts`/`policy.test.ts` は、oracleのテストとして `test/support/v06-oracle` を対象に残すか、golden/差分テストで置き換える）

**Interfaces:**

- Consumes: `AgentPolicy`、`reachableEffects`/`mostPermissive`、`fetchURLAllowed`、`HOLD_ACTIONS`
- Produces:

  ```ts
  export type Reason = "HOLD" | "ASK_UNAVAILABLE" | "PROFILE_DENY" | "PROFILE_CEILING" | "MCP_PROFILE_DENY" | "MCP_RULE_CONFLICT" | "MCP_IDENTITY_MISMATCH" | "MCP_IDENTITY_UNAVAILABLE"
    | "CODEMODE_FETCH_DENIED" | "RESOURCE_NOT_ALLOWED" | "ASK_NOT_SUPPORTED" | "AGENT_UNVERIFIED" | "UNIDENTIFIED" | "UNKNOWN_EFFECT"
    | "NATIVE_UNCHANGED" | "NOT_MANAGED" | "NATIVE_REQUIRED";
  export type KeyClass = "NATIVE_ASSERTING" | "NON_ASSERTING" | "MCP" | "CODEMODE_FETCH" | "HOLD";
  export interface Decision { stage; agent; key_class: KeyClass | null; native_received: Effect | null; freedom_decision: Effect | null; reason: Reason; disposition: Disposition; final_host_effect: "UNKNOWN" }
  export interface EvaluateInput { action: unknown; received: unknown; resources?: unknown; codemodeFetch: boolean }
  export function resolveEvaluate(subject: DecisionSubject, input: EvaluateInput, agent: AgentPolicy | undefined): Decision
  ```

  - `gates.ts`（`G3_CONFIRMED` と同じ方式。Task 0の証跡でPASSのときだけ、そのTaskで書き換える）: `export const WEBFETCH_SOURCE_CONFIRMED = false as boolean;`（F-3）、`export const MCP_SOURCE_CORRELATION_CONFIRMED = false as boolean;`（F-2(c)）
  - `guard.ts`: `export class CallLedger<V> { record(id: string, value: V): void; get(id: string): V | undefined }`（上限1024件、FIFOで破棄）。インスタンスは3つ: `webfetchCalls`（`tool==="webfetch"` の呼出しID）、`executeCalls`（`tool==="execute"`）、`mcpCalls`（呼出しID→`{namespace, ownEffect}`。Task 6が記録する）。
  - `export function classifyWebfetch(event: EvaluateEvent, webfetchCalls: CallLedger<true>): "NORMAL" | "CODEMODE"`（Spec §8.2。`source.id` が `webfetchCalls` にあり、かつ `metadata` にown dataの `method` がない場合だけ `"NORMAL"`。それ以外（source欠落、読めない、記録漏れ）は `"CODEMODE"`。アクセサは実行しない）
  - `export function webfetchLockdown(agent: AgentPolicy): boolean`（`!WEBFETCH_SOURCE_CONFIRMED && agent.codemodeFetch === "deny" && mostPermissive(reachableEffects(agent.rules, "execute")) === "allow"`。trueなら、そのAgentの `webfetch` evaluateはすべてdeny/`CODEMODE_FETCH_DENIED`）

- [ ] **Step 1:** テストを書く（Spec §5.2の手順1〜7を、それぞれ1件以上）。
  - HOLD action → deny/`HOLD`。
  - `freedom:v06-read-only` のAgentで、Hostがwebsearch allowを渡す → deny/`PROFILE_CEILING`（G-f。Global規則による拡大の阻止）。
  - Kira（`implementer`）のshellでallowを受け取る → ask/`PROFILE_CEILING`。
  - Profileで `websearch allow` のAgent → 変更なし。
  - **S-03 保証範囲の固定:** Profileで `read` を `src/*` だけallow（他はdeny）にしたAgentに、Hostが `read`、resource `/etc/hosts` でallowを渡した場合（Global/Session規則による同一action内の拡大）→ 変更なし（NATIVE_UNCHANGED）。Freedomがresource単位の認可を保証しないことを、仕様どおりの挙動としてテストで固定する（コメントでSpec §5.2の4・§15を参照）。
  - 受け取ったdeny/askは緩和しない。
  - 未知effect → deny。
  - `classifyWebfetch` が `"CODEMODE"` かつ `codemodeFetch:"deny"` → deny/`CODEMODE_FETCH_DENIED`。`"rules"` なら変更なし（Prefixがあれば検査する）。
  - **S-02 分類:** `source.id` がwebfetchCallsにあり、methodなし → NORMAL。source.idがexecuteCallsにある → CODEMODE。`metadata.method:"POST"` → CODEMODE（webfetchCallsにあっても）。sourceなし → CODEMODE。webfetchCallsが1025件目で破棄されたIDのhop → CODEMODE（安全側）。
  - **S-02 Fail-Closed:** `WEBFETCH_SOURCE_CONFIRMED=false` のとき（テストではモジュールの差替えで両方の値を検証する）、`execute` がallowかつ `codemodeFetch:"deny"` のAgentは、NORMALに分類されたものも含めて `webfetch` がdeny。`execute` がdenyのAgentと、`codemodeFetch:"rules"` のAgentは影響を受けない。`read` など他のactionは影響を受けない。
  - **S-01 evaluate側:** `MCP_SOURCE_CORRELATION_CONFIRMED=true` のとき、`mcpCalls` に `{ownEffect:"ask"}` が記録された `source.id` のevaluateでallowを受け取ったら、ask/`PROFILE_CEILING` にする。falseのときは、この経路はTask 6で事前に拒否されるため、ここには来ない（到達した場合はdeny）。
  - `fetchPrefixes` があり、Prefix外 → deny/`RESOURCE_NOT_ALLOWED`。ask → deny/`ASK_NOT_SUPPORTED`。`registryVerified` が `false` → `AGENT_UNVERIFIED`。
  - **Review Focus 5（S-02で改訂）:** sourceがなくmetadataにmethodもない `webfetch` は、通常のWebFetchへフォールバックせず `"CODEMODE"` と分類される。厳格Prefixの検査も適用される。
  - Ledgerは1025件目で、最古の記録を破棄する。
- [ ] **Step 2:** 差分テストを書く（`evaluate-differential.test.ts`）。旧設定の代表入力（Task 3の設定例 × 8 Agent × action `read, glob, grep, edit, shell, question, skill, webfetch, websearch, execute, subagent, external_directory, nexus_x` × received 3値＋未知値 × Identity 4状態 × Ericaのfetch URL 5種）について、`freedom_decision` と `disposition` がoracleの `resolveEvaluate` と一致すること。不一致を許すのは、HOLDなど、理由をコメントで列挙したものだけ（0件を目標とする）。
- [ ] **Step 3:** Run: `bun run test`。Expected: FAIL。
- [ ] **Step 4:** 実装する。観測ログ（`observe`）は新しい `Decision` の語彙で出力する。Guardのメッセージ契約（`Freedom: freedom/kira requires approval for shell` など）は維持する。
- [ ] **Step 5:** Run: `bun run test && bun run typecheck`。Expected: PASS。
- [ ] **Step 6: Commit**（別途のCommit承認がある場合のみ） `feat(guard): Profile由来のaction上限とCode Mode fetch制御をevaluateに追加`

### Task 6: Guard execute.before経路（G-a/G-b/G-c）

**Files:**

- Modify: `src/native.ts`（`ExecuteBeforeEvent` に `readonly info?: unknown`）, `src/guard/resolver.ts`（`resolveTool`）, `src/guard/guard.ts`, `test/unit/resolver.test.ts`, `test/unit/guard.test.ts`
- Create: `test/unit/tool-differential.test.ts`

**Interfaces:**

- Produces:
  - `export const ASSERTING_TOOLS: ReadonlySet<string> = new Set(["read","glob","grep","edit","write","patch","shell","webfetch","websearch","skill","question","subagent","todowrite"])`（Host v2.5.1で確認済み。コメントに `tool/plugin/*.ts` の出典を残す）
  - `export interface ToolInfoView { readonly namespace?: string; readonly permission?: string }`
  - `export function readToolInfo(info: unknown): ToolInfoView`（アクセサを実行しない。`options` もown dataのときだけ読む）
  - `export function resolveTool(subject: DecisionSubject, tool: unknown, info: ToolInfoView, call: { codemode: unknown; input: unknown }, agent: AgentPolicy | undefined): Decision`
  - Guardは、execute.beforeで、`tool==="execute"` と `tool==="webfetch"` の呼出しIDを、Task 5の各 `CallLedger` に記録する。MCPと判定した呼出しは、`mcpCalls` に `{namespace, ownEffect}` を記録する。
  - `export function resolveMcp(key: string, namespace: string | undefined, agent: AgentPolicy): { kind: "NOT_MCP" } | { kind: "BLOCK"; reason: "MCP_IDENTITY_UNAVAILABLE" | "MCP_IDENTITY_MISMATCH" | "MCP_PROFILE_DENY" | "MCP_RULE_CONFLICT" } | { kind: "NATIVE"; ownEffect: Effect }`（Spec §6.2手順1〜7。`nativeEffect` は `mostPermissive(reachableEffects(agent.rules, key))`。手順6は `MCP_SOURCE_CORRELATION_CONFIRMED` がtrueのときだけ `NATIVE`、falseなら `MCP_RULE_CONFLICT`）

- [ ] **Step 1:** テストを書く（Spec §5.2 execute.beforeの手順1〜5、§5.3、§6.2）。
  - `freedom_prepare_session` → BLOCK/`HOLD`。
  - `key = info.permission ?? tool`。
  - `freedom:v06-read-only` でedit → BLOCK/`PROFILE_DENY`。
  - assertするTool（`shell`、ask）→ REQUIRE_NATIVE。
  - assertしないTool（`opencode_session_search`）で、到達可能集合 `{ask}` → BLOCK/`ASK_UNAVAILABLE`、`{allow}` → 通す、`{allow,deny}`（resourceの一部deny）→ BLOCK。
  - `execute` で、`{ask}` → BLOCK、`{allow}` → 通す。
  - MCPのnamespaceが `nexus` で、`mcp` 規則の対象 → REQUIRE_NATIVE。namespaceが欠落 → BLOCK/`MCP_IDENTITY_UNAVAILABLE`。`a` 向けの規則にnamespace `a_b`・tool `a_b_c` → BLOCK/`MCP_IDENTITY_MISMATCH`。namespace `opencode.session` の組込みTool（`mcp` 規則の対象外）は、MCPではなくNON_ASSERTINGとして扱う。`rules` の平坦な名前 `nexus_*` だけで `ask` にしたMCP Tool → BLOCK/`ASK_UNAVAILABLE`。
  - **S-01 衝突の代表テスト**（`resolveMcp`。Agent規則はSpec §3.3で解決したもの。Server `a` はTool `b_c`、Server `a_b` はTool `c` で、どちらもkey `a_b_c`）:
    - a deny / a_b allow、namespace `a` → BLOCK/`MCP_PROFILE_DENY`。
    - a deny / a_b allow、namespace `a_b` → ownEffect allow。Native側で `a_b_*` のallowが後なら NATIVE、規則の順を逆にして `a_*` のdenyが後なら、`nativeEffect` がdenyとなり、Nativeが拒否する（Freedomは解除しない。`resolveTool` 全体ではBLOCK/`PROFILE_DENY`）。
    - a allow / a_b deny、namespace `a_b` → BLOCK/`MCP_PROFILE_DENY`。
    - a allow / a_b deny、namespace `a` → ownEffect allow、Native側で `a_b_*` のdenyが勝つ → BLOCK（解除しない）。
    - a ask / a_b allow、namespace `a` → 確認定数falseならBLOCK/`MCP_RULE_CONFLICT`、trueなら NATIVE（ownEffect ask）で、`mcpCalls` に記録される。
    - namespace欠落 → BLOCK/`MCP_IDENTITY_UNAVAILABLE`。
    - 正規化衝突（`a.b` と `a_b` の両方を同じAgentに設定）→ Task 2のSchemaで設定全体が無効（ここでは前提として、Task 2のテストを参照）。
    - 成功対照: 接頭辞の重ならない新規Server `fixture`（`{server:"fixture",tool:"*",effect:"allow"}`）、namespace `fixture`、key `fixture_echo` → NATIVE（ownEffect allow）。製品コードにServer名を持たない（テスト内の設定だけで成立する）。
  - **Review Focus 3:** Server `cf-mcp-portal.personal` → namespace `cf-mcp-portal_personal` が、Hostの `effectiveName` 規則と往復一致し、許可される。
  - `codemode:true` でも同じ判定になる。
  - 研究用fetchの互換: 厳格Prefixがある場合、Code Modeの `webfetch` Tool呼出しは拒否、direct＋Prefix内URLは通す。
  - Unidentified → BLOCK。
- [ ] **Step 2:** 差分テストを書く（`tool-differential.test.ts`）。旧設定 × 8 Agent × Tool `read, glob, grep, edit, write, patch, shell, question, skill, webfetch, websearch, execute, subagent, unknown_tool, opencode_session_search` × codemode 2値で、BLOCKかどうかがoracleの `resolveTool` と一致すること。
- [ ] **Step 3:** Run: `bun run test`。Expected: FAIL。
- [ ] **Step 4:** 実装する。
- [ ] **Step 5:** Run: `bun run test && bun run typecheck && bun run build`。Expected: PASS。
- [ ] **Step 6: Commit**（別途のCommit承認がある場合のみ） `feat(guard): execute.beforeにMCP identity照合とassert非経由Tool制限を追加`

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
  - `ac03-legacy-unchanged`: 既存の `acceptance.test.ts` 全体をskipなしでPASS（別プロセスで実行し、件数を記録する）。
  - `ac04-invalid-registers-nothing`: 循環と、`permissions`＋`policy` の併存で、Agentが0件。
  - `ac05-non-asserting-ask-blocked`: `opencode_session_search` がaskなら拒否、allowなら成功。`shell` のaskがNative pendingになる（対話Mock）。
  - `ac06-mcp-identity`: `fixture.v3` と `fixture` を登録し、`{server:"fixture",tool:"*"}` だけを許可。`fixture_v3_echo` が `MCP_IDENTITY_MISMATCH` で拒否される。さらに、S-01の衝突3種（Server `a`/`a_b` のFixture。a deny/a_b allow、a allow/a_b deny、a ask/a_b allow）で、対象Serverのdeny/askが緩和されず、副作用（`write_note`）が起きないことを確認する。成功対照として、`fixture` の `echo` が成功する。
  - `ac07-codemode`: execute deny → Code Modeが無効。execute allow＋`write_note` deny → 内部で拒否。Code Modeの `fetch`（GET・POST・redirect）が既定でdenyとなり、Web Mockにリクエストが届かない。`codemode.fetch:"rules"`＋`webfetch https://mock.test/*` allowで成功。厳格Prefix外へのredirectは拒否。通常のWebFetch Toolは、`WEBFETCH_SOURCE_CONFIRMED` がtrueなら規則どおり、falseならFail-Closed（deny）になることを、その時点の定数値に応じて確認する。同じAgentのCode Mode内の `read` は成功する（他のToolを止めない）。`opencode:` URLは、`shell` の `opencode *` deny規則で拒否される。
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
  - 保証範囲の表（Spec §15）。「action単位の上限はresource単位の認可ではない」こと、Freedomがresource/Server単位で追加強制するのは厳格URL Prefixと `mcp` 規則のServer別解決だけであることを明記する（S-03）。MCPの接頭辞が重ならないServer名の推奨（S-01）、Code Modeを許可するProfileでの `shell` `opencode *` の明示的なdeny/ask（S-02）も書く
  - Gateの結果（Task 0）

  `markdownlint-cli2` を通す。
- [ ] **Step 2:** Run: `bun run typecheck && bun run test && bun run build && scripts/verify-release-package.sh`。Expected: すべて成功。tgzに `dist/policy/*.js`/`.d.ts` が含まれ、`src`/`test` を含まない。SHA-256を証跡に記録する。
- [ ] **Step 3:** Run: `npx markdownlint-cli2 README.md docs/permission-v3.md docs/superpowers/specs/2026-12-16-permission-architecture-v3-design.md docs/superpowers/plans/2026-12-16-permission-architecture-v3.md`。Expected: エラー0。
- [ ] **Step 4: Commit**（別途のCommit承認がある場合のみ） `docs: Permission Architecture v3の設定ガイドを追加`

## 停止条件

- Task 0でF-4(iv)（拒否Fixtureによる実際の拒否）が成立しない場合は、停止してOwnerに報告する。F-1〜F-3の不成立は、Spec §10の扱い（Fail-Closed）で続行する。
- 実装・受入の途中で、**実際の権限逸脱、または未承認の副作用**（Fixtureの `write_note` や、Mockへの想定外の送信など）を観測した場合は、その時点で停止してOwnerに報告する。
- 安全な実行環境（Global Constraintsの隔離条件）が確保できない場合、Runtimeを伴うTask 0/8はBLOCKEDとし、安全に独立して実施できる静的検証・実装（Task 1〜7、9の文書）は続ける。
- 採択事項の重大な変更が必要になった場合は、停止してOwnerの判断を求める。
- 各Taskの完了時に、テストが通らない状態のまま次のTaskへ進まない。限定的な未成立経路はFail-Closedとし、無関係な作業までは止めない。
- 同じ全Integration・Buildを、証拠を増やすためだけに繰り返さない。Package検証は公式の `scripts/verify-release-package.sh` に含まれる検証を再利用する。
- Task 9の完了で終了する。Push/PR/版更新/Release/dotfiles-aiの反映/実利用は、別承認。後続Taskは自動開始しない。
- 本計画のTask 8（v3統合受入）は、旧ロードマップのTask 8（HOLD中）とは別物である。
