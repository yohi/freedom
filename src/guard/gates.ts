/**
 * Confirmation constants for the WebFetch source correlation (spec 8.2, 10). Both are false until the matching path is
 * observed and passes in Gate F-3 on the pinned host; a pass on one path never extends to the other. While false, an
 * agent that can use Code Mode treats that path's WebFetch as a Code Mode fetch (`codemode.fetch`, default deny).
 * There is deliberately no MCP constant: MCP authorization does not use source correlation (F-001).
 */

/** Path 4: the WebFetch tool called directly (GET and redirect hops). */
export const WEBFETCH_DIRECT_SOURCE_CONFIRMED = false as boolean;
/** Path 5: the WebFetch tool called from inside Code Mode. */
export const WEBFETCH_CODEMODE_TOOL_SOURCE_CONFIRMED = false as boolean;
