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
