/**
 * Server-only helpers for the unit Cadet Database (register of enrolled cadets).
 *
 * The `cadets` table holds cadet PII (Aadhaar, bank, next-of-kin), so it is
 * reachable only through the privileged server client behind an admin session.
 */
import roster from "../../src/data/cadetRoster.json" with { type: "json" };
import { getAdmin } from "./ncc-db.ts";
import {
  hashSessionToken,
  isOfficerRole,
  postgrestOrClause,
  sessionCacheKey,
  sessionCacheKeyFromHash,
  sessionTokenFromRequest,
} from "./auth-session.server.ts";

export interface AdminGate {
  ok: boolean;
  status: number;
  error?: string;
  officerName?: string;
  /** Real actor identity for audit logs (session email / enrollment id). */
  actorId?: string;
  /** Session role as issued ('cadet' | 'officer' | 'admin'; legacy 'admin'). */
  role?: string;
}

/**
 * Cookie-only session token extraction. Authorization bearer tokens and
 * identity headers are not accepted for portal sessions (P0 hardening).
 * Name kept for existing callers.
 */
export function bearer(request: Request): string | null {
  return sessionTokenFromRequest(request);
}

/** Invalidates cached session state across memory and Redis. */
export async function invalidateSessionCache(token: string): Promise<void> {
  const { invalidateCache } = await import("./cache.server.ts");
  await invalidateCache(sessionCacheKey(token));
}

/**
 * Deletes every persisted session matching any of the supplied account
 * identifiers (email or cadet enrollment ID, case-insensitive) and evicts
 * their SHA-256-keyed entries from L1/L2 session caches immediately.
 */
export async function revokeSessionsForAccount(
  identifiers: Array<string | null | undefined>,
): Promise<number> {
  const unique = Array.from(
    new Set(identifiers.map((v) => String(v || "").trim()).filter(Boolean)),
  );
  if (unique.length === 0) return 0;

  const filters: string[] = [];
  for (const id of unique) {
    filters.push(postgrestOrClause("email", "ilike", id));
    filters.push(postgrestOrClause("cadet_enrollment_id", "ilike", id));
  }

  const admin = await getAdmin();
  const { data, error } = await admin
    .from("app_sessions")
    .delete()
    .or(filters.join(","))
    .select("token");
  if (error) throw error;

  const rows = (data ?? []) as Array<{ token?: string | null }>;
  const { invalidateCache } = await import("./cache.server.ts");
  await Promise.all(
    rows
      .map((row) => row.token)
      .filter(
        (tokenHash): tokenHash is string => typeof tokenHash === "string" && tokenHash.length > 0,
      )
      .map((tokenHash) => invalidateCache(sessionCacheKeyFromHash(tokenHash))),
  );
  return rows.length;
}

/** Validates the portal session token and requires the officer (admin) role. */
export async function requireOfficer(request: Request): Promise<AdminGate> {
  const token = bearer(request);
  if (!token) return { ok: false, status: 401, error: "Officer sign-in required." };

  const { getOrSetCache } = await import("./cache.server.ts");
  const session = await getOrSetCache(sessionCacheKey(token), 300, async () => {
    const admin = await getAdmin();
    // Only SHA-256(token) is stored (in the `token` column); look up by hash.
    const { data } = await admin
      .from("app_sessions")
      .select("*")
      .eq("token", hashSessionToken(token))
      .maybeSingle();
    return data ?? null;
  });

  if (!session) return { ok: false, status: 401, error: "Session not found." };
  if (Date.now() > new Date(session.expires_at).getTime()) {
    return { ok: false, status: 401, error: "Session expired." };
  }
  if (!isOfficerRole(session.role)) {
    return { ok: false, status: 403, error: "Officer privileges required." };
  }
  return {
    ok: true,
    status: 200,
    officerName: session.display_name || "Officer",
    actorId:
      (session as unknown as Record<string, string | null>).email ||
      session.display_name ||
      "officer",
    role: session.role,
  };
}

const MASK_KEEP = 4;

function maskTail(value: string | null | undefined) {
  if (!value) return null;
  const digits = String(value).replace(/\s+/g, "");
  if (digits.length <= MASK_KEEP) return digits;
  return `${"•".repeat(Math.min(8, digits.length - MASK_KEEP))}${digits.slice(-MASK_KEEP)}`;
}

/**
 * DB row -> API shape. Aadhaar and bank account are ALWAYS masked to last-4;
 * the legacy revealSensitive flag is accepted for call-site compatibility but
 * ignored — there is no API path that returns full values.
 */
export function mapCadet(row: Record<string, unknown>, _revealSensitive = false) {
  void _revealSensitive;
  const r = row as Record<string, string | number | boolean | null | undefined>;
  const address = [r.house_no, r.building, r.area, r.city, r.state, r.pin_code]
    .filter(Boolean)
    .join(", ");

  return {
    id: r.id,
    enrollmentId: r.enrollment_id,
    batch: r.batch,
    rank: r.rank,
    fullName: r.full_name,
    gender: r.gender,
    wing: r.wing,
    mobile: r.mobile,
    email: r.email,
    dob: r.dob,
    fatherName: r.father_name,
    motherName: r.mother_name,
    nationality: r.nationality,
    institute: r.institute,
    anoName: r.ano_name,
    wingType: r.wing_type,
    groupHq: r.group_hq,
    directorate: r.directorate,
    address: address || null,
    city: r.city,
    state: r.state,
    pinCode: r.pin_code,
    nearestRailwayStation: r.nearest_railway_station,
    identificationMark: r.identification_mark,
    bloodGroup: r.blood_group,
    medicalComplaint: r.medical_complaint,
    nokName: r.nok_name,
    nokRelationship: r.nok_relationship,
    nokContact: r.nok_contact,
    nokAddress: r.nok_address,
    sportsGames: r.sports_games,
    coCurricular: r.co_curricular,
    willingMilitaryTraining: r.willing_military_training,
    willingServeNcc: r.willing_serve_ncc,
    previouslyApplied: r.previously_applied,
    sbuId: r.sbu_id,
    course: r.course,
    branch: r.branch,
    semester: r.semester,
    section: r.section,
    ifscCode: r.ifsc_code,
    accountHolderName: r.account_holder_name,
    bankAccountNumber: maskTail(r.bank_account_number as string | null | undefined),
    aadhaarNumber: maskTail(r.aadhaar_number as string | null | undefined),
    stipendReceived: r.stipend_received,
    performance: r.performance,
    behaviour: r.behaviour,
    participation: r.participation,
    distinction: r.distinction,
  };
}

export type RosterRecord = Record<string, string | null>;

type RawRosterRecord = Record<string, unknown> & { _synthetic?: boolean };

/**
 * The tracked roster file is a SYNTHETIC fixture only (see
 * docs/PII_PURGE_RUNBOOK.md). Real cadet records live in the database and are
 * loaded through a private channel — never committed. Returns [] for an
 * empty/malformed fixture so callers degrade to an honest empty state.
 * The `_synthetic` marker is stripped before any DB use.
 */
export function rosterRecords(): RosterRecord[] {
  if (!Array.isArray(roster)) return [];
  return (roster as RawRosterRecord[])
    .filter((record) => record && typeof record === "object")
    .map((record) => {
      const { _synthetic, ...rest } = record;
      void _synthetic;
      return rest as RosterRecord;
    });
}

/** True only when every fixture record carries the synthetic marker. */
export function rosterIsSynthetic(): boolean {
  return (
    Array.isArray(roster) &&
    (roster as RawRosterRecord[]).every((record) => record?._synthetic === true)
  );
}

/**
 * Register of record: always the database. The synthetic fixture is never
 * served as if it were the unit register; an empty DB yields an empty list.
 */
export async function listCadetRegister(limit = 500) {
  const admin = await getAdmin();
  const { data, error } = await admin
    .from("cadets")
    .select("*")
    .order("full_name", { ascending: true })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map((row) => mapCadet(row as Record<string, unknown>));
}

/**
 * Upserts the synthetic fixture into the cadets register (dev/demo seeding).
 * Refuses to sync anything not marked synthetic, so a real roster can never
 * be pushed into the DB from the repo. Idempotent.
 */
export async function syncRoster() {
  if (!rosterIsSynthetic()) {
    throw new Error(
      "Refusing to sync a non-synthetic roster from the repository. Load real records directly into the database via a private channel.",
    );
  }
  const admin = await getAdmin();
  const records = rosterRecords();
  if (records.length === 0) {
    const { count } = await admin.from("cadets").select("id", { count: "exact", head: true });
    return { synced: 0, total: count ?? 0 };
  }
  const db = admin as unknown as {
    from: (table: string) => {
      upsert: (data: unknown, opts: { onConflict: string }) => Promise<{ error: Error | null }>;
    };
  };
  const { error } = await db.from("cadets").upsert(records, { onConflict: "enrollment_id" });
  if (error) throw error;
  const { count } = await admin.from("cadets").select("id", { count: "exact", head: true });
  return { synced: records.length, total: count ?? records.length };
}

/**
 * Resolves a cadet in the register from any identifier a cadet knows:
 * SBU ID / roll no, NCC enrollment ID, registered email or mobile.
 */
export async function findCadetByIdentifier(identifier: string) {
  const raw = identifier.trim();
  if (!raw) return null;

  const clauses = [
    postgrestOrClause("sbu_id", "ilike", raw),
    postgrestOrClause("enrollment_id", "ilike", raw),
    postgrestOrClause("email", "ilike", raw),
  ];
  const digits = raw.replace(/\D/g, "");
  if (digits.length >= 7) {
    clauses.push(postgrestOrClause("mobile", "ilike", digits, { suffixWildcard: true }));
  }

  const admin = await getAdmin();
  const { data } = await admin
    .from("cadets")
    .select("*")
    .or(clauses.join(","))
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

export interface CadetGate extends AdminGate {
  enrollmentId?: string | null;
  cadetId?: string | null;
  role?: string;
  session?: {
    cadetId?: string;
  };
}

/** Validates the portal session token for a cadet (officers may also read a record). */
export async function requireCadetSession(request: Request): Promise<CadetGate> {
  const token = bearer(request);
  if (!token) return { ok: false, status: 401, error: "Cadet sign-in required." };

  const { getOrSetCache } = await import("./cache.server.ts");
  const session = await getOrSetCache(sessionCacheKey(token), 300, async () => {
    const admin = await getAdmin();
    // Only SHA-256(token) is stored (in the `token` column); look up by hash.
    const { data } = await admin
      .from("app_sessions")
      .select("*")
      .eq("token", hashSessionToken(token))
      .maybeSingle();
    return data ?? null;
  });

  if (!session) return { ok: false, status: 401, error: "Session not found." };
  if (Date.now() > new Date(session.expires_at).getTime()) {
    return { ok: false, status: 401, error: "Session expired." };
  }
  const cadetEnrollmentId =
    (session as unknown as Record<string, string | null>).cadet_enrollment_id ?? null;
  return {
    ok: true,
    status: 200,
    role: session.role,
    officerName: session.display_name || undefined,
    actorId:
      cadetEnrollmentId || (session as unknown as Record<string, string | null>).email || undefined,
    enrollmentId: cadetEnrollmentId,
    cadetId: cadetEnrollmentId,
    session: {
      cadetId: cadetEnrollmentId ?? undefined,
    },
  };
}

/** Fetches one register row by enrollment ID. */
export async function cadetByEnrollmentId(enrollmentId: string) {
  const admin = await getAdmin();
  const { data } = await admin
    .from("cadets")
    .select("*")
    .eq("enrollment_id", enrollmentId)
    .maybeSingle();
  return data ?? null;
}
