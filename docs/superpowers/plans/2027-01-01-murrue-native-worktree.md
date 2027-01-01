# Murrue 限定Native Worktree管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 明示Opt-in時だけ、MurrueがOpenCode NativeのWorktree一覧・作成と自身のSession移動を、Shell・edit権限なしで使えるようにする。

**Architecture:** Policy v3に `freedom/murrue` 専用の `worktree` 設定を足し、固定上限で3 ToolのNative規則を決める。Guardの `execute.before` が呼び出しごとに前提を検証し、`execute.after` と `ctx.storage` の記録で、未検証の作成と未確認の移動を後続操作から遮断する。ToolやRuntimeは追加しない。

**Tech Stack:** TypeScript 7.0.2、Vitest 5.1.2、Bun 1.4.5（統合テスト）、@opencode/plugin 2.5.1、OpenCode v2.5.1。

**Spec:** `docs/superpowers/specs/2027-01-01-murrue-native-worktree-design.md`

> **実行時の変更:** 作成記録の解除条件、canonicalの一致確認、移動エラー時の記録維持は、Ownerの実行条件に
> 合わせてTask 3〜4の記述から変えた。現行の仕様は設計書の「事後確認」を正とする。

## Global Constraints

- 作業場所はブランチ `feat/murrue-native-worktree` のWorktreeだけ。元のcheckoutの未コミット `test/unit/murrue.test.ts` は変更も持ち込みもしない。
- Commit、Push、PR、Issue更新、通常Host適用、他リポジトリの変更はしない。各Taskは未コミットのまま終える。
- 依存、lockfile、版番号は変更しない。公開Plugin SDKだけを使う。
- Murrueの `shell` / `edit` / `execute`、`opencode_worktree_remove` は拒否のまま。既存8 Agentの規則とG3 / C1 / Session Preparation / Handoff HOLDは変えない。
- 確認できない状態は全て拒否する。拒否理由は下記の固定語彙だけを使い、パス、設定値、例外文をログに出さない。作成先の報告はTool結果だけで行う。
- 対象Hostは `2.5.1` の完全一致。Node / Bunの標準APIだけを使い、`git` はShellを介さず固定引数で起動する。

拒否理由: `HOST_UNSUPPORTED` `TOOL_UNVERIFIED` `NATIVE_DENY` `CONTEXT_MISMATCH` `PROJECT_NOT_ALLOWED` `PLUGINS_UNVERIFIED` `NOT_CANONICAL` `NAME_INVALID` `PLACEMENT_INVALID` `WORKTREE_EXISTS` `STRATEGY_UNVERIFIED` `START_COMMAND_UNVERIFIED` `GIT_UNSAFE` `NOT_IGNORED` `SESSIONS_NOT_IDLE` `OTHER_SESSION` `TARGET_INVALID` `CREATION_UNVERIFIED` `MOVE_UNCONFIRMED` `CHECK_FAILED`

## Review Focus

1. **配下Sessionが51件以上ある:** `session.list` の既定は50件。全ページを確認し、見落とさない（Task 4）。
2. **作成中にHostが落ちる:** 再起動後も未検証の記録が残り、移動できない（Task 4）。
3. **`project.updated` が別Projectのものだけ届く:** 対象Projectは「不明」のままで、作成を拒否する（Task 4）。
4. **Ownerが `opencode_*` のようなワイルドカードで拒否している:** Opt-inでも許可しない（Task 2）。
5. **移動後に配下Sessionが削除された:** 存在しないと確定した子は無視し、委譲を永久に止めない（Task 4）。

## File Map

| ファイル | 責務 |
| --- | --- |
| `src/policy/{types,schema,resolve}.ts` | `worktree` 設定の検証、明示拒否の保持、固定上限 |
| `src/guard/git-check.ts`（新規） | 読み取り専用のGit検査 |
| `src/guard/worktree.ts`（新規） | 3 Toolと委譲再開の判定、記録の管理 |
| `src/native.ts` | 必要なSDK呼び出しの薄い変換 `createWorktreePort` |
| `src/guard/guard.ts`、`src/server.ts` | 判定の呼び出し、`execute.after` の登録と撤去 |
| `src/agents/specs/murrue.ts` | 最小限の案内（rev 2） |
| `test/unit/{worktree-policy,git-check,worktree-guard}.test.ts`（新規） | 単体テスト |
| `test/integration/v3-worktree.test.ts`（新規）、`v3-run.ts`、`fixtures/gates-v3-observer/server.js` | 固定Host検証 |

---

### Task 1: 固定Hostの前提を確認する

設計のうちソースだけが根拠の点を先に実測する。製品コードは変更しない。

**Files:**

- Modify: `scripts/run-isolated-integration.sh`（引数のファイルだけを実行できるようにする。引数なしは現行どおり）
- Modify: `test/integration/v3-run.ts`、`test/integration/fixtures/gates-v3-observer/server.js`
- Create: `test/integration/v3-worktree.test.ts`

**Interfaces（Produces）:**

```ts
// V3Optionsへの追加
freedom?: Record<string, unknown> | null | ((p: { root: string; repo: string; pkgDir: string; observerDir: string }) => Record<string, unknown>);
worktreeDirectory?: string;                       // Hostの worktree.directory
observeHost?: boolean;                            // 下記の前提を v3-observations.json の host に記録
beforeCases?: (h: { repo: string; api: (method: string, path: string, body?: unknown) => Promise<unknown> }) => Promise<void>;
// V3Runへの追加
modelTools: Record<string, string[]>;             // case id -> Mock LLMが受け取ったTool名
```

`beforeCases` 完了までdriverを待たせるため、observerに `gateFile` オプションを足す。

- [ ] **Step 1:** `../freedom/node_modules` を `cp -a` で複製し、基準を確認する。次の3つは互いに独立なので同時に実行する: `bun run test`、`bun run typecheck`、`bun run build`。Expected: 全て成功。失敗があれば変更前の失敗として記録し、停止して報告する。
- [ ] **Step 2:** harnessを上記の形に拡張し、`v3-worktree.test.ts` に前提テスト `host preconditions` を書く。Freedomなし（`freedom: null`）で、fixture Agentを使う。

```ts
expect(host.appVersion).toBe("2.5.1");
expect(host.plugins.filter((p) => p.source.type !== "builtin").every((p) => p.source.type === "local" && typeof p.source.path === "string")).toBe(true);
expect(host.tools).toEqual({   // id -> [namespace, permission]
  opencode_worktree_list: ["opencode", undefined],
  opencode_worktree_create: ["opencode", undefined],
  opencode_session_move: ["opencode.session", undefined],
});
expect(host.projectUpdated).toMatchObject({ id: host.projectID });  // beforeCasesで名前だけ更新した後
expect("commands" in host.projectUpdated).toBe(false);
expect(host.waitIdle).toBe("RESOLVED");             // 停止中Session
expect(host.waitBusyAborted).toBe("REJECTED");      // 実行中SessionをAbortSignalで中止
expect(host.storageRoundTrip).toBe(true);
expect(host.afterReplaced).toBe(true);              // execute.afterのcontent差し替えがモデルへ届く
```

- [ ] **Step 3:** Direct公開条件のテスト `execute deny decides direct visibility` を書く。全体規則 `* ask` の下で、fixture Agentの規則末尾に `execute * deny` がある場合は `modelTools` に3 Toolが含まれ、ない場合は含まれず `execute` が含まれること。
- [ ] **Step 4:** `scripts/run-isolated-integration.sh test/integration/v3-worktree.test.ts` を実行する。Expected: PASS。
- [ ] **Step 5（停止条件）:** 期待と違う前提があれば、値を推測で合わせず、影響するTaskを示してOwnerに報告する。実行環境が成立しない場合はBLOCKEDとし、Task 2〜5の単体テストまでは続行できる。

### Task 2: Opt-in設定と固定上限

**Files:**

- Modify: `src/policy/types.ts`、`src/policy/schema.ts`、`src/policy/resolve.ts`
- Test: `test/unit/worktree-policy.test.ts`

**Interfaces（Produces）:**

```ts
// types.ts
export type PluginRef =
  | { readonly type: "package"; readonly target: string; readonly version?: string }
  | { readonly type: "local"; readonly path: string };
export interface WorktreeGrant {
  readonly projects: readonly { readonly root: string; readonly directory: string }[]; // directoryは絶対パスに解決済み
  readonly plugins: readonly PluginRef[];
}
// AgentPolicyへ追加（Opt-in時だけ存在）
readonly worktree?: WorktreeGrant;
// resolve.ts
export const WORKTREE_TOOLS = ["opencode_worktree_list", "opencode_worktree_create", "opencode_session_move"] as const;
```

- [ ] **Step 1:** 失敗するテストを書く。`effects(policy)` は3 Toolの `effectFor(rules, tool, "x")` を返すテスト内関数とする。

```ts
const ALL = ["allow", "allow", "allow"], NONE = ["deny", "deny", "deny"];
it("is off without the grant", () => { expect(effects(murrue({}))).toEqual(NONE); });
it("plain rules cannot allow the tools", () => {
  expect(effects(murrue({ rules: [rule("opencode_*", "allow"), rule("*", "allow")] }))).toEqual(NONE);
});
it("the grant allows exactly the three tools", () => {
  const p = murrue({ worktree: GRANT, rules: [rule("execute", "allow")] });
  expect(effects(p)).toEqual(ALL);
  for (const a of ["opencode_worktree_remove", "opencode_session_rename", "execute", "edit", "shell"]) expect(effectOf(p, a)).toBe("deny");
});
it.each([
  ["exact deny", [rule("opencode_worktree_create", "deny")], ["allow", "deny", "allow"]],
  ["ask", [rule("opencode_session_move", "ask")], ["allow", "allow", "deny"]],
  ["wildcard deny", [rule("opencode_*", "deny")], NONE],
  ["narrow deny", [rule("opencode_worktree_create", "deny", "x/*")], ["allow", "deny", "allow"]],
  ["later allow replaces an earlier deny", [rule("opencode_*", "deny"), rule("opencode_*", "allow")], ALL],
] as const)("keeps the Owner's explicit refusal: %s", (_n, rules, want) => {
  expect(effects(murrue({ worktree: GRANT, rules }))).toEqual(want);
});
```

  同じ拒否がカスタムProfileと `mcp` 規則にある場合、8 Agentの解決結果が `worktree` の有無で変わらないことも1件ずつ確認する。

- [ ] **Step 2:** 無効設定のテストを書く。いずれも `parsePolicyV3` が `ok: false`: 他Agentやprofileへの `worktree`、未知キー、`projects` / `plugins` が空または64件超、相対・非正規形・`/` の `root`、`root` 自身やその親になる `directory`、`root` の重複、`plugins` の重複、`target` / `path` が空、制御文字、accessor。`directory` は `.native-worktrees` が `<root>/.native-worktrees` に解決され、絶対パスはそのまま残ること。
- [ ] **Step 3:** `bunx vitest run test/unit/worktree-policy.test.ts` を実行する。Expected: FAIL。
- [ ] **Step 4:** 実装する。`resolveAgent` の `apply` で、組み込みProfile以外から来た規則（投影後の `mcp` を含む）を別に集める。Toolに一致する規則が残す効果にdenyまたはaskがあれば、明示拒否とみなす。`orchestratorCeiling` は3 Toolと `opencode_worktree_remove` のdenyを常に付け、grantがあり明示拒否のないToolだけallowを、grantがあれば `execute` denyも付ける。`mcp` によるallowも上限を越えない。
- [ ] **Step 5:** 同じテストと既存の `policy-*`、`murrue`、`doc-examples` を実行する。Expected: PASS。

### Task 3: 読み取り専用のGit検査

**Files:**

- Create: `src/guard/git-check.ts`
- Test: `test/unit/git-check.test.ts`

**Interfaces（Produces）:**

```ts
export type GitRunner = (root: string, args: readonly string[]) => Promise<{ code: number; stdout: string } | undefined>; // 起動失敗・時間超過・出力超過はundefined
export const nodeGitRunner: GitRunner;   // execFile("git")、shell: false、cwd: root、5秒、1 MiB、環境は親と同じ + GIT_OPTIONAL_LOCKS=0
export function checkGit(root: string, candidate: string, run: GitRunner, exists: (p: string) => boolean): Promise<"GIT_UNSAFE" | "NOT_IGNORED" | undefined>;
```

- [ ] **Step 1:** 偽の `GitRunner` で失敗するテストを書く。
  - `it.each` で `core.hookspath`、`core.fsmonitor`、`hook.x.command`、`filter.lfs.smudge`、`filter.lfs.process`、`includeif.gitdir:x.path`、`remote.origin.promisor`、`extensions.partialclone` を1つずつ含む設定は `GIT_UNSAFE`。比較は大文字小文字を区別しない。
  - `user.name`、`filter.lfs.clean`、`remote.origin.url` だけなら通る。
  - Hook置き場の `post-checkout`、`reference-transaction`、`post-index-change` はそれぞれ `GIT_UNSAFE`。`post-checkout.sample` は通る。
  - `check-ignore` の終了値1は `NOT_IGNORED`、128は `GIT_UNSAFE`。候補が `root` 外なら `check-ignore` を呼ばない。
  - 実行結果が `undefined` または非0なら `GIT_UNSAFE`。拒否後に次のコマンドを呼ばない。
  - 呼び出し引数は設計書の表の3種類と完全一致する。
- [ ] **Step 2:** 実Gitのテストを書く。`mkdtemp` のリポジトリで、`GIT_CONFIG_GLOBAL=/dev/null` と `GIT_CONFIG_NOSYSTEM=1` を設定する。Hookとfsmonitorが目印ファイルを作る構成で `checkGit` が `GIT_UNSAFE` を返し、目印が作られず、`.git/config` の内容が変わらないこと。
- [ ] **Step 3:** `bunx vitest run test/unit/git-check.test.ts` を実行する。Expected: FAIL。
- [ ] **Step 4:** 実装し、再実行する。Expected: PASS。相対パスの `--git-path` 結果は `root` 基準で解決する。

### Task 4: Guardの判定と記録

**Files:**

- Create: `src/guard/worktree.ts`
- Modify: `src/native.ts`
- Test: `test/unit/worktree-guard.test.ts`

**Interfaces:**

- Consumes: `WorktreeGrant`、`PluginRef`（Task 2）、`checkGit`、`GitRunner`（Task 3）、`reachableEffects`
- Produces:

```ts
// native.ts — 不正な形は全てreject
export interface SessionPlace { id: string; projectID: string; directory: string; workspaceID?: string; permissions: readonly Rule[] }
export interface WorktreePort {
  readonly host: { version: string; directory: string; workspaceID?: string; projectID: string; canonical: string };
  plugins(): Promise<readonly { source: PluginRef | { type: "builtin" | "sdk" }; active: boolean; updating: boolean }[]>;
  worktrees(projectID: string): Promise<readonly { directory: string; strategy?: string }[]>;
  session(id: string): Promise<SessionPlace | undefined>;                         // undefined = 存在しないと確定
  children(parentID: string, directory: string): Promise<readonly string[]>;      // cursorで全ページ。200件超はreject
  waitIdle(id: string, signal: AbortSignal): Promise<void>;
  projectUpdates(signal: AbortSignal): AsyncIterable<unknown>;
  hostRules(agentID: string): Promise<readonly Rule[]>;                           // agent.getの全規則
  afterHook(cb: (event: ExecuteAfterEvent) => Promise<void>): Promise<NativeRegistration>;
  readonly storage: { get(k: string): Promise<unknown>; set(k: string, v: Json): Promise<void>; remove(k: string): Promise<void>; scan(prefix: string): Promise<readonly { key: string; value: unknown }[]> };
}
export function createWorktreePort(ctx: WorktreeContext): WorktreePort;

// worktree.ts
export type WorktreeReason = /* Global Constraintsの語彙 */;
export class WorktreeGuard {
  constructor(port: WorktreePort, policy: AgentPolicy, io: { fs: WorktreeFs; git: GitRunner });
  start(): void;                                                    // project.updatedの購読開始
  stop(): void;
  before(event: ExecuteBeforeEvent): Promise<WorktreeReason | undefined>;   // undefined = 許可
  after(event: ExecuteAfterEvent): Promise<void>;                           // throwしない
  delegation(sessionID: string): Promise<"MOVE_UNCONFIRMED" | "CHECK_FAILED" | undefined>;
}
export interface WorktreeFs { realpath(p: string): string | undefined; isDirectory(p: string): boolean; isSymlink(p: string): boolean; exists(p: string): boolean } // existsはlstat基準
```

記録: `create/<projectID>/<name>` = `{ paths: string[] }`、`move/<sessionID>` = `{ target, descendants: string[] }`。不正な形の記録は未解消として扱う。

- [ ] **Step 1:** 全条件が正しい偽portを返す `fixture(overrides)` を作り、共通検証の失敗するテストを書く。正常時に3 Toolとも `undefined`。1条件ずつ壊して理由を確認する。

| 壊す条件 | 理由 |
| --- | --- |
| version `2.5.2`、空 | `HOST_UNSUPPORTED` |
| `codemode: true`、`info` なし、namespace違い、`permission` あり | `TOOL_UNVERIFIED` |
| Freedomの規則より後のHost規則、またはSession規則にdenyが残る（`opencode_*`、狭いresourceを含む） | `NATIVE_DENY` |
| SessionのProject・directory違い、`workspaceID` あり、Sessionなし | `CONTEXT_MISMATCH` |
| canonicalが一覧にない、realpathが違う | `PROJECT_NOT_ALLOWED` |
| Pluginの過不足、版違い、非active、更新中、`sdk` | `PLUGINS_UNVERIFIED` |
| portのreject | `CHECK_FAILED` |

  Host規則が `* ask` だけなら許可し、`* deny` の後に `* ask` があれば許可する（後の規則が優先）。

- [ ] **Step 2:** 作成のテストを書く。
  - 余分な入力キー、`../x`、`a/b`、`.x`、`x.lock`、`x.`、`a..b`、`X`、65文字、空白付き → `NAME_INVALID`
  - linked worktreeから → `NOT_CANONICAL`。配置先またはその途中がsymlink → `PLACEMENT_INVALID`。同名あり → `WORKTREE_EXISTS`
  - `git` 以外のstrategy項目あり → `STRATEGY_UNVERIFIED`。strategyなしの項目は許容
  - `project.updated` 未受信、別Projectだけ、`start` あり、形式不正、購読終了・例外 → `START_COMMAND_UNVERIFIED`。`start` あり→なしの順なら許可。偽時計を1日進めても未受信なら拒否
  - `checkGit` の結果をそのまま返す。活動中の配下Session → `SESSIONS_NOT_IDLE`
- [ ] **Step 3:** 移動のテストを書く。
  - 他Session ID → `OTHER_SESSION`。自身のIDと省略は許可
  - 相対、`~`、末尾 `/`、symlink、canonical自身、配置先の孫、未登録、strategyなし、存在しない → `TARGET_INVALID`
  - 子→孫まで列挙し、60件を2ページで返しても全件を `waitIdle` する。1件でも完了しなければ1秒で `SESSIONS_NOT_IDLE` となり、全signalがabortされる（偽時計）
- [ ] **Step 4:** 事後確認のテストを書く。Owner条件1と2に対応する。
  - 作成: `before` 許可時に記録が存在する。`after` で期待パスかつ `git` なら消える。別パス、strategy違い、一覧取得失敗なら残り、結果のcontentが実際のパスを含む警告に変わる
  - **その後、期待パスと実際のパスへの `move` は、他の条件を全て満たしても `CREATION_UNVERIFIED`**。同Projectの別名の作成も `CREATION_UNVERIFIED`
  - `after` が呼ばれないまま新しい `WorktreeGuard` を同じstorageで作っても同じ結果になる。記録の全パスが消えた後は解消される。Toolエラーで期待パスが存在しなければ記録を消す
  - 移動: `before` 許可後、`delegation` は自身が未到達なら `MOVE_UNCONFIRMED`。**別インスタンス（移動先Location）から見て自身、Location、全配下が移動先にある場合だけ `undefined`** となり記録が消える
  - 子が1件でも旧位置なら `MOVE_UNCONFIRMED` で、`after` の結果が部分失敗に変わる。存在しないと確定した子は無視し、取得失敗の子は `CHECK_FAILED`
  - 未確認中は別の移動先が `MOVE_UNCONFIRMED`、同じ移動先は再試行でき、以前の配下IDも引き継ぐ。Toolエラーで全員が元の位置なら記録を消す
  - 記録がなければ `delegation` は `undefined`。storageの失敗は `CHECK_FAILED`
- [ ] **Step 5:** `bunx vitest run test/unit/worktree-guard.test.ts` を実行する。Expected: FAIL。
- [ ] **Step 6:** 実装する。記録は全検証に合格した後、許可を返す直前に書く。書けなければ `CHECK_FAILED`。Hostの明示拒否は、Agentの全規則から `policy.rules` の件数分の先頭を除いた残りとSession規則を連結し、一致する規則だけで判定する。先頭が `policy.rules` と違えば `CHECK_FAILED`。
- [ ] **Step 7:** 再実行する。Expected: PASS。

### Task 5: Guardへの接続とMurrueの案内

**Files:**

- Modify: `src/guard/guard.ts`、`src/server.ts`、`src/agents/specs/murrue.ts`
- Test: `test/unit/worktree-guard.test.ts`、`test/unit/server.test.ts`、`test/unit/murrue.test.ts`（本Worktreeのコミット済み版）

**Interfaces:**

- Consumes: `WorktreeGuard`（Task 4）
- Produces: `GuardDeps.worktree?: Pick<WorktreeGuard, "before" | "after" | "delegation">`。`installGuard` の末尾引数 `worktree?: { guard: WorktreeGuard; port: Pick<WorktreePort, "afterHook"> }`

- [ ] **Step 1:** 失敗するテストを書く。
  - Opt-in時、`onExecuteBefore` は既存の `decideTool` を通過した後だけ `before` を呼び、理由があれば `GUARD_BLOCKED` で `freedom/murrue may not use tool <tool>: <REASON>` を投げる
  - `registryVerified` でないMurrueは `before` を呼ばずに拒否される
  - Murrueの `subagent` は、既存の委譲判定に合格しても `delegation` の理由があれば拒否される。Kiraや非Freedom Agentでは3メソッドとも呼ばれない
  - Opt-inなしでは `afterHook` の登録も `project.updated` の購読も起きない
  - `afterHook` の登録失敗時は既存2 hookを撤去し、Agentを登録しない。cleanupでは購読を止め、3 hookを各1回撤去する
- [ ] **Step 2:** Murrue定義のテストを書く。`rev=2`、`opencode_worktree_create` と `opencode_session_move` の名前、Kiraへの読み取り専用Git確認、既存linked worktreeの再利用、委譲前の準備、移動の単独呼び出し、移動後の確認、成果物不足時のOwner確認、拒否時の報告を、それぞれ1行に含む。既存の役割・保存・任意レビューの文は変わらない。
- [ ] **Step 3:** 対象3ファイルを実行する。Expected: FAIL。
- [ ] **Step 4:** 実装する。定義は設計書「Murrueの定義」の6項目を英語で追加し、3 Toolが使える場合だけの案内であることを明記する。購読はhook登録の成功後に開始する。
- [ ] **Step 5:** `bun run test`、`bun run typecheck`、`bun run build` を同時に実行する。Expected: 全て成功。

### Task 6: 固定Hostでの受入と文書

**Files:**

- Modify: `test/integration/v3-worktree.test.ts`、`docs/permission-v3.md`、`README.md`

**Interfaces:**

- Consumes: Task 1のharness。リポジトリには `.native-worktrees/` をignoreするコミットを `beforeCases` より前に置く。`git` はharness側から外部確認に使う。

- [ ] **Step 1:** 正常系のテストを書く（AC-01〜07）。`beforeCases` でProject名を更新して `project.updated` を発生させ、1つのMurrue Sessionで list → create → move → `freedom/kira` への委譲（ファイル作成）を行う。

```ts
expect(gitWorktrees(run)).toContain(wt);                       // git worktree list --porcelain
expect(headOf(wt)).toBe(startingHead);
expect(session.id).toBe(before.id);
expect(session.location.directory).toBe(wt);
expect(fs.existsSync(path.join(wt, "kira.txt"))).toBe(true);
expect(run.repoFiles).not.toContain("kira.txt");
```

  別caseで、既存Worktreeへの移動、停止中のKira Sessionの連動移動、名前更新なしで60秒以上経過後の自然な `project.updated` による作成を確認する。

- [ ] **Step 2:** 拒否のテストを書く（AC-08〜16、18）。各caseで、Toolがエラーになり、かつ副作用がないことを確認する。
  - Opt-inなしの3 Tool、`shell`、`write`、`execute`、`opencode_worktree_remove`（forceあり・なし）
  - 他Session、範囲外、canonical、不正名。起動直後で `project.updated` 未受信
  - Start Command、`post-checkout`、`core.hooksPath`、一覧にない追加Plugin。目印ファイルが作られず、`git worktree list` が変わらない
  - Ownerの `rules` deny、Host全体規則の `opencode_worktree_create` deny、全体規則 `* ask` で `execute` 追加denyなし
  - 実行中のKiraがいる間の移動
- [ ] **Step 3:** Owner条件1と2の実Host確認を書く。
  - Hostの `worktree.directory` とgrantの `directory` を違う値にして作成する。結果に警告と実際の作成先が出て、そこへの移動と2回目の作成が拒否され、作成物が削除されない
  - 移動と同じ応答内の `subagent` が拒否され、到達後の `subagent` が成功する。Mock LLMが1応答で複数Toolを返せない場合は、この同一応答の観測だけUNKNOWNとし、単体テストの結果を併記する
- [ ] **Step 4:** 次を別コンテナで同時に実行する。各実行は専用の一時領域を使う。Expected: 全てPASS。

```bash
scripts/run-isolated-integration.sh test/integration/v3-worktree.test.ts & a=$!
scripts/run-isolated-integration.sh test/integration/v3-murrue.test.ts test/integration/v3-acceptance.test.ts & b=$!
wait "$a"; echo "worktree=$?"; wait "$b"; echo "regression=$?"
```

- [ ] **Step 5:** `docs/permission-v3.md` に設定、固定上限、Host側の `execute` deny、拒否理由、保証しない範囲（残存リスク5点）を、READMEのMurrue節に1段落とリンクを追加する。設定例は `doc-examples.test.ts` の対象にする。
- [ ] **Step 6:** 最終確認を行う。単体・型検査・Buildを同時に、統合テスト全件を引数なしの `scripts/run-isolated-integration.sh` で実行する。`git diff --check`、変更ファイル一覧、元checkoutの差分のSHA-256が `ec03d7b100252afd3d63520b0c812e67928b64631c6d4e2e779cdf4534bc9e2a` のままであること（`git diff | sha256sum`）を確認する。
- [ ] **Step 7:** 初回レビューを1回行い、必要な限定訂正だけを反映する。依頼書の様式で完了報告を書き、`HUMAN_OWNER_FREEDOM_NATIVE_WORKTREE_ACCEPTANCE` で停止する。AC-03または04が実Hostで成立しなければPASSにしない。

## Owner条件との対応

| 条件 | 実装 | 確認 |
| --- | --- | --- |
| 1. 検証失敗のWorktreeへ移動しない | Task 4の `create/` 記録 | Task 4 Step 4、Task 6 Step 3 |
| 2. 到達と配下確認の完了まで委譲しない | Task 4の `move/` 記録、Task 5 | Task 4 Step 4、Task 5 Step 1、Task 6 Step 3 |
| 3. 明示拒否を上書きしない | Task 2の上限、Task 4の `NATIVE_DENY` | Task 2 Step 1、Task 4 Step 1、Task 6 Step 2 |
