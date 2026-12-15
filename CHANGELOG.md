# Changelog

## Unreleased

- Expose `freedom/kira`, `freedom/andrew`, and `freedom/meyrin` as primary-agent
  choices while retaining native `subagent` eligibility.
- Keep role ceilings in primary sessions, including Kira shell approval and
  read-only enforcement for Andrew and Meyrin.
- Preserve the existing G3 FAIL and Session Preparation/handoff HOLD.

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
