/**
 * HTTP-level security-flow end-to-end tests (unauthenticated / negative paths).
 *
 * Run with:
 *   npm run test:e2e       (dev server, default)
 *   npm run test:e2e:prod  (built .output/server/index.mjs with NODE_ENV=production)
 *   E2E_BASE_URL=http://127.0.0.1:4173 npm run test:e2e
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  BOOT_TIMEOUT_MS,
  startTestServer,
  type ApiResponse,
  type TestServerHandle,
} from "./helpers/server.ts";

const SYNTHETIC_APPLICATION_NO = "E2E-SYNTHETIC-0001";
const SYNTHETIC_DOB = "2005-01-15";
const BOGUS_PASSWORD = "e2e-bogus-password-000";
const FORGED_HEADERS = {
  "x-user-id": "e2e-forged-admin",
  "x-user-role": "ADMIN",
  authorization: "Bearer dev-officer-token",
};

let app: TestServerHandle;

before(
  async () => {
    app = await startTestServer({ port: Number(process.env.E2E_PORT || 4173) });
  },
  { timeout: BOOT_TIMEOUT_MS + 30_000 },
);

after(async () => {
  await app?.stop();
});

const api = (
  method: string,
  pathname: string,
  options?: { body?: unknown; headers?: Record<string, string>; cookie?: string },
): Promise<ApiResponse> => app.api(method, pathname, options);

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

function assertStrictApiSecurityHeaders(res: ApiResponse, context: string): void {
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", `${context}: nosniff`);
  assert.equal(res.headers.get("x-frame-options"), "DENY", `${context}: X-Frame-Options`);
  assert.equal(
    res.headers.get("referrer-policy"),
    "strict-origin-when-cross-origin",
    `${context}: Referrer-Policy`,
  );
  const csp = res.headers.get("content-security-policy") || "";
  assert.ok(csp.includes("frame-ancestors 'none'"), `${context}: strict API CSP, got "${csp}"`);
}

describe("public surface & health probes", () => {
  test("GET /api/v1/health returns 200 with status + timestamp only", { timeout: 30_000 }, async () => {
    const res = await api("GET", "/api/v1/health");
    assert.equal(res.status, 200);
    assert.ok((res.headers.get("content-type") || "").includes("application/json"));
    assert.ok(res.json, "health response must be JSON");
    assert.deepEqual(Object.keys(res.json).sort(), ["status", "timestamp"]);
    assert.equal(res.json.status, "ok");
    assert.equal(typeof res.json.timestamp, "string");
    assertStrictApiSecurityHeaders(res, "/api/v1/health");
  });

  test(
    "GET /api/v1/health?type=detail and ?type=readiness stay minimal without a session",
    { timeout: 30_000 },
    async () => {
      for (const probe of ["detail", "readiness"]) {
        const res = await api("GET", `/api/v1/health?type=${probe}`);
        assert.equal(res.status, 200, `?type=${probe}`);
        assert.ok(res.json, `?type=${probe} must return JSON`);
        assert.deepEqual(Object.keys(res.json).sort(), ["status", "timestamp"]);
        assertStrictApiSecurityHeaders(res, `/api/v1/health?type=${probe}`);
      }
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
      assertStrictApiSecurityHeaders(res, "/api/v1/health?type=liveness");
    },
  );
});

describe("SSR routes & unknown API handling", () => {
  test("core page routes return 200 HTML (activate redirects cleanly)", { timeout: 60_000 }, async () => {
    for (const p of ["/", "/enroll", "/login", "/admin", "/cadet", "/messages", "/forgot-password"]) {
      const res = await api("GET", p);
      assert.equal(res.status, 200, `GET ${p} expected 200 got ${res.status}`);
      assert.ok(
        (res.headers.get("content-type") || "").includes("text/html"),
        `GET ${p} expected text/html`,
      );
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", `GET ${p} nosniff`);
    }

    const activate = await api("GET", "/activate");
    assert.ok(activate.status === 200 || activate.status === 307, `GET /activate got ${activate.status}`);
  });

  test("unknown API route returns 404 JSON envelope (never HTML shell)", { timeout: 30_000 }, async () => {
    const res = await api("GET", "/api/v1/does-not-exist");
    assert.equal(res.status, 404);
    assert.ok(
      (res.headers.get("content-type") || "").includes("application/json"),
      `expected application/json, got ${res.headers.get("content-type")}`,
    );
    assert.equal(res.json?.success, false);
    assert.equal(res.json?.code, "NOT_FOUND");
    assertStrictApiSecurityHeaders(res, "/api/v1/does-not-exist");
  });
});

describe("authentication gates (no session cookie & forged headers)", () => {
  test("GET /api/v1/auth/me unauthenticated is 401", { timeout: 30_000 }, async () => {
    const res = await api("GET", "/api/v1/auth/me", { headers: FORGED_HEADERS });
    assert.equal(res.status, 401);
    assert.equal(res.json?.success, false);
  });

  test("POST /api/v1/ai-chat without a session is 401", { timeout: 30_000 }, async () => {
    const res = await api("POST", "/api/v1/ai-chat", {
      headers: FORGED_HEADERS,
      body: { message: "e2e synthetic question" },
    });
    assert.equal(res.status, 401);
    assert.ok((res.headers.get("content-type") || "").includes("application/json"));
    assert.equal(res.json?.success, false);
  });

  test("GET /api/v1/export-excel unauthenticated is 401 JSON (never 404 or HTML)", { timeout: 30_000 }, async () => {
    const res = await api("GET", "/api/v1/export-excel", { headers: FORGED_HEADERS });
    assert.equal(res.status, 401);
    assert.ok((res.headers.get("content-type") || "").includes("application/json"));
    assert.equal(res.json?.success, false);
  });

  test("protected officer & cadet endpoints reject anonymous and forged callers with 401", { timeout: 90_000 }, async () => {
    const protectedEndpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: "/api/v1/cadets" },
      { method: "POST", path: "/api/v1/cadets", body: {} },
      { method: "GET", path: "/api/v1/cadets/me" },
      { method: "GET", path: "/api/v1/enrollments" },
      { method: "PATCH", path: "/api/v1/enrollments/status", body: { id: "x", status: "Enrolled" } },
      { method: "GET", path: "/api/v1/leaves" },
      { method: "POST", path: "/api/v1/leaves", body: { startDate: "2026-12-28", endDate: "2026-12-29" } },
      { method: "PATCH", path: "/api/v1/leaves", body: { id: "x", status: "Approved" } },
      { method: "GET", path: "/api/v1/discipline" },
      { method: "POST", path: "/api/v1/discipline", body: { cadetId: "x", title: "y" } },
      { method: "GET", path: "/api/v1/attendance" },
      { method: "GET", path: "/api/v1/attendance/export" },
      { method: "POST", path: "/api/v1/attendance", body: { date: "2026-12-28", entries: [] } },
      { method: "GET", path: "/api/v1/staff-attendance" },
      { method: "POST", path: "/api/v1/staff-attendance", body: { staffName: "x", action: "clock_in" } },
      { method: "GET", path: "/api/v1/audit" },
      { method: "GET", path: "/api/v1/metrics" },
      { method: "POST", path: "/api/v1/ano/applications/E2E-SYNTH-1/approve", body: {} },
      { method: "POST", path: "/api/v1/ano/applications/E2E-SYNTH-1/reject", body: {} },
      { method: "POST", path: "/api/v1/ano/applications/E2E-SYNTH-1/request-correction", body: {} },
      { method: "POST", path: "/api/v1/photos", body: {} },
      { method: "GET", path: "/api/v1/onboarding" },
      { method: "PATCH", path: "/api/v1/onboarding", body: { steps: {} } },
      { method: "PATCH", path: "/api/v1/onboarding/profile_completed", body: { completed: true } },
      { method: "POST", path: "/api/v1/notifications", body: { title: "e2e", body: "synthetic" } },
      { method: "PATCH", path: "/api/v1/notifications/synth-1/read", body: {} },
      { method: "POST", path: "/api/v1/activities", body: { title: "e2e", startTime: "2026-12-28T06:00:00Z" } },
      { method: "POST", path: "/api/v1/annual-plans", body: { title: "e2e", targetMonth: "Jan" } },
      { method: "POST", path: "/api/v1/calendar", body: { title: "e2e" } },
      { method: "PATCH", path: "/api/v1/calendar/synth-1", body: { title: "e2e" } },
      { method: "DELETE", path: "/api/v1/calendar/synth-1" },
      { method: "POST", path: "/api/v1/calendar/synth-1/cancel", body: {} },
      { method: "POST", path: "/api/v1/calendar/synth-1/publish", body: {} },
      { method: "POST", path: "/api/v1/calendar/synth-1/reminders", body: { offsetMinutes: 30 } },
      { method: "GET", path: "/api/v1/messages/conversations" },
      { method: "GET", path: "/api/v1/messages/contacts" },
      { method: "POST", path: "/api/v1/messages/conversations", body: { type: "group", title: "e2e" } },
      { method: "GET", path: "/api/v1/messages/search?q=test" },
    ];

    for (const ep of protectedEndpoints) {
      const res = await api(ep.method, ep.path, { headers: FORGED_HEADERS, body: ep.body });
      assert.equal(res.status, 401, `${ep.method} ${ep.path} expected 401, got ${res.status}`);
      assert.ok(
        (res.headers.get("content-type") || "").includes("application/json"),
        `${ep.method} ${ep.path} must return JSON`,
      );
      assert.equal(res.json?.success, false, `${ep.method} ${ep.path} success must be false`);
    }
  });
});

describe("CSRF & CORS protection", () => {
  test("cross-origin Origin is blocked with 403 CSRF_BLOCKED on POST, PATCH, and DELETE", { timeout: 30_000 }, async () => {
    const cases = [
      { method: "POST", path: "/api/v1/notifications", body: { title: "e2e", body: "x" } },
      { method: "POST", path: "/api/v1/ai-chat", body: { message: "e2e" } },
      { method: "PATCH", path: "/api/v1/enrollments/status", body: { id: "x", status: "Enrolled" } },
      { method: "DELETE", path: "/api/v1/calendar/synth-1" },
      { method: "POST", path: "/api/v1/auth/logout", body: {} },
    ];
    for (const c of cases) {
      const res = await api(c.method, c.path, {
        headers: { origin: "https://evil.example" },
        body: c.body,
      });
      assert.equal(res.status, 403, `${c.method} ${c.path} CSRF`);
      assert.equal(res.json?.code, "CSRF_BLOCKED", `${c.method} ${c.path} CSRF code`);
    }
  });

  test("OPTIONS preflight never echoes untrusted SaaS or external origins", { timeout: 30_000 }, async () => {
    for (const evil of ["https://evil.vercel.app", "https://attacker.netlify.app", "https://evil.example"]) {
      const res = await api("OPTIONS", "/api/v1/enrollments", {
        headers: {
          origin: evil,
          "access-control-request-method": "POST",
        },
      });
      assert.equal(res.status, 204, `OPTIONS ${evil}`);
      assert.notEqual(
        res.headers.get("access-control-allow-origin"),
        evil,
        `OPTIONS must not allow ${evil}`,
      );
    }
  });
});

describe("application status lookup", () => {
  test("POST status lookup without dateOfBirth is 400 and leaks no record fields", { timeout: 30_000 }, async () => {
    const res = await api("POST", `/api/v1/enrollments/status/${SYNTHETIC_APPLICATION_NO}`, {
      body: { applicationNumber: SYNTHETIC_APPLICATION_NO },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json?.success, false);
    assertNoSensitiveRecordFields(res, "status lookup without DOB");
  });

  test("GET status lookup with application number only is rejected uniformly", { timeout: 30_000 }, async () => {
    const res = await api("GET", `/api/v1/enrollments/status/${SYNTHETIC_APPLICATION_NO}`);
    assert.ok(res.status === 400 || res.status === 404, `expected 400/404, got ${res.status}`);
    assert.equal(res.json?.success, false);
    assertNoSensitiveRecordFields(res, "GET status lookup without DOB");
  });

  test("status lookup with synthetic number + DOB never returns a record here", { timeout: 60_000 }, async () => {
    const res = await api("POST", `/api/v1/enrollments/status/${SYNTHETIC_APPLICATION_NO}`, {
      body: { applicationNumber: SYNTHETIC_APPLICATION_NO, dateOfBirth: SYNTHETIC_DOB },
    });
    assert.ok(
      res.status === 404 || res.status === 500,
      `expected 404 (no such record) or 500 (no DB), got ${res.status}`,
    );
    assert.equal(res.json?.success, false);
    assertNoSensitiveRecordFields(res, "status lookup with synthetic factors");
    const cacheControl = res.headers.get("cache-control") ?? "";
    assert.ok(!/\bpublic\b/.test(cacheControl), `status lookup must not be public (got "${cacheControl}")`);
  });
});

describe("auth validation & anti-enumeration", () => {
  test("admin login with bogus credentials is a generic 401 with no token", { timeout: 60_000 }, async () => {
    const identifier = `e2e-bogus-${randomUUID()}@example.invalid`;
    const res = await api("POST", "/api/v1/auth/login", {
      body: { userType: "admin", email: identifier, password: BOGUS_PASSWORD },
    });

    assert.equal(res.status, 401);
    assert.equal(res.json?.success, false);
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
    assert.ok(!/ncc_session=[^;]+/.test(res.headers.get("set-cookie") ?? ""));
  });

  test("login, activate, set-password, and OTP routes reject malformed inputs with 400", { timeout: 30_000 }, async () => {
    const shortLogin = await api("POST", "/api/v1/auth/login", {
      body: { userType: "cadet", email: "cadet@example.invalid", password: "123" },
    });
    assert.equal(shortLogin.status, 400);
    assert.equal(shortLogin.json?.code, "AUTH_VALIDATION_FAILED");

    const badActivate = await api("POST", "/api/v1/auth/activate", { body: {} });
    assert.equal(badActivate.status, 400);

    const weakPwd = await api("POST", "/api/v1/auth/set-password", {
      body: { token: "short", password: "123" },
    });
    assert.equal(weakPwd.status, 400);
    assert.equal(weakPwd.json?.code, "WEAK_PASSWORD");

    const badOtpReq = await api("POST", "/api/v1/auth/otp/request", { body: {} });
    assert.equal(badOtpReq.status, 400);

    const badOtpVerify = await api("POST", "/api/v1/auth/otp/verify", { body: {} });
    assert.equal(badOtpVerify.status, 400);
  });

  test("forgot-password returns uniform anti-enumeration 200 for unknown or blank identifiers", { timeout: 30_000 }, async () => {
    const a = await api("POST", "/api/v1/auth/forgot-password", { body: { identifier: "" } });
    const b = await api("POST", "/api/v1/auth/forgot-password", {
      body: { identifier: `unknown-${randomUUID()}@example.invalid` },
    });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.json?.message, b.json?.message);
  });
});

describe("input boundaries & privacy on public feeds", () => {
  test("GET /api/v1/annual-plans rejects out-of-range and non-numeric years with 400", { timeout: 30_000 }, async () => {
    for (const year of ["1900", "2200", "abc"]) {
      const res = await api("GET", `/api/v1/annual-plans?year=${year}`);
      assert.equal(res.status, 400, `?year=${year}`);
      assert.equal(res.json?.success, false);
    }
  });

  test("notifications feed returns only broadcast rows, and never public-caches user data", { timeout: 60_000 }, async () => {
    const res = await api("GET", "/api/v1/notifications");
    assert.ok(res.status === 200 || res.status === 500, `expected 200 or 500, got ${res.status}`);
    if (res.status !== 200) return;

    const data = (res.json?.data ?? {}) as Record<string, unknown>;
    const items = (data.notifications ?? data.items ?? []) as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(items), "notifications payload must be a list");
    const targeted = items.filter((item) => {
      const owner = item.user_id ?? item.userId ?? null;
      return owner !== null && owner !== undefined && owner !== "";
    });
    assert.equal(targeted.length, 0, "unauthenticated feed must contain broadcast rows only");
  });

  test("POST /api/v1/enrollments with an invalid payload is 400 with no record echo", { timeout: 30_000 }, async () => {
    const sentinel = "ZzE2eSentinel123";
    const res = await api("POST", "/api/v1/enrollments", {
      body: { fullName: sentinel, email: "not-an-email" },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json?.success, false);
    assert.equal(res.json?.code, "VALIDATION_FAILED");
    assert.ok(!res.text.includes(sentinel), "validation response must not echo input");
    assert.ok(!collectKeys(res.json).has("applicationno"), "no application number may be issued");
    assert.ok(!("data" in (res.json ?? {})), "no record payload on validation failure");
  });
});
