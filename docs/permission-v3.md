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
   except on Windows;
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

## What is and is not guaranteed

- **Native projection.** Guaranteed: the host evaluates the rules. Not
  guaranteed: how global, session and managed rules and saved approvals
  combine in the host.
- **Action ceiling.** Guaranteed: host-added rules cannot add a new action or
  turn `ask` into `allow`. Not guaranteed: resource-level control; another rule
  in the same action may allow more paths, URLs or commands.
- **Freedom-enforced extras.** Only strict URL prefixes and per-server `mcp`
  resolution. Nothing else is enforced at resource level.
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
- **Non-interactive runs.** No human approval is guaranteed.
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
configuration (Gate F-1(b) is unobserved; a same-named definition may be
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
