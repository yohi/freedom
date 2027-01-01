# Athrun・Lacus 担当文書の限定保存 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 明示Opt-in時だけ、Athrunが設計書、Lacusが計画書を自分で保存・修正できるようにする。

**Architecture:** Policy v3に `documents` を足してNative規則を投影し、既存Guardの `execute.before` と `evaluate` から
`DocumentGuard` を呼ぶ。既存文書の承認は `ctx.permission.assert` を使う。

**Tech Stack:** TypeScript 7.0.2、Vitest 5.1.2、@opencode/plugin 2.5.1、OpenCode v2.5.1。

**Spec:** `docs/superpowers/specs/2027-01-02-specialist-document-write-design.md`

## Global Constraints

- Commit、Push、PR、Issue更新、通常Host適用、他リポジトリの変更はしない。
- 依存・版番号は変更しない。新しいTool・Agentを追加しない。確認できない状態は全て拒否する。
- 設定値・環境変数の値・文書の内容をログや拒否理由に出さない。

## Review Focus

1. **承認待ち中に対象がリンクへ差し替わる:** 承認後の再検証で拒否する（Task 2、4）。
2. **「常に許可」を選ぶ:** 保存されず、次の修正でも承認が出る（Task 4）。
3. **Hostの全体規則が `edit: allow`:** 対象外はGuardが拒否する（Task 2、4）。
4. **Formatterが `{}` や `\u` エスケープのキーで設定される:** 有効として拒否する（Task 2）。
5. **Patchが担当文書と製品コードを同時に変更する:** 全体を拒否し、どちらも書かない（Task 2、4）。

## File Map

| ファイル | 責務 |
| --- | --- |
| `src/policy/{types,schema,resolve}.ts` | `documents` の検証と投影 |
| `src/guard/formatter-check.ts`（新規） | 有効なFormatterがあり得るかの判定 |
| `src/guard/documents.ts`（新規） | 呼び出しごとの検査と承認 |
| `src/guard/worktree.ts` | Plugin一覧の照合を共有化 |
| `src/native.ts`、`src/guard/guard.ts`、`src/server.ts` | SDK変換と配線 |
| `src/agents/specs/{athrun,lacus,murrue}.ts` | rev 3 |
| `test/unit/{document-policy,formatter-check,document-guard}.test.ts`（新規） | 単体テスト |
| `test/integration/v3-documents.test.ts`（新規） | 固定Host検証 |

## Tasks

各Taskは、失敗するテスト、最小実装、成功確認の順に進める。

- [x] **Task 1: 設定と投影。** 対象Agent限定、不正値の拒否、未設定時の同一性、Owner拒否の保持、対象パスだけの許可。
- [x] **Task 2: Formatter判定と `DocumentGuard`。** 設計の全確認項目、承認の成立・拒否・差し替え、再入。
- [x] **Task 3: 配線とAgent定義。** Guard、`server.ts`、rev 3、利用者向け文書。
- [x] **Task 4: 固定Host検証。** 保存、GPT系 `patch`、リンクされたWorktree、承認（once / always / reject）、対象外の
  拒否と副作用なし、Formatter、Plugin不一致、既定無効。既存のMurrue・Worktree・Acceptanceを再実行する。
- [x] **Task 5: 全体確認。** 全単体テスト、型検査、Build、diff検査、独立レビュー1回。
