# Permission Architecture v3 — AC-01〜AC-11 受入記録

実行日: 2026-12-16。条件は `2026-12-16-v3-gates.md` の「実行条件」と同じ(Host v2.5.1、Bun 1.4.5、`lo` のみの隔離NS)。
前回記録は置き換えた。

## 実行結果

| 検証 | 結果 |
| --- | --- |
| Unit | 29ファイル・687件 PASS(公式スクリプト内、Bun 1.4.5) |
| Golden / Differential | 上記Unitに含む。旧Oracleとの不一致 0 |
| Typecheck / Build | PASS(公式スクリプト内) |
| Integration(全体) | 5ファイル・77件 PASS、skip 0、失敗 0(既存v0.6.0 26+21+17件、v3 Gate 4件、v3 Acceptance 9件) |
| 公式 `verify-release-package.sh` | 完走(終了コード 0) |

## AC判定

| AC | 判定 | 根拠(実Host) |
| --- | --- | --- |
| AC-01 | PASS | 同一Buildで、Server無し→呼出し0。設定追加後は `fixture_echo` 成功(namespace `fixture` 観測)、`write_note` は PROFILE_DENY で拒否、副作用なし |
| AC-02 | PASS | read→explore で Primary と Native Child の両方が 拒否→成功 |
| AC-03 | PASS | 旧Erica: 許可URLの直接WebFetchが成功しMockに到達。Prefix外・redirect先(evil)・Code Mode fetch はMockに届かない。既存 acceptance 全26件 PASS |
| AC-04 | PASS | 循環、`permissions`+`policy` 併存の両方で Freedom Agent 0件、`invalid options` を記録 |
| AC-05 | PASS(一部) | 非assert Tool: ask は拒否、allow は成功。**shell ask の Native pending は本ファイルでは未対象**(既存 acceptance の restricted が対象) |
| AC-06 | PASS | namespace不一致は拒否。衝突表4行は、Hostが実際に振り分けたServerと規則順に基づき表どおり(拒否はMCP_RULE_CONFLICT / Native deny による非公開+MCP_IDENTITY_UNAVAILABLE)。副作用なし |
| AC-07 | PASS(一部) | execute deny は本体前に拒否(副作用なし)、通常WebFetch は成功。内部の `write_note` deny は同一Scriptの成功対照つきで拒否。Code Mode fetch の GET/POST/redirect は既定deny でMock未到達。`codemode.fetch:"rules"` では到達、Prefix外redirectは未到達。**未対象**: `opencode:` URL と shell(このHostでは Code Mode 内に shell/read が無い)、Code Mode内 WebFetch Tool(経路なし) |
| AC-08 | PASS | `freedom_prepare_session` は未登録で成功しない。`G3_CONFIRMED=false` |
| AC-09 | PASS | 8 Agent それぞれ、許可MCPの成功1件と拒否1件。副作用なし |
| AC-10 | PASS | 上表。公式スクリプト完走 |
| AC-11 | PASS | F-1〜F-4 を `2026-12-16-v3-gates.md` に記録 |

## Package

| 項目 | 値 |
| --- | --- |
| 生成物 | `release-artifacts/freedom.tgz`(Git管理外、未Commit) |
| version | 0.6.0(変更なし) |
| サイズ | 44,833 bytes |
| SHA-256 | `9fb5e1e7f248f8b311a125f27211d73e7cb285c6755aebae9fefea4b18556d0c` |
| 内容 | 61ファイル。`dist/policy/*`・`dist/guard/decide.*` を含み、`src`・`test`・旧認可Engineを含まない |

通常環境へはインストールしていない。

## 受入の限界

- Bun 1.4.5 は rootless docker のイメージ層内バイナリで、出所は上流と照合していない。
- 隔離は `unshare -rn` で、Harness とは別の既存OS機構。Owner が別の隔離基盤を指定する場合は再実行が必要。
- Freedom の観測ログは BLOCK/TIGHTEN のみを記録する(仕様§13)。許可された呼出しの identity は受動Observerで確認した。
- 単一のMock LLM・単一Host版での観測であり、他版への一般化はしない。

## Final release-readiness addendum (targeted runtime evidence)

Run under a user+network namespace (loopback only), Host v2.5.1 (pinned SHA), prebuilt package `release-artifacts/freedom.tgz` (SHA-256 `9fb5e1e7…556d0c`); Bun was not started.

- **AC-05 PASS** (`ac05-v3-policy-shell-ask-is-native-pending`): with an explicit v3 policy `shell * ask`, the request is a Native pending permission, no side effect while pending or after 3 s, rejection works, the non-Freedom control agent runs, and the `ask` effect was observed.
- **AC-07 PARTIAL (authorization path and denial observed; API-success control impossible on the pinned release Host)** (`ac07-opencode-url-is-shell-and-owner-deny-works`): `fetch("opencode:///api/agent")` in Code Mode is evaluated as action `shell`, resource `opencode api get /api/agent` (S-02 confirmed). With `shell opencode * deny` the call fails with `Permission denied: shell` before reaching any handler. With shell allowed, the Host answers `opencode:// URLs are off`.
  - Release-blocker closure: the Host v2.5.1 binary's flag table marks `opencode_api` as unavailable on release channels (`if (flag in opt-in-only set && !isLocalOrDev(channel)) → enabled:false`, checked before env/config). An `OPENCODE_FLAGS=opencode_api` runner pass-through was implemented, observed to have no effect on this release Host, and reverted. A success control would need a local/dev Host build, which is out of scope (no Host rebuild or new environment). The route therefore does not exist on release Hosts; the opencode: URL classification (`shell`) and Owner denial are what Freedom can and does control.

## Bun provenance (release-blocker closure)

Official `oven-sh/bun` release `bun-v1.4.5`, asset `bun-linux-x64.zip` (GitHub asset id 766782581, 51,336,055 bytes). Archive SHA-256 `94559b3b…666eb` matches both the release `SHASUMS256.txt` and the GitHub asset digest. The extracted `bun` (107,394,952 bytes, SHA-256 `f05d28a3…c06083`, `--revision` `1.4.5+a7733435c`) is **byte-identical** (`cmp`) to the Bun used for the earlier unit/integration/package verification. Status: VERIFIED_SAME_BINARY; earlier Bun-run evidence is reused (PASS_REUSED). No product or package-content change since (`git diff HEAD -- src package.json scripts` empty).
