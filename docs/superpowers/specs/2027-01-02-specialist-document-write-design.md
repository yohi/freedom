# Athrun・Lacus 担当文書の限定保存 設計メモ

Status: **Owner条件付き承認済み**（2027-01-02、方式B・選択肢1）。未リリース。通常Hostへは未適用。
基準: Freedom `a55c070`（v0.9.0）、OpenCode v2.5.1。要求の正本は
[#21](https://github.com/yohi/freedom/issues/21) と [#2](https://github.com/yohi/freedom/issues/2)。

## 目的と範囲

設計書・計画書の保存だけを理由にKiraを起動しなくて済むよう、Athrunは設計書、Lacusは計画書を自分で
保存・修正できるようにする。既定は無効で、Ownerの明示的なOpt-inだけが有効にする。

対象外: 新しいAgent・Tool・Permission Engine、Murrueの権限、他6 Agentの権限、文書の削除・移動・改名、F-001。

## 調査結果（OpenCode v2.5.1）

- `write` / `edit` / `patch` は、どれも書込の直前に `edit` をassertする。`image_generate` など、同じ `edit` を
  使う別Toolもある。GPT-5以降のモデルに提示されるのは `patch` だけである。
- Hostのパス解決は字句だけで、リンクを解決しない。パス規則だけを許可した実測では、symlink・hardlink経由で
  製品コードとリポジトリ外が上書きされた。
- Hostの全体規則はFreedomの規則の後に付く。全体に `edit: allow` があると、パス規則は無効になる。
- Native承認で「常に許可」を選ぶと、`edit *` がProject全体・全Agentに保存される。
- 文書を書いた後、`.md` に一致するFormatterがあればHostがコマンドを実行する。Prettierの組み込み設定も
  `.md` を含む。Pluginは実効設定を読めない。
- 後段Pluginの `evaluate` Hookは、先のHookの判定を緩められる。NativeのDeny規則は緩められない。

## Approaches

| 案 | 内容 | 判断 |
| --- | --- | --- |
| A | 既存のパス規則だけで許可 | 不採用。リンクと全体規則で境界を越える（実測） |
| B | 既存Guardに文書書込の検査を追加 | **採用（Owner承認）** |
| C | Kiraが保存 | 不採用。ただし保存できない場合の正規fallbackとして残す |

既存文書の修正は、未コミットかどうかに関係なく毎回Native承認とする（選択肢1）。

## 設定

```jsonc
"freedom/athrun": {
  "documents": {
    "projects": ["/srv/example/project"],
    "plugins": [{ "type": "package", "target": "@yohi/freedom", "version": "<version>" }]
  }
}
```

- `freedom/athrun` と `freedom/lacus` だけが受け付ける。他のAgentや未知のキーはポリシー全体を無効にする。
- `projects` はProjectの主checkout。Gitに登録されたそのWorktreeを含む。
- `plugins` はWorktree機能と同じ契約である。Hostの組み込み以外の全Pluginの一覧で、書込判定を変えない
  ことをOwnerが保証する。実際の一覧と一致しなければ拒否する。

## 判定

Native規則は `edit * deny` と、担当ディレクトリの `*.md` の `allow` を最後に置く。Ownerが書いた規則に `edit` の
`ask` / `deny` が残る場合は `allow` を置かない。

`execute.before` と `evaluate`（書込の直前）の両方で次を確認し、1つでも確認できなければ拒否する。

1. Host 2.5.1 / Linux、Agent定義が検証済み。
2. Sessionの場所がこのLocationのWorktreeのルートで、そのProjectが `projects` にあり、Gitに登録済み。
3. Plugin一覧が一致し、作業ディレクトリを変える `cd` Toolがない。
4. 有効なFormatterがあり得ない（次節）。

`execute.before` はさらに、ToolがNativeの `write` / `edit` / `patch` の直接呼び出しであることを確認し、記録する。
`evaluate` はその記録がある呼び出しだけを対象に、次を確認する。

1. 対象が1件だけで、削除・移動ではない。
2. 担当ディレクトリ直下の正規名。Athrunは `YYYY-MM-DD-<topic>-design.md`、Lacusは `YYYY-MM-DD-<topic>.md`。
3. 途中の各要素が実ディレクトリ、対象は無いか、リンク数1の通常ファイル。

新規は許可、既存は承認へ進む。Hostから受けた `ask` は `allow` に変えず拒否する。

### 既存文書の承認

`evaluate` の中で `ctx.permission.assert` を `save` なしで呼ぶ。同じ呼び出しの内側の評価には `ask` を返す。
差分付きのNative承認が出て、「常に許可」でも何も保存されない。`required` を付け、自動承認モードの
クライアントに代答させない。既存文書への `patch` の「追加」は、失われる本文が承認画面に出ないため拒否する。
承認後に上の全項目を再確認し、ファイルの実体（inode・サイズ・更新時刻）が承認前と同じ場合だけ続行する。拒否・エラーは全て書込拒否とする。

Hostは `execute.before` の後に文書を読み、差分と操作分類（`added` / `modified`）を作ってから `evaluate` を呼ぶ。
差分には変更箇所の前後しか載らず、読んだ時点の全文とは照合できない。そこで `execute.before` で対象の実体を記録し、
次のように扱う（F-030-01）。

| Hostの分類 | `evaluate` 時の文書 | 判定 |
| --- | --- | --- |
| `added` | 無い | 従来の条件で許可 |
| `added` | ある | 拒否 |
| `modified` | 無い | 拒否 |
| `modified` | ある | 実体が `execute.before` の記録と同じ場合だけ承認へ進む |

呼び出しから対象を1件に特定できない場合も、既存文書は変更しない。同じ文書への変更を1つのStepで複数出すと、
2件目以降は古い状態を基にしているため拒否する。

### Formatter

Hostが読む全設定源（`/etc/opencode`、グローバル、Project overlay、`OPENCODE_CONFIG`、`OPENCODE_CONFIG_CONTENT`、
現在地から `/` までの `opencode.json[c]` と `.opencode/`）を読み、トップレベルの `formatter` が `false` 以外なら拒否
する。読めない・解析できない場合も拒否する。リモート設定（well-known）は内容を読めないため、登録されていれば
拒否する。一度検出したら再起動まで拒否を続ける。設定値は記録も出力もしない。

## Agent定義

Athrun・Lacus・Murrueをrev 3にする。AthrunとLacusは、書込Toolが使える場合に担当文書だけを保存する。承認権限は
持たない。Murrueは内容を判断・確認し、作成者に保存させる。作成者が保存できない場合はKiraに頼む。

## 残存リスク

- 実体は本文そのものではない。時刻の粒度が粗いファイルシステムで、同じサイズの変更が同じ時刻に入ると検出できない。
- 検査から書込までの間に別プロセスが対象をリンクに差し替えると防げない（TOCTOU）。Hostの書込自体が
  リンクを追うため、Pluginからは閉じられない。窓を書込直前まで縮めるだけである。
- `plugins` に載せた後段Pluginが判定を緩めた場合、担当ディレクトリ内のリンク・既存文書の検査が外れる。
  担当ディレクトリ外は、Hostの全体規則が `edit` を許可していなければNative規則が拒否する。
- Hostのpolicy（`experimental.tool.auto` のdeny）が承認を求める構成では、その承認は最後の検査の後に入り、
  回答後の再検査はできない。この構成では上の窓が人間の待ち時間まで広がる。
- 実行中にHostの `machines` フラグを有効へ切り替えると、以前保存した作業ディレクトリが `cd` Toolの登録前に
  効く可能性がある。
- CLI以外の組み込みHostが、環境変数やファイルを介さず渡した設定は検出できない。
- 承認待ち中にStepを中断すると、承認要求が画面に残ることがある。その後に承認しても書込は起きない。
- 文書の内容は検査しない。
