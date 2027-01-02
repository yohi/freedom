# Permission Architecture v3 guide

Status: implemented on branch `feature/permission-v3`, **not released**.
Runtime acceptance is incomplete. The pinned-host gates listed in
[Gate results](#gate-results) were observed; the paths listed as not covered
there remain unverified. Do not infer verification beyond that evidence.

Design: `docs/superpowers/specs/2026-12-16-permission-architecture-v3-design.md`
(R0.3.0). Plan: `docs/superpowers/plans/2026-12-16-permission-architecture-v3.md`.

## What it does

The Owner defines permission **profiles** in the plugin option `policy`.
Freedom resolves them for all eight agents and projects the result into
OpenCode's native permission rules (`action`, `resource`, `effect`, last match
wins). A small guard adds only what native rules cannot express. Adding an MCP
server, a tool or a web policy is a configuration change, not a Freedom release.

Without `policy` (and without `permissions`) the v0.6.0 behaviour is unchanged.
`policy` together with `permissions` is invalid. Any invalid option registers
no agent and no guard; nothing silently falls back.

## Schema

```jsonc
{
  "options": {
    "policy": {
      "version": 3,
      "profiles": {
        "<name>": {
          "extends": ["<profile>"],
          "rules": [{ "action": "read", "resource": "*", "effect": "allow" }],
          "mcp": [{ "server": "nexus", "tool": "*", "effect": "allow" }],
          "webfetch": { "prefixes": ["https://docs.example.com/"] },
          "codemode": { "fetch": "deny" }
        }
      },
      "default": "<profile>",
      "agents": {
        "freedom/kira": { "profile": "<profile>", "rules": [], "mcp": [] }
      },
      "observe": false
    }
  }
}
```

- `effect` is exactly `allow`, `ask` or `deny` (case sensitive).
- `rules` and `mcp` are arrays; `{}` or `null` makes the whole policy invalid.
- Limits: 64 profiles, 512 resolved rules per agent, 128 `mcp` rules per
  profile, `extends` nesting at most 8, `webfetch.prefixes` at most 32.
- Agent IDs: `freedom/kira`, `freedom/andrew`, `freedom/meyrin`,
  `freedom/lacus`, `freedom/cagalli`, `freedom/athrun`, `freedom/mu`,
  `freedom/erica`, and `freedom/murrue`. An unknown ID is invalid.
- An `agents."freedom/murrue"` entry (it may be `{}`) also registers the
  orchestrator. Without it Murrue does not exist.
- Error messages never echo configuration text.

## Built-in profiles

| Name | Meaning |
| --- | --- |
| `freedom:v06-base` | v0.6.0 common rules without the base deny. A part. |
| `freedom:v06-implementer` | Exactly the v0.6.0 rules for Kira. |
| `freedom:v06-read-only` | Exactly the v0.6.0 rules for the other agents. |
| `freedom:orchestrator` | Murrue's default: `freedom:v06-base`, `todowrite`, and `subagent` for the eight specialists. |
| `freedom:none` | No rules (only the base deny applies). |

The `freedom:` prefix is reserved; you cannot define or redefine it. The two
`v06-*` profiles end with a block of denies. Mixing them with other profiles in
`extends` lets those denies cancel earlier allows, so Freedom logs one fixed
warning when it sees that combination. Build your own profiles from
`freedom:v06-base` instead.

## Resolution order

Per agent, the final rule list is, in order (the last matching rule wins):

1. the base deny `* * deny`;
2. each profile of the linearised `extends` chain (depth first, parents first,
   left to right, first occurrence kept): its `rules`, then its projected `mcp`;
3. the agent override `rules` and `mcp`;
4. the strict URL prefix rules (`webfetch.prefixes`);
5. for `freedom/murrue` only, a fixed ceiling: `edit` and `shell` deny, and
   `subagent` deny for everything but the eight specialists. Your `ask` or `deny`
   for a specialist is kept, matched as the host does: letter case counts,
   except on Windows. The worktree tools are denied too, unless
   [opted in](#murrues-worktree-tools-opt-in);
6. the fixed HOLD deny for `freedom_prepare_session`.

The agent's profile is `agents.<id>.profile`, else `default`, else the v0.6.0
profile for that agent's role (so choosing v3 never widens an agent you did not
assign). Murrue skips `default`: without its own `profile` it uses
`freedom:orchestrator`. Scalars (`codemode.fetch`) take the last value; arrays concatenate and
`prefixes` are de-duplicated.

## Migration from `permissions`

- Omitted `permissions`: omit `policy` too (or write `{"version":3}`).
- `agents."freedom/kira".capabilities."filesystem.edit": "ask"` becomes
  `agents."freedom/kira".rules: [edit * ask]`.
- `enable."freedom/erica"."research.fetch".allow` becomes
  `agents."freedom/erica".webfetch.prefixes`.

Kira edit ask:

```jsonc
{ "version": 3,
  "agents": { "freedom/kira": { "rules": [
    { "action": "edit", "resource": "*", "effect": "ask" } ] } } }
```

Erica fetch (strict allowlist):

```jsonc
{ "version": 3,
  "agents": { "freedom/erica": { "webfetch": { "prefixes": [
    "https://docs.example.com/" ] } } } }
```

Freedom never converts an old setting for you. Remove `permissions` and write
`policy`.

**Rollback:** delete `policy` (or restore `permissions`, or pin the v0.6.0
package) and restart OpenCode. Nothing is persisted. OpenCode's own saved
approvals ("allow always") remain.

## Example for all eight agents

Server names are examples; use your own. Personal/Work portals and any
write-capable portal tool are deliberately absent (denied by default).

```jsonc
{
  "version": 3,
  "profiles": {
    "read": { "extends": ["freedom:v06-base"] },
    "explore": { "extends": ["read"], "mcp": [
      { "server": "codegraph", "tool": "*", "effect": "allow" },
      { "server": "nexus", "tool": "*", "effect": "allow" } ] },
    "research": { "extends": ["explore"],
      "rules": [
        { "action": "websearch", "resource": "*", "effect": "allow" },
        { "action": "webfetch", "resource": "https://*", "effect": "ask" } ],
      "mcp": [ { "server": "cf-mcp-portal", "tool": "context7_*",
                 "effect": "allow" } ] },
    "review": { "extends": ["explore"], "rules": [
      { "action": "shell", "resource": "*", "effect": "ask" } ] },
    "implement": { "extends": ["explore"],
      "rules": [
        { "action": "edit", "resource": "*", "effect": "allow" },
        { "action": "shell", "resource": "*", "effect": "ask" },
        { "action": "todowrite", "resource": "*", "effect": "allow" },
        { "action": "subagent", "resource": "*", "effect": "allow" },
        { "action": "execute", "resource": "*", "effect": "allow" },
        { "action": "shell", "resource": "opencode *", "effect": "deny" } ],
      "codemode": { "fetch": "deny" } }
  },
  "default": "read",
  "agents": {
    "freedom/erica": { "profile": "research" },
    "freedom/meyrin": { "profile": "explore" },
    "freedom/andrew": { "profile": "review" },
    "freedom/athrun": { "profile": "research" },
    "freedom/kira": { "profile": "implement" },
    "freedom/mu": { "profile": "review" },
    "freedom/lacus": { "profile": "research" },
    "freedom/cagalli": { "profile": "read", "rules": [
      { "action": "websearch", "resource": "*", "effect": "allow" } ] }
  }
}
```

`websearch` sends the query text to an external service. `ask` on `shell`
needs native approval and is resolved to allow or deny in non-interactive runs
(host rule), so it is not a human check there.

## MCP servers and portals

Add the server to the OpenCode configuration, then add one line to a profile:

```jsonc
"mcp": [{ "server": "fixture", "tool": "echo", "effect": "allow" }]
```

No Freedom change is needed. `server` is the OpenCode configuration name
(normalised the way OpenCode does: other characters become `_`). `tool` may use
`*` and `?`. Freedom projects the rule to the native action
`<namespace>_<tool>` and, at call time, checks the tool's declared namespace.

Collision table (when two servers produce the same flat action name such as
`a_b_c` from server `a` tool `b_c` and server `a_b` tool `c`):

| Server's own effect | Reachable native effect | Result |
| --- | --- | --- |
| deny | any | denied |
| ask | deny | denied |
| ask | ask | native approval |
| ask | allow | denied (`MCP_RULE_CONFLICT`) |
| allow | deny | denied |
| allow | ask or allow | native decides |

Ask against a reachable allow is always denied; another server's allow never
relaxes this server's deny or ask. Prefer server names whose prefixes do not
overlap. Two configured servers that normalise to the same namespace make the
policy invalid.

Limits: the namespace is a declaration made at registration, not an
authenticated server identity. A cloud MCP portal is one server to Freedom; it
can match portal tool name patterns but not the portal's upstream identity.
Upstream authorisation belongs to the portal, IAM and Cloudflare Access. A
plain `rules` entry such as `nexus_*` matches by name only.

## WebFetch and WebSearch

Two styles:

1. **Strict** (`webfetch.prefixes`): the v0.6.0 research fetch. HTTPS URLs
   inside the listed prefixes only, no credentials, port, query, fragment or
   percent-encoding; redirect hops are checked too; `ask` becomes deny.
2. **Practical** (`rules` such as `webfetch https://* ask`): native evaluation
   only. This does **not** stop requests to internal hosts (SSRF); the network
   boundary is the operator's job. Redirect hops are never asked, only denied.

### Code Mode and fetch

`execute` (Code Mode) is governed by the `execute` action; `ask` is not
possible for it (it is denied). Tools called inside Code Mode go through the
same rules as direct calls. `fetch` inside Code Mode can send any method,
headers and body, so Freedom treats it as its own thing:

- `codemode.fetch: "deny"` (default): Code Mode `fetch` is denied.
- `codemode.fetch: "rules"`: the `webfetch` rules apply. Choosing this lets the
  matching destinations receive arbitrary methods and bodies.

For an agent whose `execute` is effectively denied, every `webfetch` is a normal
WebFetch. For an agent that can use Code Mode, direct WebFetch is positively
confirmed by `WEBFETCH_DIRECT_SOURCE_CONFIRMED`; WebFetch called from inside
Code Mode is not confirmed because `tools.webfetch` is not callable there on the
pinned host and `WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED` remains false. The
Code Mode `fetch` function is separate and follows `codemode.fetch` (default
deny; `"rules"` applies the `webfetch` rules).

### `opencode:` URLs

A Code Mode `fetch("opencode:...")` is evaluated as the `shell` action with the
resource `opencode api <method> <path>`. In a profile that allows Code Mode, add:

```jsonc
{ "action": "shell", "resource": "opencode *",
  "effect": "deny" }
```

This is an Owner-chosen profile line, not a product rule. If you choose `ask`
instead, remember non-interactive runs resolve asks automatically and a saved
approval for `opencode *` settles later asks.

### When settings take effect

The policy is read once at plugin setup. Restart OpenCode to apply a change.
Code Mode runs that were interrupted and resumed do not pass the hook again and
keep their first result; running jobs and saved approvals are not changed. To
revoke access: deny the action, restart, and cancel resumable runs and jobs.

## Murrue's worktree tools (opt-in)

With the optional key `worktree` on `freedom/murrue`, Murrue can list worktrees,
create one and move its own session there with OpenCode's own tools
(`opencode_worktree_list`, `opencode_worktree_create`, `opencode_session_move`).
It is off by default, and only OpenCode v2.5.1 on Linux is accepted; on any
other version or platform all three tools are refused as `HOST_UNSUPPORTED`. It
adds no tool, and does not lift the `edit` and `shell` denies. Design:
`docs/superpowers/specs/2027-01-01-murrue-native-worktree-design.md`.

```jsonc
{
  "version": 3,
  "agents": {
    "freedom/murrue": {
      "worktree": {
        "projects": [
          { "root": "/srv/example/project", "directory": ".native-worktrees" }
        ],
        "plugins": [
          { "type": "package", "target": "@yohi/freedom@0.8.0", "version": "0.8.0" }
        ]
      }
    }
  }
}
```

- `projects`: the real path of each canonical checkout, and the same directory as
  the host's `worktree.directory` (relative to `root`, or absolute). If it is
  inside the project, Git must ignore it.
- `plugins`: **every** plugin of the host that is not built in, including Freedom,
  exactly as the host reports it (`package` with `target` and `version`, or
  `local` with an absolute `path`). By listing a plugin you state that it does not
  change worktree strategies or these tools. Update the list with every plugin
  update; any difference refuses all three tools.
- `recovered`: see [Recovery](#recovery-after-an-unverified-creation).

The host also needs a deny for Code Mode, after its global rules. Otherwise a
global `"*": "ask"` keeps Code Mode on, the tools are not offered directly, and
the guard refuses them:

```jsonc
// OpenCode configuration
"agents": {
  "freedom/murrue": {
    "permissions": [{ "action": "execute", "resource": "*", "effect": "deny" }]
  }
}
```

Use this entry for `permissions` only; any other key changes the definition and
Freedom then refuses the agent.

The opt-in never overrides a refusal: an `ask` or `deny` for one of the tools in
your Freedom rules, or a `deny` added by the host or the session, refuses it.
The fixed ceiling keeps `opencode_worktree_remove` denied, and `execute` too
while `worktree` is set.

### What is checked on each call

- All: Linux, host version, verified agent definition, direct call, tool
  namespace, own session at the current location, allowed project, plugin list.
- Create: called from the canonical checkout, a plain lower-case name, a new
  directory in the configured place, only the `git` strategy, no project start
  command, Git settings and hooks that run nothing, no working child session.
- Move: own session only, a worktree directly in the configured place that both
  Git and the host list, no unverified creation, no working child session.

Projects with Git hooks that run on checkout, `core.hooksPath` (husky), smudge
filters (Git LFS), `includeIf` or partial clones cannot create worktrees here.

The `PATH` of the OpenCode process must reach `git` without a relative or empty
entry, or one inside a listed project or its worktree directory (for example
`./node_modules/.bin`), before it: an agent that may edit there could replace
`git`. Otherwise creating is refused as `GIT_UNSAFE` and moving as
`TARGET_INVALID`; put such entries after the system directories.

Uncommitted and untracked files are not carried over.

### Refusals

The tool error ends with a fixed reason.

| Reason | Meaning |
| --- | --- |
| `HOST_UNSUPPORTED`, `TOOL_UNVERIFIED`, `CONTEXT_MISMATCH`, `PROJECT_NOT_ALLOWED`, `PLUGINS_UNVERIFIED`, `NATIVE_DENY` | A general condition above is not met. |
| `NOT_CANONICAL`, `NAME_INVALID`, `PLACEMENT_INVALID`, `WORKTREE_EXISTS`, `NOT_IGNORED` | The name or place is not acceptable. Reuse an existing worktree. |
| `START_COMMAND_UNVERIFIED` | The project has a start command, or its state is not known yet. |
| `STRATEGY_UNVERIFIED`, `GIT_UNSAFE` | Creating could run something that was not approved. |
| `SESSIONS_NOT_IDLE` | A child session is working, or there are more than 200. |
| `OTHER_SESSION`, `TARGET_INVALID` | The move is outside what is allowed. |
| `MOVE_UNCONFIRMED` | The session or one of its children has not been seen at the target. No delegation until then. |
| `CREATION_UNVERIFIED [<id>]` | See the next section. |
| `CHECK_FAILED` | A check could not be completed. |

**After a host start**, `START_COMMAND_UNVERIFIED` is normal: the host sends the
project's state only as an event, and Freedom cannot ask for it. In the pinned-host
test the event came with activity after about a minute. Time alone never allows a
creation. Listing and moving to an existing worktree do not wait for it.

### Recovery after an unverified creation

Freedom records each creation before it runs and removes the record only when the
result is verified. If the host stops, the tool fails or the worktree appears in
an unexpected place, the record stays, also after a restart, and the project
accepts no creation and no move. Nothing is deleted or retried automatically. A
missing directory does not clear the record, because the worktree may be elsewhere.

1. Compare `git worktree list` and the host's worktree list with what you expect,
   and clean up what the creation left behind. Removing it with Git alone leaves
   the host's entry: remove it in the host, or let the host compare its list again
   with `POST /api/worktree/refresh` and the body `{"projectID": "<id>"}`.
2. Add the id from the refusal to `"recovered": ["<id>"]` in `worktree` and restart.
3. On the next attempt Freedom checks the recorded paths and both lists. It keeps
   the record while a path exists or is listed, or while either list has a new
   entry named like the creation (`<name>`, or `<name>-2` to `<name>-10`, the names
   the host uses), wherever it is.

An unconfirmed move blocks delegation in that session only. If the session itself
has not moved, repeat the move to the same target. If a child stayed behind,
repeating does not move it: the move keeps reporting `PARTIAL`, and delegation
stays blocked. Murrue cannot resolve this; start a new session.
This relies on a single server process; see
[What is not guaranteed](#what-is-not-guaranteed).

A worktree made with `git worktree add` is unknown to the host, and refused as
`TARGET_INVALID`, until the same refresh.

### What is not guaranteed

1. Another process that uses the same host database can change the start command
   unseen, and if it runs the same session, a delegation and a move can pass each
   other. One server process is assumed, not enforced.
2. The host's effective `worktree.directory` cannot be read in advance. A wrong
   place is detected after the creation, not prevented.
3. The plugin list does not prove what a plugin does.
4. Git settings, hooks, paths and sessions can change between check and use.
5. A child session that starts working right after the check can be moved.

## Athrun's and Lacus's documents (opt-in)

With the optional key `documents`, `freedom/athrun` can save its design documents
and `freedom/lacus` its plans themselves. Without it both stay read-only, and
Kira saves documents as before. Design (Japanese):
`docs/superpowers/specs/2027-01-02-specialist-document-write-design.md`.

```jsonc
{
  "version": 3,
  "agents": {
    "freedom/athrun": {
      "documents": {
        "projects": ["/srv/example/project"],
        "plugins": [{ "type": "package", "target": "@yohi/freedom", "version": "0.10.0" }]
      }
    },
    "freedom/lacus": {
      "documents": {
        "projects": ["/srv/example/project"],
        "plugins": [{ "type": "package", "target": "@yohi/freedom", "version": "0.10.0" }]
      }
    }
  }
}
```

- `projects`: the real path of each project's main checkout. Its worktrees that
  Git has registered are included.
- `plugins`: as for [worktree tools](#murrues-worktree-tools-opt-in), every
  plugin that is not built into the host. By listing one you vouch that it does
  not loosen an `edit` decision.

| Agent | May save |
| --- | --- |
| `freedom/athrun` | `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` |
| `freedom/lacus` | `docs/superpowers/plans/YYYY-MM-DD-<topic>.md` |

`<topic>` uses `a-z`, `0-9`, `.`, `_` and `-`. The opt-in replaces wider `edit`
rules of the agent. A `deny` or `ask` you wrote for `edit` keeps it read-only.

A new document is saved without a prompt. **Every change to an existing one needs
a native approval**, committed or not. That request saves nothing: "always"
counts once, and OpenCode's automatic approval does not approve it
(`opencode run --auto` rejects it). Deleting, moving, and changing several files at
once are refused.

The document must stay as it was when the call started until the host writes: a
change or a removal in between refuses the call, before or after the prompt. So of
several changes to one document in the same step, only one is made.

### Document refusals

| Reason | Meaning |
| --- | --- |
| `HOST_UNSUPPORTED` | Not OpenCode v2.5.1 on Linux. |
| `CONTEXT_MISMATCH` | The session is elsewhere, was not started at the root of the checkout, or the host offers its `cd` tool. |
| `PROJECT_NOT_ALLOWED` | The project is not listed, or Git does not know this worktree. |
| `PLUGINS_UNVERIFIED` | The plugin list differs from `plugins`. |
| `FORMATTER_POSSIBLE` | The host could run a formatter on the document, or that cannot be ruled out. |
| `PATH_NOT_ALLOWED`, `CHANGE_NOT_ALLOWED`, `TARGET_NOT_REGULAR` | Not the agent's own document, not one addition or change (adding over an existing file is neither), or a link. |
| `CHANGE_UNKNOWN` | The text to replace does not match exactly once. Correct the call. |
| `NOT_APPROVED` | The change was not approved. |
| `TARGET_CHANGED` | The document is not in the state the change was made from, so the prompt would not show, or did not show, what is replaced. Read it again and repeat the change, one change to a document per step. |
| `ASK_NOT_SUPPORTED` | A host rule asks for `edit`. An `ask` never becomes `allow`; allow `edit` for these agents in the host's configuration, or use Kira. |
| `AGENT_UNVERIFIED`, `TOOL_UNVERIFIED`, `CALL_UNVERIFIED`, `CHECK_FAILED` | The agent, tool, call or a check could not be confirmed. |

A formatter is a command the host runs after a write, and plugins cannot read its
effective setting. Freedom reads every configuration file and variable the host
reads, and refuses when one has a `formatter` other than `false` or cannot be
parsed, or when a remote (well-known) configuration is registered. After removing
one, restart the host. Values are neither logged nor shown.

### What is not guaranteed for documents

- The document's state is its inode, size and times, not its text. A change that
  leaves all of them equal, which needs a file system with coarse times, is missed.
- The host follows links when it writes. Another process that swaps the file
  between the last check and the write is not stopped; the check only makes that
  moment short.
- A listed plugin that loads later can loosen the checks for links and approvals.
  Paths outside the agent's directory stay denied then only while no host rule
  allows `edit`.
- A host policy that demands approval (`experimental.tool.auto` denied for
  `edit`) asks after Freedom's last check, and the target is not checked again
  after that answer.
- Switching the host's `machines` flag on while it runs can bring back a working
  directory stored earlier, before the `cd` tool that Freedom looks for appears.
- A program that embeds the host can pass configuration Freedom cannot see.
- The request is marked as one a person must answer. OpenCode's own clients respect
  that; another program with access to the server's API can still answer it.
- A step interrupted during an approval can leave its request open. Answering it
  writes nothing.

## What is and is not guaranteed

- **Native projection.** Guaranteed: the host evaluates the rules. Not
  guaranteed: how global, session and managed rules and saved approvals
  combine in the host.
- **Action ceiling.** Guaranteed: host-added rules cannot add a new action or
  turn `ask` into `allow`. Not guaranteed: resource-level control; another rule
  in the same action may allow more paths, URLs or commands.
- **Freedom-enforced extras.** Only strict URL prefixes, per-server `mcp`
  resolution and, when opted in, the paths of
  [documents](#what-is-not-guaranteed-for-documents) and
  [worktree tools](#what-is-not-guaranteed). Nothing else is enforced at resource
  level.
- **Murrue's delegation.** Guaranteed: the guard compares the actual target
  agent ID with the eight specialists and requires that agent's definition to be
  verified, whatever host-wide rules allow. Not guaranteed: a plugin hook that
  runs later, or what a specialist does within its own permissions.
- **Tools that never ask** (`execute`, third-party and some built-in tools).
  Guaranteed: allow or deny for the whole tool. Not guaranteed: `ask`; a
  partial resource denial denies the whole tool.
- **MCP identity.** Guaranteed: namespace match. Not guaranteed: an
  authenticated server or portal-upstream identity.
- **Later hooks.** A plugin registered later can rewrite an effect.
- **Non-interactive runs.** No human approval is guaranteed for an ordinary `ask`.
  A change to an existing document is rejected there instead.
- **Prompts** are not authorisation.
- **HOLD.** `freedom_prepare_session`, session preparation, handoff and G3
  stay off and cannot be enabled by configuration.

## Observation log

`observe: true` writes JSON lines (at most 100 per setup) with fixed fields:
`stage`, `agent`, `key_class`, `native_received`, `freedom_decision`,
`reason`, `disposition`, `applied`, `final_host_effect`. `final_host_effect` is
always `"UNKNOWN"`: Freedom does not know the host's final verdict. Profile
names, server names, resources, URLs, tool input and credentials are never
logged, and a logging failure never loosens a decision.

## dotfiles-ai example (not applied)

Generate `options.policy` from the single source of truth and keep the profile
definitions in one place. Do not write `agents["freedom/*"]` in OpenCode's own
configuration, except the `permissions` entry for
[worktree tools](#murrues-worktree-tools-opt-in) (Gate F-1(b) is unobserved; a same-named definition may be
treated as a collision and removed). Allow direct MCP servers with `mcp` rules
and a portal by tool-name prefix; leave Personal/Work portals, write-capable
portal tools, Cloudflare-side Code Mode and real credentials out until
separately approved.

## Gate results

Observed on OpenCode v2.5.1 (Bun 1.4.5, loopback-only network namespace, scripted
mock LLM). Details: `docs/superpowers/evidence/2026-12-16-v3-gates.md` and
`docs/superpowers/evidence/2026-12-16-v3-acceptance.md`.

- F-1: Global rules reach Freedom agents; a user-defined `freedom/meyrin` wins.
- F-2: `info.options.namespace` matches the normalised server name, for direct
  and Code Mode calls. MCP tools are Code Mode tools by default.
- F-3: a direct WebFetch is told apart from a Code Mode `fetch` (source is the
  `webfetch` call without `metadata.method` versus the `execute` call with it), so
  `WEBFETCH_DIRECT_SOURCE_CONFIRMED` is true. `tools.webfetch` is not callable in
  Code Mode on this host, so `WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED` stays false.
- F-4: a denial raised in `execute.before` stops the tool body (no side effect);
  a Native deny hides the tool. Success controls ran in the same setup.
- Not covered: `opencode:` URLs through `shell` (no shell in Code Mode on this
  host) and the interactive Native pending of `shell` ask (existing acceptance).
