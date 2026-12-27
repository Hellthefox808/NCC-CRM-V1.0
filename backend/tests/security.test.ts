import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  maskPublicRecord,
  sanitizePostgrestQuery,
  mapToCadetRecord,
  filterDeliverableEmails,
  json,
  SECURITY_HEADERS,
} from "../lib/ncc-db.ts";
import { bearer, requireOfficer, requireCadetSession } from "../lib/cadet-registry.server.ts";
import { checkRateLimit, resetRateLimit } from "../lib/rate-limiter.server.ts";
import { getCorsOrigin, ALLOWED_ORIGINS } from "../../src/server.ts";
import {
  logAuditEvent,
  recordAuditLog,
  addAuditTransport,
  resetAuditTransports,
  StructuredAuditEntry,
} from "../lib/audit-log.server.ts";

describe("Security & Authorization Unit Tests", () => {
  it("bearer() is cookie-only: Authorization header ignored, HttpOnly cookie extracted", () => {
    const req1 = new Request("https://localhost/api/v1/cadets", {
      headers: { authorization: "Bearer sess_abc123" },
    });
    // Bearer auth removed: Authorization header alone yields no session.
    assert.equal(bearer(req1), null);

    const reqCookie = new Request("https://localhost/api/v1/cadets", {
      headers: { cookie: "ncc_session=sess_cookie456; Other=value" },
    });
    assert.equal(bearer(reqCookie), "sess_cookie456");

    // Even alongside a cookie, the Authorization header is ignored:
    // the cookie value (not the header value) is the session identity.
    const reqBoth = new Request("https://localhost/api/v1/cadets", {
      headers: {
        authorization: "Bearer sess_header_should_be_ignored",
        cookie: "ncc_session=sess_cookie456; Other=value",
      },
    });
    assert.equal(bearer(reqBoth), "sess_cookie456");

    const req2 = new Request("https://localhost/api/v1/cadets", {
      headers: { authorization: "Basic admin:secret" },
    });
    assert.equal(bearer(req2), null);

    const req3 = new Request("https://localhost/api/v1/cadets");
    assert.equal(bearer(req3), null);
  });

  it("requireOfficer() rejects unauthenticated requests with HTTP 401", async () => {
    const req = new Request("https://localhost/api/v1/export-excel");
    const gate = await requireOfficer(req);
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 401);
    assert.equal(gate.error, "Officer sign-in required.");
  });

  it("requireCadetSession() rejects unauthenticated requests with HTTP 401", async () => {
    const req = new Request("https://localhost/api/v1/cadets/me");
    const gate = await requireCadetSession(req);
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 401);
    assert.equal(gate.error, "Cadet sign-in required.");
  });

  it("maskPublicRecord() strictly strips PII for public status tracking", () => {
    const dummyRow = {
      id: "19JHR-SBU-2026-101",
      enrollment_no: "JH/26/SD/104512",
      application_date: "2026-01-12",
      full_name: "Aditya Kumar Singh",
      gender: "SD",
      dob: "2006-04-18",
      aadhaar_number: "200000000003",
      mobile: "9871203451",
      email: "aditya.singh@sbu.ac.in",
      blood_group: "B+",
      identification_mark: "Mole on left cheek",
      status: "Enrolled",
      bank_name: "State Bank of India",
      account_number: "38812004551",
      ifsc_code: "SBIN0007321",
    };

    const mapped = mapToCadetRecord(dummyRow);
    const masked = maskPublicRecord(mapped) as Record<string, unknown>;

    assert.equal(masked.id, "19JHR-SBU-2026-101");
    assert.equal(masked.fullName, "Aditya Kumar Singh");
    assert.equal(masked.enrollmentNo, "JH/26/SD/104512");
    assert.equal(masked.status, "Enrolled");
    // Verify all sensitive PII fields are completely stripped (undefined)
    assert.equal(masked.aadhaarNumber, undefined);
    assert.equal(masked.accountNumber, undefined);
    assert.equal(masked.ifscCode, undefined);
    assert.equal(masked.dob, undefined);
    assert.equal(masked.mobile, undefined);
    assert.equal(masked.email, undefined);
  });

  it("hashPassword() and verifyPasswordHash() use salted scrypt for secure password storage", async () => {
    const { hashPassword, verifyPasswordHash } = await import("../lib/auth-otp.server.ts");

    const pass = "Complex#Secret123";
    const hashed = await hashPassword(pass, "user@sbu.ac.in");

    assert.ok(hashed.startsWith("scrypt$"));
    const match = await verifyPasswordHash(pass, hashed, "user@sbu.ac.in");
    assert.equal(match, true);

    const wrongMatch = await verifyPasswordHash("WrongPassword999", hashed, "user@sbu.ac.in");
    assert.equal(wrongMatch, false);
  });

  it("sanitizePostgrestQuery() strips dangerous characters to prevent filter injection", () => {
    const maliciousInput = "admin%,roll.eq(100),test()\\";
    const sanitized = sanitizePostgrestQuery(maliciousInput);
    assert.equal(sanitized, "adminrolleq100test");
  });

  it("crypto.getRandomValues produces 256-bit secure session tokens", () => {
    const randomBytes = new Uint8Array(32);
    crypto.getRandomValues(randomBytes);
    const token = `sess_${Array.from(randomBytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")}`;
    assert.equal(token.startsWith("sess_"), true);
    assert.equal(token.length, 5 + 64);
  });

  it("crypto.randomInt produces secure cryptographically random 6-digit Cadet Regimental ID suffix", async () => {
    const crypto = await import("crypto");
    for (let i = 0; i < 100; i++) {
      const num = crypto.randomInt(100000, 1000000);
      assert.ok(num >= 100000 && num < 1000000, `Random number ${num} is out of 6-digit range`);
    }
  });

  it("checkRateLimit() allows attempts within the limit and blocks after exceeding max", () => {
    const key = `test_rate_limit_${Date.now()}`;

    // First 3 attempts should be allowed
    for (let i = 0; i < 3; i++) {
      const result = checkRateLimit(key, { maxAttempts: 3, windowMs: 60000 });
      assert.equal(result.allowed, true, `attempt ${i + 1} should be allowed`);
    }

    // 4th attempt should be blocked
    const blocked = checkRateLimit(key, { maxAttempts: 3, windowMs: 60000 });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);

    // After reset, should be allowed again
    resetRateLimit(key);
    const afterReset = checkRateLimit(key, { maxAttempts: 3, windowMs: 60000 });
    assert.equal(afterReset.allowed, true);
  });

  it("loginRequestSchema enforces minimum 8-character password requirement", async () => {
    const { loginRequestSchema } = await import("../lib/validation.schemas.ts");

    const shortPayload = {
      userType: "cadet",
      email: "cadet@sbu.ac.in",
      password: "12345", // Only 5 chars
    };
    const resShort = loginRequestSchema.safeParse(shortPayload);
    assert.equal(resShort.success, false);

    const validPayload = {
      userType: "cadet",
      email: "cadet@sbu.ac.in",
      password: "PassWord123!", // 12 chars
    };
    const resValid = loginRequestSchema.safeParse(validPayload);
    assert.equal(resValid.success, true);
  });

  it("getCorsOrigin() strictly validates allowed origins and rejects arbitrary/untrusted SaaS subdomains", () => {
    // Valid configured origins must be allowed
    assert.equal(
      getCorsOrigin("https://19th-jh-ncc-crm-v1-0.vercel.app"),
      "https://19th-jh-ncc-crm-v1-0.vercel.app",
    );
    assert.equal(getCorsOrigin("http://localhost:3000"), "http://localhost:3000");
    assert.equal(getCorsOrigin("http://localhost:5173"), "http://localhost:5173");
    assert.equal(getCorsOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");

    // Untrusted subdomains on SaaS platforms (.vercel.app, .netlify.app) must be rejected
    assert.equal(getCorsOrigin("https://evil.vercel.app"), ALLOWED_ORIGINS[0]);
    assert.equal(getCorsOrigin("https://attacker.netlify.app"), ALLOWED_ORIGINS[0]);
    assert.equal(getCorsOrigin("https://fake-19th-jh-ncc-crm.vercel.app"), ALLOWED_ORIGINS[0]);

    // Arbitrary external domains, null, or empty string must fallback to default origin
    assert.equal(getCorsOrigin("https://malicious.com"), ALLOWED_ORIGINS[0]);
    assert.equal(getCorsOrigin(null), ALLOWED_ORIGINS[0]);
    assert.equal(getCorsOrigin(""), ALLOWED_ORIGINS[0]);
  });

  it("logAuditEvent emits structured audit log entries through custom transports", () => {
    const emittedEntries: StructuredAuditEntry[] = [];
    const customTransport = (entry: StructuredAuditEntry) => {
      emittedEntries.push(entry);
    };

    resetAuditTransports([customTransport]);

    logAuditEvent({
      actor: "officer_101",
      action: "login_success",
      target: "auth_portal",
      ip: "192.168.1.50",
      metadata: { role: "ANO" },
    });

    assert.equal(emittedEntries.length, 1);
    const entry = emittedEntries[0];
    assert.equal(entry.level, "audit");
    assert.equal(entry.actor, "officer_101");
    assert.equal(entry.action, "login_success");
    assert.equal(entry.target, "auth_portal");
    assert.equal(entry.ip, "192.168.1.50");
    assert.deepEqual(entry.meta, { role: "ANO" });
    assert.ok(typeof entry.ts === "string");

    resetAuditTransports(); // Restore default console transport
  });

  it("recordAuditLog maps parameters to logAuditEvent correctly", async () => {
    const emittedEntries: StructuredAuditEntry[] = [];
    resetAuditTransports([
      (entry) => {
        emittedEntries.push(entry);
      },
    ]);

    await recordAuditLog({
      actorId: "cadet_2026_55",
      action: "enrollment_submit",
      target: "application_1910022",
      details: "Submitted Form 1",
      ip: "10.0.0.1",
    });

    assert.equal(emittedEntries.length, 1);
    const entry = emittedEntries[0];
    assert.equal(entry.actor, "cadet_2026_55");
    assert.equal(entry.action, "enrollment_submit");
    assert.equal(entry.target, "application_1910022");
    assert.equal(entry.ip, "10.0.0.1");
    assert.deepEqual(entry.meta, { details: "Submitted Form 1" });

    resetAuditTransports();
  });

  it("realtime socket server is removed (no unauthenticated broadcast surface)", async () => {
    const { existsSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const path = (await import("node:path")).default;
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    assert.equal(
      existsSync(path.join(repoRoot, "backend/services/socket/socket.server.ts")),
      false,
    );
    assert.equal(existsSync(path.join(repoRoot, "frontend/hooks/useSocket.ts")), false);
  });

  it("json() applies standard security headers to every API response", () => {
    const res = json(
      { success: true },
      200,
      undefined,
      new Request("https://localhost/api/v1/cadets"),
    );

    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(res.headers.get("X-Frame-Options"), "DENY");
    assert.equal(res.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
    const csp = res.headers.get("Content-Security-Policy");
    assert.ok(csp, "Content-Security-Policy header must be present");
    assert.ok(csp.includes("frame-ancestors 'none'"), "CSP must block framing");
    assert.ok(csp.includes("object-src 'none'"), "CSP must block plugins");
    assert.equal(
      res.headers.get("Strict-Transport-Security"),
      "max-age=15552000; includeSubDomains",
    );
  });

  it("SECURITY_HEADERS constant exports expected header values", () => {
    assert.equal(SECURITY_HEADERS["X-Content-Type-Options"], "nosniff");
    assert.equal(SECURITY_HEADERS["X-Frame-Options"], "DENY");
    assert.equal(SECURITY_HEADERS["Referrer-Policy"], "strict-origin-when-cross-origin");
    assert.ok(typeof SECURITY_HEADERS["Content-Security-Policy"] === "string");
  });

  it("json() omits HSTS on non-secure requests outside production", () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      const res = json(
        { success: true },
        200,
        undefined,
        new Request("http://localhost/api/v1/cadets"),
      );
      assert.equal(res.headers.get("Strict-Transport-Security"), null);
    } finally {
      process.env.NODE_ENV = origEnv;
    }
  });

  it("json() allows route-level headers to override security headers", () => {
    const res = json(
      { success: true },
      200,
      { "X-Content-Type-Options": "text/plain" },
      new Request("https://localhost/api/v1/cadets"),
    );
    assert.equal(res.headers.get("X-Content-Type-Options"), "text/plain");
  });

  it("filterDeliverableEmails() removes invalid, blank, duplicate, and .invalid addresses", () => {
    const out = filterDeliverableEmails([
      "cadet@sbu.ac.in",
      " cadet@sbu.ac.in ",
      "synthetic@example.invalid",
      "cadet-123@unverified.invalid",
      "not-an-email",
      "",
      null,
      undefined,
      "ano@sbu.ac.in",
    ]);
    assert.deepEqual(out, ["cadet@sbu.ac.in", "ano@sbu.ac.in"]);
  });

  it("mailer.sendMail() rejects synthetic .invalid and malformed recipients", async () => {
    const { mailer } = await import("../services/mail/mailer.ts");
    const invalidRes = await mailer.sendMail({
      to: "cadet-123@unverified.invalid",
      subject: "Test",
      html: "<p>Nope</p>",
    });
    assert.equal(invalidRes.success, false);

    const malformedRes = await mailer.sendMail({
      to: "not-an-email",
      subject: "Test",
      html: "<p>Nope</p>",
    });
    assert.equal(malformedRes.success, false);
  });

  it("mailer.sendOtp() omits the OTP code from the email subject line", async () => {
    const { mailer } = await import("../services/mail/mailer.ts");
    const capturedSubjects: string[] = [];
    const origSendMail = mailer.sendMail.bind(mailer);
    mailer.sendMail = async (opts) => {
      capturedSubjects.push(opts.subject);
      return { success: true, messageId: "test-otp-subject" };
    };
    try {
      const res = await mailer.sendOtp({
        recipient: "cadet@sbu.ac.in",
        otpCode: "849271",
        purpose: "login",
        ttlMinutes: 10,
      });
      assert.equal(res.success, true);
      assert.equal(capturedSubjects.length, 1);
      assert.equal(capturedSubjects[0].includes("849271"), false);
    } finally {
      mailer.sendMail = origSendMail;
    }
  });
});
