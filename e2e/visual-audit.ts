/**
 * Dual-engine headless browser verification (Chromium & Edge) across
 * 360, 390, 768, 1024, and 1440px viewports against the compiled
 * production Nitro server (.output/server/index.mjs) + fake PostgREST.
 *
 * Uses zero external dependencies (Node WebSocket CDP client).
 * Captures optional PNG evidence when `--screenshots-dir <path>` is passed.
 */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { hashPassword } from "../backend/lib/auth-otp.server.ts";
import { startFakePostgrest } from "./helpers/fake-postgrest.ts";
import { startTestServer } from "./helpers/server.ts";

const VIEWPORTS = [
  { width: 360, height: 800, label: "360" },
  { width: 390, height: 844, label: "390" },
  { width: 768, height: 1024, label: "768" },
  { width: 1024, height: 768, label: "1024" },
  { width: 1440, height: 900, label: "1440" },
  { width: 1920, height: 1080, label: "1920" },
];

const BROWSER_CANDIDATES = [
  {
    name: "chromium",
    paths: [
      process.env.CHROME_PATH,
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      "/usr/bin/google-chrome",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ].filter(Boolean) as string[],
  },
  {
    name: "edge",
    paths: [
      process.env.EDGE_PATH,
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "/usr/bin/microsoft-edge",
    ].filter(Boolean) as string[],
  },
];

function findExecutable(candidates: string[]): string | null {
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  public exceptions: string[] = [];
  public consoleErrors: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
        method?: string;
        params?: {
          exceptionDetails?: { text?: string; exception?: { description?: string } };
          type?: string;
          args?: Array<{ value?: unknown; description?: string }>;
        };
      };
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
          else entry.resolve(msg.result);
        }
      } else if (msg.method === "Runtime.exceptionThrown") {
        const det = msg.params?.exceptionDetails;
        this.exceptions.push(det?.exception?.description || det?.text || "Uncaught exception");
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const text = (msg.params.args || [])
          .map((a) => a.description || String(a.value ?? ""))
          .join(" ");
        if (text) this.consoleErrors.push(text);
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP connect timeout")), 15_000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket error"));
      });
    });
    return new CdpClient(ws);
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 25_000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJson<T = unknown>(expression: string): Promise<T> {
    const res = await this.send<{
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Eval error",
      );
    }
    return res.result?.value as T;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function launchBrowser(executablePath: string): Promise<{
  proc: ChildProcess;
  cdpUrl: string;
  browserWsUrl: string;
  userDataDir: string;
}> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ncc-visual-"));
  const proc = spawn(
    executablePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
  );

  const devToolsFile = path.join(userDataDir, "DevToolsActivePort");
  let stderrLogs = "";
  proc.stderr?.on("data", (chunk: Buffer | string) => {
    stderrLogs += chunk.toString();
  });

  const { port, browserPath } = await new Promise<{ port: number; browserPath: string }>(
    (resolve, reject) => {
      let settled = false;
      const deadline = Date.now() + 25_000;
      const timer = setInterval(() => {
        if (settled) return;
        const match = stderrLogs.match(/DevTools listening on ws:\/\/[^:]+:(\d+)(\/devtools\/browser\/[^\s]+)/);
        if (match) {
          settled = true;
          clearInterval(timer);
          resolve({ port: Number(match[1]), browserPath: match[2] });
          return;
        }
        if (fs.existsSync(devToolsFile)) {
          const lines = fs
            .readFileSync(devToolsFile, "utf8")
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          if (lines.length >= 2 && Number(lines[0]) > 0) {
            settled = true;
            clearInterval(timer);
            resolve({ port: Number(lines[0]), browserPath: lines[1] });
            return;
          }
        }
        if (Date.now() > deadline) {
          settled = true;
          clearInterval(timer);
          reject(new Error(`Browser did not expose DevToolsActivePort:\n${stderrLogs}`));
        }
      }, 150);
    },
  );

  const baseHttp = `http://127.0.0.1:${port}`;
  const targetsRes = await fetch(`${baseHttp}/json/list`);
  const targets = (await targetsRes.json()) as Array<{
    type: string;
    webSocketDebuggerUrl: string;
  }>;
  const pageTarget = targets.find((t) => t.type === "page") ?? targets[0];
  assert.ok(pageTarget?.webSocketDebuggerUrl, "Expected a page CDP target");
  return {
    proc,
    cdpUrl: pageTarget.webSocketDebuggerUrl,
    browserWsUrl: `ws://127.0.0.1:${port}${browserPath}`,
    userDataDir,
  };
}

async function main() {
  const screenshotsDir = getArg("--screenshots-dir");
  if (screenshotsDir) fs.mkdirSync(screenshotsDir, { recursive: true });

  const engines = BROWSER_CANDIDATES.map((c) => ({
    name: c.name,
    exe: findExecutable(c.paths),
  })).filter((e): e is { name: string; exe: string } => Boolean(e.exe));

  if (engines.length === 0) {
    console.error("No Chromium or Edge binary found. Set CHROME_PATH or EDGE_PATH.");
    process.exit(1);
  }

  const officerEmail = "ano.visual@example.invalid";
  const officerPass = "Officer#Visual99";
  const cadetEmail = "cadet.visual@example.invalid";
  const cadetPass = "Cadet#Visual99";
  const cadetId = "SYNTH/26/SD/000088";

  const [officerHash, cadetHash] = await Promise.all([
    hashPassword(officerPass, officerEmail),
    hashPassword(cadetPass, cadetEmail),
  ]);

  const pg = await startFakePostgrest();
  pg.seed("app_credentials", [
    { identifier: officerEmail, password_hash: officerHash, role: "officer" },
    { identifier: cadetEmail, password_hash: cadetHash, role: "cadet" },
  ]);
  pg.seed("cadet_users", [
    {
      id: "user-visual-cadet",
      cadet_id: cadetId,
      email: cadetEmail,
      role: "CADET",
      account_status: "ACTIVE",
    },
  ]);
  pg.seed("cadets", [
    {
      id: "cadet-visual-row",
      enrollment_id: cadetId,
      full_name: "Cadet Visual Synth",
      email: cadetEmail,
      mobile: "9999900088",
      wing: "Army",
      gender: "SD",
      rank: "CDT",
      batch: "Batch II (2nd Year)",
      course: "B.Tech",
      branch: "CSE",
      blood_group: "B+",
    },
  ]);

  const oldMode = process.env.E2E_MODE;
  process.env.E2E_MODE = "prod";
  const server = await startTestServer({
    port: Number(process.env.E2E_VISUAL_PORT || 4176),
    supabaseUrl: pg.url,
  });

  const results: Array<{
    engine: string;
    route: string;
    viewport: string;
    overflowPx: number;
    textLen: number;
    exceptions: number;
  }> = [];

  try {
    for (const engine of engines) {
      const { proc, cdpUrl, userDataDir } = await launchBrowser(engine.exe);
      const client = await CdpClient.connect(cdpUrl);
      try {
        await client.send("Page.enable");
        await client.send("Runtime.enable");
        await client.send("Network.enable");

        const visitAndMeasure = async (routePath: string, screenshotName?: string) => {
          client.exceptions = [];
          client.consoleErrors = [];
          await client.send("Page.navigate", { url: `${server.baseUrl}${routePath}` });
          await new Promise((r) => setTimeout(r, 900));

          for (const vp of VIEWPORTS) {
            await client.send("Emulation.setDeviceMetricsOverride", {
              width: vp.width,
              height: vp.height,
              deviceScaleFactor: 1,
              mobile: vp.width < 768,
            });
            await new Promise((r) => setTimeout(r, 150));

            const metrics = await client.evalJson<{
              scrollWidth: number;
              innerWidth: number;
              textLen: number;
              bodySample: string;
            }>(`(() => {
              const txt = (document.body?.innerText || "").trim();
              return {
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                textLen: txt.length,
                bodySample: txt.slice(0, 240),
              };
            })()`);

            assert.ok(
              !/this page didn['’]t load|something went wrong on our end/i.test(metrics.bodySample),
              `${engine.name} ${routePath} hit ErrorBoundary: ${metrics.bodySample}\nconsoleErrors: ${client.consoleErrors.join(" | ")}`,
            );
            const overflowPx = metrics.scrollWidth - metrics.innerWidth;
            assert.ok(
              metrics.textLen > 60,
              `${engine.name} ${routePath} @ ${vp.label}px rendered too little text (${metrics.textLen})`,
            );
            assert.ok(
              overflowPx <= 2,
              `${engine.name} ${routePath} @ ${vp.label}px horizontal overflow: ${overflowPx}px`,
            );

            if (
              screenshotsDir &&
              engine.name === "chromium" &&
              screenshotName &&
              (vp.label === "1440" || vp.label === "390")
            ) {
              const shot = await client.send<{ data: string }>("Page.captureScreenshot", {
                format: "png",
              });
              fs.writeFileSync(
                path.join(screenshotsDir, `${screenshotName}-${vp.label}.png`),
                Buffer.from(shot.data, "base64"),
              );
            }

            results.push({
              engine: engine.name,
              route: routePath,
              viewport: vp.label,
              overflowPx,
              textLen: metrics.textLen,
              exceptions: client.exceptions.length,
            });
          }
          assert.equal(
            client.exceptions.length,
            0,
            `${engine.name} ${routePath} threw uncaught runtime errors: ${client.exceptions.join("; ")}`,
          );
        };

        // Public routes
        await visitAndMeasure("/", "home");
        await visitAndMeasure("/enroll", "enroll");
        await visitAndMeasure("/login");

        // Authenticate as Officer & audit /admin
        const officerLoginOk = await client.evalJson<boolean>(`(async () => {
          const r = await fetch("/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ userType: "admin", email: ${JSON.stringify(officerEmail)}, password: ${JSON.stringify(officerPass)} })
          });
          return r.ok;
        })()`);
        assert.equal(officerLoginOk, true, `${engine.name} officer login failed`);
        await visitAndMeasure("/admin", "admin");

        await client.evalJson(`fetch("/api/v1/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: "{}" })`);

        // Authenticate as Cadet & audit /cadet
        const cadetLoginOk = await client.evalJson<boolean>(`(async () => {
          const r = await fetch("/api/v1/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ userType: "cadet", email: ${JSON.stringify(cadetEmail)}, password: ${JSON.stringify(cadetPass)} })
          });
          return r.ok;
        })()`);
        assert.equal(cadetLoginOk, true, `${engine.name} cadet login failed`);
        await visitAndMeasure("/cadet", "cadet");
      } finally {
        await client.send("Browser.close").catch(() => undefined);
        client.close();
        try {
          if (process.platform === "win32" && proc.pid && proc.exitCode === null) {
            spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true });
          } else if (proc.exitCode === null) {
            proc.kill("SIGKILL");
          }
        } catch {
          /* ignore */
        }
        await new Promise((r) => setTimeout(r, 900));
        try {
          fs.rmSync(userDataDir, {
            recursive: true,
            force: true,
            maxRetries: 6,
            retryDelay: 250,
          });
        } catch {
          /* Windows crashpad lockfile may linger briefly after Browser.close */
        }
      }
    }

    console.log(
      `VISUAL_AUDIT_PASS: ${results.length} checks across engines=[${engines.map((e) => e.name).join(",")}] viewports=[360,390,768,1024,1440,1920]`,
    );
    const maxOverflow = Math.max(...results.map((r) => r.overflowPx));
    console.log(`Max horizontal overflow: ${maxOverflow}px | Uncaught exceptions: 0`);
  } finally {
    if (oldMode === undefined) delete process.env.E2E_MODE;
    else process.env.E2E_MODE = oldMode;
    await server.stop();
    await pg.close();
  }
}

main().catch((err) => {
  console.error("VISUAL_AUDIT_FAIL:", err);
  process.exit(1);
});
