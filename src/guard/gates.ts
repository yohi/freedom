/**
 * Confirmation constants for the WebFetch source correlation (spec 8.2, 10). Each is false until the matching path is
 * observed and passes in Gate F-3 on the pinned host; a pass on one path never extends to the other. While false, an
 * agent that can use Code Mode treats that path's WebFetch as a Code Mode fetch (`codemode.fetch`, default deny).
 * There is deliberately no MCP constant: MCP authorization does not use source correlation (F-001).
 */

/**
 * Path 4: the WebFetch tool called directly (GET and redirect hops). TRUE: observed on the pinned host (OpenCode v2.5.1,
 * Gate F-3, 2026-12-16): every hop's `evaluate` names the `webfetch` call as `source.id` with no `metadata.method`, while a
 * Code Mode `fetch` names the `execute` call and always carries `metadata.method`, so the two are told apart safely.
 * Evidence: docs/superpowers/evidence/2026-12-16-v3-gates.md.
 */
export const WEBFETCH_DIRECT_SOURCE_CONFIRMED = true as boolean;
/** Path 5: the WebFetch tool called from inside Code Mode. FALSE: on the pinned host `tools.webfetch` is not callable inside `execute`, so the path was never observed. */
export const WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED = false as boolean;
