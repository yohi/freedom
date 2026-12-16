# Freedom Permission Architecture v3 — Configuration-driven Agent Policy 設計書

- Revision: R0.3.0 / As-of: 2026-12-16 JST
- R0.3.0 Owner採択事項の反映（F-001〜F-005。アーキテクチャ不変）: F-001 MCPのask/allow衝突は常に拒否する単純方式（MCP認可用Ledger・確認定数を廃止、§6.2）／F-002 旧WebFetch互換性とCode Mode直接fetchの両立（§4、§5.2、§8.2）／F-003 Task 3〜6の一括切替境界（§4、§16、計画）／F-004 Runtime受入の境界（§10）／F-005 文書・型・ログの同期（§5.2、§11、§13）。いずれも文書への反映のみで、実装・実証は未実施（NOT_RUN）。
- R0.2.0 限定補正（Owner指示 S-01〜S-04、アーキテクチャ・採択事項は不変）: S-01 MCP規則の衝突解決（§6.2）／S-02 Code Mode直接fetchの識別とFail-Closed（§8.2、§10）／S-03 Resource認可の保証範囲（§5.2、§15）／S-04 Task 0の観測成立性（§10）。いずれも文書への反映のみで、実装・実証は未実施（NOT_RUN）。
- 採択状況: 設計R0.2.0と実装計画Task 0〜9、F-001〜F-005をOwnerが採択済み（2026-12-16）。将来の実装方式はNative（`superpowers:executing-plans`）。実装開始は未承認。作業ブランチ `feature/permission-v3` は作成済み（文書のみのcommit `041235a`、push済み）。
- Issue: [#21](https://github.com/yohi/freedom/issues/21)
- Baseline: v0.6.0（公開済み）、master `d0cfa2b0d0c00fed2a9ce63c3ddde592eea16b69`
- Target: v0.7.0候補（版番号未確定、更新・公開は別承認）
- Status: 設計・技術成立性確認。製品実装・Commit/Push・Release・dotfiles-ai変更・Portal変更・通常環境のCode Mode有効化は別承認。
- 固定Host: OpenCode v2.5.1 Linux x64。本書のHost参照はv2.5.1ソース（`packages/core/src/...`）の観測であり、安定契約とはみなさない。

## 1. 目的と採択事項

Freedomを日常のAI駆動開発に使えるAgent Harnessにする。権限制御基盤の完成は目的としない。Owner採択事項（2026-12-16）:

- **A案:** FreedomはProfileを解決し、OpenCode Native Permission（action / resource / effect、Wildcard、last-match-wins）へ投影する。独自Capability抽象層は追加しない（B案: Native設定のみ、C案: Capability拡張はいずれも不採用）。
- **B方針（最小固定deny）:** 設定でも解除できないのはFreedom自身の未成立機能だけ。
- **v2の「役割別固定上限・制限のみ」契約は、v3の明示的な新設定では撤廃する。** Andrewへのedit付与なども、Ownerの明示的な選択として許容する。
- **追加の昇格フラグ（`elevated`等）は設けない。** Profileの定義と割当そのものをOwnerの権限選択とする。
- v0.6.0の既定動作と旧 `permissions` 設定の意味を維持する。暗黙の移行・拡大は禁止。

責務分離:

| 主体 | 責務 |
| --- | --- |
| Freedom | Profile定義・継承・Agent割当・Override・Native規則への投影・最小Guard |
| OpenCode | Native Permission評価・Tool実行・Session・Code Mode・保存承認 |
| MCP Server / Cloudflare MCP Portal | 上流Toolの公開範囲・サービス認可・Credential |
| Human Owner | 使用Profileと信頼境界の決定 |

### 1.1 Goals / Non-goals / Anti-goals

- Goals: 設定だけでProfile追加・変更・継承・既定・全8 Agent割当・Override。WebFetch/WebSearch/Direct MCP/Portal/Plugin Tool/Code Modeを同じ規則書式で扱う。新しいMCP Server・Toolの採用にFreedomのコード変更・Releaseを不要にする。
- Non-goals: 独自MCP Gateway、独自Code Mode Runtime、独自Job管理、永続Audit/Dashboard、OS sandbox、MCP固有Adapter、Portal内上流Toolの台帳、全Tool×全Agent×全設定の組合せ実証、Session Preparation/Handoff/Task 8、Host改修・Monkey Patch。
- Anti-goals（動いても失敗とみなす）: 不正設定が許可に化ける／旧設定が暗黙に広がる／Hostや上流のdenyをFreedomが緩和する／強制していない制約を「保証済み」と表示する／MCPを1つ追加するたびにFreedomのReleaseが必要になる／v2とv3の権限Engineを恒久的に二重管理する。

## 2. 固定Hostで確認した事実（設計前提）

| ID | 事実 | 出典 |
| --- | --- | --- |
| H-1 | Agentの評価順序は `fromRules(agent.permissions, session.permissions)`。last-match-winsで、複数resourceは deny > ask > allow。規則に一致しなければask。 | `permission.ts` L229–257、`permission/policy.ts` L104–151 |
| H-2 | Native base denyとManaged Policy denyはevaluate hookより前に確定する。Managed Policy由来のaskはhookの後も必須となり、無人実行ではdenyになる。 | `permission.ts` L248–275 |
| H-3 | 保存承認（Allow always）は `fallback` 層。決着するのはaskだけで、deny/allowは上書きしない。 | `permission/policy.ts` L72、L98–125 |
| H-4 | 非対話実行（`Unattended` 設定時）では、askはUnattended規則で再評価され、allowかdenyに解決される（v2 §2から不変）。 | `permission.ts` L267–294 |
| H-5 | MCP Toolの権限actionは `effectiveName = normalize(server)_normalize(tool)` という平坦な文字列（`[^a-zA-Z0-9_-]`→`_`、namespaceの`.`→`_`）。境界が失われるため、別のServer/Tool組が同じ名前になり得る。 | `tool/mcp.ts` L27–29、L106、`tool/runtime.ts` L377–382 |
| H-6 | `execute.before` イベントは公開型で `info?: Tool.Info` を持ち、そこに `options.namespace` / `options.permission` / `options.codemode` が含まれる。evaluate hookにはaction文字列、resources、metadata、sourceしか渡らない。 | `@opencode/plugin` `effect/tool.d.ts` L22–34、`@opencode/schema` `tool.d.ts` L72–74、`tool.ts` L250 |
| H-7 | Native規則でaction全体がdenyされたToolはモデルに提示されない（`isActionDenied(policy, options.permission ?? name)`）。Code Modeの内部Tool一覧も同じ。 | `tool.ts` L636、L804 |
| H-8 | Code Modeの `execute` は自身で `permission.assert` を呼ばない。利用可否は `isActionDenied(policy, "execute")` で決まる。 | `tool.ts` L794、L912 |
| H-9 | `permission.assert` を呼ばない組込みTool（`cd`, `cancel`, `classify`, `file-diff`, `session-interrupt`, `session-search` 等）がある。これらにはNative承認（ask）が働かない。 | `tool/plugin/*.ts` |
| H-10 | Code Modeの内部Tool呼出しは `execute.before`（`codemode:true`）を通る。中断から再開した呼出しはhookを通らず、初回のhook結果を再利用する。 | `tool.ts` L150、L250–259 |
| H-11 | Code Mode内の `fetch` はmethod/headers/bodyを任意に指定でき、`action:"webfetch"` でassertされる（metadataは `{method, url}`、sourceはexecute呼出し）。redirect先は `assertNotDenied` で評価されるため、askは問われずdenyだけが効く。`opencode:` URLは `action:"shell"`、resource `opencode api <method> <path>` で評価される。 | `codemode/fetch.ts` L36–118、L187–191 |
| H-12 | 通常のWebFetch Toolも、redirect先は `assertNotDenied`。 | `tool/plugin/webfetch.ts` L149–166 |
| H-13 | 設定のGlobal permissionsは、Config Agent Pluginの変換時点で `editor.list()` に存在するAgentにだけ追加される。`agents.<id>` は存在しないIDも新規作成する（`editor.update` はdefaultを作る）。 | `config/plugin/agent.ts` L58–103、`agent.ts` L80–85 |
| H-14 | Freedomは同名Agentが既にあれば登録を見送る（`register.ts` L309）。その後の完全性検査がsystem/role規則の先頭一致で失敗すると `COLLIDED_DISPOSED` になる。 | `src/agents/register.ts`、`src/agents/integrity.ts` |
| H-15 | Nativeの評価器（`PermissionPolicy.evaluate`、`Wildcard.match`）はPlugin公開APIに含まれない。 | `@opencode/plugin` / `@opencode/schema` dist |

H-13/H-14から、Ownerが**OpenCode設定に `agents["freedom/*"]` を書くと、正当な変更でも衝突として撤去される**見込みがある。また**Global permissionsがFreedom Agentに付かない**可能性がある。どちらもTransformの実行順に依存するため、実装Task 0の成立性Gate F-1で実機確認する（§10）。

## 3. 設定Schema（v3）

### 3.1 位置と選択

Plugin `options` に新キー `policy` を追加する。**`policy` があることをv3の明示選択とみなす。** `permissions`（v0.6.0形式）と `policy` を同時に指定した場合は設定全体を無効とする（暗黙の合成・優先はしない）。どちらもなければv0.6.0既定と同等。

```jsonc
{
  "package": "@yohi/freedom@0.7.0",
  "options": {
    "policy": {
      "version": 3,
      "profiles": {
        "<profile名>": {
          "extends": ["<profile名>", "..."],   // 任意。左から順に適用
          "rules": [                           // 任意。Native規則と同じ書式
            { "action": "read", "resource": "*", "effect": "allow" }
          ],
          "mcp": [                             // 任意。Server identityを照合するMCP規則
            { "server": "nexus", "tool": "*", "effect": "allow" }
          ],
          "webfetch": { "prefixes": ["https://docs.example.com/"] }, // 任意。厳格URL Prefix方式
          "codemode": { "fetch": "deny" }      // 任意。Code Mode内直接fetchの方針
        }
      },
      "default": "<profile名>",                // 任意。未割当Agentに適用
      "agents": {
        "freedom/kira": {
          "profile": "<profile名>",            // 任意。未指定ならdefault
          "rules": [], "mcp": [], "webfetch": {}, "codemode": {}  // 任意。Agent単位Override（Profile本体と同じ書式）
        }
      },
      "observe": false
    }
  }
}
```

### 3.2 項目の契約

- **Profile本体**（`profiles.*` と `agents.*` のOverrideで共通）:
  - `rules`: `{action, resource, effect}` の配列。`action`/`resource` は1〜256文字で、制御文字を含まない。Wildcard（`*`、`?`、末尾の「空白＋`*`」）はNativeと同じ意味。`effect` は `allow|ask|deny`。
  - `mcp`: `{server, tool, effect}` の配列。`server` はOpenCode設定上のMCP Server名（正規化前）、`tool` はTool名パターン（Wildcard可）。§6で扱う。
  - `webfetch.prefixes`: v0.6.0のresearch.fetchと同じ厳格URL Prefix（`isFetchPrefix`、最大32）。§7.1で扱う。
  - `codemode.fetch`: `"deny"`（既定）または `"rules"`。§8.2で扱う。
- **`extends`:** Profile名の配列。継承は深さ優先で、親を子より前に、左から順に線形化する。同じProfileが複数経路から現れた場合は、最初の出現だけを残す。循環・未知のProfile名・深さ8超は無効。後に来る規則が勝つ（last-match-wins）ため、**部品となるProfileは互いに打ち消し合わない規則だけで構成する**ことを推奨する。
- **組込みProfile**（製品提供、名前は `freedom:` 接頭辞で予約）:
  - `freedom:v06-base`: v0.6.0共通規則から基底denyを除いたもの（read/glob/grep allow、`.env` ask、`.env.*` ask、`.env.example` allow、question/skill allow）。継承用の部品。
  - `freedom:v06-implementer`、`freedom:v06-read-only`: v0.6.0の `rulesFor(role)` と完全に同じ規則列（基底denyと、末尾の明示deny群を含む）。**旧設定と未割当Agentの既定のための互換用**であり、`extends` で他のProfileと混ぜることは想定しない。混ぜると、末尾のdeny群が先の許可を打ち消す。
  - `freedom:none`: 規則なし（基底deny-allだけが効く）。
  - 組込みProfileはOwnerが再定義できない。`extends` での参照はできる。
- **`default`:** 省略時、未割当のAgentには**そのAgentのv0.6.0 role相当の組込みProfile**（Kiraは `freedom:v06-implementer`、他7名は `freedom:v06-read-only`）を適用する。v3を選んでも、割り当てていないAgentの権限は広がらない。
- **`agents`:** キーはCatalogの8固定IDだけ。新規Agentが追加された場合も、Catalogに載れば同じ契約がそのまま適用される（Agent固有コードは不要）。
- **共通の構文規則:** v2 §4の厳格解析（plain data object、own enumerable data property、アクセサを実行しない、prototype関連キーの拒否、未知キーの拒否、rawを保持しない、deep freezeしたsnapshot）を流用する。上限はProfile 64個、解決後の規則が1 Agentあたり512個、`mcp` 規則が1 Profileあたり128個。
- **無効時の扱い:** 既存の `parseOptions` 契約どおり、Agent/Guardを1つも登録しない。部分適用や既定へのsilent fallbackはしない。エラー文言に任意の設定文字列を含めない。
- **適用時点:** setup時のsnapshotのみ（hot reloadなし）。§8.3で扱う。

### 3.3 解決済みAgent規則（投影結果）

各Agentの最終Native規則列は、次の順で連結する（last-match-wins）。

1. **基底:** `{"*","*","deny"}`。明示しないものは拒否される。v0.6.0と同じ。Ownerは `{"*","*","ask"}` などを後段に書けば変更できる。
2. **継承の線形化順に、各Profileの `rules` と、`mcp` の投影規則（§6.2）。**
3. **Agent Overrideの `rules`、`mcp` の投影規則。**
4. **Freedom末尾規則**（Ownerが上書きできないよう最後に置く）:
   - `webfetch.prefixes` が有効なら、Prefixごとのallowとhazard deny（既存 `nativeFetchRules` と同じ）。prefixesと `webfetch` 規則が併存する場合、Prefix外のURLは§7.1のとおりGuardが拒否する。
   - **固定HOLDのdeny**（§9）。

`webfetch`/`codemode` のスカラー設定は、継承チェーンの後に書いたもの（Overrideが最後）で置き換える。配列（`rules`/`mcp`/`prefixes`）は連結する（`prefixes` は重複を排除）。

## 4. v0.6.0互換・移行・ロールバック

- **権限Engineは1つにする。** 旧 `permissions` は、parse時に**同じ解決済みAgent規則の型へ変換**する（legacy adapter）。Kiraは `freedom:v06-implementer`、他7名は `freedom:v06-read-only` をベースに、旧Owner制限（capability→action表に従ってaction単位で `resource:"*"` を追加。v0.6.0の `rulesForAgent` と同じ順序）と、Ericaの `enable.research.fetch.allow` → `webfetch.prefixes` を加える。
- **旧設定のNative投影:** §3.3の組立てを使わず、v0.6.0の `rulesForAgent` と同じ列を出力する（基底denyと `freedom_prepare_session` denyは、既に `rulesFor` に含まれる）。HOLDは、Guard G-aでも強制する。
- **互換性の受入:** 旧設定（未指定・`{}`・制限例・Erica fetch例の全パターン）について、投影結果がv0.6.0の `rulesForAgent` の出力と**完全一致**することをgolden testで固定する。Guardの判定は、**結果の等価**（block/allow、最終effect、error code、拒否メッセージ）で確認する。v0.6.0の `resolver.ts`/`policy.ts`/`capabilities.ts` は、`test/support/v06-oracle/` にテスト専用の比較基準として凍結コピーする。旧設定の代表入力（8 Agent × 既知・未知action × 3 effect × Identity状態 × fetch URL群）で、新Guardとの差分テストを行う。v2内部の値（`invariant`/`owner`/`INVARIANT_LIMIT` 等）を検査している既存テストは、この差分テストと新しい語彙のテストに置き換える。それ以外の既存テスト（Integration、G1/G2、登録・撤去、options）は変更せずに通す。
- **v0.6.0の強制内容のうち、互換で維持するもの:** 未知Tool拒否、Code Mode経由のresearch.fetch拒否、`registryVerified` 未確認時のfetch拒否、厳格URL Prefix、URL不正時の拒否、厳格方式でのask→deny、Native deny/askの非緩和、拒否結果とエラー契約（`GUARD_BLOCKED` とメッセージ）、UNIDENTIFIEDの扱い。v3のGuard経路（§5）に乗せたうえで、旧設定と組込みProfileの組合せで同じ結果になることを確認する。
- **旧WebFetch（Erica research.fetch）の互換（F-002）:** 旧設定では、全8 Agentの解決済み規則で `execute` がdenyだけに到達し、Guardがexecute.beforeで `execute` Toolを拒否する。つまり、Code Modeが**実効的に禁止された経路**（§8.2の経路1）である。v0.6.0では、Code Modeの `execute` がスクリプト実行前に拒否されることを、既存受入 `acceptance-indirect-paths-blocked` が成功対照付きで実証済み（v0.6.0時点の証拠。v3 Buildでは§14 AC-03/AC-07で再確認する）。したがって旧設定の `webfetch` evaluateは、source相関に依存せず、v0.6.0と同じ規則（`registryVerified`、Prefix、ask→deny）で判定する。source欠落や記録漏れを理由に、正当な通常WebFetchを拒否しない。Code Mode内からのWebFetch Tool呼出しは、v0.6.0どおりexecute.beforeで拒否する。
- **一括切替（F-003）:** 任意のv3設定を旧Capability方式へ逆変換するAdapterは作らない。旧Engine（`capabilities.ts`/`policy.ts`/`resolver.ts`）は、新Engineへの切替（Options・Registry・Guard・`server.ts` が同じ `ResolvedPolicy` snapshotを使う状態）が完了するまで本番経路に残し、切替と同時に撤去する。旧設定の解析に必要な定義（旧 `permissions` のSchema解析、`matrix.ts` の `rulesFor`、`fetch-url.ts`）は、Legacy Adapterと組込みProfileの定義として残す。旧認可Engine（Capability ceilingによる判定）は製品に残さず、v0.6.0のoracleとしてテスト専用に凍結する。
- **旧設定を新しい緩いProfileへ自動変換しない。** 移行はOwnerが `permissions` を削除し、`policy` を書くことで行う。対応表と、等価なv3設定例を `docs/permission-v3.md` に載せる。
- **ロールバック:** `policy` を削除し、旧 `permissions` に戻すか、v0.6.0のPackageに戻す。状態を永続化しないため、移行に伴うデータはない。ただしHostの保存承認（H-3）は残る（§12）。
- **撤去するもの（切替時）:** `capabilities.ts`（Role ceilingによる上限検査とCapability表）、`policy.ts` の判定関数（`ownerEffect`/`fetchAllowFor`/`rulesForAgent`。解析部はLegacy Adapterへ移す）、`resolver.ts` のCapability別分岐。`parseEricaFetch` の解析はLegacy Adapter内に残すが、Agent固有の判定コードは残さない。`matrix.ts` の規則列は組込みProfileの定義として残す。

## 5. Native投影とGuardの責務

### 5.1 Native投影（主たる強制）

- AgentRegistryは、§3.3の解決済み規則をAgent contributionの `permissions` に設定する。それ以外の登録契約（同名を上書きしない、dispose、stream loss）は変更しない。
- **完全性検査（integrity）の変更:** `hasRulePrefix` の期待値を `rulesFor(role)` から**そのAgentの投影規則列**に変える（Profileによってはrole規則で始まらないため）。system/description/modeの一致は従来どおり。これでOwnerのProfile変更を衝突と誤判定しない。Global/Agent設定がHostによって後ろに追加されることは、prefix一致なので引き続き許容する。
- Hostの合成（H-1〜H-4、H-13）はFreedomの支配外。FreedomがHost/Session/Managed Policy/上流のdenyを緩和することはない。

### 5.2 Guard（最小の付加制約）

Guardは次の項目（G-a〜G-f）に限定する。それ以外の判定はNativeに委ねる。

| # | 責務 | hook |
| --- | --- | --- |
| G-a | 固定HOLD（§9）の拒否 | 両方 |
| G-b | Native承認が働かないToolへの制限（§5.3） | execute.before |
| G-c | MCP identityの照合（§6） | execute.before |
| G-d | Nativeだけでは表現できない明示的な追加制約: 厳格URL Prefix（§7.1）、Code Mode内fetch（§8.2） | evaluate |
| G-e | 受け取ったdeny/askを緩和しない。未知effectはdenyにする | evaluate |
| G-f | Hostが後ろに追加する規則（Global/Agent設定/Session）による暗黙の拡大を、action単位の上限で防ぐ | evaluate |

**evaluate hook**（Freedom管理AgentでCOLLIDED_DISPOSED以外）:

1. Identityは既存どおり（event.agentを優先し、欠落時はsessionAgent。未識別ならallow→ask）。
2. 受け取ったeffectが未知の値ならdeny。
3. actionがHOLD対象ならdeny。
4. **action単位の上限（G-f）:** そのAgentの解決済み規則列について、互換評価器（§5.4）で `action` の到達可能effect集合を求める。上限は、その集合で最も緩いeffectとする（allowを含めばallow、askが最も緩ければask、denyだけならdeny）。受け取ったeffectが上限より緩ければ、上限まで厳しくする。resource単位の判定はNativeに任せる。v0.6.0の「Capability ceilingによる上限・未知actionのdeny」は、この規則で同じ結果になる（旧設定では、上限がv0.6.0のceilingと一致する）。結果として、**Freedom Agentが使えるactionの種類と、そのaction全体で到達し得る最も緩いeffectは、Freedomの `policy` で上限が決まる。OpenCodeのGlobal/Session規則だけで、新しいactionが使えるようになったり、askのactionがallowになったりはしない**。狭める方向のHost規則（deny、ask）は、そのまま効く。
   - **S-03 保証範囲の限定:** これは**action単位の上限**であり、**resource単位の認可の保証ではない**。Profileがあるactionについて一部のresourceでもallowに到達するなら、上限はallowになる。そのため、Global/Session規則が同じaction内で別のresource（他のpath、他のURL、他のshellコマンド）をallowにする拡大は、Freedomは防がない。resource単位の最終認可はNative（Hostの評価）と、Host・Portal・IAM・OS・ネットワーク境界の責務とする。汎用のResource Protection Engineは追加しない。
   - Freedomがresource/Server単位で追加強制すると定義する範囲は、次の2つだけである。(i) 厳格URL Prefix（手順6、§7.1）、(ii) `mcp` 規則によるServer別のeffect解決（§6.2、execute.before）。これ以外にresource単位の保証はない。
5. `webfetch` は、§8.2の経路判定に従う。Code Modeが実効的に禁止されたAgent（旧設定を含む）は通常のWebFetchとして扱う。Code Modeを使えるAgentでは、通常のWebFetchだと肯定的に確認できたものだけを通常扱いとし、それ以外は `codemode.fetch` に従う（既定deny）。
6. `webfetch` で、`webfetch.prefixes` が有効な場合は、全resourceが `fetchURLAllowed` を満たさなければdeny。redirect hop（H-11/H-12、`assertNotDenied` 経由でもhookは呼ばれる）にも同じく適用する。厳格方式では、v0.6.0どおりaskをdenyにする（Prefix内はallowで運用する）。
7. それ以外は**変更しない**。

v2のcapability ceiling/Owner effectとの `max` 合成は、上のaction単位の上限に置き換える。上限の根拠は製品の固定表ではなく、Ownerの解決済みProfileになる。副作用として、Profileでaskまでしか到達しないactionは、Hostの保存承認（Allow always）でもask（承認待ち）のまま残る（v0.6.0のKira shellと同じ）。保存承認を使いたいactionは、Profileにallow規則を書く。

**execute.before**（既存どおり、event.agentだけを使い、欠落・不正なら拒否）:

1. HOLD対象のToolなら拒否。
2. 権限キーを求める。`info.options.permission` がown dataで読めればそれを使う（H-7と同じ規則。Host組込みの `write`/`patch` は `edit` を宣言している）。`info` が欠落または読めない場合は、v0.6.0のTool→action表と同じ固定の互換表（`write`→`edit`、`patch`→`edit`）を適用し、それ以外はTool名を使う。旧設定でのv0.6.0互換（Kiraの `write`/`patch` 許可、read-onlyの拒否）を、`info` の有無に依存させないためである。
3. keyが `mcp` 規則の投影名に一致すれば、MCP Toolとして§6の照合を行う。namespaceがあるだけではMCPとみなさない。Host組込みToolもnamespaceを持つ（例: `opencode_session_search`、namespace `opencode.session`）。
4. Freedomの互換評価器（§5.4）で、keyの**到達可能effect集合**を求める。
   - 全resourceでdeny → `GUARD_BLOCKED`（Nativeでも非表示になる。H-7の二重化）。
   - Native承認が働くTool（§5.3の集合）→ allow/askを決めずに通す（NATIVE_REQUIRED）。
   - Native承認が働かないTool → 到達可能集合にaskまたはdenyが含まれれば拒否（ASK_UNAVAILABLE）。allowだけなら通す。
5. `codemode:true` の内部呼出しにも同じ処理を適用する（§8.1）。
6. keyが `webfetch` で、上の手順で拒否しなかった場合は、§8.2のWebFetch用Ledgerに（sessionID、呼出しID）→（Agent、経路: 直接/Code Mode内）を記録する。記録は判定を変えない。記録の失敗・容量超過は、後のevaluateで拒否側にだけ働く。MCP Toolは記録しない（F-001）。

### 5.3 Native承認が働く経路と働かない経路

`execute.before` でdenyを強制できることと、askを実現できることは別。Native承認（ask）が成立するのは、Tool本体が `permission.assert` を呼ぶ場合に限られる。

- **assertを呼ぶ集合（固定Host v2.5.1で確認済み、製品内の固定表）:** `read`, `glob`, `grep`, `edit`, `write`, `patch`, `shell`, `webfetch`, `websearch`, `skill`, `question`, `subagent`, `todowrite`、および**`mcp` 規則で照合し、namespaceが一致したMCP Tool**（`tool/mcp.ts` が常にassertする）。この表はHost版の知識であり、MCP/Agentを追加しても変更は不要。Host版を更新するときに再確認する。
- **それ以外**（assertを呼ばない組込みTool。namespace付きのもの、例えば `opencode_session_search`・`opencode_session_read`・`opencode_session_interrupt` を含む。第三者Plugin Tool、`execute`、`mcp` を使わず `rules` の平坦な名前だけで許可したMCP Tool）: **askはallowとして通さず、拒否する。** Ownerは、これらのToolをallowかdenyで指定する。Plugin Toolが内部でassertしていても、Freedomは汎用的には確認できないので同じく扱う。第三者Plugin Toolの承認制が必要なら、そのPlugin自身の `options.permission` とassertに頼るよう案内する（Freedomは保証しない）。
- **Resource制限:** assertを呼ばないToolについて、Freedomはinputの意味を汎用的に解釈しない。そのため、**resourceの一部だけをdenyする規則は「到達可能集合にdenyを含む」と扱い、Tool全体を拒否する**（安全側）。assertを呼ぶToolのresource制限は、Nativeが強制する。

### 5.4 互換評価器

H-15によりNativeの評価器を直接再利用できない。そのため、v2.5.1の `Wildcard.match`、`matchesAction`（`explicitActions` を含む）、`matchLast`、`reachableEffects` の**非パス部分**だけを製品内に移植する（既存の `test/unit/support/host-wildcard.ts` を製品へ昇格）。用途は**action単位の到達可能effectの算出**（execute.beforeのTool単位判定と、evaluateのG-f上限）に限る。resource単位の最終判定はNativeに任せる。action単位なのでpathの大文字小文字の扱い（`ignoresCase`）は不要で、移植しない。Host版に追従しているかは、mirror testで固定する。

## 6. Direct MCP と Cloudflare MCP Portal

### 6.1 識別子の区別

| 名前 | 意味 | Freedomの扱い |
| --- | --- | --- |
| Native action | `permission.assert` のaction。MCPでは `effectiveName` | Native規則の照合対象 |
| effective tool name | モデルに見えるTool名（= MCPのaction） | execute.beforeの `event.tool` |
| namespace | `normalize(server)`。登録時に宣言されたもので、認証済みServer identityではない | execute.beforeの `info.options.namespace` で照合 |
| Toolの登録元 | どのPlugin/Hostが登録したか | 公開APIでは取得できない（残余リスク） |
| 実際のMCP Server | 接続先プロセス/URL | OpenCode設定とOwnerが管理。Freedomは検証しない |
| Portal内の上流Tool | Portalが公開する各サービスのTool（例: `git-hub-mcp-server_create_branch`） | PortalのTool名の一部。認可はPortal/IAM/Cloudflare Accessに委ねる |

### 6.2 `mcp` 規則の投影と照合

- **Native投影:** `{server:S, tool:T, effect:E}` は `{action: N(S)_N'(T), resource:"*", effect:E}` に投影する。`N` はnamespace正規化（`[^a-zA-Z0-9_-]`→`_`、`.`→`_`）。`N'` はTool名の正規化で、Wildcard文字 `*`/`?` は保持する。これでNative側のassertと表示（H-7）が同じ方針になる。
- **execute.beforeの照合（G-c、S-01）:** 平坦なaction名は、別のServer由来の規則にも一致し得る（H-5）。そのため、「namespaceが一致する規則がどれか1つある」ことを許可の条件にしない。**実際のnamespaceに対応する規則だけで、そのToolのeffectを解決する。**
  1. `M` = 投影action（Wildcard込み）が `key` に一致する `mcp` 規則の全体（解決順）。`M` が空なら、MCP規則の対象外とし、通常の手順（§5.2 execute.beforeの4）に進む。
  2. `info.options.namespace` が取れない → 拒否（MCP_IDENTITY_UNAVAILABLE）。
  3. `Own` = `M` のうち、Serverの正規化名がnamespaceと一致するもの。`Own` が空 → 拒否（MCP_IDENTITY_MISMATCH）。例: Server `a` 向けの `a_*` だけがあり、Server `a_b` のTool `c`（`a_b_c`）が来た場合。
  4. `ownEffect` = `Own` の最後の規則のeffect（Server別の規則として解決した値）。`nativeEffect` = そのAgentの解決済み規則列全体での `key` の到達可能effectのうち最も緩いもの（§5.4。他のServerの規則や `rules` の平坦な名前を含む、Native投影規則から求めた上限であり、Hostの最終判定ではない）。
  5. **単純な衝突拒否（F-001、Owner採択）:** 次の表で決める。

     | ownEffect | nativeEffect | Freedomの処理 |
     | --- | --- | --- |
     | deny | deny / ask / allow | 拒否（MCP_PROFILE_DENY） |
     | ask | deny | 拒否（PROFILE_DENY） |
     | ask | ask | Nativeへ委譲（NATIVE_REQUIRED） |
     | ask | allow | 拒否（MCP_RULE_CONFLICT） |
     | allow | deny | 拒否（PROFILE_DENY） |
     | allow | ask | Nativeへ委譲（NATIVE_REQUIRED） |
     | allow | allow | Nativeへ委譲（NATIVE_REQUIRED） |

     **ownEffect=askかつnativeEffect=allowの衝突は常に拒否する**（Gate F-2(c)の結果にかかわらない）。他のServer由来のallowで、対象Serverのdeny/askを緩和しない。Native側のdeny/askは解除しない。
  6. **Hostが追加する規則によるaskのallow化の防止:** 委譲したask（ownEffect=nativeEffect=ask）は、evaluate hookのaction単位の上限（§5.2 G-f）で守られる。その `key` のProfile上の上限はaskなので、Global/Session規則や保存承認がallowを返しても、Freedomはaskに戻す。Managed Policyのaskは、Hostの必須askとして残る（H-2）。非対話実行ではH-4のとおり、人間の承認は保証しない。
  - **MCP認可用のLedgerは持たない。** 呼出しIDとownEffectを対応付ける仕組み、確認定数、evaluate時のLedger照合は、R0.2.0から廃止した。Gate F-2(c)（MCPのassertの `source.id` とexecute.beforeの呼出しIDの一致）は参考観測として残してよいが、成立条件にはしない。
  - **代表的な衝突の扱い**（Server `a`、`a_b`、Tool名 `b_c`/`c` で同じaction `a_b_c` になる場合）:

    | 規則 | 対象 | 結果 |
    | --- | --- | --- |
    | a deny / a_b allow | Server `a` のTool `b_c` | ownEffect deny → 拒否 |
    | a deny / a_b allow | Server `a_b` のTool `c` | ownEffect allow。nativeEffectは規則の順で決まる。a_bが後ならallow → 委譲、aが後ならdeny → 拒否 |
    | a allow / a_b deny | Server `a_b` のTool `c` | ownEffect deny → 拒否 |
    | a allow / a_b deny | Server `a` のTool `b_c` | ownEffect allow。nativeEffectがdeny（a_bが後）なら拒否、allow（aが後）なら委譲 |
    | a ask / a_b allow | Server `a` のTool `b_c` | nativeEffectがallow（a_bが後）なら衝突として拒否、ask（aが後）なら委譲 |
    | a allow / a_b ask（逆方向） | Server `a_b` のTool `c` | nativeEffectがallow（aが後）なら衝突として拒否、ask（a_bが後）なら委譲 |
    | namespace欠落 | 任意 | 拒否（MCP_IDENTITY_UNAVAILABLE） |
    | namespace不一致（対応する規則なし） | 任意 | 拒否（MCP_IDENTITY_MISMATCH） |

  - 衝突の拒否は、平坦な名前が重なる呼出しだけに適用される。接頭辞が重ならない通常のMCP（例: `fixture`、`nexus`）はownEffect＝nativeEffectとなり、通常どおり使える。設定例では、接頭辞が重ならないServer名を推奨する。
  - 独自のMCP GatewayやServer固有のAdapterは追加しない。上の手順は、設定に書かれた `server` 名と実行時のnamespaceだけで動き、MCP Server・Toolの追加にコード変更を要しない。
- **設定上の衝突:** 同じProfile解決結果の中で、異なる `server` が同じ `N(S)` になる場合は設定を無効にする。実在のServer同士が正規化後に衝突するかどうかは、Freedomには分からない（残余リスク）。
- `rules` に `nexus_*` のような平坦なMCP action名を直接書くことも許容する（Nativeの書式）。ただし、**名前一致のみで、Server identityは保証しない**と文書化する。identityが必要な場合は `mcp` を使う。
- **新しいMCPの追加:** OpenCode設定にServerを追加し、Profileに `mcp` 規則を1行加えるだけ。Freedomのコード・テスト・Releaseは不要（主要受入AC-01）。

### 6.3 Cloudflare MCP Portal

- Hostから見るとPortalは1つのMCP Server（例: `cf-mcp-portal`、`cf-mcp-portal-personal`、`cf-mcp-portal-work`）。Freedomが照合できるのは**Portal（Server）単位のidentityと、Tool名パターン**まで。
- Portal内の上流Server・Toolの選別は、**Portal側のTool exposure、Cloudflare Access、IAMに委ねる**。Freedomは上流Toolの台帳を持たない。`{server:"cf-mcp-portal", tool:"git-hub-mcp-server_*"}` のような上流接頭辞パターンは書けるが、これは**Portalの命名に依存した名前一致**であり、上流identityの保証ではない。
- Personal/Workや書込み能力を持つPortalの一括許可は、Ownerがまだ承認していない。設定例では既定denyとし、コメントで明示する（§11）。
- Cloudflare側のCode Mode（Portalが提供する実行Tool）は、Hostから見ると1つのMCP Tool。opt-in時は `mcp` 規則で許可し、内部の実行・認可はPortalに委ねる。

## 7. WebFetch / WebSearch

### 7.1 二つの方式

- **厳格方式（v0.6.0 research.fetch相当）:** `webfetch.prefixes` を指定する。Native投影（Prefix allow + hazard deny）とGuard（`fetchURLAllowed`: https、credential・port・query・fragment・%なし、内部ホスト接尾辞の拒否）を併用する。redirect hopにもGuardを適用する（H-12）。v0.6.0と同じ安全性を保持する。
- **実用方式（公開Web向け）:** `rules` で `{"action":"webfetch","resource":"https://*","effect":"ask"}` や、サイト単位のallowを書く。Nativeの評価のみで、**内部ホストやSSRFを防ぐ保証はない**（公開ホスト名判定で内部通信を防いだことにはしない）。redirect hopではaskが問われず、denyだけが効く（H-12）。そのため、redirectを含む厳格な境界が必要な場合は厳格方式を使う。ネットワーク境界（社内宛先への到達可否）はOS/ネットワーク側の責務として文書化する。
- **WebSearch:** `websearch` actionの規則で指定する。検索クエリが外部に送られるデータ境界であることを、設定例に注記する。

## 8. Code Mode

### 8.1 executeと内部アクセスの分離

- **利用可否:** `execute` actionの規則で決まる。denyならHostがCode Modeを無効にする（H-8）。`execute` はassertを呼ばないため、§5.3によりaskは拒否となる。Ownerはallowかdenyで指定する。
- **内部Tool:** Code Mode内のNative Tool、MCP、Plugin Toolの呼出しは、通常の呼出しと**同じ規則**で判定される。Hostの内部Tool一覧の絞込み（H-7）と、Freedomのexecute.before（`codemode:true`）の両方を通る。`execute` を許可しても内部Toolの権限は広がらない。
- **Code Mode内のファイル操作:** `Bun.file` の読み書きは、`read`/`edit` actionとしてNativeで評価される。

### 8.2 Code Mode内の直接fetch

- H-11のとおり、method/headers/bodyを任意に指定できるため、**外部への送信や変更操作になり得る**。通常のWebFetch（GETによる取得）と同じ能力とはみなさない。
- **経路の区別（G-d、S-02、F-002）:** 次の6つを区別する。(1) Code Modeが実効的に禁止された経路、(2) Code Modeを使える経路、(3) Code Mode内の直接fetch、(4) 通常のWebFetch Tool（直接呼出し）、(5) Code Mode内からのWebFetch Tool呼出し、(6) 旧設定のresearch.fetch。
- **「Code Modeが実効的に禁止されている」の定義:** そのAgentの解決済み規則で `execute` の到達可能effectがdenyだけであり、かつGuardがexecute.beforeで `execute` Toolを拒否すること（§5.2 execute.beforeの4。`execute` はassertしないので、拒否はGuardが行う）。設定にdenyが書かれているだけでは足りない。この拒否が実際に効くことは、v0.6.0では既存受入で実証済み、v3 BuildではTask 8（AC-07）で再確認する。再確認がPASSするまで、v3の新しいProfileについて「実効的に禁止」と報告しない（旧設定の判定はv0.6.0の実証済み経路を維持する）。限界として、以前に `execute` を許可していた間に始まり、中断から再開されたCode Mode Runは、hookを再び通らない（H-10、§8.3）。
- **判定手順（evaluateの `action=="webfetch"`）:**
  1. **Code Modeが実効的に禁止されたAgent**（旧設定の全Agentを含む）→ 通常のWebFetchとして判定する（Native規則、`webfetch.prefixes`、`registryVerified`、厳格方式のask→deny）。source相関は使わない。
  2. **Code Modeを使えるAgent:** 次の条件をすべて満たすものだけを通常のWebFetchとする。
     - `metadata` にown dataの `method` キーがない。
     - `source.id` が、execute.beforeで記録したWebFetch Toolの呼出し記録にあり、記録のSession・Agentがeventと一致する。
     - その記録の経路（直接呼出し、またはCode Mode内からのTool呼出し）について、固定Host上でsource相関が確認済みである（確認定数、§10）。

     それ以外（source欠落・読めない、記録なし、Ledgerの容量超過やFIFOによる破棄、Session/Agentの不一致、未確認経路、`method` あり）は、すべてCode Mode直接fetchとして `codemode.fetch` に従う（既定deny）。記録の欠落や相関の失敗が、既定denyをallowへ戻すことはない。
- **WebFetch用の記録（Ledger）:** setup単位のメモリ上の有界集合（最大1024、FIFO）。キーは（sessionID、呼出しID）、値は（Agent、経路）。公開APIの `execute.before` イベントの値だけを使う。これは通常のWebFetchを肯定確認するためだけに使い、MCPの認可には使わない（F-001）。
- **確認定数:** `WEBFETCH_DIRECT_SOURCE_CONFIRMED`（経路4: 直接GETとredirect hop）と `WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED`（経路5）。どちらも既定false で、Gate F-3でその経路を実測してPASSしたときだけtrueにする。一部の経路のPASSを、別の経路へ広げない。falseの間、Code Modeを使えるAgentでは、その経路の通常のWebFetchも `codemode.fetch`（既定deny）で判定される。これは対象Profileに限った実効的な制限であり、Code Modeが禁止されたAgentや旧設定には影響しない。Code Mode内の他のTool（`read`、MCP等）も止めない。
- **方針:** `codemode.fetch` が `"deny"`（既定）なら、Code Mode直接fetchをdenyにする。`"rules"` ならNativeの `webfetch` 規則に従う（G-fの上限、Native deny/askの非緩和を含む）。`webfetch.prefixes` がある場合は、どの経路でもPrefix検査を適用する。v0.6.0の「Code Mode経由のresearch.fetchは拒否」は、旧設定ではexecute.beforeでの拒否（経路1）で維持される。
- **制限の明示:** headers/bodyはmetadataに載らないため、Freedomは**送信内容を制限できない**。`"rules"` を選ぶことは、URL規則に一致する宛先に任意のmethod・本文を送れるという、Ownerの明示的な選択である（設定例に注記）。
- **`opencode:` URL:** `shell` actionとして評価され、resourceは `opencode api <method> <path>`、保存承認のパターンは `opencode *` になる（H-11）。実際の権限境界は、そのAgentの `shell` 規則がこのresourceをどう評価するかで決まる。shellを広くallowにしたProfileでは、Code Modeから任意methodでHostのAPI（Session・設定等）を呼べることになる。Freedomは追加の制約を加えない。Code Modeを許可するProfileでは、Ownerが選べる安全側の設定として、`{"action":"shell","resource":"opencode *","effect":"deny"}` を設定例と文書で示す（§11）。これはProfileの記述であり、製品の固定denyではない。`ask` を選ぶ場合、承認はNative承認に依存する。非対話実行ではH-4によりallow/denyに解決され、保存承認（`opencode *` パターン、H-3）は以後のaskを自動で決着させ得ることを明記する。
- **redirect:** askは問われない（H-11）。厳格方式のPrefix検査はhopにも適用する。

### 8.3 中断・再開、設定変更の適用時点

- Profile/Policyはsetup時のsnapshot。変更はHost（Plugin）の再起動後に、新しいAgent規則として反映する。
- **反映するもの:** 再起動後の新しいSession、既存Sessionの新しい呼出し（Agent規則はHostが評価時に参照するため）。
- **反映を保証しないもの:**
  - 再開されたCode Modeの呼出し（hookを通らず、初回の結果を再利用する。H-10）
  - 実行中のJob
  - 保存承認によるaskの自動決着（H-3）
  - Session permissions
- 権限の取消しを確実にするには、該当actionをdenyにし、Hostを再起動したうえで、再開予定のCode Mode Run・Jobを取り消す（運用手順として文書化する）。独自のJob管理は作らない。

## 9. 固定HOLD（設定で解除不可）

- `freedom_prepare_session` Tool/action（未登録のまま。denyは末尾規則とGuard G-aで維持）
- Freedom独自のSession Preparation / Handoff、Task 8（未実装のまま）
- G3を前提とする機能。`G3_CONFIRMED=false`、G3 FAIL/HOLDを維持
- `allowedDirectories` は従来どおり検証するだけで、効果はない

Native `subagent`、`external_directory`、`execute`、Web、MCPは固定HOLDではない（Profileで指定する）。

## 10. 技術成立性Gate（実装Task 0で実施）

隔離Harness（既存の固定Host tarball SHA-256確認、専用root・Cache・TMPDIR、容量・inode・quota・書込み可否の事前確認、外部ネットワーク遮断とloopbackのみのMock通信、実Credential・実データ・実LLM・通常Socketの不使用、起動したfixtureプロセスの停止確認）で、設計判断に必要な4点だけを確認する。`env -i` だけをネットワーク隔離の証拠にしない。隔離条件が成立しない場合、Runtime GateはBLOCKEDとし、静的検証・実装とは区別する。現時点の結果はすべてNOT_RUN。

**観測の成立性（S-04）:**

- 現行FreedomのAgentでは、v0.6.0のdenyによって、観測対象（MCP、Code Mode、fetch、assertしないTool）に到達できない。Gateでは、隔離環境内だけで有効な**非FreedomのFixture Agent**（例: `gate-probe`。Native規則で対象actionをallowにしたもの）と、**観測Plugin**（hookの入力を記録するだけで、判定を変えないもの）を使う。F-1だけは、Freedom自身の登録挙動を見るため、Freedom Agentを対象にする。
- F-2/F-3は、観測Pluginの記録とTool/fetchの実際の結果（Fixture MCPの応答、Web Mockのアクセスログ）の両方で、**対象のToolやCode Modeの経路が実際に呼ばれたこと**を確認する。記録がないだけの場合は、PASSではなくUNKNOWNとする。
- F-4では、次の5つを区別して記録する: (i) Tool一覧からの除外、(ii) 名指しの呼出しをHostが拒否したか、(iii) execute.beforeに到達したか、(iv) execute.beforeでの拒否が実際に効いたか、(v) Tool本体が実行されたか（副作用の有無）。非表示であること（i）を、Guardの拒否の成立（iv）と読み替えない。(iv)の確認には、観測だけでなく、**対象Toolを明示的に拒否するFixture Plugin**を使う。拒否の対照に加えて、同じToolを拒否しない構成で正常に実行できる**成功の対照**を設ける。
- Gateで使うHostの設定キー（Global permission、Agent定義、MCP Server、Code Mode有効化）は、固定Host v2.5.1の実際のSchema（`@opencode/schema` の `config`）に従う。

| Gate | 確認内容 | 不成立時の扱い |
| --- | --- | --- |
| F-1 | (a) Global permissionsがFreedom Agentの規則に追加されるか。(b) OpenCode設定の `agents["freedom/kira"]` が `COLLIDED_DISPOSED` を起こすか | (a) 追加されない場合: 「Global規則はFreedom Agentに適用されない。必要なものはProfileに書く」と文書化する。(b) 起こす場合: freedom/*のNative Agent設定は非対応と文書化し、設定はFreedom `policy` に一本化する（理由の分かる固定ログを出す） |
| F-2 | (a) Fixture MCP Toolのexecute.beforeで、`info.options.namespace` が直接呼出しとCode Mode内部呼出しの両方で得られるか。(b) Tool一覧のaction名がH-5の正規化と一致するか。(c)（参考観測。F-001により成立条件ではない）MCP Toolのassertのevaluateで、`source.id` がそのexecute.beforeの呼出しIDと一致するか | (a) 得られない経路では、`mcp` 規則の対象となるTool呼出しを拒否する（Fail-Closed）。他機能は継続。(b) 不一致なら、`mcp` 規則の投影が効かないため該当Toolを拒否し、Owner判断事項として報告する。(c) 結果にかかわらず設計は変わらない（ask/allowの衝突は常に拒否） |
| F-3 | 次の各経路で、evaluateの `source.id`・`metadata.method`・execute.beforeの呼出しID・redirect hopの相関を記録し、Web Mockで実際の通信を確認する: (4a) WebFetch Toolの直接GET、(4b) WebFetch Toolのredirect、(3a) Code Mode直接fetchのGET、(3b) 同POST（body付き）、(3c) 同redirect、(5) Code Mode内からのWebFetch Tool | (4a)(4b)の両方がPASSのときだけ `WEBFETCH_DIRECT_SOURCE_CONFIRMED` をtrue、(5)がPASSのときだけ `WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED` をtrueにする。それ以外はfalseのままで、Code Modeを使えるAgentの該当経路は既定denyになる（§8.2）。(3a)〜(3c)で `metadata.method` か未記録の `source.id` が観測されなければ、Code Mode直接fetchが通常扱いされる経路がないことを確認できないので、該当Agentの `webfetch` は全経路で `codemode.fetch` に従う |
| F-4 | 上の(i)〜(v)。assert非経由Tool（`opencode_session_search`）と `execute` で、拒否Fixtureの構成と成功の対照の構成を比較する | §10.1のとおり |

Gateの結果は、実装計画に戻して反映する。不成立の経路だけを限定停止（Fail-Closed）し、無関係な機能は継続する。F-3の結果は、製品内の確認定数 `WEBFETCH_DIRECT_SOURCE_CONFIRMED`・`WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED`（`src/guard/gates.ts`。`G3_CONFIRMED` と同じ方式で、既定false）に、経路ごとに反映する。定数をtrueにしてよいのは、その経路の証跡がPASSのときだけとする。MCPについては確認定数を持たない（F-001）。

### 10.1 Runtime受入の境界（F-004）

- **PASS:** 確認したHost・Tool・呼出し経路の範囲でだけ、後続作業を続ける。観測していない経路へ保証を広げない。
- **FAIL:** 拒否Fixtureが実際に拒否したのにTool本体が実行された場合、または未承認の副作用を観測した場合は、実装・受入を停止し、実測の証拠と影響範囲をOwnerに報告する。採択済みの認可方式を無断で変えない。
- **UNKNOWN / BLOCKED / NOT_RUN:** 安全に独立した静的実装（Task 1〜7、Task 9の文書）は続けてよい。対象のRuntime経路は受入未成立として扱い、Guardによる拒否が保証されているとは表示しない。その経路の公開・実利用を可能と判定しない。実際のFAILとは区別して記録する。
- **隔離:** 既存Harness（`runner.sh` の `env -i`、専用HOME/XDG/TMPDIR、pidfileによる停止、loopbackのMock）の責務は、プロセス環境とファイルの分離までである。外部ネットワークの遮断は、Harnessとは別の既存の隔離環境の責務とする。`env -i`、専用TMPDIR、loopbackのMockだけでは遮断の証拠にならない。既存の安全な隔離環境を使えない場合、Runtime GateとTask 8はBLOCKEDとする。新しい隔離基盤の開発、OS・Firewall設定の変更は、計画に加えない。
- **固定Toolchain:** Runtime試験は、固定のBun 1.4.5を含む§7の固定Toolchainで行う。過去のToolchain例外は引き継がない。固定版が使えない場合は、そのRuntime試験をBLOCKEDとする（2026-12-16時点の観測では、作業環境のBunは1.4.2。実装時の確認事項）。
- 現時点の結果はすべてNOT_RUN。

## 11. 全8 Agentの設定例（代表）

```jsonc
"policy": {
  "version": 3,
  "profiles": {
    "read": { "extends": ["freedom:v06-base"] },
    "explore": { "extends": ["read"], "mcp": [
      { "server": "codegraph", "tool": "*", "effect": "allow" },
      { "server": "nexus", "tool": "*", "effect": "allow" } ] },
    "research": { "extends": ["explore"],
      "rules": [ { "action": "websearch", "resource": "*", "effect": "allow" },
                 { "action": "webfetch", "resource": "https://*", "effect": "ask" } ],
      "mcp": [ { "server": "cf-mcp-portal", "tool": "context7_*", "effect": "allow" },
               { "server": "cf-mcp-portal", "tool": "exa-with-api-key_*", "effect": "allow" } ] },
    "review": { "extends": ["explore"], "rules": [ { "action": "shell", "resource": "*", "effect": "ask" } ] },
    "diagnose": { "extends": ["explore"], "rules": [ { "action": "shell", "resource": "*", "effect": "ask" } ] },
    "implement": { "extends": ["explore"],
      "rules": [ { "action": "edit", "resource": "*", "effect": "allow" },
                 { "action": "shell", "resource": "*", "effect": "ask" },
                 { "action": "todowrite", "resource": "*", "effect": "allow" },
                 { "action": "external_directory", "resource": "*", "effect": "ask" },
                 { "action": "subagent", "resource": "*", "effect": "allow" },
                 { "action": "execute", "resource": "*", "effect": "allow" },
                 // Code Modeを許可するProfileでの安全側の選択（製品の固定denyではない）。
                 // `opencode:` URLは shell action（resource `opencode api <method> <path>`）で評価されるため、
                 // 広いshell allow/askのままだと、Code ModeからHost APIへ到達し得る。askにする場合は、
                 // 非対話実行（H-4）と保存承認（H-3）の影響を受ける。
                 { "action": "shell", "resource": "opencode *", "effect": "deny" } ],
      "codemode": { "fetch": "deny" } }
    // Personal/Work Portal、書込み系Portal Tool、Cloudflare側Code Modeは未承認: 既定deny（記載しない）
  },
  "default": "read",
  "agents": {
    "freedom/erica":   { "profile": "research" },
    "freedom/meyrin":  { "profile": "explore" },
    "freedom/andrew":  { "profile": "review" },
    "freedom/athrun":  { "profile": "research" },
    "freedom/kira":    { "profile": "implement" },
    "freedom/mu":      { "profile": "diagnose" },
    "freedom/lacus":   { "profile": "research" },
    "freedom/cagalli": { "profile": "read", "rules": [ { "action": "websearch", "resource": "*", "effect": "allow" } ] }
  }
}
```

Server名は例。実際の名前は、設計時点の最新SSOTと実効設定で確認する。`review`/`diagnose` のshell askは、Native承認が働く経路（§5.3）。非対話実行ではH-4によりallow/denyに解決されるため、人間の承認は保証しない。

### 11.1 Agent Promptの扱い（設計上の判断）

現行の8 Specのsystem promptには「MCPを使わない」「Webを検索しない」などの**権限の記述**がある。これはProfileによる許可と矛盾し、実用性を損なう。そこで、Promptからは権限の記述を除き、**役割・出力形式と「提示されたToolの範囲で作業し、権限外の操作を回避しない」という一般原則**に置き換える。Promptは認可の保証ではない（Issue §5）。AgentSpecのrevisionとsystemの変更は、integrity・markerのテスト更新を伴う。read-only系Agentの名前やPromptは、Profileに対して何も保証しない。

## 12. dotfiles-aiへの反映例（Owner承認後に別Taskで実施）

- APMのSSOTで、Freedom pluginの `options.policy` を生成する。Profile定義はSSOTに1か所で置き、OpenCode V2の実効設定へ出力する。
- Freedom Agent向けのNative `agents["freedom/*"]` は書かない（F-1(b)の結果次第で確定）。
- Direct MCP（Skillport、Nexus、CodeGraph、Chronos Graph、AWS MCP等）は、Profileの `mcp` で許可する。Portal（Default）は、上流接頭辞パターンで調査系だけを許可する。Personal/Workは記載しない。
- Code ModeのON/OFF、Portalのopt_in移行、実Credentialの利用は、それぞれ別にOwnerが承認する。差分例を `docs/permission-v3.md` に載せる。実際の変更は行わない。

## 13. 観測

`observe:true` のときだけ、既存のJSON 1行ログを出す（setupごとに最大100行）。語彙は固定:

- `stage`
- `agent`（固定ID/UNIDENTIFIED/NON_FREEDOM/COLLIDED_DISPOSED）
- `key_class`（NATIVE_ASSERTING/NON_ASSERTING/MCP/CODEMODE_FETCH/HOLD）
- `reason`（HOLD, ASK_UNAVAILABLE, PROFILE_DENY, PROFILE_CEILING, MCP_PROFILE_DENY, MCP_RULE_CONFLICT, MCP_IDENTITY_MISMATCH, MCP_IDENTITY_UNAVAILABLE, CODEMODE_FETCH_DENIED, RESOURCE_NOT_ALLOWED, ASK_NOT_SUPPORTED, AGENT_UNVERIFIED, UNIDENTIFIED, UNKNOWN_EFFECT, NATIVE_UNCHANGED, NOT_MANAGED, NATIVE_REQUIRED）
- `disposition`、`applied`、`final_host_effect:"UNKNOWN"`

`observe` はbooleanのみとする。

**ログ契約（F-005）:**

- 出力は上の固定語彙だけとする。設定由来の文字列（Profile名、MCP Server/Tool名、resourceパターン）、秘密情報、Toolの入力、URL、Credentialは出さない。新しい `reason` を足す場合は、この一覧と実装計画を同時に更新する。
- Freedomは最終的なHostの判定を知らないため、`final_host_effect` は常に `"UNKNOWN"` とする。
- ログの出力・整形・書込みの失敗は、認可の判定を変えない。失敗時も、判定済みのdeny/askはそのまま適用し、allowへ緩めない。
- 既存の `server.ts` の観測ログ（evaluate/execute.before）を、新しいDecision型（Task 5）の固定語彙に合わせて更新する。

受入でidentityの照合結果を確かめる場合は、既存のテスト専用Observer（`makeEvaluateTestObserver` と同じ方式で、製品の設定からは有効にできないもの）を使う。永続ストアや新しいAPIは作らない。

## 14. 受入条件（代表経路）

| ID | 条件 |
| --- | --- |
| AC-01 | **主要受入:** 隔離Harnessで、Freedomのコードを変更せずにFixture MCP Serverを新規に追加し、設定だけで許可（成功）と拒否（GUARD_BLOCKED/非表示）を切り替えられる。identityの照合結果を観測できる |
| AC-02 | Profileの切替で許可/拒否が変わる。Primary SessionとNative Child Session（subagent）の両方で意図した規則が適用される |
| AC-03 | 旧設定のgolden等価（§4）。`policy` なしでv0.6.0の既存Unit/Integrationテストが全て通る。既定で権限が広がらない。旧WebFetch互換（F-002）: Erica（旧設定）の許可URLへの直接WebFetchが、source欠落でも成功する。Code Mode経由のresearch.fetchは拒否。`registryVerified=false`、厳格Prefix外、不正URLは拒否。Native deny/askを緩和しない。拒否時のエラー結果はv0.6.0と同等 |
| AC-04 | 無効な設定（循環、未知Profile、`permissions`と`policy`の併存、不正effect、予約名の再定義、正規化衝突）では何も登録されない |
| AC-05 | assert非経由Toolのask→拒否、deny→非表示かつ拒否、allow→成功。assertするToolのask→Native承認（対話実行のMock）。`write`/`patch` は、`info` 欠落時も `edit` の規則で判定される |
| AC-06 | MCP namespaceの不一致・欠落で拒否。§6.2の衝突表（a deny/a_b allow、a allow/a_b deny、a ask/a_b allow、a allow/a_b ask）が表のとおりに決まり、ask対allowは常に `MCP_RULE_CONFLICT` で拒否される（Ledgerやsource相関で許可に変わらない）。規則の記述順を入れ替えても結果が変わらない。対象Serverのdeny/askが他Serverのallowで緩和されない。委譲したaskを、Hostが追加したallow規則でallowにできない（G-f）。正規化衝突の設定は無効。通常の新規MCP追加（設定だけ）の成功対照 |
| AC-07 | Code Mode（§8.2の6経路）: execute deny→`execute` Toolが本体実行前に拒否される（v3 Profileでの「実効的に禁止」の再確認）、execute deny＋通常のWebFetch→通常どおり判定、execute allow＋内部Tool deny→内部が拒否、Code Mode直接fetch（GET・POST・redirect）が既定でdeny、`"rules"` で許可、厳格Prefix外のURL・redirect hopは拒否。execute allowのAgentで、通常のWebFetch Tool・Code Mode内のWebFetch Toolは、対応する確認定数がtrueの場合だけ通常どおり判定し、falseの場合とsource欠落・Ledgerの欠落/容量超過/不一致の場合は `codemode.fetch` に従う。どの経路でもNative deny/askを緩和しない |
| AC-08 | HOLD: Profileで `freedom_prepare_session` をallowにしても拒否。`G3_CONFIRMED=false` |
| AC-09 | 8 Agentの設定例（§11）で、各1シナリオの代表的な成功と拒否（Erica: Web/MCP調査、Meyrin: 探索、Andrew: レビュー、Athrun: 設計、Kira: 実装・テスト、Mu: 読取り診断、Lacus/Cagalli: 調査系）。全組合せは要求しない |
| AC-10 | Unit/Typecheck/Build/Integration（skipなし）/Package検証、tgzの実物確認とSHA-256の記録 |
| AC-11 | Gate F-1〜F-4の結果を記録する。観測不足・未実行・実際のFAILを区別する |

機能実装、限定受入、公開、dotfiles-aiへの導入、実利用は、それぞれ独立に記録する。dotfiles-aiへの導入と実利用は本計画の範囲外（別承認）。

## 15. 強制保証の範囲と残余リスク

| 項目 | 保証 | 残余 |
| --- | --- | --- |
| Native投影規則 | Hostが評価する（Freedomの支配外の合成を含む） | Global/Session/Managed/保存承認との合成結果はHostが決める。F-1の結果次第で、Global規則が付かない |
| action単位の上限（G-f） | Host追加規則によるaction単位の拡大（新しいaction、ask→allow）を防ぐ | **resource単位の認可は保証しない。** 同じaction内のresourceの拡大（例: Profileでは一部のpathだけを許可しているのに、Global/Session規則が別のpath・URL・shellコマンドを許可する）は防がない。resource判定はNativeとHost/Portal/IAM/OS/ネットワークの責務 |
| resource/Server単位の追加強制 | 厳格URL Prefix（§7.1）と、`mcp` 規則のServer別effect解決（§6.2）に限る | それ以外のresource保護（機密ファイル、外部送信先）は#15の範囲で、v3では追加しない |
| MCP規則の衝突 | 対象Serverのdeny/askを他Serverのallowで緩和しない（§6.2の固定表） | ask対allowの衝突は、F-2の結果にかかわらず常に拒否になる（F-001）。他Serverのdenyが勝つ場合、対象Serverでallowと書いても拒否される（安全側）。対処はServer名・接頭辞の調整など設定側で行う |
| Code Mode fetchの識別 | Code Modeを使えるAgentでは、肯定確認できない `webfetch` をCode Mode fetchとして扱う | 経路ごとの確認定数がfalseの間、Code Modeを許可したAgentでは、その経路の通常のWebFetchも止まる（実用上の制約）。Code Modeが実効的に禁止されたAgentと旧設定には影響しない。Ledgerはメモリ上の有界集合で、欠落・破棄は拒否側にだけ働く |
| `write`/`patch` のkey | `info` があれば公開の `options.permission`、なければ固定の互換表（write→edit、patch→edit） | Hostが将来、別の名前の編集Toolを追加した場合、互換表にないToolはTool名で判定される（未定義のactionは既定ask→assert非経由ならdeny） |
| `opencode:` URL | shell規則による | shellを広くallowにすると、Code ModeからHost APIに到達できる。`opencode *` の明示的なdeny/askが必要（Ownerが選ぶ設定。§11）。askは非対話実行と保存承認の影響を受ける |
| 後段hook | Freedomは自分の判定を適用するだけ | 後に登録されたPluginがtool/input/effectを書き換え、緩和できる（v2 §2から不変） |
| 非対話のask | 保証しない | H-4によりallow/denyに解決される。人間の承認が必須の無人利用はHOLD |
| 保存承認 | denyは保存承認より優先 | allow→askへの縮小は、保存済みの承認で決着し得る |
| MCP identity | namespaceの一致まで | namespaceは登録時の宣言。登録元・接続先の認証ではない。Host組込みTool・Plugin Toolも任意のnamespaceを持てるため、同じnamespace・同じ名前のToolが別の登録元から来ても区別できない。実ServerとPortal上流の認可はPortal/IAMの責務 |
| assert非経由Tool | allow/denyはToolの単位で強制 | resourceの一部だけの制限は表現できない（Tool全体を拒否する）。第三者Plugin Toolの内部動作は不明 |
| Code Mode fetch | 既定deny／Prefix検査 | `"rules"` 選択時は、送信内容（headers/body）を制限できない |
| Code Modeの再開 | — | 初回のhook結果を再利用する。設定変更は即時に反映されない |
| 公開Web方式 | URL規則の一致 | SSRF・内部宛先の防止はしない。ネットワーク境界は別途 |
| Prompt | 認可ではない | 役割名・Promptはread-onlyを保証しない |
| 同一プロセスの悪意あるコード、設定ファイル全体の差替え | 範囲外 | v2から不変 |

Issue #5・#14・#15の全完成は前提にしない。実利用する経路での重大な権限・機密性・データ保全の問題は、AC群で確認する。

## 16. 変更対象（概要）

- 新規: `src/policy/schema.ts`（v3の解析）、`src/policy/resolve.ts`（継承の線形化と投影）、`src/policy/legacy.ts`（旧設定アダプタ）、`src/policy/match.ts`（互換評価器）、`src/policy/builtin.ts`（組込みProfile）
- 新規（Gate結果）: `src/guard/gates.ts`（`WEBFETCH_DIRECT_SOURCE_CONFIRMED`・`WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED` の2つだけ。既定false。MCP用の確認定数は持たない）
- 新規（判定）: `src/guard/decide.ts`（evaluate/execute.beforeの純粋な判定。F-001の衝突表、F-002の経路判定、Decision型）
- 変更: `src/options.ts`、`src/agents/register.ts`、`src/agents/integrity.ts`、`src/guard/guard.ts`、`src/guard/resolver.ts`、`src/guard/fetch-url.ts`（流用）、`src/server.ts`、`src/agents/specs/*.ts`（Prompt §11.1）
- 撤去（Task 6の一括切替でだけ行う。F-003）: `src/guard/capabilities.ts` のceiling検査、`src/guard/policy.ts`、`src/guard/matrix.ts` の旧エンジン参照。v3から旧Capabilityモデルへの逆変換アダプタは作らない
- 文書: README、`docs/permission-v3.md`（Schema、移行、dotfiles-ai例、保証範囲）
- テスト: golden等価、resolve/schemaのUnit、Guardの経路別Unit、隔離Integration（Fixture MCP、Code Mode、Gate F-1〜F-4）

詳細な順序・停止条件は実装計画（`docs/superpowers/plans/2026-12-16-permission-architecture-v3.md`）に記載する。

## 17. 停止条件

- 今回のCheckpointは設計と実装計画の提示で終了する。次はHuman Ownerの実装判断。
- 実装時にGateが不成立でも、§10の限定停止で吸収できる場合は継続する。F-4がFAIL（拒否Fixtureなのに本体実行、未承認の副作用）の場合は、§10.1のとおり停止して報告する。UNKNOWN/BLOCKED/NOT_RUNは、静的作業を継続し、Runtime経路を受入未成立として記録する。採択事項の変更が必要な不成立（例: F-4が不成立で、assert非経由Toolの拒否が成り立たない）の場合は、停止してOwnerに判断を求める。
- Findingゼロ、全Backlogの解消、追加レビューを完了条件にしない。Commit/Push/PR/Release、dotfiles-aiの変更、Portalの変更、Code Modeの実環境有効化、HOLDの解除、Issueの閉鎖は、いずれも別承認。
