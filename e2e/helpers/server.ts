/**
 * Shared E2E server harness for NCC CRM HTTP tests.
 *
 * Supports three modes without extra dependencies:
 *   - default (dev): spawns Vite's JS entry (`node_modules/vite/bin/vite.js`) via Node.
 *   - E2E_MODE=prod: spawns Nitro's built server (`.output/server/index.mjs`) with NODE_ENV=production.
 *   - E2E_BASE_URL=<url>: targets an already-running server without spawning.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const BOOT_TIMEOUT_MS = Number(process.env.E2E_BOOT_TIMEOUT_MS || 120_000);
export const REQUEST_TIMEOUT_MS = 20_000;

export interface ApiResponse {
  status: number;
  headers: Headers;
  text: string;
  json: Record<string, unknown> | null;
}

export interface TestServerHandle {
  baseUrl: string;
  mode: "external" | "dev" | "prod";
  stop: () => Promise<void>;
  api: (
    method: string,
    pathname: string,
    options?: {
      body?: unknown;
      headers?: Record<string, string>;
      cookie?: string;
    },
  ) => Promise<ApiResponse>;
}

export function extractCookieValue(setCookie: string | null, name: string): string | null {
  if (!setCookie) return null;
  const re = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`);
  const match = setCookie.match(re);
  return match ? `${name}=${match[1]}` : null;
}

function scrubEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(SUPABASE_|VITE_SUPABASE_|NEXT_PUBLIC_SUPABASE_|DATABASE_|DIRECT_URL|MONGODB_|MONGO_|REDIS_|UPSTASH_|SMTP_|AWS_|LOVABLE_|OPENAI_|ANTHROPIC_|SESSION_SECRET|OTP_SECRET|TRUST_PROXY|ALLOWED_ORIGINS|APP_URL|ACTIVITY_PHOTOS_BUCKET)/.test(
        key,
      )
    ) {
      delete env[key];
    }
  }
  return env;
}

async function waitForHealth(
  baseUrl: string,
  getExit: () => { code: number | null; signal: NodeJS.Signals | null } | undefined,
  getLogs: () => string,
): Promise<void> {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  let lastError = "no attempt made";
  while (Date.now() < deadline) {
    const exited = getExit();
    if (exited) {
      throw new Error(
        `Server exited before becoming healthy (code=${exited.code}, signal=${exited.signal}).\n` +
          `--- server output (tail) ---\n${getLogs() || "(no output captured)"}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/v1/health?type=liveness`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (res.status === 200) {
        await res.text();
        return;
      }
      lastError = `health returned HTTP ${res.status}`;
      await res.text().catch(() => undefined);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error(
    `Server at ${baseUrl} did not answer GET /api/v1/health?type=liveness with 200 ` +
      `within ${BOOT_TIMEOUT_MS}ms (last error: ${lastError}).\n` +
      `--- server output (tail) ---\n${getLogs() || "(external server; no output captured)"}`,
  );
}

export async function startTestServer(options: {
  port?: number;
  supabaseUrl?: string;
  envOverrides?: Record<string, string>;
} = {}): Promise<TestServerHandle> {
  const externalBaseUrl = process.env.E2E_BASE_URL?.replace(/\/+$/, "");
  const requestedMode = process.env.E2E_MODE === "prod" ? "prod" : "dev";
  const port = options.port ?? Number(process.env.E2E_PORT || 4173);
  const mode: "external" | "dev" | "prod" = externalBaseUrl ? "external" : requestedMode;
  const baseUrl = externalBaseUrl || `http://127.0.0.1:${port}`;

  let child: ChildProcess | undefined;
  let serverOutputTail = "";
  let serverExited: { code: number | null; signal: NodeJS.Signals | null } | undefined;

  const rememberOutput = (chunk: Buffer | string) => {
    serverOutputTail = (serverOutputTail + chunk.toString()).slice(-8_000);
  };

  if (mode !== "external") {
    const supabaseUrl = options.supabaseUrl || "https://example.invalid";
    const env: NodeJS.ProcessEnv = {
      ...scrubEnv(),
      NODE_ENV: mode === "prod" ? "production" : "development",
      HOST: "127.0.0.1",
      PORT: String(port),
      APP_URL: baseUrl,
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-e2e-service-role-key",
      VITE_SUPABASE_URL: supabaseUrl,
      VITE_SUPABASE_ANON_KEY: "synthetic-e2e-anon-key",
      OTP_SECRET: "synthetic-e2e-otp-secret",
      SESSION_SECRET: "synthetic-e2e-session-secret",
      ALLOWED_ORIGINS: baseUrl,
      ...(options.envOverrides ?? {}),
    };

    if (mode === "prod") {
      const entry = path.join(REPO_ROOT, ".output/server/index.mjs");
      if (!existsSync(entry)) {
        throw new Error(
          `Production bundle missing at ${entry}. Run NODE_ENV=production npm run build first.`,
        );
      }
      child = spawn(process.execPath, [entry], {
        cwd: REPO_ROOT,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } else {
      const viteBin = path.join(REPO_ROOT, "node_modules/vite/bin/vite.js");
      child = spawn(
        process.execPath,
        [viteBin, "dev", "--port", String(port), "--host", "127.0.0.1", "--strictPort"],
        {
          cwd: REPO_ROOT,
          env,
          detached: process.platform !== "win32",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    }

    child.stdout?.on("data", rememberOutput);
    child.stderr?.on("data", rememberOutput);
    child.on("exit", (code, signal) => {
      serverExited = { code, signal };
    });
    child.on("error", (err) => {
      rememberOutput(`\n[spawn error] ${err.message}\n`);
      serverExited = { code: null, signal: null };
    });
  }

  await waitForHealth(baseUrl, () => serverExited, () => serverOutputTail);

  const stop = async () => {
    if (!child || serverExited) return;
    const pid = child.pid;
    const killTree = (signal: NodeJS.Signals) => {
      try {
        if (pid && process.platform !== "win32") process.kill(-pid, signal);
        else child?.kill(signal);
      } catch {
        // Already exited.
      }
    };
    killTree("SIGTERM");
    const exited = await Promise.race([
      new Promise<boolean>((resolve) => child?.once("exit", () => resolve(true))),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000)),
    ]);
    if (!exited) killTree("SIGKILL");
  };

  const api: TestServerHandle["api"] = async (method, pathname, opts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (method !== "GET" && method !== "HEAD" && !("origin" in headers)) {
      headers.origin = baseUrl;
    }
    if (opts.cookie) {
      headers.cookie = opts.cookie;
    }
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // Non-JSON response: callers assert status/headers/text.
    }
    return { status: res.status, headers: res.headers, text, json };
  };

  return { baseUrl, mode, stop, api };
}
