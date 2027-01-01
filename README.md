# Freedom

Freedom is an OpenCode plugin. This README covers the **Agent Library MVP**
only. It is **not** the full MVP: Session Preparation is on hold (see
[Gate results](#gate-results)). Founding intent:
[Issue #1](https://github.com/yohi/freedom/issues/1).

Design: [docs/superpowers/specs/2026-12-11-freedom-mvp-design.md][spec].

## Purpose

The Agent Library registers eight namespaced agents:

- `freedom/kira`: implementer (read, edit, shell with approval).
- `freedom/andrew`: read-only independent review and evidence-based findings.
- `freedom/meyrin`: read-only codebase exploration and source references.
- `freedom/lacus`: read-only strategic advice; options, priorities, evidence, recommendation, and residual risks.
- `freedom/cagalli`: read-only requirements analysis; scope, non-goals, prioritized requirements, minimal proposal, and acceptance/stop conditions.
- `freedom/athrun`: read-only architecture; technical alternatives, recommended design, interfaces, constraints, failure behavior, and implementation considerations.
- `freedom/mu`: read-only investigation of failures and evidence; likely causes and minimal diagnostic or corrective recommendations, never executed.
- `freedom/erica`: read-only evaluation of supplied technical sources, specifications, and versioned evidence; no external source retrieval.

The three advisory specialists return recommendations or designs as results; they
do not modify files (except that Athrun and Lacus can save
[their own documents](docs/permission-v3.md#athruns-and-lacuss-documents-opt-in)
when you opt in), run shell commands, delegate work, use external tools, or
approve work on the Human Owner's behalf. They are optional specialists, not
mandatory approval stages or an orchestrator.

A ninth agent, the orchestrator `freedom/murrue`, is registered only when you
opt in (see [Orchestrator](#orchestrator-murrue-opt-in)).

Each has role-based permissions enforced by the Permission Guard. No model is
fixed, so the host's model selection applies. It works without Justice.

Mu and Erica return analysis only. Neither runs commands, delegates work, or
approves work on the Human Owner's behalf. Mu does not fetch external sources.
Erica uses supplied materials and permitted local sources. By default she
cannot fetch anything; only an Owner-managed HTTPS allowlist can let her fetch
public documents (see [Research fetch](#research-fetch-erica)).

## Status

- Version 0.3.0 is the current Agent Library release. Distribution is
  through GitHub Packages only; a version in `package.json` is not proof of publication.
- License: MIT. See [Releases](https://github.com/yohi/freedom/releases) for published artifacts.

## Install

After publication to GitHub Packages, configure the `@yohi` scope to use
`https://npm.pkg.github.com` in the package manager's npm configuration.
If authentication is required, use a suitably scoped GitHub credential via the
package manager's documented authentication mechanism; never commit credentials.
Pin the plugin version in the OpenCode configuration:

```sh
opencode plugin add @yohi/freedom@0.3.0
```

or add a `plugins` entry in the OpenCode configuration. Registry installation
has not yet been verified on a live OpenCode host. The release tarball is also
intended to be available as a GitHub Release asset.

- Supported host: OpenCode v2.5.1 only. v2.3.2 and v2.4.2 are unsupported.
  Only Linux x64 was tested.
- Options: `allowedDirectories` (validated, but no effect while Session
  Preparation is on hold) and `permissions` (restrict-only, see
  [Owner permission policy](#owner-permission-policy)).
- Option `policy` (Permission Architecture v3, unreleased): Owner-defined
  permission profiles for all eight agents, set by configuration only. See
  [Permission Architecture v3](#permission-architecture-v3). `policy` and
  `permissions` cannot be combined.
- Unknown option keys: Freedom logs an error and registers nothing.
- When `policy` is not set, no option widens permissions, disables the guard,
  or enables Session Preparation. The `permissions.enable` exception lets only
  `freedom/erica` use `webfetch` for URLs inside an Owner allowlist (see
  [Research fetch](#research-fetch-erica)). This restriction does not apply
  when `policy` is set: its profiles can change each agent's permission rules.
  An invalid `permissions` value is rejected as a whole: nothing is registered
  and there is no silent fallback to the defaults.

## Usage

The non-hidden Freedom agents appear in OpenCode's primary-agent choices and
remain eligible targets for the native `subagent` tool:

- Select any of the eight Freedom agents as the primary agent to use it in the
  current session (all have mode `all`). This does not create a child session
  or provide context isolation.
- An `@` mention is not itself a spawned subagent. Delegation happens when the
  host invokes its native `subagent` tool; the host controls child sessions,
  background execution, notifications, cancellation, and model selection.

The Permission Guard applies in both primary and child-session use. When
`policy` is not set, Kira can edit and its shell requests require approval;
Andrew, Meyrin, Lacus, Cagalli, Athrun, Mu, and Erica are read-only. These
role-based restrictions do not apply when `policy` is set: the Owner-defined
rules control permissions. Read-only is not an OS sandbox, and later plugin
hooks or user resource policies retain the limitations described below.

## Orchestrator (Murrue, opt-in)

`freedom/murrue` is a native primary agent for requirements, design, planning,
delegation and checking evidence. It leaves edits, tests and commands to the
eight specialists. OpenCode's default agent and the native Build agent are
unchanged; select Murrue yourself.

To enable it, add an entry (it may be empty) to `policy.agents` and restart:

```jsonc
{
  "package": "@yohi/freedom@<version>",
  "options": {
    "policy": {
      "version": 3,
      "agents": { "freedom/murrue": {} }
    }
  }
}
```

`policy` and the older `permissions` option cannot be combined. If you use
`permissions`, first rewrite it as `policy`
([migration](docs/permission-v3.md#migration-from-permissions)). Without the
entry nothing changes. Removing it and restarting disables Murrue.

| Enforced | Effect |
| --- | --- |
| Read, search, questions, skills, `todowrite` | allow (`.env` files: ask) |
| Delegation to the eight specialists | allow; you can narrow it to `ask` or `deny` |
| Delegation to any other agent, or to a specialist ID whose definition is not Freedom's | always deny |
| `edit` (also `write`, `patch`) and `shell` | always deny; no profile or override lifts it |
| Web, MCP, Code Mode, external directories, other tools | deny unless you allow them for Murrue explicitly |

Murrue ignores the policy's `default` profile. A specialist it delegates to
keeps its own permissions: Kira can still edit, and Kira's shell commands still
need approval. How well Murrue decides and delegates is prompt guidance and
depends on the model; it is not enforced.

With a separate opt-in, Murrue can also create a Git worktree and move its own
session there with OpenCode's own tools, still without `shell` or `edit`. It is
off by default and limited to OpenCode v2.5.1 on Linux and the projects you
list; read
[its conditions and limits](docs/permission-v3.md#murrues-worktree-tools-opt-in)
first.

OpenCode v2.5.1 offers `todowrite` only when its own `experimental.todo` setting
is `true`; Freedom does not change that setting.

No model is fixed. Justice is optional: when its guidance lists a Request ID,
Murrue is told to put the `[justice:<Request ID>]` marker in the description.
The marker never affects authorization.

## Permission Architecture v3

Status: implemented on the `feature/permission-v3` branch and **not released**.
Runtime acceptance is incomplete: some paths remain unverified, while the
observed pinned-host gates are listed separately in
[the guide](docs/permission-v3.md#gate-results).

With the new `policy` option the Owner defines profiles (inheritance, default,
per-agent assignment and override). Freedom resolves them into native
OpenCode permission rules for all eight agents and adds only a small guard:
fixed HOLD, per-action ceilings, assert-less tools, MCP namespace checks,
strict fetch prefixes and the Code Mode `fetch` policy. New MCP servers, tools
and web policies are configuration, not releases. Without `policy` everything
below (the v0.6.0 behaviour and `permissions`) is unchanged. The profile
rules replace the fixed role limits **only when `policy` is set**; prompts no
longer state permissions.

Guarantee scope: the action ceiling is per action, not a resource-level
guarantee; Freedom enforces extra resource-level checks only for strict URL
prefixes and per-server `mcp` rules. See
[docs/permission-v3.md](docs/permission-v3.md) for the schema, migration,
rollback, examples, residual risks and the observation log contract.

## Permissions

The sections below describe the v0.6.0 behaviour and the `permissions`
option, which apply when `policy` is not set.

Summary of the Permission Matrix ([spec section 7][spec]). Rules are
last-match-wins, and the baseline is `* deny`.

| Action | `freedom/kira` | Andrew, Meyrin, Lacus, Cagalli, Athrun, Mu, Erica* (`freedom/*` IDs) |
| --- | --- | --- |
| `read`, `glob`, `grep` | allow | allow |
| `read` `*.env`, `*.env.*` | ask | ask |
| `read` `*.env.example` | allow | allow |
| `edit` | allow | deny |
| `shell` | ask (capped by guard) | deny |
| `question`, `skill` | allow | allow |
| `external_directory`, `execute`, `subagent` | deny | deny |
| `freedom_prepare_session` | deny | deny |
| `webfetch`, `websearch` | deny | deny |
| MCP and other plugin tools | deny | deny |

* `webfetch` is normally denied to Erica too; the exception is an Owner-enabled
  `research.fetch` allowlist (see [Research fetch](#research-fetch-erica)).

Ceilings (the guard's allowed-action set):

- implementer: `read`, `glob`, `grep`, `edit`, `shell`, `question`, `skill`
- read-only: `read`, `glob`, `grep`, `question`, `skill`

kira's `shell` is `ask`. There is no automatic shell allow. The guard caps it
at `ask`, so even a global `shell *` allow still yields an approval request
(observed in acceptance).

### Owner permission policy

The optional `permissions` option can only make an agent stricter than its
default. It is read once at startup (no hot reload) and the same immutable
snapshot is used for the native rules and the guard.

```jsonc
{
  "package": "@yohi/freedom@<version>",
  "options": {
    "permissions": {
      "agents": {
        "freedom/kira": { "capabilities": { "filesystem.edit": "ask" } },
        "freedom/andrew": { "capabilities": { "skill.load": "deny" } }
      },
      "observe": false
    }
  }
}
```

| Capability | Native action | Tools | Kira ceiling | Other 7 agents |
| --- | --- | --- | --- | --- |
| `filesystem.read` | `read` | `read` | allow | allow |
| `filesystem.search` | `glob`, `grep` | `glob`, `grep` | allow | allow |
| `filesystem.edit` | `edit` | `edit`, `write`, `patch` | allow | deny |
| `shell.execute` | `shell` | `shell` | ask | deny |
| `interaction.question` | `question` | `question` | allow | allow |
| `skill.load` | `skill` | `skill` | allow | allow |

- Only these six capabilities and the eight `freedom/*` agents are accepted.
  Values are `allow`, `ask` or `deny`, and never wider than the agent's
  ceiling (for example Kira `shell.execute: allow` is rejected). Resource
  patterns, tool names, wildcards and unknown keys are rejected.
- A restriction is appended to the native rules after the unchanged default
  rules, and the guard applies the same restriction to the `evaluate` hook and
  to direct tool calls (`deny` blocks every mapped tool).
- `observe: true` logs one fixed-vocabulary JSON line per tighten or block
  (at most 100 per start, then one notice). It never contains paths, inputs,
  IDs or secrets. An observation is what Freedom decided, not the host's final
  effect (`final_host_effect` is always `UNKNOWN`).

Limits (not guaranteed by this option):

- The final effect is decided by the host. A later plugin hook can change an
  effect after Freedom, and Freedom cannot prove that the setting came from the
  owner. Resource-level protection, `.env` rules and Read-only agents are not a
  sandbox.
- `ask` is a native approval request in an interactive session. A
  non-interactive (unattended) host run can re-evaluate an `ask` according to
  the host's own unattended rules, so Freedom's `ask` does not guarantee a human
  approval every time. Use cases that require human approval in unattended runs
  are not covered.
- Additional capabilities, final authorization, per-resource control and
  persistent audit are follow-up work (issues #14 to #16, on hold).

### Research fetch (Erica)

`research.fetch` is off by default. Only `freedom/erica` can be enabled, only
for `webfetch`, and only for URLs under an Owner-managed HTTPS allowlist. It
is a separate contract: the restrict-only `agents` settings above still accept
only the six capabilities (writing `research.fetch` there is rejected), and an
invalid `enable` rejects the whole `permissions` value.

```jsonc
{
  "package": "@yohi/freedom@<version>",
  "options": {
    "permissions": {
      "enable": {
        "freedom/erica": {
          "research.fetch": {
            "allow": [
              "https://docs.aws.amazon.com/",
              "https://github.com/anomalyco/opencode/"
            ]
          }
        }
      }
    }
  }
}
```

Allowlist entries (1 to 32, at most 256 characters, no duplicates):

- `https` only, a lowercase host with at least two labels, an optional path,
  and a trailing `/` (write directories with the slash).
- No port, user info, query, fragment, `%`, `*`, `?`, backslash, spaces, dot
  segments, IP literals, `localhost` or internal names (`.local`, `.internal`,
  `.lan`, `.corp`, ...).
- A URL is allowed when it starts with an entry and is already in canonical
  form. Query strings and percent-encoded paths (for example file names with
  spaces) are not fetchable. A URL without the trailing slash of its entry
  (`https://docs.aws.amazon.com`) is denied. A `#fragment` link is fetched
  without the fragment.

How it is enforced (N = Native rule, G = Freedom guard only, C = your
operating conditions; Freedom does not check C):

| Concern | Strength |
| --- | --- |
| Other hosts and paths, `..`, `%`, tab/LF/CR, redirect targets | N + G |
| Query, URL length, non-canonical form | G only |
| `ask` from Native, Managed Policy, session rules or other plugins | G: becomes `deny` |
| DNS, proxy, TLS settings | C |
| Information placed in an allowed URL path | C |

Freedom never creates an `ask`. An `ask` that arrives for Erica's `webfetch`
(even inside the allowlist) is tightened to `deny`, and Freedom never replies
to an approval, changes what "always" saves, or edits saved approvals. An
Owner-set `ask` mode is on hold. Organizations whose Managed Policy requires
approval for `webfetch` cannot use this fetch (fail closed).

Known limits (not guaranteed):

- R-1: Config or session rules that allow `webfetch` can loosen the Native
  denies; the guard then tightens, but a later plugin hook can undo that.
- R-2: Freedom cannot check DNS resolution, `/etc/hosts`, proxy variables,
  disabled TLS verification or extra CAs, and does not check destination IPs.
- R-3: Data placed in an allowed path reaches the site operator (and anyone who
  can see its access logs or traffic pages). The Prompt is not a guarantee.
- R-4: Query, length and canonical-form checks are guard-only and can be
  bypassed by a later plugin hook even without any session rule.
- R-5: A saved approval that already allows an origin can resolve an `ask` to
  `allow` before Freedom sees it. Inside the allowlist that stays `allow`.

Initial use conditions (you confirm these; Freedom does not):

- U-1: no other plugin registers `permission` evaluate or `tool` execute.before
  hooks, or you have confirmed it does not loosen or rewrite Erica's `webfetch`.
- U-2: no session rule or config rule (global, project, agent) sets `webfetch`
  or `*` to allow or ask for Erica, in primary and child sessions; never choose
  "always" for her `webfetch`.
- U-3: DNS, `/etc/hosts` and proxy settings are trusted, TLS verification is on
  and there are no untrusted extra CAs.
- U-4: only public information is given to Erica, in primary and child
  sessions, including context inherited from a parent agent or session.
- U-5: restrict what she can read. For fetch-only use, deny her
  `filesystem.read`, `filesystem.search` and `skill.load` with the restrict-only
  `agents` setting. Otherwise confirm that her workspace and every skill she can
  load contain only public data. Her default `.env` approvals are not enough:
  the default `grep` and `glob` also reach `.env` content.

Hold conditions: do not enable it where U-1 to U-5 cannot be confirmed, on any
host other than OpenCode v2.5.1, or where unattended runs must still need a
human approval each time. Whether it is released or enabled in a normal
environment is the Owner's decision; passing the isolated acceptance does not
decide it.

Not included (follow-up, on hold): `websearch`, MCP tools, Owner-set `ask`.

### Permission Guard

- `evaluate` hook: tighten-only. Actions outside the ceiling become `deny`,
  and a kira `shell` `allow` becomes `ask`. It never makes a result more
  permissive.
- `execute.before` hook: a tool outside the role's allowlist is rejected.
  This blocks tools that skip permission checks, including Code Mode calls.
- Identity classes: `FREEDOM` (guarded), `NON_FREEDOM` (not affected), and
  `UNIDENTIFIED` (an `allow` becomes `ask`; `execute.before` blocks).
  A `FREEDOM` ID whose agent collided with a user-defined agent of the same
  name (state `COLLIDED_DISPOSED`) is no longer guarded: that user-defined
  agent runs under the host's own permissions.
- Setup order: both guard hooks are registered before any agent. If the guard
  cannot be installed, no agent is registered. On a failure or at cleanup the
  agents are withdrawn first, and the guard is withdrawn only after every agent
  withdrawal is confirmed (spec section 4).

## Gate results

| Gate | Result |
| --- | --- |
| G1: guard blocking through `execute.before` | PASS |
| G2: disposal after a collision | PASS |
| G3: idleness signal | FAIL |

G1 and G2 were re-run in the PR #3 limited correction with a host binary
extracted fresh from the SHA-256-checked tarball in each run: both PASS. The
earlier `NOT_PROVEN` for G1 in the spec was the result before G1 was run.

G3 failed because a prompt the host accepted but has not started is
indistinguishable from a never-prompted child session. Session Preparation
(`freedom_prepare_session`) and the handoff re-check are therefore on HOLD.
The code is in the repository but is not registered.

## Saving designs and plans (Athrun and Lacus, opt-in)

With `documents` in a version 3 `policy`, Athrun saves its design documents and
Lacus its plans, instead of Kira. Off by default, and limited to the projects you
list, to one dated Markdown file per call in `docs/superpowers/specs/` or
`docs/superpowers/plans/`, and to OpenCode v2.5.1 on Linux. Every change to an
existing document asks for a native approval, and `opencode run --auto` rejects
that request instead of approving it. Your own `deny` or `ask` is never loosened.

This is a check before the write, not a sandbox. Not prevented: a plugin that
loads later and loosens the decision, a file swapped by another process between
the check and the write, and host settings Freedom cannot see. Whether real models
save documents well by themselves is unverified. See
[the guide](docs/permission-v3.md#athruns-and-lacuss-documents-opt-in).

## Limits

See [spec section 13][spec].

- N1-N10 are host internals, re-checked on every OpenCode upgrade.
- `VERIFIED` means definition integrity, not origin authentication.
  Permission-only collisions are undetectable.
- In the v2.5.1 acceptance run, switching a primary session among Freedom IDs
  changed the enforced role; switching to a non-Freedom ID left host permissions
  unchanged. An empty agent ID did not dispatch a model/tool call in the host.
- Resource-level defaults (for example the `.env` ask) can be widened by user
  rules within the ceiling.
- Read-only is not a sandbox. Approved kira shell commands run with the
  user's OS rights.
- A plugin hook registered after Freedom may rewrite `event.tool` after the
  guard check. This is host behavior outside Freedom's control.
- Likewise, a later `evaluate` hook may overwrite the effect Freedom set (for
  example turn kira's `shell` `ask` back into `allow`). Freedom does not use
  any host mechanism to cap the final effect, so such hooks are outside the
  supported scope.
- After the `agent.updated` stream is lost, Freedom stays fail-closed until
  restart. It logs one `[freedom]` error when this happens (not on a normal
  shutdown).
- Absent-agent detection depends on the host's error text.
- The isolated API/Mock acceptance is distinct from interactive Native TUI
  selection and real-model usefulness. Effective permissions in the user's
  integrated plugin configuration remain unverified (Freedom #5/#7).
- MCP paths and real-LLM usefulness were not exercised.
- Erica does not perform external research or retrieve web/MCP sources; both
  new agents' usefulness with real LLMs remains unverified.

## Development

```sh
bun install --frozen-lockfile
bun run test
bun run typecheck
bun run build
FREEDOM_INTEGRATION=1 bun run test:integration
```

Use a disposable working directory or isolated worktree with dedicated
`dist/`, `release-artifacts/`, and evidence outputs. Do not overwrite existing
artifacts. Run the runtime suite only with safe isolation from real credentials,
data, normal sockets, and external APIs; HOME/XDG isolation alone is not an OS
or network sandbox.

The integration suite starts the host and the mock LLM through `runner.sh`,
which runs them under `env -i` with a per-run HOME and XDG directories. Only
those processes are isolated: `bun run build`, `bun pm pack` and
`fetch-host.sh` run in the parent's environment (inherited). It downloads the pinned v2.5.1 tarball once into a per-user cache
(`${TMPDIR:-/tmp}/freedom-host-cache-<uid>`). Each run copies the tarball into
its own run directory, checks the SHA-256 of that copy, and extracts a fresh
binary from it. An extracted binary is never reused.

[spec]: docs/superpowers/specs/2026-12-11-freedom-mvp-design.md
