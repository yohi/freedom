# Murrue 限定Native Worktree管理 設計メモ

Status: **Owner条件付き承認済み**（2027-01-01）。隔離環境で実装・検証済み、未リリース。承認条件の3点は「固定上限」と
「事後確認」に反映した。通常Hostでの残存リスク受容は未承認。
要求の正本は [#2](https://github.com/yohi/freedom/issues/2) と
[#21](https://github.com/yohi/freedom/issues/21)。本書は実装判断だけを記録する。
基準: Freedom `ce1b7d3`（v0.8.0）、OpenCode v2.5.1。

## 目的と範囲

MurrueがShell・edit権限を持たずに、OpenCode Native機能で作業用Worktreeを作成し、自身の
Sessionを移動して開発工程を続けられるようにする（F-007）。

対象外: Worktree削除、force、他Sessionの直接移動、独自のWorktree / Git / Session監視機構、
既存8 Agentの変更、G3 / C1 / Session Preparation / Handoff HOLDの解除、F-001。

## 調査結果（OpenCode v2.5.1ソース）

明記したもの以外は固定Hostで未実測。

- `opencode_worktree_list` / `_create` はPermissionをassertしない。`opencode_session_move` は
  Project外かつ未登録の場所への移動だけ `external_directory` をassertする。
- 3 Toolは既定でCode Mode側に置かれる。Direct Toolになるのは、Agentの `execute` が全面denyの
  場合だけである。
- Hostの全体規則はFreedomの規則の**後**に追加され、後の規則が優先される。このため全体規則に
  `"*": "ask"` があると、Freedomの `* deny` が上書きされてCode Modeが有効になる。
- Worktree作成は、Strategyの `create` の後に、Projectの `commands.start` を `bash -lc` で実行する。
- Strategyを変更できるのはPluginの `worktree.transform` だけで、組み込みPluginは変更しない。
  設定ファイルで変更できるのは配置先だけである。
- `session.move` は、同じディレクトリの子Sessionを再帰的に移動する。子の失敗はログに残るだけ。
- `git worktree add` は `post-checkout`、`reference-transaction`、`post-index-change`、fsmonitor、
  smudge filterを実行した（使い捨てリポジトリ、Git 2.53.0で実測）。

## 方式の比較

| 案 | 内容 | 判断 |
| --- | --- | --- |
| A | 呼び出しごとにGuardが検証し、一覧・作成・自身の移動を許可 | 採用（Owner条件付き承認） |
| B | 一覧と自身の移動だけ許可 | 不採用。作成がOwnerの手作業に残る |
| C | Opt-in設定だけで許可 | 不採用。Start Command等を確認できない |

## Opt-in設定

Policy v3の `freedom/murrue` にだけ、任意キー `worktree` を追加する。ない場合は現行どおり。
他Agentやプロファイルへの指定、未知のキー、空の一覧はPolicy全体を無効にする。

```jsonc
"freedom/murrue": {
  "worktree": {
    "projects": [{ "root": "/abs/project", "directory": ".native-worktrees" }],
    "plugins": [{ "type": "package", "target": "@yohi/justice@6.19.0", "version": "6.19.0" }]
  }
}
```

- `root` は正規checkoutの絶対パス。`directory` はHostの `worktree.directory` と同じ値を
  Ownerが書く。相対パスは `root` 基準とする。
- `plugins` は、Strategyを変更しないとOwnerが確認した、Freedom自身を含む非組み込みPluginの
  全一覧。`type: "local"` は `path` で指定する。内容が固定されないため隔離検証用とする。

Host側の前提として、Ownerが `agents."freedom/murrue".permissions` の末尾に
`execute * deny` を置く。FreedomのIntegrity検査は末尾への規則追加を許容する。この前提がない
Hostでは呼び出しがCode Mode扱いになり、Guardが拒否する。

## Policyと固定上限

- Murrueの固定上限（`orchestratorCeiling`）で、3 Toolと `opencode_worktree_remove` をdenyにする。
  `worktree` がある場合だけ3 Toolをallowし、`execute` もdenyで固定する。
- 通常の `rules` では4 Toolを許可できなくなる。Opt-inを唯一の経路にするためである。
- `edit`、`shell`、`subagent` の既存上限とHOLDは変えない。
- Opt-inは明示的な拒否を上書きしない。Ownerの `rules` / `mcp` がそのToolにdenyまたはaskを
  残す場合、固定上限のallowを付けない。組み込みの `* deny` は明示的な拒否に数えない。
- Host側の後置規則とSession規則にdenyが残る場合も、リソースの範囲を問わず全体を拒否する。
  Nativeのaskは、これらのToolではHostが評価しないため効果がない。認可の根拠はOpt-inと
  Guardの検証である。

## Guardの検証

新規ファイル `src/guard/worktree.ts` に置き、`execute.before` から呼ぶ。SDKには既存の
`NativePort` を通して触れる。1つでも確認できなければ `GUARD_BLOCKED` とし、理由は固定語彙で返す。

### 共通

1. OSがLinux（他は未検証のため、何も実行せず拒否する）、`ctx.app.version` が `2.5.1`、Agentが `freedom/murrue` で定義が `VERIFIED`。
2. `codemode` が `false`。Tool名と `info.options.namespace` が固定Hostの値と一致する。
3. Sessionの `projectID` とディレクトリが現在のLocationと一致し、`workspaceID` がない。
4. Locationの正規checkoutが `projects` の1件と、realpathを含めて一致する。
5. `plugin.list` の非組み込みPluginが `plugins` と過不足なく一致し、全て `active` で更新中でない。

5は限定的な信頼境界であり、実効Strategyの証明ではない。同名Toolの差し替えも同じ境界で扱う。

### 作成（入力は `name` だけ）

1. 現在地が正規checkoutである。linked worktreeからは作成しない。
2. `name` が `^[a-z0-9][a-z0-9._-]{0,63}$` に一致し、`..` を含まず、`.` や `.lock` で終わらない。
3. 配置先にsymlinkがなく、`<directory>/<name>` が存在しない。存在すれば再利用を促す。
4. `worktree.list` の既存項目のうち、`strategy` を持つものが全て `git` である。
5. 対象Projectの最新の `project.updated` を受信済みで、`canonical` が現在の正規checkoutと一致し、
   `commands.start` がない。未受信、形式不正、
   購読の切断は「不明」として拒否する。経過時間では許可しない。
6. 後述のGit検査に合格する。
7. 配下Sessionが全て停止中である。Git検査後の変更を減らすため、移動と同じ確認を使う。

### 移動（入力は `directory` と任意の `sessionID`）

1. `sessionID` は省略または自身と同じ値である。
2. `directory` がrealpathと同一の絶対パスで、正規配置先の直下にあるディレクトリである。
3. `worktree.list` に同じパスがあり、`strategy` が `git` で、Gitの一覧にもある。
4. 移動対象の配下Sessionを `session.list` で再帰的に列挙し、各 `session.wait` が合計1秒以内に
   完了する。期限到達時は `AbortSignal` で待機を中止し、拒否する。取得失敗や200件超過も拒否する。

`session.wait` は同一プロセス内の確認で、排他制御を保証しない。

### 一覧

共通1〜5だけを確認する。

## Git検査

Guard内部で `git` を `execFile` で直接起動する。Shellは使わず、引数は固定、cwdは許可済み
`root`、時間と出力に上限を設ける。Hostと同じ環境変数を使い、実効設定を一致させる。

| 引数 | 拒否条件 |
| --- | --- |
| `config --list --includes --name-only -z` | `core.hooksPath`、`core.fsmonitor`、`hook.*`、`filter.*.smudge` / `.process`、`includeIf.*`、`remote.*.promisor`、`extensions.partialClone` のいずれかがある |
| `rev-parse --git-path hooks` | その場所に `post-checkout`、`reference-transaction`、`post-index-change` がある |
| `check-ignore -q -- <配置先>/<name>` | 配置先が `root` 内にあり、ignoreされていない |

実行ファイルはHostと同じく `PATH` の最初の `git` を使う。そこに至るまでに相対・空の項目や、許可済みの
`root`・配置先の中を指す項目（リンク先を含む）があれば、Agentが置いた `git` を実行し得るため、何も実行せず拒否する。

値は読まず、設定名だけを扱う。上から順に実行し、拒否が出たら次を実行しない。`includeIf` は
新しいWorktreeで条件が変わり得るため、partial cloneは取得時に外部Helperが動き得るため、
実測なしで安全側に倒す。Git LFSやhusky等を使うProjectは作成できない。設定は変更しない。

## 事後確認

`execute.after` を1つ追加する。登録と撤去は既存Guard hookと同じ規約に従う。移動後は別の
Pluginインスタンスになるため、確認待ちの記録はSDKの `ctx.storage` に置く。記録の読み書きに
失敗したら拒否する。

- **作成**: 実行前に「未検証」と記録し、結果のパスが期待した場所で、HostとGitの両方の一覧にあり、
  `strategy` が `git` の場合だけ消す。違えば結果を警告と実際の作成先に差し替える。記録がある間は、
  そのProjectの**作成と全ての移動を拒否**する。自動削除も再作成もしない。
- **作成の復旧**: Host停止、Toolエラー、after未到達、想定外の配置では作成先が不明なことがある。
  予定ディレクトリがないことだけでは解除しない。Ownerが後始末のうえ、拒否理由に出る記録IDを
  設定 `worktree.recovered` に書き、かつ記録したパスが実在せず、Git一覧とHost一覧のどちらにも、
  そのパスや、作成後に増えた同名の項目（Hostが使う `<name>`、`<name>-2`〜`-10`。場所は問わない）が
  ない場合だけ消す。
- **移動**: 実行前に移動先と配下Session IDを記録する。Murrueの次の `subagent` で、自身の
  Session、現在のLocation、記録した全配下Sessionが移動先にあることを確認できた場合だけ記録を
  消して委譲を許可する。**完了するまで全ての委譲を拒否する**。配下の移動が失敗していれば、
  `execute.after` で結果を部分失敗として差し替える。Toolエラー時も記録を残す。
- **移動の復旧**: 未確認の移動は同じ移動先にだけ再試行できる。Hostは移動元の現在地にいる子だけを連動
  させるため、Sessionの到達後は再試行しても残った子は動かない。以前の記録も含めて確認し、残りがあれば
  部分失敗と表示する。解消しない場合はOwnerに報告する。
- **競合**: `ctx.storage` にはcompare-and-setがない。記録ごとに固有キーを使い、書いてから他の記録を
  探す。同時の作成は両方拒否され得るが、拒否条件は失われない。

## Murrueの定義

revisionを2に上げ、固定手順にせず次だけを補足する。

- Git状態の読み取り確認はKiraに任せる。失敗したら状態は不明とする。
- 既存のlinked worktreeで作業できるなら再利用する。
- 必要なOwner同意を得て、実装の委譲前に、委譲中のAgentの完了を待って作成・移動する。
- 移動は単独で呼び、次の応答で移動先、HEAD、設計書・計画書の有無を確認してから続ける。
- 未コミット・未追跡の成果物は引き継がれない。不足時はOwnerに確認し、無断でstash、commit、
  copy、mergeしない。
- 拒否されたら理由を報告し、別Agentに作成や移動を代行させない。

設計・計画の内容はMurrue、保存はKiraという分担と、任意レビューの方針は変えない（F-005 / F-006）。

## 検証

TDDで進める。単体テストは検証条件ごとの拒否と、識別不能時の拒否を対象とする。

固定Hostの統合テストは既存のv3 harnessを使い、一時リポジトリで次を確認する。

| 観測 | 対応AC |
| --- | --- |
| Opt-inなしでの拒否、Opt-in後の一覧 | 01, 02, 08 |
| 実作成と外部 `git worktree list` による確認、自身の移動、同一Session ID、移動後の位置 | 03, 04, 05 |
| 既存Worktreeへの移動、移動先からのKira委譲 | 06, 07 |
| 全体規則 `*: ask` での `execute` 追加denyの有無によるDirect公開の差 | 02, 11, 18 |
| shell / edit / execute / remove、他Session、範囲外パス、不正名の拒否 | 09〜15 |
| Start Command、Hook、未承認Pluginがある場合に副作用ファイルが生じないこと | 16 |
| 停止中の子の連動移動、作業中の子による拒否 | 05, 12 |
| 既存のMurrue・8 Agentテスト、型検査、Build | 20, 21, 25 |

AC-17と19は単体テスト、22〜24と26〜27は差分と作業前後の状態で確認する。AC-03または04の実操作が
成立しなければPASSにしない。Mock HostのPASSは、実LLMの自律判断の証明ではない。

旧方針の未コミット `test/unit/murrue.test.ts` は元のcheckoutに残し、持ち込まない。統合時には
両者が競合するため、扱いはOwnerが決める。

## 残存リスク

隔離環境での検証後も残る。通常Hostでの受容はOwnerが別途判断する。

1. **Start Command**: 別プロセスが同じDBを変更すると、次のイベントまで古い値を見る。同じSessionを複数の
   プロセスが同時に動かすと、委譲と移動予約が互いを見落とすこともある。単一Server
   Processは前提であり、認可ではない。
2. **配置先**: Hostの実効 `worktree.directory` は事前に読めない。事後確認は検出手段であり、
   範囲外への書き込みを防がない。
3. **Strategy**: Plugin一覧の一致は、Pluginの実際の動作を証明しない。
4. **確認と実行の間の変更**: Git設定、Hook、パス、Session状態は、確認直後に変わり得る。
5. **連動移動**: 確認直後に子が動き始めると、作業中の子が移動し得る。

## 導入時の後続（本Task対象外）

dotfiles-aiで、`execute` の追加deny、`worktree` 設定、Plugin更新時の一覧更新が必要になる。
Plugin一覧が古いままなら、作成・一覧・移動は拒否される。FreedomなどProject側では
`.native-worktrees/` のignoreも必要になる。
