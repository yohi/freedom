/**
 * Starts the host server and the mock LLM of one run root on free local ports, and retries with new ports when a
 * process loses the port race. `freePort()` can only report a port that was free a moment ago: another process may
 * take it before the host or the mock binds it. So a start is accepted only when the server logged "server
 * listening", both processes are still alive, and the mock logged that it bound its port; otherwise the run's processes are
 * stopped and everything is started again on new ports (the callers' config is rewritten through `writeConfig`).
 *
 * With `web` (research.fetch acceptance only) a third process starts: a loopback HTTPS origin Mock behind a CONNECT
 * proxy. It gets its own port (all three differ), a throw-away CA and certificate under ROOT/certs (generated once per
 * run root with /usr/bin/openssl), and ROOT/server.env (rewritten on every attempt, so a retry never keeps an old port).
 * Readiness, failure, retry and stop follow the same rules as the host and the mock LLM.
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

/**
 * True once the mock logged that it bound its port. The line is printed after the bind succeeded, so it ties the port
 * to this process (an HTTP answer could come from another process that took the port). False when the mock died first
 * or never logged it in time.
 */
const mockBound = async (port: number, logFile: string, pidFile: string, line = "mock listening on 127.0.0.1"): Promise<boolean> => {
  for (let i = 0; i < 25; i++) {
    if (fs.existsSync(logFile) && fs.readFileSync(logFile, "utf8").includes(`${line}:${port}`)) return true;
    if (!alive(pidFile)) return false;
    await sleep(200);
  }
  return false;
};

/** Throw-away CA and server certificate (SAN: the three `.test` origins) for the web Mock. Idempotent per run root. */
export function ensureCerts(root: string, openssl = "/usr/bin/openssl"): string {
  const dir = path.join(root, "certs");
  if (fs.existsSync(path.join(dir, "server.crt"))) return dir;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const run = (...args: string[]) => execFileSync(openssl, args, { cwd: dir, stdio: "pipe" });
  fs.writeFileSync(path.join(dir, "ext.cnf"), "subjectAltName=DNS:docs.freedom.test,DNS:repo.freedom.test,DNS:evil.freedom.test\nbasicConstraints=CA:FALSE\n");
  run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-subj", "/CN=freedom-test-ca",
    "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign");
  run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=docs.freedom.test");
  run("x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.crt", "-days", "2", "-extfile", "ext.cnf");
  for (const f of ["ca.key", "server.key"]) fs.chmodSync(path.join(dir, f), 0o600);
  return dir;
}

export interface StartOptions {
  root: string;
  host: string;
  python: string;
  /** Start the loopback HTTPS origin Mock + CONNECT proxy as a third process. */
  web?: { python: string };
  /** Writes everything that mentions the ports (host config, fixture options). Called again on every attempt. */
  writeConfig(ports: { serverPort: number; mockPort: number; webPort?: number }): void;
  attempts?: number;
  /** How many 200 ms polls to wait for "server listening" (default 300 = 60 s). */
  listenPolls?: number;
  log?: (line: string) => void;
}

export async function pickPorts(web: boolean): Promise<{ serverPort: number; mockPort: number; webPort?: number }> {
  const ports = new Set<number>();
  while (ports.size < (web ? 3 : 2)) ports.add(await freePort());
  const [serverPort, mockPort, webPort] = ports;
  return { serverPort: serverPort!, mockPort: mockPort!, ...(web ? { webPort: webPort! } : {}) };
}

function writeServerEnv(root: string, webPort: number): void {
  fs.writeFileSync(
    path.join(root, "server.env"),
    `HTTPS_PROXY=http://127.0.0.1:${webPort}\nNO_PROXY=127.0.0.1,localhost\nNODE_EXTRA_CA_CERTS=${path.join(root, "certs", "ca.crt")}\nFREEDOM_ACCEPTANCE_TRACE=${path.join(root, "rf-observations.jsonl")}\n`,
    { mode: 0o600 },
  );
}

async function isReady(
  outcome: "listening" | "died" | "timeout",
  o: StartOptions,
  ports: { serverPort: number; mockPort: number; webPort?: number },
  files: { mockLog: string; mockPid: string; serverPid: string; webLog: string; webPid: string },
): Promise<boolean> {
  return outcome === "listening" &&
    alive(files.mockPid) &&
    alive(files.serverPid) &&
    await mockBound(ports.mockPort, files.mockLog, files.mockPid) &&
    (!o.web || (
      ports.webPort !== undefined &&
      alive(files.webPid) &&
      await mockBound(ports.webPort, files.webLog, files.webPid, "web listening on 127.0.0.1")
    ));
}

export async function startHost(o: StartOptions): Promise<{ serverPort: number; mockPort: number; webPort?: number }> {
  const attempts = o.attempts ?? 3;
  const log = o.log ?? (() => {});
  const serverLog = path.join(o.root, "server.log");
  const mockLog = path.join(o.root, "mock.log");
  const serverPid = path.join(o.root, "server.pid");
  const mockPid = path.join(o.root, "mock.pid");
  const webLog = path.join(o.root, "web.log");
  const webPid = path.join(o.root, "web.pid");
  if (o.web) ensureCerts(o.root);
  let last = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    last = "";
    const { serverPort, mockPort, webPort } = await pickPorts(o.web !== undefined);
    if (webPort !== undefined) writeServerEnv(o.root, webPort);
    o.writeConfig({ serverPort, mockPort, ...(webPort === undefined ? {} : { webPort }) });
    const webLabel = webPort === undefined ? "" : ` web=${webPort}`;
    log(`attempt ${attempt}: ports server=${serverPort} mock=${mockPort}${webLabel}`);

    let outcome: "listening" | "died" | "timeout" = "timeout";
    try {
      runner("start-mock", o.root, o.python, String(mockPort));
      if (o.web) runner("start-web", o.root, o.web.python, String(webPort));
      runner("start-server", o.root, o.host, String(serverPort));
    } catch (e) {
      last = text(e);
      outcome = "died";
    }
    for (let i = 0; outcome === "timeout" && i < (o.listenPolls ?? 300); i++) {
      await sleep(200);
      if (fs.existsSync(serverLog) && fs.readFileSync(serverLog, "utf8").includes("server listening")) outcome = "listening";
      else if (!alive(serverPid) || !alive(mockPid) || (o.web && !alive(webPid))) outcome = "died";
    }
    if (outcome === "timeout") throw new Error("host server did not start; see server.log");
    if (await isReady(outcome, o, { serverPort, mockPort, ...(webPort === undefined ? {} : { webPort }) }, {
      mockLog, mockPid, serverPid, webLog, webPid,
    })) {
      return { serverPort, mockPort, ...(webPort === undefined ? {} : { webPort }) };
    }

    last ||= outcome === "died" ? "a process exited during start" : "the mock LLM or the web Mock did not report binding its port";
    log(`attempt ${attempt} failed (${last}); stopping and retrying on new ports`);
    runner("stop", o.root); // throws when a process cannot be stopped: never start a second set next to a survivor
    for (const f of [serverLog, mockLog, webLog]) if (fs.existsSync(f)) fs.renameSync(f, `${f}.attempt-${attempt}`);
  }
  throw new Error(`host and mock did not start after ${attempts} attempts: ${last}`);
}

/** Writes the v3 `policy` option for a run root's Freedom plugin entry (Task 8 helper; the shell scripts are unchanged). */
export function writeFreedomPolicy(root: string, policy: unknown): string {
  const file = path.join(root, "freedom-policy.json");
  fs.writeFileSync(file, `${JSON.stringify({ policy }, null, 2)}\n`, { mode: 0o600 });
  return file;
}
