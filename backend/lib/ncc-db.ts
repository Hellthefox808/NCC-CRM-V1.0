/**
 * Server-side data access for the NCC portal API routes.
 *
 * Mirrors the original Express + Prisma behaviour and response contracts so the
 * frontend SDK (`/api/v1/...`) keeps working unchanged.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@backend/integrations/supabase/types";

export type AdminClient = SupabaseClient<Database>;
export type CadetRow = Record<string, unknown>;

let adminClientOverride: unknown = null;

export function setAdminClientOverride(override: unknown) {
  adminClientOverride = override;
}

export function resetAdminClientOverride() {
  adminClientOverride = null;
}

/** Loads the privileged client lazily so it never enters a client bundle. */
export async function getAdmin(): Promise<AdminClient> {
  if (adminClientOverride !== null) {
    if (typeof adminClientOverride === "function") {
      return (adminClientOverride as () => AdminClient)();
    }
    if (adminClientOverride instanceof Error) {
      throw adminClientOverride;
    }
    return adminClientOverride as AdminClient;
  }
  const { supabaseAdmin } = await import("@backend/integrations/supabase/client.server");
  return supabaseAdmin;
}

export const CADET_COLUMNS = "*";

/**
 * Masks a sensitive identifier to its last 4 characters (Aadhaar, bank
 * account). Applied to every API response/log output in this layer — full
 * values never leave the server through these mappers.
 */
export function maskSensitiveTail(value: string | null | undefined): string {
  if (!value) return "";
  const compact = String(value).replace(/\s+/g, "");
  if (compact.length <= 4) return compact;
  return `${"•".repeat(Math.min(8, compact.length - 4))}${compact.slice(-4)}`;
}

/** DB row -> CadetRecord shape expected by the frontend. Aadhaar/bank masked. */
export function mapToCadetRecord(row: CadetRow) {
  return {
    id: (row.id as string) || "",
    enrollmentNo: (row.enrollment_no as string) || undefined,
    applicationDate: String(row.application_date || ""),
    fullName: (row.full_name as string) || "",
    gender: (row.gender as "SD" | "SW") || "SD",
    dob: String(row.dob || ""),
    aadhaarNumber: maskSensitiveTail(row.aadhaar_number as string),
    mobile: (row.mobile as string) || "",
    email: (row.email as string) || "",
    bloodGroup: (row.blood_group as string) || "",
    identificationMark: (row.identification_mark as string) || "",
    status:
      (row.status as
        | "Submitted"
        | "Physical Scheduled"
        | "Medical Cleared"
        | "Selected"
        | "Enrolled"
        | "Rejected") || "Submitted",
    officerRemarks: (row.officer_remarks as string) || undefined,
    selectionRank: (row.selection_rank as number) ?? undefined,

    sbuCourse: (row.sbu_course as string) || "",
    sbuDepartment: (row.sbu_department as string) || "",
    sbuRollNo: (row.sbu_roll_no as string) || "",
    sbuYear: (row.sbu_year as string) || "",
    sbuSemester: (row.sbu_semester as string) || "",
    marksPercentage10th: Number(row.marks_percentage_10th) || 0,
    marksPercentage12th: Number(row.marks_percentage_12th) || 0,

    heightCm: Number(row.height_cm) || 0,
    weightKg: Number(row.weight_kg) || 0,
    run1600mTime: (row.run_1600m_time as string) || "",
    pushupsCount: Number(row.pushups_count) || 0,
    hasJuniorCertificate: Boolean(row.has_junior_certificate),
    juniorCertificateNo: (row.junior_certificate_no as string) || undefined,
    sportsLevel:
      (row.sports_level as "None" | "College" | "District" | "State" | "National") || "None",
    sportsDetails: (row.sports_details as string) || undefined,

    presentAddress: (row.present_address as string) || "",
    permanentAddress: (row.permanent_address as string) || "",
    pinCode: (row.pin_code as string) || "",
    bankName: (row.bank_name as string) || "",
    accountNumber: maskSensitiveTail(row.account_number as string),
    ifscCode: (row.ifsc_code as string) || "",
    guardianName: (row.guardian_name as string) || "",
    guardianRelation: (row.guardian_relation as string) || "",
    guardianMobile: (row.guardian_mobile as string) || "",

    fatherName: row.guardian_relation === "Father" ? (row.guardian_name as string) : "",
    motherName: row.guardian_relation === "Mother" ? (row.guardian_name as string) : "",
  };
}

let applicationCounter = Math.floor(Math.random() * 10000);

/** Generate 18-digit Application Number (19 Battalion + YYYYMMDD + 8 digits: 4 rolling seq + 4 entropy) */
export function generate18DigitApplicationNo(): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  applicationCounter = (applicationCounter + 1) % 10000;
  const seq4 = applicationCounter.toString().padStart(4, "0");
  const rand4 = Math.floor(1000 + Math.random() * 9000).toString();
  return `19${dateStr}${seq4}${rand4}`;
}

/** Incoming enrollment payload -> DB row. */
export function buildEnrollmentRow(data: Record<string, unknown>) {
  const id =
    (data.applicationNo as string) ||
    (data.applicationId as string) ||
    generate18DigitApplicationNo();
  return {
    id,
    application_date: new Date().toISOString().slice(0, 10),
    full_name: (data.fullName as string) || "",
    gender: (data.gender as string) || "SD",
    dob: (data.dob as string) || "2000-01-01",
    aadhaar_number: (data.aadhaarNumber as string) || "",
    mobile: (data.mobile as string) || "",
    // Never derive an identifier from the Aadhaar number.
    email: (data.email as string) || "",
    blood_group: (data.bloodGroup as string) || "O+",
    identification_mark: (data.identificationMark as string) || "NIL",
    status: "PENDING_ANO_REVIEW",
    officer_remarks: "Application received and pending ANO review.",
    sbu_course: (data.sbuCourse as string) || "Unknown",
    sbu_department: (data.sbuDepartment as string) || "Sarala Birla University",
    sbu_roll_no: (data.sbuRollNo as string) || "",
    sbu_year: (data.sbuYear as string) || "1st Year",
    sbu_semester: (data.sbuSemester as string) || "1st Sem",
    marks_percentage_10th: Number(data.marksPercentage10th) || 0,
    marks_percentage_12th: Number(data.marksPercentage12th) || 0,
    height_cm: Number(data.heightCm) || 170,
    weight_kg: Number(data.weightKg) || 60,
    run_1600m_time: (data.run1600mTime as string) || "N/A",
    pushups_count: Number(data.pushupsCount) || 0,
    has_junior_certificate: Boolean(data.hasJuniorCertificate),
    junior_certificate_no: (data.juniorCertificateNo as string) || null,
    sports_level: (data.sportsLevel as string) || "None",
    sports_details: (data.sportsDetails as string) || null,
    present_address: (data.presentAddress as string) || "N/A",
    permanent_address:
      (data.permanentAddress as string) || (data.presentAddress as string) || "N/A",
    pin_code: (data.pinCode as string) || "834010",
    bank_name: (data.bankName as string) || "N/A",
    account_number: (data.accountNumber as string) || "N/A",
    ifsc_code: (data.ifscCode as string) || "N/A",
    guardian_name: (data.guardianName as string) || (data.fatherName as string) || "N/A",
    guardian_relation: (data.guardianRelation as string) || "Father",
    guardian_mobile: (data.guardianMobile as string) || (data.mobile as string) || "N/A",
  };
}

export function mapNotification(row: CadetRow) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    priority: row.priority,
    date: new Date(String(row.created_at || "")).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
    }),
    body: row.body,
    read: false,
    actionType: row.action_type || "general",
    actionLabel: row.action_label || "View Details",
  };
}

/** Filters a list of candidate email addresses down to unique deliverable (non-.invalid) emails. */
export function filterDeliverableEmails(values: unknown[]): string[] {
  const unique = new Set<string>();
  for (const val of values) {
    if (typeof val !== "string") continue;
    const trimmed = val.trim();
    const lower = trimmed.toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lower) && !lower.endsWith(".invalid")) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique);
}

/** Standard security headers applied to every JSON API response. */
export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy":
    "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none';",
};

/** HSTS header, only emitted over HTTPS in production. */
export function hstsHeader(maxAgeSeconds = 6 * 30 * 24 * 60 * 60): string {
  return `max-age=${maxAgeSeconds}; includeSubDomains`;
}

/** Builds a JSON API response with standard security headers applied by default. */
export function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
  request?: Request,
) {
  const isSecure = request
    ? request.url.startsWith("https:")
    : process.env.NODE_ENV === "production";
  const responseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    ...SECURITY_HEADERS,
    ...headers,
  };
  if (isSecure) {
    responseHeaders["Strict-Transport-Security"] = hstsHeader();
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders,
  });
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header && header.startsWith("Bearer ")) {
    return header.substring(7);
  }
  const cookieHeader = request.headers.get("cookie");
  if (cookieHeader) {
    const match = cookieHeader.match(/(?:^|;\s*)ncc_session=([^;]+)/);
    if (match) return match[1];
  }
  return null;
}

/** Returns a strictly minimized record for public tracking, stripping all PII. */
export function maskPublicRecord(record: ReturnType<typeof mapToCadetRecord>) {
  return {
    id: record.id,
    fullName: record.fullName,
    enrollmentNo: record.enrollmentNo || undefined,
    status: record.status,
    applicationDate: record.applicationDate,
    officerRemarks: record.officerRemarks || undefined,
    selectionRank: record.selectionRank ?? undefined,
    sbuCourse: record.sbuCourse || "",
    sbuDepartment: record.sbuDepartment || "",
  };
}

/** Escapes special characters to prevent PostgREST filter injection. */
export function sanitizePostgrestQuery(input: string): string {
  return input.replace(/[%,.()\\]/g, "");
}

export type UserRole =
  "SUPER_ADMIN" | "ADMIN" | "CTO" | "PI_STAFF" | "INSTRUCTOR" | "CADET" | "VIEW_ONLY";

export function isRoleAuthorized(userRole: string | undefined, allowedRoles: UserRole[]): boolean {
  if (!userRole) return false;
  if (userRole === "SUPER_ADMIN" || userRole === "ADMIN" || userRole === "officer") return true;
  return allowedRoles.includes(userRole as UserRole);
}

// ── Leaves, discipline & cadet parade attendance (Supabase-backed) ──────────
// Replaces the former in-memory arrays: records survive restarts and are
// shared across instances. Tables: public.leaves, public.discipline_records,
// public.cadet_attendance (migration 20261218120000_elite_hardening.sql).
// RLS is deny-by-default; these run through the service-role client behind
// authenticated routes that enforce ownership/officer access.

export interface LeaveRecord {
  id: string;
  cadetId: string;
  cadetName: string;
  category: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: "Pending" | "Approved" | "Rejected";
  appliedOn: string;
  officerRemarks?: string;
  officerName?: string;
}

export interface DisciplineRecord {
  id: string;
  cadetId: string;
  cadetName: string;
  type: "Appreciation" | "Reward" | "Warning" | "Punishment";
  title: string;
  date: string;
  remarks: string;
  officerName: string;
}

export type AttendanceStatus = "present" | "absent" | "leave";

export interface CadetAttendanceRecord {
  id: string;
  cadetId: string;
  date: string;
  session: string;
  status: AttendanceStatus;
  remarks: string;
  markedBy: string;
}

interface DbQuery {
  select: (cols?: string) => DbQuery;
  eq: (col: string, value: unknown) => DbQuery;
  order: (col: string, opts?: { ascending: boolean }) => DbQuery;
  insert: (values: unknown) => DbQuery;
  update: (values: unknown) => DbQuery;
  upsert: (values: unknown, opts?: { onConflict: string }) => DbQuery;
  single: () => Promise<{
    data: Record<string, unknown> | null;
    error: { message: string } | null;
  }>;
  maybeSingle: () => Promise<{
    data: Record<string, unknown> | null;
    error: { message: string } | null;
  }>;
}

async function dbTable(name: string): Promise<DbQuery> {
  const admin = await getAdmin();
  const table = (admin as unknown as { from: (table: string) => DbQuery }).from(name);
  // Supabase query builders are thenable: returning one directly from this
  // async function would let Promise resolution assimilate (execute) it, so
  // `await dbTable(...)` would yield { data, error } instead of the builder
  // and `.select` would not exist. Delegate through a non-thenable wrapper;
  // chained calls return the real builder, which runList()/single() await.
  return {
    select: (cols?: string) => table.select(cols),
    eq: (col: string, value: unknown) => table.eq(col, value),
    order: (col: string, opts?: { ascending: boolean }) => table.order(col, opts),
    insert: (values: unknown) => table.insert(values),
    update: (values: unknown) => table.update(values),
    upsert: (values: unknown, opts?: { onConflict: string }) => table.upsert(values, opts),
    single: () => table.single(),
    maybeSingle: () => table.maybeSingle(),
  };
}

async function runList(query: DbQuery): Promise<Record<string, unknown>[]> {
  const { data, error } = await (query as unknown as Promise<{
    data: Record<string, unknown>[] | null;
    error: { message: string } | null;
  }>);
  if (error) throw new Error(error.message);
  return data ?? [];
}

/**
 * Resolves which cadet's records a request may touch. Fail-closed: a cadet
 * session without a linked cadetId gets no scope at all (never "all cadets"),
 * and a cadet asking for someone else's records is denied.
 */
export function resolveCadetScope(input: {
  officer: boolean;
  ownCadetId?: string | null;
  requestedCadetId?: string | null;
}): { ok: boolean; cadetId?: string; status?: number; error?: string } {
  const requested = input.requestedCadetId?.trim() || undefined;
  if (input.officer) return { ok: true, cadetId: requested };
  const own = input.ownCadetId?.trim() || undefined;
  if (!own) {
    return { ok: false, status: 403, error: "Session is not linked to a cadet record." };
  }
  if (requested && requested !== own) {
    return { ok: false, status: 403, error: "Access denied" };
  }
  return { ok: true, cadetId: own };
}

function mapLeave(row: Record<string, unknown>): LeaveRecord {
  return {
    id: String(row.id ?? ""),
    cadetId: String(row.cadet_enrollment_id ?? ""),
    cadetName: String(row.cadet_name ?? ""),
    category: String(row.category ?? "General"),
    startDate: String(row.start_date ?? ""),
    endDate: String(row.end_date ?? ""),
    reason: String(row.reason ?? ""),
    status: (row.status as LeaveRecord["status"]) || "Pending",
    appliedOn: String(row.created_at ?? "").slice(0, 10),
    officerRemarks: (row.officer_remarks as string) || undefined,
    officerName: (row.officer_name as string) || undefined,
  };
}

/** Officer (cadetId undefined) sees all; cadet scope must pass a cadetId. */
export async function listLeaves(cadetId?: string | null): Promise<LeaveRecord[]> {
  let query = (await dbTable("leaves")).select("*").order("created_at", { ascending: false });
  if (cadetId) query = query.eq("cadet_enrollment_id", cadetId);
  return (await runList(query)).map(mapLeave);
}

export async function createLeave(input: {
  cadetId: string;
  cadetName?: string;
  category?: string;
  startDate: string;
  endDate: string;
  reason?: string;
}): Promise<LeaveRecord> {
  if (!input.cadetId?.trim()) throw new Error("Cadet ID is required.");
  const { data, error } = await (
    await dbTable("leaves")
  )
    .insert({
      cadet_enrollment_id: input.cadetId.trim(),
      cadet_name: input.cadetName || "",
      category: input.category || "General",
      start_date: input.startDate,
      end_date: input.endDate,
      reason: input.reason || "",
      status: "Pending",
    })
    .select("*")
    .single();
  if (error || !data) throw new Error(error?.message || "Failed to create leave.");
  return mapLeave(data);
}

export async function updateLeaveStatus(
  id: string,
  status: "Approved" | "Rejected",
  remarks: string,
  officerName: string,
  decidedBy?: string,
): Promise<LeaveRecord | null> {
  const { data, error } = await (
    await dbTable("leaves")
  )
    .update({
      status,
      officer_remarks: remarks,
      officer_name: officerName,
      decided_by: decidedBy || officerName,
      decided_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapLeave(data) : null;
}

function mapDiscipline(row: Record<string, unknown>): DisciplineRecord {
  return {
    id: String(row.id ?? ""),
    cadetId: String(row.cadet_enrollment_id ?? ""),
    cadetName: String(row.cadet_name ?? ""),
    type: (row.type as DisciplineRecord["type"]) || "Appreciation",
    title: String(row.title ?? ""),
    date: String(row.record_date ?? ""),
    remarks: String(row.remarks ?? ""),
    officerName: String(row.officer_name ?? ""),
  };
}

export async function listDiscipline(cadetId?: string | null): Promise<DisciplineRecord[]> {
  let query = (await dbTable("discipline_records"))
    .select("*")
    .order("record_date", { ascending: false });
  if (cadetId) query = query.eq("cadet_enrollment_id", cadetId);
  return (await runList(query)).map(mapDiscipline);
}

export async function createDiscipline(input: {
  cadetId: string;
  cadetName?: string;
  type: DisciplineRecord["type"];
  title: string;
  date: string;
  remarks?: string;
  officerName: string;
  recordedBy?: string;
}): Promise<DisciplineRecord> {
  if (!input.cadetId?.trim()) throw new Error("Cadet ID is required.");
  const { data, error } = await (
    await dbTable("discipline_records")
  )
    .insert({
      cadet_enrollment_id: input.cadetId.trim(),
      cadet_name: input.cadetName || "",
      type: input.type,
      title: input.title,
      record_date: input.date,
      remarks: input.remarks || "",
      officer_name: input.officerName,
      recorded_by: input.recordedBy || input.officerName,
    })
    .select("*")
    .single();
  if (error || !data) throw new Error(error?.message || "Failed to create discipline record.");
  return mapDiscipline(data);
}

function mapAttendance(row: Record<string, unknown>): CadetAttendanceRecord {
  return {
    id: String(row.id ?? ""),
    cadetId: String(row.cadet_enrollment_id ?? ""),
    date: String(row.attendance_date ?? ""),
    session: String(row.session ?? "parade"),
    status: (row.status as AttendanceStatus) || "absent",
    remarks: String(row.remarks ?? ""),
    markedBy: String(row.marked_by ?? ""),
  };
}

export async function listCadetAttendance(input: {
  cadetId?: string | null;
  date?: string | null;
}): Promise<CadetAttendanceRecord[]> {
  let query = (await dbTable("cadet_attendance"))
    .select("*")
    .order("attendance_date", { ascending: false });
  if (input.cadetId) query = query.eq("cadet_enrollment_id", input.cadetId);
  if (input.date) query = query.eq("attendance_date", input.date);
  return (await runList(query)).map(mapAttendance);
}

/** Officer marks (or re-marks) a session; unique cadet+date+session upserts. */
export async function markCadetAttendance(input: {
  date: string;
  session?: string;
  markedBy: string;
  entries: Array<{ cadetId: string; status: AttendanceStatus; remarks?: string }>;
}): Promise<CadetAttendanceRecord[]> {
  if (!input.markedBy?.trim()) throw new Error("markedBy is required.");
  if (!input.entries.length) throw new Error("At least one attendance entry is required.");
  const rows = input.entries.map((entry) => {
    if (!entry.cadetId?.trim()) throw new Error("Cadet ID is required for every entry.");
    return {
      cadet_enrollment_id: entry.cadetId.trim(),
      attendance_date: input.date,
      session: input.session || "parade",
      status: entry.status,
      remarks: entry.remarks || "",
      marked_by: input.markedBy,
      updated_at: new Date().toISOString(),
    };
  });
  const query = (await dbTable("cadet_attendance"))
    .upsert(rows, { onConflict: "cadet_enrollment_id,attendance_date,session" })
    .select("*");
  return (await runList(query)).map(mapAttendance);
}

/** Honest summary from real marks only; empty input yields zeros, not defaults. */
export function summarizeAttendance(records: CadetAttendanceRecord[]) {
  const present = records.filter((r) => r.status === "present").length;
  const absent = records.filter((r) => r.status === "absent").length;
  const leave = records.filter((r) => r.status === "leave").length;
  const total = records.length;
  return {
    total,
    present,
    absent,
    leave,
    percentage: total ? Math.round((present / total) * 1000) / 10 : 0,
  };
}

export { mapCadet } from "./cadet-registry.server.ts";
