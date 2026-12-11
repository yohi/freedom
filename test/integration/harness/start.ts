/**
 * Starts the host server and the mock LLM of one run root on free local ports, and retries with new ports when a
 * process loses the port race. `freePort()` can only report a port that was free a moment ago: another process may
 * take it before the host or the mock binds it. So a start is accepted only when the server logged "server
 * listening", both processes are still alive, and the mock answers on its port; otherwise the run's processes are
 * stopped and everything is started again on new ports (the callers' config is rewritten through `writeConfig`).
 *
 * A start that neither listens nor fails within the wait (a slow host, not a lost race) is not retried: it throws,
 * as before, so a hang is never hidden by repeated attempts.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const harness = path.dirname(fileURLToPath(import.meta.url));
const runner = (...args: string[]): string =>
  execFileSync("/bin/sh", [path.join(harness, "runner.sh"), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });

const alive = (pidFile: string): boolean => {
  try {
    process.kill(Number(fs.readFileSync(pidFile, "utf8").trim()), 0);
    return true;
  } catch {
    return false;
  }
};

const mockAnswers = async (port: number): Promise<boolean> => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
};

export interface StartOptions {
  root: string;
  host: string;
  python: string;
  /** Writes everything that mentions the ports (host config, fixture options). Called again on every attempt. */
  writeConfig(ports: { serverPort: number; mockPort: number }): void;
  attempts?: number;
  /** How many 200 ms polls to wait for "server listening" (default 300 = 60 s). */
  listenPolls?: number;
  log?: (line: string) => void;
}

export async function startHost(o: StartOptions): Promise<{ serverPort: number; mockPort: number }> {
  const attempts = o.attempts ?? 3;
  const log = o.log ?? (() => {});
  const serverLog = path.join(o.root, "server.log");
  const mockLog = path.join(o.root, "mock.log");
  const serverPid = path.join(o.root, "server.pid");
  const mockPid = path.join(o.root, "mock.pid");
  let last = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const serverPort = await freePort();
    let mockPort = await freePort();
    while (mockPort === serverPort) mockPort = await freePort();
    o.writeConfig({ serverPort, mockPort });
    log(`attempt ${attempt}: ports server=${serverPort} mock=${mockPort}`);

    let outcome: "listening" | "died" | "timeout" = "timeout";
    try {
      runner("start-mock", o.root, o.python, String(mockPort));
      runner("start-server", o.root, o.host, String(serverPort));
    } catch (e) {
      last = text(e);
      outcome = "died";
    }
    for (let i = 0; outcome === "timeout" && i < (o.listenPolls ?? 300); i++) {
      await sleep(200);
      if (fs.existsSync(serverLog) && fs.readFileSync(serverLog, "utf8").includes("server listening")) outcome = "listening";
      else if (!alive(serverPid) || !alive(mockPid)) outcome = "died";
    }
    if (outcome === "timeout") throw new Error("host server did not start; see server.log");
    if (outcome === "listening" && alive(mockPid) && alive(serverPid) && (await mockAnswers(mockPort))) return { serverPort, mockPort };

    last ||= outcome === "died" ? "a process exited during start" : "the mock LLM does not answer";
    log(`attempt ${attempt} failed (${last}); stopping and retrying on new ports`);
    runner("stop", o.root); // throws when a process cannot be stopped: never start a second set next to a survivor
    for (const f of [serverLog, mockLog]) if (fs.existsSync(f)) fs.renameSync(f, `${f}.attempt-${attempt}`);
  }
  throw new Error(`host and mock did not start after ${attempts} attempts: ${last}`);
}
