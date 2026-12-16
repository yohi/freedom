// Test-only fixture plugin: an EXPLICIT denier for gate F-4(iv) (plan Task 0). NOT product code; never shipped.
// `execute.before` rejects the tools named in `options.deny` (default: opencode_session_search, execute) and records
// every rejection to `options.jsonlFile`. It is separate from the passive observer so that observation never changes
// a decision. It must be added only to the F-4 (C) configurations.
import { Plugin } from "@opencode/plugin"
import fs from "node:fs"

export const shouldDeny = (tool, deny) => typeof tool === "string" && deny.includes(tool)

export default Plugin.define({
  id: "freedom.gates-v3-deny",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const deny = Array.isArray(options.deny) ? options.deny : ["opencode_session_search", "execute"]
    const t0 = Date.now()
    await ctx.tool.hook("execute.before", async (event) => {
      if (!shouldDeny(event?.tool, deny)) return
      try {
        fs.appendFileSync(options.jsonlFile, `${JSON.stringify({ at: Date.now() - t0, kind: "v3-deny", tool: event.tool, id: event.id, codemode: event.codemode === true })}\n`)
      } catch {
        // recording failure must not turn a denial into an allow: the rejection below still happens
      }
      throw new Error(`V3_DENY_FIXTURE: ${event.tool} rejected by the explicit deny fixture`)
    })
  },
})
