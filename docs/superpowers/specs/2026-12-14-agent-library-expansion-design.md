# Freedom — Agent Library Expansion Design

- Revision: R0.1.0
- Status: OWNER_APPROVED_DESIGN
- Issue: https://github.com/yohi/freedom/issues/1
- Adopted approach: A
- Reference baseline: Freedom v0.2.0, `8a5c387443f8dd97d2305f600d6ba32fa8a19fc3`
- Target release candidate: v0.3.0 (release decision is separate)
- Approval scope: design and plan authoring only; implementation, repository writes and publication require separate authorization.

## 1. Purpose

既存Kira（実装）、Andrew（レビュー）、Meyrin（探索）に、戦略・要求・技術設計の専門性を追加する。必要なAgentを必要な場面でNative Primary / Native Subagentとして利用する。全Agentの順次実行、必須承認者、上位Orchestratorを導入しない。

## 2. Approaches

- A（Owner採択）: Lacus、Cagalli、Athrunを追加し、既存read-only Roleを再利用。6 Agent構成。Permission Matrix拡張なし。
- B: 残り5 Agentを一括追加。Mu/Ericaに診断Shell・Web/MCPが必要になる可能性があり、権限境界の拡張を伴うため今回は採択しない。
- C: Athrunのみ追加。最小だが戦略・要求の専門性は未提供となるため今回は採択しない。

## 3. Agent contracts

| ID | 専門性 | Mode | Permission Role | Revision |
| --- | --- | --- | --- | --- |
| freedom/kira | Implementer | all | implementer | 4（維持） |
| freedom/andrew | Reviewer | all | read-only | 2（維持） |
| freedom/meyrin | Explorer | all | read-only | 2（維持） |
| freedom/lacus | Strategic Advisor | all | read-only | 1 |
| freedom/cagalli | Requirements Analyst | all | read-only | 1 |
| freedom/athrun | Architect | all | read-only | 1 |

Lacus: 長期方針、ロードマップ、優先順位、プロジェクト間責務、継続/縮小/方向転換/終了、技術投資・保守負担を比較する。成果は戦略的選択肢、比較根拠、推奨、残余リスク、Owner判断事項。Ownerに代わる承認や他Agentの指揮はしない。

Cagalli: 目的・要求・利用価値、必須/任意、費用対効果、過剰設計、不要Task、完了/受入条件を整理する。成果は要求、優先順位、Scope/Non-goals、受入条件、最小対応案。Findingゼロや全レビューPASSを無条件の完了条件としない。

Athrun: アーキテクチャ、責務境界、API/Interface/データ契約、選択肢、互換性、セキュリティ・性能・可用性・保守性を評価する。成果は技術的選択肢、推奨設計、Interface、制約、失敗時動作、実装上の注意。設計結果を返し、書込みは別途許可された主体が担当する。

各Agentは専門性と目的を分離する。重複を一律禁止しないが、名前だけ異なる汎用Agentや必須上流工程にしない。

## 4. Permission and integrity

- 新規3 Agentは既存 `read-only` Role。Mode `all`、Revision 1。モデル・Provider・Variant固定なし。
- read/glob/grep/question/skillがRole上の許可対象。リソース固有制限（例: .env系ask）とより厳しい利用者Policyを尊重する。
- edit/write/patch、shell、subagent、execute、MCP/その他未許可Tool、websearch/webfetch、external_directoryは既存契約で拒否する。禁止経路の迂回なし。外部情報は許可された主体が取得した入力を利用する。
- Catalogに登録したIDとRoleに基づき既存Guardを適用する。既存Registry、collision処理、integrity markerとfingerprint、guard先行登録・解除契約を維持。利用者定義を上書きしない。COLLIDED_DISPOSEDの利用者定義はFreedom管理Agentと区別する。
- Read-onlyはOS Sandboxでも機密保護の保証でもない。後段Hookによるeffect/tool変更、permission-only collision、統合構成での最終Permission等の既知制限は#5のまま。未確認の権限に実データ保護を依存させない。

## 5. Ecosystem boundary

Freedomは専門性、Superpowersは方法論、JusticeはCategory/Model/助言、Agent Compassは根拠、OpenCodeは実行、Ownerは承認を担当する。Justiceは任意。Athrunとarchitect Requestの対応は候補、Lacus/CagalliのRequestは概念上の候補であり実在IDとは断定しない。今回Justice・Superpowers・Agent Compass・dotfiles-aiを変更しない。SkillとAgentの固定対応、自動Dispatch、再委譲、必須承認者は導入しない。

## 6. Change surface

- 新規: `src/agents/specs/lacus.ts`, `src/agents/specs/cagalli.ts`, `src/agents/specs/athrun.ts`。
- 変更: `src/agents/catalog.ts`, 影響する既存テスト/fixture, `README.md`。
- 原則変更なし: `src/agents/register.ts`, `src/agents/integrity.ts`, `src/guard/guard.ts`。
- 変更なし: `src/guard/matrix.ts`, `src/native.ts`, 既存3 AgentのSpec、既存Session Preparation/Handoff実装。
- 新規抽象化、Base Agent、独自Registry、設定ファイル、依存追加なし。

## 7. Acceptance criteria

| ID | 条件 |
| --- | --- |
| AC-01 | 6 Agentが一意のIDで登録される |
| AC-02 | 新規3 Agentはmode all |
| AC-03 | 新規3 Agentに既存read-only Role適用 |
| AC-04 | 新規AgentのIntegrity Markerが正しい |
| AC-05 | 新規Agentの禁止ToolをGuardで拒否 |
| AC-06 | 同名Agent衝突時に利用者定義を上書きしない |
| AC-07 | Primary / Native Childの必要な経路成立 |
| AC-08 | 既存3 AgentのPrompt・権限・動作を維持 |
| AC-09 | 既存回帰テスト・Build成功 |
| AC-10 | G3 FAIL/HOLDを維持 |

既存Harnessと固定HostのMock Providerを再利用。隔離Runtimeの結果と利用者環境の実効権限/TUI、実LLMの専門性評価は区別。#5/#7の統合受入は#207に残し、今回の開発で解消済みにしない。実LLMの品質評価は通常開発で必要な場合のみ行う。

## 8. Non-goals / completion

Mu/Erica、新規Tool、MCP Server、Permission Matrix拡張、既存Prompt全面改訂、他Repository変更、自動編成/Dispatch、Orchestrator/Scheduler、強制レビュー/承認工程、G3解除は対象外。G1/G2既存証拠、G3 FAIL/HOLD、G3_CONFIRMED=false、Session Preparation/Handoff HOLD、Task 8未実装を維持する。

実装・必要な回帰検証を完了し、OwnerがMerge/Releaseを判断できる状態で停止する。安全性未確立の操作はFail-Closed。実害と次工程への影響に基づき残件を評価し、追加レビュー・是正Task・Issue更新・Release・導入を自動開始しない。

## 9. Provenance

本ファイルは対話で承認されたR0.1.0の内容を実行用に整理したもの。新規の製品コード実装や実証結果を記録したものではない。テストの具体化、Catalog末尾追加順、英語Promptの実装上の契約、実行・公開の境界は別紙実装計画で具体化する。
