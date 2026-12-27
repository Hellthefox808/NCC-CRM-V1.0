/**
 * Worker B data-layer hardening tests: fail-closed cadet scope, synthetic
 * roster fixture, Aadhaar/bank masking, audit metadata sanitisation, and
 * photo magic-byte validation. All fixtures are synthetic.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  listLeaves,
  mapToCadetRecord,
  maskSensitiveTail,
  resolveCadetScope,
  setAdminClientOverride,
  resetAdminClientOverride,
  summarizeAttendance,
} from "../lib/ncc-db.ts";
import { mapCadet, rosterIsSynthetic, rosterRecords } from "../lib/cadet-registry.server.ts";
import { sanitizeAuditMetadata } from "../lib/audit-log.server.ts";
import { validatePhotoUpload } from "../services/storage/storage.service.ts";

describe("fail-closed cadet scope (leaves/discipline/attendance)", () => {
  it("denies a cadet session with no linked cadetId instead of returning all records", () => {
    const scope = resolveCadetScope({ officer: false, ownCadetId: null });
    assert.equal(scope.ok, false);
    assert.equal(scope.status, 403);
    assert.equal(scope.cadetId, undefined);
  });

  it("denies a cadet requesting another cadet's records", () => {
    const scope = resolveCadetScope({
      officer: false,
      ownCadetId: "SYNTH-0001",
      requestedCadetId: "SYNTH-0002",
    });
    assert.equal(scope.ok, false);
    assert.equal(scope.status, 403);
  });

  it("scopes a cadet to their own records and lets officers query the unit", () => {
    assert.deepEqual(resolveCadetScope({ officer: false, ownCadetId: "SYNTH-0001" }), {
      ok: true,
      cadetId: "SYNTH-0001",
    });
    assert.deepEqual(resolveCadetScope({ officer: true }), { ok: true, cadetId: undefined });
    assert.deepEqual(resolveCadetScope({ officer: true, requestedCadetId: "SYNTH-0002" }), {
      ok: true,
      cadetId: "SYNTH-0002",
    });
  });

  it("listLeaves queries the DB table filtered by cadet (no in-memory store)", async () => {
    const calls: Array<[string, unknown]> = [];
    const rows = [
      {
        id: "leave-1",
        cadet_enrollment_id: "SYNTH-0001",
        cadet_name: "Synthetic Cadet One (Fixture)",
        category: "General",
        start_date: "2026-01-02",
        end_date: "2026-01-03",
        reason: "Fixture",
        status: "Pending",
        created_at: "2026-01-01T00:00:00Z",
      },
    ];
    const builder: Record<string, unknown> = {};
    builder.select = (cols: string) => {
      calls.push(["select", cols]);
      return builder;
    };
    builder.order = (col: string) => {
      calls.push(["order", col]);
      return builder;
    };
    builder.eq = (col: string, value: unknown) => {
      calls.push([col, value]);
      return builder;
    };
    builder.then = (resolve: (v: unknown) => void) => resolve({ data: rows, error: null });
    setAdminClientOverride({ from: (table: string) => (calls.push(["table", table]), builder) });
    try {
      const leaves = await listLeaves("SYNTH-0001");
      assert.equal(leaves.length, 1);
      assert.equal(leaves[0].cadetId, "SYNTH-0001");
      assert.deepEqual(calls, [
        ["table", "leaves"],
        ["select", "*"],
        ["order", "created_at"],
        ["cadet_enrollment_id", "SYNTH-0001"],
      ]);
    } finally {
      resetAdminClientOverride();
    }
  });
});

describe("synthetic roster fixture", () => {
  it("contains only marked synthetic records with masked identifiers", () => {
    assert.equal(rosterIsSynthetic(), true);
    const records = rosterRecords();
    assert.equal(records.length, 6);
    for (const record of records) {
      assert.match(String(record.enrollment_id), /^SYNTH-\d{4}$/);
      assert.match(String(record.email), /@example\.invalid$/);
      assert.match(String(record.aadhaar_number), /^XXXX-XXXX-\d{4}$/);
      assert.match(String(record.bank_account_number), /^X+\d{4}$/);
      assert.ok(!("_synthetic" in record), "marker stripped before DB use");
    }
  });
});

describe("Aadhaar / bank masking", () => {
  it("maskSensitiveTail keeps only the last 4", () => {
    assert.equal(maskSensitiveTail("0000-0000-1234"), "••••••••1234");
    assert.equal(maskSensitiveTail(""), "");
    assert.equal(maskSensitiveTail(null), "");
  });

  it("mapCadet never reveals full values, even when reveal is requested", () => {
    const masked = mapCadet(
      {
        enrollment_id: "SYNTH-0001",
        aadhaar_number: "000000001234",
        bank_account_number: "0000005678",
      },
      true,
    );
    assert.equal(masked.aadhaarNumber, "••••••••1234");
    assert.equal(masked.bankAccountNumber, "••••••5678");
  });

  it("mapToCadetRecord masks Aadhaar and account number", () => {
    const record = mapToCadetRecord({
      id: "SYNTH-APP-0001",
      aadhaar_number: "000000001234",
      account_number: "0000005678",
    });
    assert.equal(record.aadhaarNumber, "••••••••1234");
    assert.equal(record.accountNumber, "••••••5678");
  });
});

describe("audit metadata sanitisation", () => {
  it("drops sensitive keys and masks long digit runs", () => {
    const clean = sanitizeAuditMetadata({
      cadetId: "SYNTH-0001",
      aadhaarNumber: "000000001234",
      bankAccount: "0000005678",
      note: "ref 123456789012 end",
    });
    assert.deepEqual(clean, { cadetId: "SYNTH-0001", note: "ref ••••9012 end" });
  });
});

describe("photo upload validation", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const elf = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);

  it("accepts matching magic bytes and rejects disguised content", () => {
    assert.equal(validatePhotoUpload({ bytes: jpeg, contentType: "image/jpeg" }), null);
    assert.equal(validatePhotoUpload({ bytes: png, contentType: "image/png" }), null);
    assert.match(
      String(validatePhotoUpload({ bytes: elf, contentType: "image/jpeg" })),
      /does not match/,
    );
    assert.match(
      String(validatePhotoUpload({ bytes: jpeg, contentType: "image/png" })),
      /does not match/,
    );
  });

  it("rejects unsupported types, empty and oversized files", () => {
    assert.match(
      String(validatePhotoUpload({ bytes: jpeg, contentType: "text/html" })),
      /Unsupported/,
    );
    assert.match(
      String(validatePhotoUpload({ bytes: new Uint8Array(), contentType: "image/jpeg" })),
      /empty/,
    );
    assert.match(
      String(validatePhotoUpload({ bytes: jpeg, contentType: "image/jpeg", maxSizeBytes: 4 })),
      /exceeds/,
    );
  });
});

describe("attendance summary", () => {
  it("is honest about empty records", () => {
    assert.deepEqual(summarizeAttendance([]), {
      total: 0,
      present: 0,
      absent: 0,
      leave: 0,
      percentage: 0,
    });
  });
});
