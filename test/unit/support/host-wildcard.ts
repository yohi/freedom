/**
 * Verbatim mirror of OpenCode v2.5.1 `packages/core/src/util/wildcard.ts` (Wildcard.match) and the non-path branch of
 * `permission/policy.ts` `ignoresCase`. Test support only. Line numbers refer to the host source tag v2.5.1.
 */

// wildcard.ts L4: `ignoreCase = process.platform === "win32"` is the host default; callers here pass it explicitly.
export function hostWildcardMatch(input: string, pattern: string, ignoreCase: boolean): boolean {
  const normalized = input.replaceAll("\\", "/"); // L5
  let escaped = pattern
    .replaceAll("\\", "/") // L7
    .replace(/[.+^${}()|[\]\\]/g, "\\$&") // L8
    .replace(/\*/g, ".*") // L9
    .replace(/\?/g, "."); // L10

  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?"; // L12

  return new RegExp("^" + escaped + "$", ignoreCase ? "si" : "s").test(normalized); // L14
}

/** policy.ts L20-21: for an action outside pathActions (external_directory, read, edit) the result is `platform === "win32"`. */
export const hostIgnoresCaseForWebfetch = (platform: NodeJS.Platform): boolean => platform === "win32";
