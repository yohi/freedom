# Changelog

## Unreleased

- Expose `freedom/kira`, `freedom/andrew`, and `freedom/meyrin` as primary-agent
  choices while retaining native `subagent` eligibility.
- Keep role ceilings in primary sessions, including Kira shell approval and
  read-only enforcement for Andrew and Meyrin.
- Preserve the existing G3 FAIL and Session Preparation/handoff HOLD.
- Add the opt-in `permissions.enable` contract: `freedom/erica` may use
  `webfetch` only for URLs under an Owner HTTPS allowlist (default off, allow
  or deny only; any `ask` is tightened to `deny`). `freedom/erica` is revision 2.
  Search, MCP and Owner `ask` stay on hold; see the README for limits and
  initial use conditions.

## [0.8.0](https://github.com/yohi/freedom/compare/v0.7.0...v0.8.0) (2026-12-29)


### Features

* add opt-in native primary orchestrator Murrue ([86466e8](https://github.com/yohi/freedom/commit/86466e8e6abf6df05e5116a49c81ce5179f33d3c))
* opt-inのNative Primary Orchestrator Murrueを追加 ([67634a3](https://github.com/yohi/freedom/commit/67634a349635d74d5485ffe59b1885b79197c6fe)), closes [#2](https://github.com/yohi/freedom/issues/2)


### Bug Fixes

* WindowsでMurrueの委譲先deny/askがallowに変わる問題を修正 ([c0f73f3](https://github.com/yohi/freedom/commit/c0f73f3ac8363c98f527e51c727a0b8a02f30c26))

## [0.7.0](https://github.com/yohi/freedom/compare/v0.6.0...v0.7.0) (2026-12-17)


### Features

* **permission:** v3共通Permission Engineの実装成果を保全 ([edfd4f9](https://github.com/yohi/freedom/commit/edfd4f924c33806be146cc1b3810f2e1b3764ed0))
* **permission:** 設定駆動のPermission Architecture v3を導入 ([044e2f1](https://github.com/yohi/freedom/commit/044e2f148c46505dff6d1a4ea5d309b7e4251136))


### Bug Fixes

* **ci:** Docker隔離でRuntime検証を実行 ([21e034b](https://github.com/yohi/freedom/commit/21e034b6e5084cc6d01ffddca69a6f83e6cd02dd))
* **ci:** Sonar向けDockerfileを明確化 ([76f9035](https://github.com/yohi/freedom/commit/76f9035ae42881fb2ed5ce713572ce81ae6fa49e))
* **ci:** 固定Host CacheをHOME外に配置 ([e650517](https://github.com/yohi/freedom/commit/e650517e70bfc90de2d85f86c971428cf45ad145))
* **ci:** 固定Hostと隔離条件を満たすRuntime検証を実行 ([fb16490](https://github.com/yohi/freedom/commit/fb16490aac336f189c0dc9fe9bdf43bf6003c296))
* **permissions:** tool判定とpolicy解決の境界を修正 ([f76c470](https://github.com/yohi/freedom/commit/f76c470f067227afd86fd08d7b2c4d9128efedc7))
* SonarCloud品質ゲート指摘に対応 ([2850451](https://github.com/yohi/freedom/commit/28504517e90f22400b0d730d4085d2c5b5809130))
* SonarCloud品質ゲート指摘を修正 ([6c0333c](https://github.com/yohi/freedom/commit/6c0333c3b9a6694450a2efad1ec12163a63348a3))
* Sonar重複コード指摘を解消 ([ab9bdaf](https://github.com/yohi/freedom/commit/ab9bdaf869947492ad2ef72c890cd5e66fcaad1c))
* 一時作業ディレクトリを非公開化 ([ff365d6](https://github.com/yohi/freedom/commit/ff365d68f7cfe52dc5b4d408e3016211acff8d43))

## [0.6.0](https://github.com/yohi/freedom/compare/v0.5.0...v0.6.0) (2026-12-15)


### Features

* **guard:** Erica限定のresearch.fetchを追加 ([9dadc11](https://github.com/yohi/freedom/commit/9dadc11d6d097e161bafe0223478dda436b6a172))
* **guard:** Erica限定のresearch.fetchを追加 ([#16](https://github.com/yohi/freedom/issues/16)) ([3b0d9a7](https://github.com/yohi/freedom/commit/3b0d9a7807d631b30e1782019c01f22e3813c05f))


### Bug Fixes

* **guard:** レビュー指摘とRF-05証拠判定を是正 ([bf2878f](https://github.com/yohi/freedom/commit/bf2878f5ed16e94381534e49248bbd1c811ed588))
* RF-05証拠判定と受け入れテストを是正 ([51f4bf5](https://github.com/yohi/freedom/commit/51f4bf5a59aa421636b8ec83ac1ca000a9d49b43))
* SonarCloudのテスト用HTTP誤検知を抑制 ([e61ba90](https://github.com/yohi/freedom/commit/e61ba9012f1e7a63c569da0a96b187f69b7e056c))
* TMPDIRがルートのとき一時パスを正しく生成 ([5db9316](https://github.com/yohi/freedom/commit/5db9316193c17709d5054069b77bf2f461bd62b0))
* 観測不能と空結果を区別 ([ec264e4](https://github.com/yohi/freedom/commit/ec264e4ade901bdda62b2121a098654545a59649))

## [0.5.0](https://github.com/yohi/freedom/compare/v0.4.0...v0.5.0) (2026-12-15)


### Features

* introduce Permission Architecture v2 foundation ([1750ccd](https://github.com/yohi/freedom/commit/1750ccdb33aa19307f53cefd562e09926f5756bf))
* introduce permission foundation and restrictive capability policies ([b5d7b42](https://github.com/yohi/freedom/commit/b5d7b42c208c04157b75da111fb0d02fffa5b38e))


### Bug Fixes

* make permission effect comparison explicitly binary ([46469dd](https://github.com/yohi/freedom/commit/46469dd2b6aa4bb11d89c90da82d467c21ea16a5))

## [0.4.0](https://github.com/yohi/freedom/compare/v0.3.0...v0.4.0) (2026-12-15)


### Features

* add investigator and researcher agents ([80a3e5a](https://github.com/yohi/freedom/commit/80a3e5a5525b10d112ae94e173e839e7b55ffc26))

## [0.3.0](https://github.com/yohi/freedom/compare/v0.2.0...v0.3.0) (2026-12-15)


### Features

* add strategic requirements and architecture agents ([0370f1b](https://github.com/yohi/freedom/commit/0370f1b06d7804603cb6dd4c67be5436a10ff165))

## [0.2.0](https://github.com/yohi/freedom/compare/v0.1.0...v0.2.0) (2026-12-13)


### Features

* Freedom専門AgentのPrimary選択に対応 ([702b735](https://github.com/yohi/freedom/commit/702b7356abc21bb37783b741f7b557eaa870ef98))
* 専門AgentをPrimaryとNative Subagentに対応 ([944c640](https://github.com/yohi/freedom/commit/944c6409b88719faefb6a2188d3f86068f06d363))


### Bug Fixes

* preserve Freedom role constraints and child-session regression coverage ([66d9260](https://github.com/yohi/freedom/commit/66d92607c71ae1f649578c43447753d1e749735f))

## 0.1.0

Initial Agent Library MVP.

- Native subagents `freedom/kira`, `freedom/andrew`, and `freedom/meyrin`.
- Role-based permission matrix and tighten-only Permission Guard.
- Kira shell approval and read-only reviewer/explorer roles.
- Agent definition integrity and collision handling.
- OpenCode v2.5.1 on Linux x64; Justice is optional.
- G1 and G2 are required release checks. G3 remains FAIL; Session Preparation and handoff are not registered and cannot be enabled.
- Read-only is not an OS sandbox. Later plugin hooks and user resource policy have documented limitations.

See README and the design for the supported scope and known limits.
