import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildCsvDocument, escapeCsvField, generateCsv } from "../lib/csv.ts";
import { isValidIsoDate } from "../lib/validation.schemas.ts";
import { buildOnboardingPayload, normalizeOnboardingPayload } from "../lib/onboarding-contract.ts";
import {
  deriveCadetBatchLabel,
  filterAttendanceRoster,
  fromAttendanceApiStatus,
  getAttendanceCadetKey,
  summarizeAttendanceGrid,
  toAttendanceApiEntry,
} from "../../frontend/features/Admin/attendanceHelpers.ts";
import type { CadetRecord } from "../../src/types.ts";

function makeCadet(overrides: Partial<CadetRecord>): CadetRecord {
  return {
    id: "APP-001",
    fullName: "Synth Cadet",
    gender: "SD",
    dob: "2006-01-01",
    aadhaarNumber: "XXXX-XXXX-0045",
    mobile: "9999900001",
    email: "cadet@example.invalid",
    fatherName: "Father Synth",
    motherName: "Mother Synth",
    bloodGroup: "O+",
    identificationMark: "NIL",
    sbuCourse: "B.Tech",
    sbuDepartment: "CSE",
    sbuRollNo: "SBU26001",
    sbuYear: "1st Year",
    sbuSemester: "1st Sem",
    marksPercentage10th: 80,
    marksPercentage12th: 82,
    heightCm: 170,
    weightKg: 62,
    run1600mTime: "6:00",
    pushupsCount: 25,
    hasJuniorCertificate: false,
    sportsLevel: "None",
    presentAddress: "Ranchi",
    permanentAddress: "Ranchi",
    pinCode: "834001",
    bankName: "Bank",
    accountNumber: "XXXX0001",
    ifscCode: "SBIN0000001",
    guardianName: "Guardian",
    guardianRelation: "Father",
    guardianMobile: "9999900002",
    status: "Enrolled",
    applicationDate: "2026-08-01",
    ...overrides,
  };
}

describe("CSV & ISO calendar date helpers", () => {
  test("neutralizes spreadsheet formula triggers while preserving signed numbers", () => {
    assert.equal(escapeCsvField("=CMD|calc"), `"'=CMD|calc"`);
    assert.equal(escapeCsvField("+1+1"), `"'+1+1"`);
    assert.equal(escapeCsvField("@SUM(A1)"), `"'@SUM(A1)"`);
    assert.equal(escapeCsvField("-12.5"), `"-12.5"`);
    assert.equal(escapeCsvField('a "quoted", val'), '"a ""quoted"", val"');
  });

  test("generateCsv and buildCsvDocument preserve headers on empty datasets", () => {
    const csv = generateCsv([], ["S.No", "Cadet ID", "Status"]);
    assert.equal(csv, `"S.No","Cadet ID","Status"`);
    const doc = buildCsvDocument([{ A: "=1+1", B: "ok" }]);
    assert.ok(doc.startsWith("\uFEFF"));
    assert.ok(doc.includes(`"'=1+1"`));
  });

  test("isValidIsoDate rejects impossible calendar dates", () => {
    assert.equal(isValidIsoDate("2026-12-28"), true);
    assert.equal(isValidIsoDate("2024-02-29"), true);
    assert.equal(isValidIsoDate("2025-02-29"), false);
    assert.equal(isValidIsoDate("2026-02-31"), false);
    assert.equal(isValidIsoDate("2026-13-01"), false);
    assert.equal(isValidIsoDate("28-12-2026"), false);
  });
});

describe("Attendance grid pure calculations", () => {
  const c1 = makeCadet({ id: "A1", sbuYear: "3rd Year", enrollmentNo: "JH/24/SD/001" });
  const c2 = makeCadet({ id: "A2", sbuYear: "2nd Year" });
  const c3 = makeCadet({ id: "A3", sbuYear: "1st Year" });

  test("derives batches and filters accurately", () => {
    assert.equal(deriveCadetBatchLabel("3rd Year"), "Batch I (3rd Year)");
    assert.equal(deriveCadetBatchLabel("2nd Year"), "Batch II (2nd Year)");
    assert.equal(deriveCadetBatchLabel("1st Year"), "Batch III (1st Year)");
    assert.equal(filterAttendanceRoster([c1, c2, c3], "All").length, 3);
    assert.deepEqual(
      filterAttendanceRoster([c1, c2, c3], "Batch II (2nd Year)").map((c) => c.id),
      ["A2"],
    );
  });

  test("defaults unmarked cadets honestly instead of assuming Present", () => {
    const summary = summarizeAttendanceGrid([c1, c2, c3], {
      [getAttendanceCadetKey(c1)]: "P",
      [getAttendanceCadetKey(c2)]: "OD",
    });
    assert.deepEqual(summary, {
      total: 3,
      present: 1,
      absent: 0,
      leave: 0,
      officialDuty: 1,
      unmarked: 1,
    });
  });

  test("maps OD cleanly to DB schema and round-trips", () => {
    assert.equal(toAttendanceApiEntry(c1, "UNMARKED"), null);
    const od = toAttendanceApiEntry(c1, "OD");
    assert.deepEqual(od, {
      cadetId: "JH/24/SD/001",
      status: "present",
      remarks: "Official Duty",
    });
    assert.equal(fromAttendanceApiStatus(od!.status, od!.remarks), "OD");
    assert.equal(fromAttendanceApiStatus("leave", ""), "L");
  });
});

describe("Onboarding API contract & defensive normalizer", () => {
  test("buildOnboardingPayload emits array checklist and normalizes legacy objects", () => {
    const built = buildOnboardingPayload({
      cadetId: "SYNTH-01",
      state: { profile_completed: true, declaration_accepted: true },
    });
    assert.equal(Array.isArray(built.checklist), true);
    assert.equal(built.checklist.length, 5);
    assert.equal(built.completedStepsCount, 4);
    assert.equal(built.progressPercentage, 80);

    const legacyNormalized = normalizeOnboardingPayload({
      progressPercent: 40,
      checklist: {
        profileCompleted: false,
        contactVerified: true,
        documentsVerified: true,
        declarationAccepted: false,
        orientationCompleted: false,
      },
    });
    assert.ok(legacyNormalized);
    assert.equal(Array.isArray(legacyNormalized.checklist), true);
    assert.equal(legacyNormalized.progressPercentage, 40);
  });
});
