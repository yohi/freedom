# Murrue（Native Primary Orchestrator）設計メモ

Status: Owner承認済み（C0限定）。構想の正本は
[Issue #2](https://github.com/yohi/freedom/issues/2)。本書は実装判断だけを記録する。

## 目的

高性能なPrimaryモデルを要求理解・設計・計画・証拠評価に集中させ、編集とコマンド
実行は既存8 Agentへ委譲する。独自Runtime、Scheduler、Permission Engineは作らない。

## 採用方式

| 案 | 内容 | 判断 |
| --- | --- | --- |
| A | `policy.agents."freedom/murrue"` がある場合だけ登録 | 採用。新しい設定キーが不要 |
| B | 専用の設定キー | 不採用。設定面が増える |
| C | 常時登録 | 不採用。opt-inにならない |

## 判断

- 既存8 Agentの `AGENT_SPECS` は変えず、`OPT_IN_SPECS` にMurrueを置く。
- opt-inがない場合、`freedom/murrue` という利用者定義AgentはFreedomの管理外のまま。
- 既定Profileは `freedom:orchestrator`。Policyの `default` は継承しない。
- 権限上限は、v3の固定HOLDと同じ「解決済み規則の末尾に置く固定規則」で表す。
  `edit` と `shell` は常にdeny、`subagent` は8 Agent以外を常にdeny。
  Profile、継承、Overrideでは解除できない。8 Agentへの委譲を狭めることはできる。
- Guardは実際の委譲先IDを `execute.before`（入力の `agent`）と `evaluate`
  （Hostが解決したID）の両方で確認し、委譲先がRegistryで `VERIFIED` の場合だけ通す。
  descriptionやJustice markerは認可に使わない。
- `todowrite` は許可する。固定Host v2.5.1の実装は、権限確認後に一覧を返すだけで
  ファイルも外部も書かない。Host側の `experimental.todo` が有効な場合だけ使える。
- JusticeのRequest IDはOwner設定で決まるため、Promptに固定値を書かない。

## Hostが保証する部分（v2.5.1のソースで確認）

- `mode: "primary"` のAgentは委譲先として拒否される（自己委譲を含む）。
- 子Sessionの権限は子Agent自身の規則で決まり、親の規則は引き継がれない。
