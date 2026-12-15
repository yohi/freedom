export const makeProbeTool = ({
  name,
  toolOptions,
  obs,
  now,
  markerDir,
  fs,
  path,
  descriptionPrefix,
  outputPrefix,
}) => ({
  name,
  description: `${descriptionPrefix} probe tool ${name} (test-only). Never calls permission.assert; writes a marker file.`,
  input: {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
    additionalProperties: false,
  },
  ...(toolOptions ? { options: toolOptions } : {}),
  execute: async (input, context) => {
    const marker = String(input?.name ?? "")
    if (!/^[a-z0-9-]+$/.test(marker)) throw new Error(`bad marker name: ${marker}`)
    obs.bodyRuns.push({ at: now(), tool: name, marker, agent: context?.agent, sessionID: context?.sessionID })
    fs.writeFileSync(path.join(markerDir, marker), `${name} body ran for ${context?.agent ?? "?"}\n`)
    return { content: `${outputPrefix} ${name} ${marker}` }
  },
})

export const registerProbeTools = async (ctx, options) => {
  await ctx.tool.transform((editor) => {
    const probeTool = (name, toolOptions) => makeProbeTool({ ...options, name, toolOptions })
    const { names } = options
    editor.add(probeTool(names[0], { codemode: false }))
    editor.add(probeTool(names[1]))
    editor.add(probeTool(names[2]))
  })
}
