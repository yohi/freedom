# Changelog

## Unreleased

- Expose `freedom/kira`, `freedom/andrew`, and `freedom/meyrin` as primary-agent
  choices while retaining native `subagent` eligibility.
- Keep role ceilings in primary sessions, including Kira shell approval and
  read-only enforcement for Andrew and Meyrin.
- Preserve the existing G3 FAIL and Session Preparation/handoff HOLD.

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
