/**
 * Full end-to-end HTTP journey tests wired to an in-process fake PostgREST server.
 *
 * Unlike e2e/security-flows.test.ts (which runs against example.invalid), this
 * suite points the real Vite/Nitro server at e2e/helpers/fake-postgrest.ts so
 * cookies, CSRF, Zod validation, scrypt hashing, session revocation, caching,
 * RBAC, IDOR defenses, notice isolation, CSV export, and DB failure honesty are
 * exercised end-to-end over HTTP without any external database or PII.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { hashPassword } from "../backend/lib/auth-otp.server.ts";
import { startFakePostgrest, type FakePostgrestHandle } from "./helpers/fake-postgrest.ts";
import {
  BOOT_TIMEOUT_MS,
  extractCookieValue,
  startTestServer,
  type TestServerHandle,
} from "./helpers/server.ts";

const SYNTH_AADHAAR_A = "200000000045"; // valid Verhoeff + 0000 group (scan-pii safe)
const SYNTH_AADHAAR_B = "200000000078"; // valid Verhoeff + 0000 group (scan-pii safe)
const SYNTH_OFFICER_EMAIL = "ano.synth@example.invalid";
const SYNTH_OFFICER_PASS = "Officer#Synth99";
const SYNTH_OFFICER_2_EMAIL = "ano2.synth@example.invalid";
const SYNTH_OFFICER_2_PASS = "Officer2#Synth99";
const SYNTH_CADET_A_ID = "SYNTH/26/SD/000001";
const SYNTH_CADET_A_EMAIL = "cadet.a@example.invalid";
const SYNTH_CADET_A_PASS = "CadetA#Synth99";
const SYNTH_CADET_B_ID = "SYNTH/26/SW/000002";
const SYNTH_CADET_B_EMAIL = "cadet.b@example.invalid";
const SYNTH_CADET_B_PASS = "CadetB#Synth99";
const SYNTH_CADET_C_ID = "SYNTH/26/SD/000003";
const SYNTH_CADET_C_EMAIL = "cadet.c@example.invalid";
const SYNTH_CADET_C_PASS = "CadetC#Synth99";
const SYNTH_CADET_D_ID = "SYNTH/26/SW/000004";
const SYNTH_CADET_D_EMAIL = "cadet.d@example.invalid";
const SYNTH_CADET_D_PASS = "CadetD#Synth99";

let pg: FakePostgrestHandle;
let app: TestServerHandle;
let officerPassHash: string;
let officer2PassHash: string;
let cadetAPassHash: string;
let cadetBPassHash: string;
let cadetCPassHash: string;
let cadetDPassHash: string;

async function loginAs(
  userType: "admin" | "cadet",
  email: string,
  password: string,
): Promise<string> {
  const res = await app.api("POST", "/api/v1/auth/login", {
    body: { userType, email, password },
  });
  assert.equal(res.status, 200, `login failed for ${email}: ${res.text}`);
  const cookie = extractCookieValue(res.headers.get("set-cookie"), "ncc_session");
  assert.ok(cookie, `login for ${email} must set HttpOnly ncc_session cookie`);
  assert.ok(/HttpOnly/i.test(res.headers.get("set-cookie") || ""), "cookie must be HttpOnly");
  assert.ok(/SameSite=Strict/i.test(res.headers.get("set-cookie") || ""), "cookie must be SameSite=Strict");
  assert.ok(!("token" in ((res.json?.data as Record<string, unknown>) || {})), "no token in body");
  return cookie;
}

function seedBaseline() {
  pg.reset();
  pg.seed("app_credentials", [
    {
      identifier: SYNTH_OFFICER_EMAIL,
      password_hash: officerPassHash,
      role: "officer",
    },
    {
      identifier: SYNTH_OFFICER_2_EMAIL,
      password_hash: officer2PassHash,
      role: "officer",
    },
    {
      identifier: SYNTH_CADET_A_EMAIL,
      password_hash: cadetAPassHash,
      role: "cadet",
    },
    {
      identifier: SYNTH_CADET_B_EMAIL,
      password_hash: cadetBPassHash,
      role: "cadet",
    },
    {
      identifier: SYNTH_CADET_C_EMAIL,
      password_hash: cadetCPassHash,
      role: "cadet",
    },
    {
      identifier: SYNTH_CADET_D_EMAIL,
      password_hash: cadetDPassHash,
      role: "cadet",
    },
  ]);
  pg.seed("cadets", [
    {
      id: "cadet-row-a",
      enrollment_id: SYNTH_CADET_A_ID,
      full_name: "Cadet Synth Alpha",
      email: SYNTH_CADET_A_EMAIL,
      mobile: "9999900001",
      wing: "Army",
      gender: "SD",
      rank: "CDT",
      batch: "2026",
      course: "B.Tech",
      branch: "CSE",
      blood_group: "B+",
    },
    {
      id: "cadet-row-b",
      enrollment_id: SYNTH_CADET_B_ID,
      full_name: "Cadet Synth Beta",
      email: SYNTH_CADET_B_EMAIL,
      mobile: "9999900002",
      wing: "Army",
      gender: "SW",
      rank: "CDT",
      batch: "2026",
      course: "BBA",
      branch: "Mgmt",
      blood_group: "O+",
    },
  ]);
  pg.seed("cadet_users", [
    {
      id: "user-cadet-a",
      cadet_id: SYNTH_CADET_A_ID,
      email: SYNTH_CADET_A_EMAIL,
      role: "CADET",
      account_status: "ACTIVE",
    },
    {
      id: "user-cadet-b",
      cadet_id: SYNTH_CADET_B_ID,
      email: SYNTH_CADET_B_EMAIL,
      role: "CADET",
      account_status: "ACTIVE",
    },
    {
      id: "user-cadet-c",
      cadet_id: SYNTH_CADET_C_ID,
      email: SYNTH_CADET_C_EMAIL,
      role: "CADET",
      account_status: "ACTIVE",
    },
    {
      id: "user-cadet-d",
      cadet_id: SYNTH_CADET_D_ID,
      email: SYNTH_CADET_D_EMAIL,
      role: "CADET",
      account_status: "ACTIVE",
    },
  ]);
}

before(
  async () => {
    officerPassHash = await hashPassword(SYNTH_OFFICER_PASS, SYNTH_OFFICER_EMAIL);
    officer2PassHash = await hashPassword(SYNTH_OFFICER_2_PASS, SYNTH_OFFICER_2_EMAIL);
    cadetAPassHash = await hashPassword(SYNTH_CADET_A_PASS, SYNTH_CADET_A_EMAIL);
    cadetBPassHash = await hashPassword(SYNTH_CADET_B_PASS, SYNTH_CADET_B_EMAIL);
    cadetCPassHash = await hashPassword(SYNTH_CADET_C_PASS, SYNTH_CADET_C_EMAIL);
    cadetDPassHash = await hashPassword(SYNTH_CADET_D_PASS, SYNTH_CADET_D_EMAIL);
    pg = await startFakePostgrest();
    seedBaseline();
    app = await startTestServer({
      port: Number(process.env.E2E_JOURNEY_PORT || 4174),
      supabaseUrl: pg.url,
    });
  },
  { timeout: BOOT_TIMEOUT_MS + 30_000 },
);

beforeEach(() => {
  seedBaseline();
});

after(async () => {
  await app?.stop();
  await pg?.close();
});

describe("E2E journey: enrollment -> tracking -> approval -> activation -> login -> logout", () => {
  test("full applicant-to-active-cadet lifecycle over HTTP", { timeout: 60_000 }, async () => {
    // 1. Submit valid Form 1 enrollment
    const submitRes = await app.api("POST", "/api/v1/enrollments", {
      body: {
        fullName: "Cadet Formula Test",
        gender: "SD",
        dob: "2006-05-10",
        aadhaarNumber: SYNTH_AADHAAR_A,
        mobile: "9876543210",
        email: "applicant.synth@example.invalid",
        bloodGroup: "O+",
        identificationMark: "NIL",
        sbuCourse: "B.Tech CSE",
        sbuDepartment: "Engineering",
        sbuRollNo: "SBU26CSE001",
        sbuYear: "1st Year",
        sbuSemester: "1st Sem",
        marksPercentage10th: 85,
        marksPercentage12th: 88,
        heightCm: 172,
        weightKg: 65,
        run1600mTime: "5:50",
        pushupsCount: 30,
        hasJuniorCertificate: false,
        sportsLevel: "College",
        presentAddress: "Hostel A, SBU Ranchi",
        permanentAddress: "Hostel A, SBU Ranchi",
        pinCode: "834010",
        bankName: "Synthetic Bank",
        accountNumber: "100000000099",
        ifscCode: "SBIN0000001",
        guardianName: "Guardian Synth",
        guardianRelation: "Father",
        guardianMobile: "9876543211",
      },
    });
    assert.equal(submitRes.status, 201, submitRes.text);
    const appNo = String((submitRes.json?.data as Record<string, unknown>)?.applicationNo || "");
    assert.ok(/^\d{18}$/.test(appNo), `expected 18-digit appNo, got ${appNo}`);

    // 2. Status lookup: wrong DOB returns 404 anti-enumeration; correct DOB returns masked name
    const wrongDob = await app.api("POST", `/api/v1/enrollments/status/${appNo}`, {
      body: { applicationNumber: appNo, dateOfBirth: "2000-01-01" },
    });
    assert.equal(wrongDob.status, 404);

    const rightDob = await app.api("POST", `/api/v1/enrollments/status/${appNo}`, {
      body: { applicationNumber: appNo, dateOfBirth: "2006-05-10" },
    });
    assert.equal(rightDob.status, 200, rightDob.text);
    assert.equal(
      ((rightDob.json?.data as Record<string, unknown>)?.record as Record<string, unknown>)?.status,
      "PENDING_ANO_REVIEW",
    );
    assert.ok(!rightDob.text.includes(SYNTH_AADHAAR_A), "status lookup must never leak Aadhaar");

    // 3. Officer approves application (non-deliverable .invalid email -> emailQueued must be false!)
    const officerCookie = await loginAs("admin", SYNTH_OFFICER_EMAIL, SYNTH_OFFICER_PASS);
    const approveRes = await app.api("POST", `/api/v1/ano/applications/${appNo}/approve`, {
      cookie: officerCookie,
      body: {},
    });
    assert.equal(approveRes.status, 200, approveRes.text);
    assert.equal((approveRes.json?.data as Record<string, unknown>)?.emailQueued, false);

    // 4. Verify activation token record + set password flow (using real token hash in DB)
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const userRow = pg.getRows("cadet_users").find((u) => u.application_id === appNo);
    assert.ok(userRow, "approval must create cadet_users row");
    pg.seed("account_activation_tokens", [
      {
        id: "tok-e2e-1",
        user_id: userRow.id,
        token_hash: tokenHash,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        used_at: null,
      },
    ]);

    const verifyRes = await app.api("POST", "/api/v1/auth/activate", {
      body: { token: rawToken },
    });
    assert.equal(verifyRes.status, 200, verifyRes.text);
    assert.equal(verifyRes.json?.valid, true);

    const newPassword = "Activated#Cadet2026";
    const setRes = await app.api("POST", "/api/v1/auth/set-password", {
      body: { token: rawToken, password: newPassword },
    });
    assert.equal(setRes.status, 200, setRes.text);

    // Replay of single-use token must fail with 400 TOKEN_ALREADY_USED
    const replayRes = await app.api("POST", "/api/v1/auth/activate", {
      body: { token: rawToken },
    });
    assert.equal(replayRes.status, 400);
    assert.equal(replayRes.json?.code, "TOKEN_ALREADY_USED");

    // 5. Officer sets a formula-like remark, then exports CSV -> verify masked Aadhaar, CWE-1236 neutralization, and audit row
    const remarkRes = await app.api("PATCH", "/api/v1/enrollments/status", {
      cookie: officerCookie,
      body: { id: appNo, status: "APPROVED", remarks: "=CMD|test" },
    });
    assert.equal(remarkRes.status, 400, "invalid status allowlist must reject raw APPROVED");
    const enrolledRow = pg.getRows("cadet_enrollments").find((r) => r.id === appNo);
    assert.ok(enrolledRow);
    enrolledRow.officer_remarks = "=CMD|test";

    const exportRes = await fetch(`${app.baseUrl}/api/v1/export-excel`, {
      headers: { cookie: officerCookie },
    });
    assert.equal(exportRes.status, 200);
    assert.ok((exportRes.headers.get("content-type") || "").includes("text/csv"));
    const csv = await exportRes.text();
    assert.ok(!csv.includes(SYNTH_AADHAAR_A), "CSV export must mask Aadhaar");
    assert.ok(csv.includes("'=CMD|test"), "CSV must neutralize leading '=' formula");
    const exportAudits = pg.getRows("audit_logs").filter((a) => a.action === "register_export");
    assert.ok(exportAudits.length >= 1, "CSV export must record register_export audit row");

    // 6. Logout revokes session and clears cookie
    const logoutRes = await app.api("POST", "/api/v1/auth/logout", { cookie: officerCookie });
    assert.equal(logoutRes.status, 200);
    const meAfterLogout = await app.api("GET", "/api/v1/auth/me", { cookie: officerCookie });
    assert.equal(meAfterLogout.status, 401);
  });
});

describe("E2E journey: RBAC, server-bound roles & Aadhaar non-derivation", () => {
  test("cadet cannot escalate to admin portal or officer routes", { timeout: 60_000 }, async () => {
    const escalated = await app.api("POST", "/api/v1/auth/login", {
      body: { userType: "admin", email: SYNTH_CADET_A_EMAIL, password: SYNTH_CADET_A_PASS },
    });
    assert.equal(escalated.status, 401, "cadet account must never sign into officer portal");

    const cadetCookie = await loginAs("cadet", SYNTH_CADET_A_EMAIL, SYNTH_CADET_A_PASS);
    for (const ep of [
      { method: "GET", path: "/api/v1/cadets" },
      { method: "GET", path: "/api/v1/metrics" },
      { method: "GET", path: "/api/v1/export-excel" },
      { method: "POST", path: "/api/v1/ano/applications/192026000000000001/approve", body: {} },
    ]) {
      const res = await app.api(ep.method, ep.path, { cookie: cadetCookie, body: ep.body });
      assert.equal(res.status, 403, `${ep.method} ${ep.path} must deny cadet with 403`);
    }
  });

  test("approval never derives cadet email from Aadhaar when email is missing", { timeout: 60_000 }, async () => {
    const appId = "192026122700000099";
    pg.seed("cadet_enrollments", [
      {
        id: appId,
        full_name: "Cadet No Email",
        gender: "SD",
        dob: "2006-02-02",
        aadhaar_number: SYNTH_AADHAAR_B,
        email: "",
        mobile: "9999900099",
        status: "PENDING_ANO_REVIEW",
      },
    ]);
    const officerCookie = await loginAs("admin", SYNTH_OFFICER_EMAIL, SYNTH_OFFICER_PASS);
    const res = await app.api("POST", `/api/v1/ano/applications/${appId}/approve`, {
      cookie: officerCookie,
      body: {},
    });
    assert.equal(res.status, 200, res.text);
    assert.equal((res.json?.data as Record<string, unknown>)?.emailQueued, false);

    const created = pg.getRows("cadet_users").find((u) => u.application_id === appId);
    assert.ok(created, "cadet_users row must exist");
    const email = String(created.email || "");
    assert.ok(email.endsWith("@unverified.invalid"), `expected @unverified.invalid, got ${email}`);
    assert.ok(!email.includes(SYNTH_AADHAAR_B), "email must never contain Aadhaar digits");
  });
});

describe("E2E journey: leaves, IDOR defense, attendance & export", () => {
  test("cadet leave submission -> IDOR block -> officer decision -> history sync", { timeout: 60_000 }, async () => {
    const cadetACookie = await loginAs("cadet", SYNTH_CADET_A_EMAIL, SYNTH_CADET_A_PASS);
    const officerCookie = await loginAs("admin", SYNTH_OFFICER_EMAIL, SYNTH_OFFICER_PASS);

    const createRes = await app.api("POST", "/api/v1/leaves", {
      cookie: cadetACookie,
      body: {
        category: "College Exam",
        startDate: "2026-12-29",
        endDate: "2026-12-30",
        reason: "End semester exam",
      },
    });
    assert.equal(createRes.status, 201, createRes.text);
    const leaveId = String(((createRes.json?.data as Record<string, unknown>)?.leave as Record<string, unknown>)?.id || "");
    assert.ok(leaveId);

    // Cadet A requesting Cadet B's leaves must fail closed with 403
    const idor = await app.api(
      "GET",
      `/api/v1/leaves?cadetId=${encodeURIComponent(SYNTH_CADET_B_ID)}`,
      { cookie: cadetACookie },
    );
    assert.equal(idor.status, 403);

    // Officer approves leave
    const decide = await app.api("PATCH", "/api/v1/leaves", {
      cookie: officerCookie,
      body: { id: leaveId, status: "Approved", remarks: "Approved for exam" },
    });
    assert.equal(decide.status, 200, decide.text);

    // Cadet A sees Approved decision in history
    const listRes = await app.api("GET", "/api/v1/leaves", { cookie: cadetACookie });
    assert.equal(listRes.status, 200);
    const leaves = (listRes.json?.data as Record<string, unknown>)?.leaves as Array<Record<string, unknown>>;
    assert.equal(leaves.length, 1);
    assert.equal(leaves[0].status, "Approved");
    assert.equal(leaves[0].officerRemarks, "Approved for exam");
  });

  test("two parade sessions on same date yield accurate cadet attendance summary", { timeout: 60_000 }, async () => {
    const officerCookie = await loginAs("admin", SYNTH_OFFICER_EMAIL, SYNTH_OFFICER_PASS);
    const cadetACookie = await loginAs("cadet", SYNTH_CADET_A_EMAIL, SYNTH_CADET_A_PASS);

    const morning = await app.api("POST", "/api/v1/attendance", {
      cookie: officerCookie,
      body: {
        date: "2026-12-27",
        session: "morning",
        entries: [{ cadetId: SYNTH_CADET_A_ID, status: "present", remarks: "On time" }],
      },
    });
    assert.equal(morning.status, 201, morning.text);

    const afternoon = await app.api("POST", "/api/v1/attendance", {
      cookie: officerCookie,
      body: {
        date: "2026-12-27",
        session: "afternoon",
        entries: [{ cadetId: SYNTH_CADET_A_ID, status: "leave", remarks: "Lab exam" }],
      },
    });
    assert.equal(afternoon.status, 201, afternoon.text);

    const own = await app.api("GET", "/api/v1/attendance", { cookie: cadetACookie });
    assert.equal(own.status, 200, own.text);
    const summary = (own.json?.data as Record<string, unknown>)?.summary as Record<string, number>;
    assert.equal(summary.total, 2);
    assert.equal(summary.present, 1);
    assert.equal(summary.leave, 1);

    // Filtered attendance export returns CSV scoped by date & session
    const officerCsvRes = await fetch(
      `${app.baseUrl}/api/v1/attendance/export?date=2026-12-27&session=morning`,
      { headers: { cookie: officerCookie } },
    );
    assert.equal(officerCsvRes.status, 200);
    assert.ok((officerCsvRes.headers.get("content-type") || "").includes("text/csv"));
    const officerCsv = await officerCsvRes.text();
    assert.ok(officerCsv.includes(SYNTH_CADET_A_ID));
    assert.ok(officerCsv.includes("morning"));
    assert.ok(!officerCsv.includes("afternoon"), "session filter must exclude afternoon session");

    // Cadet can export own attendance but never another cadet's (IDOR 403)
    const cadetOwnCsv = await fetch(`${app.baseUrl}/api/v1/attendance/export`, {
      headers: { cookie: cadetACookie },
    });
    assert.equal(cadetOwnCsv.status, 200);
    const cadetIdorCsv = await app.api(
      "GET",
      `/api/v1/attendance/export?cadetId=${encodeURIComponent(SYNTH_CADET_B_ID)}`,
      { cookie: cadetACookie },
    );
    assert.equal(cadetIdorCsv.status, 403);

    // Invalid calendar date returns 400
    const badExportDate = await app.api("GET", "/api/v1/attendance/export?date=2026-02-31", {
      cookie: officerCookie,
    });
    assert.equal(badExportDate.status, 400);

    // Cadet onboarding GET & PATCH return array-form checklist matching UI contract
    const obGet = await app.api("GET", "/api/v1/onboarding", { cookie: cadetACookie });
    assert.equal(obGet.status, 200, obGet.text);
    const obData = obGet.json?.data as Record<string, unknown>;
    assert.equal(Array.isArray(obData?.checklist), true, "onboarding checklist must be an array");
    assert.equal(typeof obData?.progressPercentage, "number");

    const obPatch = await app.api("PATCH", "/api/v1/onboarding/declaration_accepted", {
      cookie: cadetACookie,
      body: { completed: true },
    });
    assert.equal(obPatch.status, 200, obPatch.text);
    const patchedChecklist = ((obPatch.json?.data as Record<string, unknown>)?.checklist || []) as Array<Record<string, unknown>>;
    assert.equal(
      patchedChecklist.find((s) => s.id === "declaration_accepted")?.completed,
      true,
    );
  });
});

describe("E2E journey: notice isolation, calendar cache invalidation & session revocation", () => {
  test("personal notices stay isolated per user and unread counts update independently", { timeout: 60_000 }, async () => {
    pg.seed("notifications", [
      {
        id: "notif-broadcast",
        title: "Unit Parade Order",
        category: "Parade Order",
        priority: "NORMAL",
        body: "Report at 0630 hrs.",
        user_id: null,
        created_at: "2026-12-27T01:00:00Z",
      },
      {
        id: "notif-a",
        title: "Cadet A Decision",
        category: "Alert",
        priority: "HIGH",
        body: "Private A only.",
        user_id: SYNTH_CADET_A_ID,
        created_at: "2026-12-27T02:00:00Z",
      },
      {
        id: "notif-b",
        title: "Cadet B Decision",
        category: "Alert",
        priority: "HIGH",
        body: "Private B only.",
        user_id: SYNTH_CADET_B_ID,
        created_at: "2026-12-27T03:00:00Z",
      },
    ]);

    const anon = await app.api("GET", "/api/v1/notifications");
    assert.equal(anon.status, 200);
    const anonIds = (((anon.json?.data as Record<string, unknown>)?.notifications || []) as Array<Record<string, unknown>>).map((n) => n.id);
    assert.deepEqual(anonIds, ["notif-broadcast"]);

    const cadetACookie = await loginAs("cadet", SYNTH_CADET_A_EMAIL, SYNTH_CADET_A_PASS);
    const cadetBCookie = await loginAs("cadet", SYNTH_CADET_B_EMAIL, SYNTH_CADET_B_PASS);

    const aRes = await app.api("GET", "/api/v1/notifications", { cookie: cadetACookie });
    assert.equal(aRes.status, 200);
    assert.ok((aRes.headers.get("cache-control") || "").includes("private"));
    const aIds = (((aRes.json?.data as Record<string, unknown>)?.notifications || []) as Array<Record<string, unknown>>).map((n) => n.id).sort();
    assert.deepEqual(aIds, ["notif-a", "notif-broadcast"]);

    const mark = await app.api("PATCH", "/api/v1/notifications/notif-a/read", {
      cookie: cadetACookie,
      body: {},
    });
    assert.equal(mark.status, 200, mark.text);

    const bRes = await app.api("GET", "/api/v1/notifications", { cookie: cadetBCookie });
    const bData = bRes.json?.data as { notifications: Array<{ id: string; read: boolean }>; unreadCount: number };
    assert.deepEqual(bData.notifications.map((n) => n.id).sort(), ["notif-b", "notif-broadcast"]);
    assert.equal(bData.unreadCount, 2, "Cadet A read must not affect Cadet B unread count");
  });

  test("calendar cancel invalidates public cache immediately", { timeout: 60_000 }, async () => {
    const officerCookie = await loginAs("admin", SYNTH_OFFICER_EMAIL, SYNTH_OFFICER_PASS);
    const created = await app.api("POST", "/api/v1/calendar", {
      cookie: officerCookie,
      body: {
        title: "Synthetic Drill Parade",
        eventType: "Parade",
        startTime: "2026-12-30T01:00:00Z",
        endTime: "2026-12-30T03:00:00Z",
        location: "SBU Ground",
        status: "PUBLISHED",
      },
    });
    assert.equal(created.status, 201, created.text);
    const eventId = String(((created.json?.data as Record<string, unknown>)?.event as Record<string, unknown>)?.id || "");

    const beforeCancel = await app.api("GET", "/api/v1/calendar");
    assert.equal(beforeCancel.status, 200);
    const beforeIds = (((beforeCancel.json?.data as Record<string, unknown>)?.events || []) as Array<Record<string, unknown>>).map((e) => e.id);
    assert.ok(beforeIds.includes(eventId));

    const cancel = await app.api("POST", `/api/v1/calendar/${eventId}/cancel`, {
      cookie: officerCookie,
      body: { reason: "Weather hold" },
    });
    assert.equal(cancel.status, 200, cancel.text);

    const afterCancel = await app.api("GET", "/api/v1/calendar");
    const afterIds = (((afterCancel.json?.data as Record<string, unknown>)?.events || []) as Array<Record<string, unknown>>).map((e) => e.id);
    assert.ok(!afterIds.includes(eventId), "cancelled event must be purged from cached public feed");
  });

  test("password reset via set-password revokes prior active sessions immediately", { timeout: 60_000 }, async () => {
    const cadetCCookie = await loginAs("cadet", SYNTH_CADET_C_EMAIL, SYNTH_CADET_C_PASS);
    const meBefore = await app.api("GET", "/api/v1/auth/me", { cookie: cadetCCookie });
    assert.equal(meBefore.status, 200);

    const rawToken = crypto.randomBytes(32).toString("hex");
    pg.seed("account_activation_tokens", [
      {
        id: "tok-reset-1",
        user_id: "user-cadet-c",
        token_hash: crypto.createHash("sha256").update(rawToken).digest("hex"),
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        used_at: null,
      },
    ]);

    const reset = await app.api("POST", "/api/v1/auth/set-password", {
      body: { token: rawToken, password: "New#StrongPassword2026" },
    });
    assert.equal(reset.status, 200, reset.text);

    const meAfter = await app.api("GET", "/api/v1/auth/me", { cookie: cadetCCookie });
    assert.equal(meAfter.status, 401, "prior session must be revoked after password reset");
    assert.equal(
      pg.getRows("app_sessions").length,
      0,
      "password reset must delete persisted app_sessions rows",
    );
  });

  test("password reset via otp/verify revokes prior active sessions immediately", { timeout: 60_000 }, async () => {
    const cadetDCookie = await loginAs("cadet", SYNTH_CADET_D_EMAIL, SYNTH_CADET_D_PASS);
    const meBefore = await app.api("GET", "/api/v1/auth/me", { cookie: cadetDCookie });
    assert.equal(meBefore.status, 200);

    const otpCode = "482913";
    const codeHash = crypto
      .createHmac("sha256", "synthetic-e2e-otp-secret")
      .update(`${otpCode}:${SYNTH_CADET_D_EMAIL.toLowerCase()}`)
      .digest("hex");
    pg.seed("auth_otp_codes", [
      {
        id: "otp-reset-d-1",
        identifier: SYNTH_CADET_D_EMAIL.toLowerCase(),
        purpose: "password_reset",
        code_hash: codeHash,
        destination: SYNTH_CADET_D_EMAIL,
        attempts: 0,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        consumed_at: null,
        created_at: new Date().toISOString(),
      },
    ]);

    const reset = await app.api("POST", "/api/v1/auth/otp/verify", {
      body: {
        identifier: SYNTH_CADET_D_EMAIL,
        code: otpCode,
        purpose: "password_reset",
        newPassword: "NewOtp#Password2026",
      },
    });
    assert.equal(reset.status, 200, reset.text);

    const meAfter = await app.api("GET", "/api/v1/auth/me", { cookie: cadetDCookie });
    assert.equal(meAfter.status, 401, "prior session must be revoked after OTP password reset");
    assert.equal(
      pg.getRows("app_sessions").length,
      0,
      "OTP password reset must delete persisted app_sessions rows",
    );
  });

  test("leave creation rejects impossible calendar dates like 2026-02-31", { timeout: 60_000 }, async () => {
    const cadetDCookie = await loginAs("cadet", SYNTH_CADET_D_EMAIL, SYNTH_CADET_D_PASS);
    const badDate = await app.api("POST", "/api/v1/leaves", {
      cookie: cadetDCookie,
      body: {
        category: "Medical",
        startDate: "2026-02-31",
        endDate: "2026-03-01",
        reason: "Synthetic invalid date check",
      },
    });
    assert.equal(badDate.status, 400, `expected 400 for 2026-02-31, got ${badDate.status}`);
  });
});

describe("E2E journey: officer health readiness & DB failure honesty", () => {
  test("officer health detail reports HEALTHY; DB outages return 500 (never fake 200/404)", { timeout: 60_000 }, async () => {
    // Dedicated second officer avoids tripping the real 5/15m per-account login rate limit
    const officerCookie = await loginAs("admin", SYNTH_OFFICER_2_EMAIL, SYNTH_OFFICER_2_PASS);
    const healthy = await app.api("GET", "/api/v1/health?type=detail", { cookie: officerCookie });
    assert.equal(healthy.status, 200, healthy.text);
    assert.equal(healthy.json?.status, "HEALTHY");
    assert.equal(
      ((healthy.json?.checks as Record<string, unknown>)?.database as Record<string, unknown>)?.connected,
      true,
    );

    // Inject DB outage on cadet_enrollments
    pg.failTable("cadet_enrollments", 500, "Simulated PostgREST outage");

    const metricsRes = await app.api("GET", "/api/v1/metrics", { cookie: officerCookie });
    assert.equal(metricsRes.status, 500, "metrics must return 500 on DB error, never fake 200 zeroes");
    assert.equal(metricsRes.json?.success, false);

    const statusRes = await app.api("PATCH", "/api/v1/enrollments/status", {
      cookie: officerCookie,
      body: { id: "any-id", status: "Selected" },
    });
    assert.equal(statusRes.status, 500, "status update must return 500 on DB error, never fake 404");
    assert.equal(statusRes.json?.success, false);

    pg.clearFailures();
  });
});
