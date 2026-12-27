/**
 * HTTP-level security-flow end-to-end tests (unauthenticated / negative paths).
 *
 * Run with:  npm run test:e2e
 *        (node --import tsx --test e2e/*.test.ts, Node >= 22)
 *
 * The suite boots the app itself (`npx vite dev`) with fully synthetic env —
 * Supabase points at https://example.invalid, so there is NO real database.
 * Every assertion below was checked against the route code under
 * src/routes/api/v1 (plus src/server.ts and the auth helpers) to confirm the
 * asserted status is produced BEFORE any database access, except where a
 * test explicitly tolerates a DB-error status:
 *
 *   - health            public branch returns before any probe runs.
 *   - ai-chat           requireCadetSession() 401s on missing cookie first.
 *   - CSRF              checkCsrf() runs centrally in src/server.ts before
 *                       any /api/ handler.
 *   - status lookup     schema validation (applicationNumber + dateOfBirth)
 *                       runs before rate limiting / DB.
 *   - messaging         resolveChatUser() is cookie-session-only; identity
 *                       headers and bearer tokens are ignored, so a request
 *                       with no cookie 401s before any DB access.
 *   - leaves/discipline officer + cadet gates both 401 on missing cookie
 *                       before listing anything.
 *   - enrollment POST   rate limit, then zod validation, then DB.
 *   - login             validation + rate limit, then credential lookup.
 *                       With an unreachable DB the lookup yields no row, so
 *                       the route answers 401 (see softening note there).
 *   - notifications     unauthenticated feed DOES query the DB (broadcast
 *                       rows only), so a 500 is tolerated without a DB; the
 *                       privacy assertions apply whenever it returns 200.
 *
 * Set E2E_BASE_URL to target an already-running server instead of spawning
 * one (e.g. a seeded staging instance). No real credentials or PII are used:
 * application numbers, dates of birth, identifiers and passwords below are
 * synthetic.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.E2E_PORT || 4173);
const EXTERNAL_BASE_URL = process.env.E2E_BASE_URL?.replace(/\/+$/, "");
const BASE_URL = EXTERNAL_BASE_URL || `http://127.0.0.1:${PORT}`;
const BOOT_TIMEOUT_MS = Number(process.env.E2E_BOOT_TIMEOUT_MS || 120_000);
const REQUEST_TIMEOUT_MS = 20_000;

// Synthetic fixtures only — never real identifiers.
const SYNTHETIC_APPLICATION_NO = "E2E-SYNTHETIC-0001";
const SYNTHETIC_DOB = "2005-01-15";
const BOGUS_PASSWORD = "e2e-bogus-password-000";

let server: ChildProcess | undefined;
let serverOutputTail = "";
let serverExited: { code: number | null; signal: NodeJS.Signals | null } | undefined;

function rememberOutput(chunk: Buffer | string): void {
  serverOutputTail = (serverOutputTail + chunk.toString()).slice(-8_000);
}

/**
 * Environment for the spawned dev server. Inherited env is scrubbed of
 * anything that could reach a real backend, then replaced with synthetic
 * values, so the suite can never touch production data even if the shell
 * that launched it had real credentials exported.
 */
function syntheticEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(SUPABASE_|VITE_SUPABASE_|NEXT_PUBLIC_SUPABASE_|DATABASE_|DIRECT_URL|MONGODB_|MONGO_|REDIS_|UPSTASH_|SMTP_|AWS_|LOVABLE_|OPENAI_|ANTHROPIC_|SESSION_SECRET|OTP_SECRET|TRUST_PROXY|ALLOWED_ORIGINS)/.test(
        key,
      )
    ) {
      delete env[key];
    }
  }
  return {
    ...env,
    NODE_ENV: "development",
    SUPABASE_URL: "https://example.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic-e2e-service-role-key",
    VITE_SUPABASE_URL: "https://example.invalid",
    VITE_SUPABASE_ANON_KEY: "synthetic-e2e-anon-key",
    OTP_SECRET: "synthetic-e2e-secret",
    SESSION_SECRET: "synthetic-e2e-secret",
    ALLOWED_ORIGINS: "",
  };
}

async function waitForHealth(): Promise<void> {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  let lastError = "no attempt made";
  while (Date.now() < deadline) {
    if (serverExited) {
      throw new Error(
        `Dev server exited before becoming healthy ` +
          `(code=${serverExited.code}, signal=${serverExited.signal}).\n` +
          `--- server output (tail) ---\n${serverOutputTail || "(no output captured)"}`,
      );
    }
    try {
      const res = await fetch(`${BASE_URL}/api/v1/health`, {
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
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `Server at ${BASE_URL} did not answer GET /api/v1/health with 200 ` +
      `within ${BOOT_TIMEOUT_MS}ms (last error: ${lastError}).\n` +
      `--- server output (tail) ---\n${serverOutputTail || "(external server; no output captured)"}`,
  );
}

before(
  async () => {
    if (!EXTERNAL_BASE_URL) {
      // Spawn Vite's JS entry via Node directly so E2E works on Windows (no npx ENOENT)
      // as well as POSIX without shell: true.
      const viteBin = path.join(REPO_ROOT, "node_modules", "vite", "bin", "vite.js");
      server = spawn(
        process.execPath,
        [viteBin, "dev", "--port", String(PORT), "--host", "127.0.0.1", "--strictPort"],
        {
          cwd: REPO_ROOT,
          env: syntheticEnv(),
          // Own process group so after() can kill vite + children.
          detached: process.platform !== "win32",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      server.stdout?.on("data", rememberOutput);
      server.stderr?.on("data", rememberOutput);
      server.on("exit", (code, signal) => {
        serverExited = { code, signal };
      });
      server.on("error", (err) => {
        rememberOutput(`\n[spawn error] ${err.message}\n`);
        serverExited = { code: null, signal: null };
      });
    }
    // A boot failure must fail the suite loudly (with the stderr tail),
    // never silently skip: every security assertion below depends on it.
    await waitForHealth();
  },
  { timeout: BOOT_TIMEOUT_MS + 30_000 },
);

after(async () => {
  if (!server || serverExited) return;
  const pid = server.pid;
  const killTree = (signal: NodeJS.Signals) => {
    try {
      if (pid && process.platform !== "win32") process.kill(-pid, signal);
      else server?.kill(signal);
    } catch {
      // Already gone.
    }
  };
  killTree("SIGTERM");
  const exited = await Promise.race([
    new Promise<boolean>((resolve) => server?.once("exit", () => resolve(true))),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000)),
  ]);
  if (!exited) killTree("SIGKILL");
});

interface ApiResponse {
  status: number;
  headers: Headers;
  text: string;
  json: Record<string, unknown> | null;
}

async function api(
  method: string,
  pathname: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  // Mutations from a browser always carry Origin; default to same-origin so
  // CSRF passes and the handler's own auth/validation is what we observe.
  // The CSRF test overrides this explicitly.
  if (method !== "GET" && method !== "HEAD" && !("origin" in headers)) {
    headers.origin = BASE_URL;
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${BASE_URL}${pathname}`, {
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
    // Non-JSON body: assertions on `text`/`status` still apply.
  }
  return { status: res.status, headers: res.headers, text, json };
}

/** All object keys appearing anywhere in a parsed JSON value, lower-cased. */
function collectKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      into.add(key.toLowerCase());
      collectKeys(child, into);
    }
  }
  return into;
}

const SENSITIVE_RECORD_KEYS = [
  "officer_remarks",
  "officerremarks",
  "remarks",
  "aadhaar",
  "aadhaarno",
  "aadhaar_no",
  "aadhaar_number",
  "bank_account",
  "bankaccount",
  "account_number",
  "password_hash",
];

function assertNoSensitiveRecordFields(res: ApiResponse, context: string): void {
  const keys = collectKeys(res.json);
  for (const banned of SENSITIVE_RECORD_KEYS) {
    assert.ok(!keys.has(banned), `${context}: response must not contain field "${banned}"`);
  }
  assert.ok(
    !/officer_remarks|aadhaar/i.test(res.text),
    `${context}: response body must not mention officer remarks / Aadhaar fields`,
  );
}

describe("public surface", () => {
  test(
    "GET /api/v1/health returns 200 with status + timestamp only",
    { timeout: 30_000 },
    async () => {
      const res = await api("GET", "/api/v1/health");
      assert.equal(res.status, 200);
      assert.ok(res.json, "health response must be JSON");
      assert.deepEqual(
        Object.keys(res.json).sort(),
        ["status", "timestamp"],
        "public health must not leak version/memory/topology keys",
      );
      assert.equal(res.json.status, "ok");
      assert.ok(
        typeof res.json.timestamp === "string" &&
          !Number.isNaN(Date.parse(res.json.timestamp)),
        "timestamp must be a parseable date string",
      );
    },
  );

  test(
    "GET /api/v1/health?type=detail without a session stays minimal",
    { timeout: 30_000 },
    async () => {
      // Detailed diagnostics are officer-gated; unauthenticated callers get
      // the same minimal body as the public probe.
      const res = await api("GET", "/api/v1/health?type=detail");
      assert.equal(res.status, 200);
      assert.ok(res.json, "health response must be JSON");
      assert.deepEqual(Object.keys(res.json).sort(), ["status", "timestamp"]);
      // Verify json() API security headers survive src/server.ts applyCorsHeaders().
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      const csp = res.headers.get("content-security-policy") || "";
      assert.ok(csp.includes("frame-ancestors 'none'"), `expected strict API CSP, got: ${csp}`);
    },
  );

  test(
    "GET /api/v1/health?type=liveness returns 200 JSON with ALIVE",
    { timeout: 30_000 },
    async () => {
      const res = await api("GET", "/api/v1/health?type=liveness");
      assert.equal(res.status, 200);
      assert.equal(res.json?.status, "ALIVE");
      assert.equal(typeof res.json?.timestamp, "string");
    },
  );
});

describe("authentication gates (no session cookie)", () => {
  test("POST /api/v1/ai-chat without a session is 401", { timeout: 30_000 }, async () => {
    const res = await api("POST", "/api/v1/ai-chat", {
      body: { message: "e2e synthetic question" },
    });
    assert.equal(res.status, 401);
    assert.equal(res.json?.success, false);
  });

  test("GET /api/v1/leaves unauthenticated is 401", { timeout: 30_000 }, async () => {
    const res = await api("GET", "/api/v1/leaves");
    assert.equal(res.status, 401);
    assert.equal(res.json?.success, false);
  });

  test("GET /api/v1/discipline unauthenticated is 401", { timeout: 30_000 }, async () => {
    const res = await api("GET", "/api/v1/discipline");
    assert.equal(res.status, 401);
    assert.equal(res.json?.success, false);
  });

  test(
    "messaging endpoints reject identity headers and the old dev token",
    { timeout: 60_000 },
    async () => {
      // Regression guard for the removed dev-token bypass: sessions are
      // cookie-only, so x-user-id / x-user-role / Bearer headers must not
      // authenticate anyone, on reads or writes.
      const forged = {
        "x-user-id": "e2e-forged-admin",
        "x-user-role": "ADMIN",
        authorization: "Bearer dev-officer-token",
      };

      for (const pathname of ["/api/v1/messages/conversations", "/api/v1/messages/contacts"]) {
        const anonymous = await api("GET", pathname);
        assert.equal(anonymous.status, 401, `GET ${pathname} without a session`);

        const withForgedHeaders = await api("GET", pathname, { headers: forged });
        assert.equal(
          withForgedHeaders.status,
          401,
          `GET ${pathname} with forged identity headers must stay 401`,
        );
      }

      const post = await api("POST", "/api/v1/messages/conversations", {
        headers: forged,
        body: { type: "group", title: "e2e synthetic group" },
      });
      assert.equal(post.status, 401, "POST conversations with forged headers must stay 401");
    },
  );
});

describe("CSRF protection", () => {
  test(
    "mutating API request with a cross-origin Origin is 403 CSRF_BLOCKED",
    { timeout: 30_000 },
    async () => {
      const res = await api("POST", "/api/v1/notifications", {
        headers: { origin: "https://evil.example" },
        body: { title: "e2e", body: "e2e synthetic notice" },
      });
      assert.equal(res.status, 403);
      assert.equal(res.json?.code, "CSRF_BLOCKED");
    },
  );

  test(
    "cross-origin Origin is blocked centrally, before handler auth",
    { timeout: 30_000 },
    async () => {
      // ai-chat would 401 unauthenticated; the CSRF layer in src/server.ts
      // runs first for every /api/ mutation, so cross-origin gets 403.
      const res = await api("POST", "/api/v1/ai-chat", {
        headers: { origin: "https://evil.example" },
        body: { message: "e2e synthetic question" },
      });
      assert.equal(res.status, 403);
      assert.equal(res.json?.code, "CSRF_BLOCKED");
    },
  );
});

describe("application status lookup", () => {
  test(
    "POST status lookup without dateOfBirth is 400 and leaks no record fields",
    { timeout: 30_000 },
    async () => {
      const res = await api(
        "POST",
        `/api/v1/enrollments/status/${SYNTHETIC_APPLICATION_NO}`,
        { body: { applicationNumber: SYNTHETIC_APPLICATION_NO } },
      );
      assert.equal(res.status, 400);
      assert.equal(res.json?.success, false);
      assertNoSensitiveRecordFields(res, "status lookup without DOB");
    },
  );

  test(
    "GET status lookup with application number only is rejected uniformly",
    { timeout: 30_000 },
    async () => {
      // Application-number-only lookup must never return a record: current
      // code answers 400 (both factors required); 404 would also be an
      // acceptable uniform rejection. Never 200, never remarks/Aadhaar.
      const res = await api("GET", `/api/v1/enrollments/status/${SYNTHETIC_APPLICATION_NO}`);
      assert.ok(
        res.status === 400 || res.status === 404,
        `expected 400/404, got ${res.status}`,
      );
      assert.equal(res.json?.success, false);
      assertNoSensitiveRecordFields(res, "GET status lookup without DOB");
    },
  );

  test(
    "status lookup with synthetic number + DOB never returns a record here",
    { timeout: 60_000 },
    async () => {
      // With both factors present the handler reaches the DB. Without a
      // seeded Supabase that is a 500 (query error) or, against a real but
      // unseeded DB, the anti-enumeration 404. Either way: no record, no
      // sensitive fields, and the response is not publicly cacheable.
      const res = await api(
        "POST",
        `/api/v1/enrollments/status/${SYNTHETIC_APPLICATION_NO}`,
        {
          body: {
            applicationNumber: SYNTHETIC_APPLICATION_NO,
            dateOfBirth: SYNTHETIC_DOB,
          },
        },
      );
      assert.ok(
        res.status === 404 || res.status === 500,
        `expected 404 (no such record) or 500 (no DB), got ${res.status}`,
      );
      assert.equal(res.json?.success, false);
      assertNoSensitiveRecordFields(res, "status lookup with synthetic factors");
      const cacheControl = res.headers.get("cache-control") ?? "";
      assert.ok(
        !/\bpublic\b/.test(cacheControl),
        `status lookup must not be publicly cacheable (got "${cacheControl}")`,
      );
    },
  );
});

describe("login", () => {
  test(
    "admin login with bogus credentials is a generic 401 with no token",
    { timeout: 60_000 },
    async () => {
      // Unique synthetic identifier per run so the per-account rate-limit
      // bucket (5 / 15 min) is never tripped by re-running the suite
      // against a long-lived E2E_BASE_URL server.
      const identifier = `e2e-bogus-${randomUUID()}@example.invalid`;
      const res = await api("POST", "/api/v1/auth/login", {
        body: { userType: "admin", email: identifier, password: BOGUS_PASSWORD },
      });

      assert.equal(res.status, 401);
      assert.equal(res.json?.success, false);

      // Softened assertion (see README): the route distinguishes
      // INVALID_CREDENTIALS (known identifier, wrong password) from
      // ACCOUNT_NOT_ACTIVATED (no credential row — which is also what an
      // unreachable DB yields). Until those are unified, assert the
      // properties that must hold either way: no field-specific leak
      // ("wrong password" / "user not found"), no echoed password, and
      // no session material anywhere in the response.
      const code = res.json?.code;
      assert.ok(
        code === "INVALID_CREDENTIALS" || code === "ACCOUNT_NOT_ACTIVATED",
        `unexpected login failure code: ${String(code)}`,
      );
      assert.ok(
        !/wrong password|incorrect password|user not found|email not found|no such user|unknown user/i.test(
          res.text,
        ),
        "login error must not reveal which field failed",
      );
      assert.ok(!res.text.includes(BOGUS_PASSWORD), "login must not echo the password");

      const keys = collectKeys(res.json);
      for (const banned of ["token", "access_token", "accesstoken", "session_token", "sessiontoken"]) {
        assert.ok(!keys.has(banned), `login failure body must not contain "${banned}"`);
      }
      const setCookie = res.headers.get("set-cookie") ?? "";
      assert.ok(
        !/ncc_session=[^;]+/.test(setCookie),
        "failed login must not set a session cookie",
      );
    },
  );
});

describe("notifications feed (unauthenticated)", () => {
  test(
    "returns only broadcast rows, and never public-caches user data",
    { timeout: 60_000 },
    async () => {
      // This feed queries the DB even unauthenticated (broadcast rows,
      // user_id IS NULL), so without a seeded Supabase a 500 is expected
      // and tolerated. The privacy contract is asserted on any 200 —
      // which is what runs against a seeded E2E_BASE_URL target.
      const res = await api("GET", "/api/v1/notifications");
      assert.ok(
        res.status === 200 || res.status === 500,
        `expected 200 or DB-error 500, got ${res.status}`,
      );
      if (res.status !== 200) return;

      const data = (res.json?.data ?? {}) as Record<string, unknown>;
      const items = (data.notifications ?? data.items ?? []) as Array<
        Record<string, unknown>
      >;
      assert.ok(Array.isArray(items), "notifications payload must be a list");

      const targeted = items.filter((item) => {
        const owner = item.user_id ?? item.userId ?? null;
        return owner !== null && owner !== undefined && owner !== "";
      });
      assert.equal(
        targeted.length,
        0,
        "unauthenticated feed must contain broadcast (user_id null) rows only",
      );

      const cacheControl = res.headers.get("cache-control") ?? "";
      if (/\bpublic\b/.test(cacheControl)) {
        assert.equal(
          targeted.length,
          0,
          "publicly cacheable response must not carry user-targeted rows",
        );
      }
    },
  );
});

describe("enrollment submission validation", () => {
  test(
    "POST /api/v1/enrollments with an invalid payload is 400 with no record echo",
    { timeout: 30_000 },
    async () => {
      const sentinel = "ZzE2eSentinel123";
      const res = await api("POST", "/api/v1/enrollments", {
        body: { fullName: sentinel, email: "not-an-email" },
      });
      assert.equal(res.status, 400);
      assert.equal(res.json?.success, false);
      assert.equal(res.json?.code, "VALIDATION_FAILED");
      // Validation errors name fields; they must not echo submitted values
      // back or pretend a record was created.
      assert.ok(!res.text.includes(sentinel), "validation response must not echo input");
      const keys = collectKeys(res.json);
      assert.ok(!keys.has("applicationno"), "no application number may be issued");
      assert.ok(!("data" in (res.json ?? {})), "no record payload on validation failure");
    },
  );
});
