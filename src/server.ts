import { realpathSync, statSync } from "node:fs";
import { Plugin } from "@opencode/plugin";
import { AgentRegistry } from "./agents/register.js";
import { installGuard } from "./guard/guard.js";
import { createNativePort, type FreedomContext, type NativeRegistration } from "./native.js";
import { parseOptions, type FsPort } from "./options.js";

const nodeFs: FsPort = {
  realpath(p) {
    try {
      return realpathSync(p);
    } catch {
      return undefined;
    }
  },
  isDirectory(p) {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
};

const log = (text: string): void => console.error(`[freedom] ${text}`);
const noop = async (): Promise<void> => {};

/**
 * Plugin entry (Agent Library MVP, spec "Scope amendment"): parseOptions -> AgentRegistry.register ->
 * installGuard. Session Preparation is on hold (gate G3): this module registers no tool, no `tool.transform`
 * and no handoff hook, and no option, env var or flag enables them (ledger R14). `allowedDirectories` is
 * validated but has no effect.
 *
 * Fail-closed: invalid options register nothing; if a step fails, everything registered so far is disposed.
 */
export async function setup(ctx: Plugin.Context): Promise<() => Promise<void>> {
  const parsed = parseOptions(ctx.options, nodeFs);
  if (!parsed.ok) {
    log(`invalid options, nothing registered: ${parsed.error}`);
    return noop;
  }
  for (const warning of parsed.warnings) log(warning);

  const port = createNativePort(ctx as FreedomContext);
  const registry = new AgentRegistry(port);
  let guard: NativeRegistration[] = [];
  try {
    await registry.register();
    guard = await installGuard(port, registry);
  } catch (e) {
    log(`setup failed, nothing registered: ${e instanceof Error ? e.message : String(e)}`);
    await registry.dispose().catch(() => {});
    return noop;
  }

  let cleaned = false;
  return async () => {
    if (cleaned) return;
    cleaned = true;
    await Promise.allSettled([registry.dispose(), ...guard.map((r) => r.dispose())]);
  };
}

export default Plugin.define({ id: "freedom", setup });
