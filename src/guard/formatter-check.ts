import path from "node:path";

/**
 * Whether the host (OpenCode v2.5.1, Linux) may run a formatter after a write. It runs them as commands, and tells plugins
 * neither that nor its configuration, so this reads every source the host reads (`config/discovery.ts`) and answers yes
 * when one sets a top-level `formatter` other than `false`, or cannot be understood. Values are never kept or reported.
 */
export interface ConfigSources {
  /** undefined = no such file. Throws on any other failure. */
  read(file: string): string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
}

const NAMES = ["opencode.json", "opencode.jsonc"];
const FROM_FILE = "FREEDOM_FILE_REFERENCE";
const STRINGS = String.raw`"(?:\\.|[^"\\])*"`;
const COMMENTS = new RegExp(String.raw`${STRINGS}|//[^\r\n]*|/\*[\s\S]*?\*/`, "g");
const TRAILING_COMMAS = new RegExp(String.raw`${STRINGS}|,(?=\s*[}\]])`, "g");

const keepStrings = (text: string, pattern: RegExp, other: string): string =>
  text.replace(pattern, (m) => (m.startsWith('"') ? m : other));

/** true = sets a formatter, false = does not, undefined = not valid JSONC. */
function setsFormatter(text: string): boolean | undefined {
  const plain = keepStrings(keepStrings(text, COMMENTS, " "), TRAILING_COMMAS, "");
  if (plain.trim() === "") return false;
  let value: unknown;
  try {
    value = JSON.parse(plain);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return false; // the host rejects the document
  return Object.entries(value).some(([k, v]) => (k === "formatter" && v !== false) || k.includes(FROM_FILE));
}

/** The host inserts environment values raw, or escaped when raw ones break the JSON; file contents always escaped. */
function textMaySet(text: string, env: ConfigSources["env"]): boolean {
  const expand = (escape: boolean): string =>
    text
      .replace(/\{env:([^}]+)\}/g, (_, name: string) => (escape ? JSON.stringify(env[name] ?? "").slice(1, -1) : env[name] ?? ""))
      .replace(/\{file:[^}]+\}/g, FROM_FILE);
  const results = [setsFormatter(expand(false)), setsFormatter(expand(true))];
  return results.includes(true) || results.every((r) => r === undefined);
}

export function formatterPossible(sources: ConfigSources, at: { readonly directory: string; readonly projectID: string }): boolean {
  const { env } = sources;
  const globals = [path.join(env.XDG_CONFIG_HOME || path.join(sources.home, ".config"), "opencode")];
  if (env.OPENCODE_CONFIG_DIR) globals.push(path.resolve(env.OPENCODE_CONFIG_DIR));
  const directories = ["/etc/opencode", ...globals, ...globals.map((g) => path.join(g, "project", at.projectID))];
  for (let d = at.directory; ; d = path.dirname(d)) {
    directories.push(d, path.join(d, ".opencode"));
    if (path.dirname(d) === d) break;
  }
  const files = directories.flatMap((d) => NAMES.map((name) => path.join(d, name)));
  if (env.OPENCODE_CONFIG) files.push(path.resolve(env.OPENCODE_CONFIG));
  try {
    const texts = [env.OPENCODE_CONFIG_CONTENT, ...files.map((f) => sources.read(f))];
    return texts.some((text) => text !== undefined && textMaySet(text, env));
  } catch {
    return true;
  }
}
