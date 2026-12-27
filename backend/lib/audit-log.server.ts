/**
 * Structured security audit logging for the NCC portal.
 *
 * Records security-sensitive events through configured transports (JSON
 * stdout, external log management) and the `audit_logs` database table.
 *
 * RULES:
 *   - NEVER log passwords, OTP codes, or raw session tokens.
 *   - NEVER log Aadhaar numbers, bank account numbers, or other PII.
 *     Metadata is sanitised here as a backstop (sensitive keys dropped,
 *     long digit runs masked), but callers must not pass PII in the first
 *     place.
 *   - Writes are AWAITED. Callers get `{ ok }` back and must surface
 *     failures (log + response flag) instead of silently dropping events.
 *
 * Call sites for register access (Worker A / coordinator): cadet register
 * list/read routes and export routes should await
 * `auditRegisterAccess({ actorId: gate.actorId, actorRole: gate.role, ... })`
 * before returning data.
 */

import { getAdmin } from "@backend/lib/ncc-db";

export type AuditAction =
  | "login_success"
  | "login_failure"
  | "logout"
  | "session_expired"
  | "password_reset"
  | "otp_issued"
  | "otp_verified"
  | "otp_failed"
  | "enrollment_submit"
  | "enrollment_status_change"
  | "cadet_modified"
  | "onboarding_step_updated"
  | "onboarding_batch_updated"
  | "onboarding_completed"
  | "notification_broadcast"
  | "roster_sync"
  | "export_data"
  | "register_read"
  | "register_export"
  | "leave_create"
  | "leave_decision"
  | "discipline_create"
  | "attendance_mark"
  | "activity_create"
  | "photo_upload";

export interface AuditEvent {
  /** Real actor id (session email / enrollment id), never a display label alone. */
  actor: string;
  actorRole?: string;
  action: AuditAction;
  target: string;
  ip?: string;
  metadata?: Record<string, unknown>;
}

export interface StructuredAuditEntry {
  level: "audit";
  ts: string;
  actor: string;
  actorRole?: string;
  action: AuditAction;
  target: string;
  ip: string;
  meta?: Record<string, unknown>;
}

export type AuditLogTransport = (entry: StructuredAuditEntry) => void | Promise<void>;

const SENSITIVE_KEY =
  /(aadhaar|bank|account_?number|password|otp|token|secret|ifsc|mobile|phone|dob|address)/i;

/** Drops sensitive keys and masks long digit runs in string values. */
export function sanitizeAuditMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (SENSITIVE_KEY.test(key)) continue;
    if (typeof value === "string") {
      clean[key] = value.replace(/\d{9,}/g, (digits) => `••••${digits.slice(-4)}`);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      clean[key] = sanitizeAuditMetadata(value as Record<string, unknown>);
    } else {
      clean[key] = value;
    }
  }
  return Object.keys(clean).length ? clean : undefined;
}

const defaultConsoleTransport: AuditLogTransport = (entry: StructuredAuditEntry) => {
  const formatted = JSON.stringify(entry) + "\n";
  if (typeof process !== "undefined" && process.stdout?.write) {
    process.stdout.write(formatted);
  } else {
    console.log(JSON.stringify(entry));
  }
};

let activeTransports: AuditLogTransport[] = [defaultConsoleTransport];

export function addAuditTransport(transport: AuditLogTransport): void {
  activeTransports.push(transport);
}

export function resetAuditTransports(customTransports?: AuditLogTransport[]): void {
  activeTransports = customTransports ? [...customTransports] : [defaultConsoleTransport];
}

/** Emits to all transports, awaiting async ones; failures are reported, not hidden. */
export async function emitAuditLog(
  entry: StructuredAuditEntry,
): Promise<{ ok: boolean; errors: string[] }> {
  const errors: string[] = [];
  for (const transport of activeTransports) {
    try {
      await transport(entry);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(message);
      console.error("[audit-log] Transport error:", message);
    }
  }
  return { ok: errors.length === 0, errors };
}

export interface AuditResult {
  ok: boolean;
  /** True when persisted without actor_role (pre-migration schema). */
  degraded?: boolean;
  error?: string;
}

/**
 * Logs an audit event and AWAITS persistence. Returns a result the caller
 * must check: on `ok: false`, surface it (server log at minimum; do not
 * claim the action was audited).
 */
export async function logAuditEvent(event: AuditEvent): Promise<AuditResult> {
  const timestamp = new Date().toISOString();
  const metadata = sanitizeAuditMetadata(event.metadata);

  const logEntry: StructuredAuditEntry = {
    level: "audit",
    ts: timestamp,
    actor: event.actor,
    ...(event.actorRole ? { actorRole: event.actorRole } : {}),
    action: event.action,
    target: event.target,
    ip: event.ip || "unknown",
    ...(metadata ? { meta: metadata } : {}),
  };

  const transport = await emitAuditLog(logEntry);
  const persisted = await persistAuditEvent({ ...event, metadata }, timestamp);
  if (!persisted.ok) {
    console.error("[audit-log] Failed to persist audit event:", persisted.error);
  }
  return {
    ok: transport.ok && persisted.ok,
    degraded: persisted.degraded,
    error: persisted.error || transport.errors[0],
  };
}

export async function recordAuditLog(params: {
  actorId?: string;
  actor?: string;
  actorRole?: string;
  action: string;
  target: string;
  details?: string;
  metadata?: Record<string, unknown>;
  ip?: string;
}): Promise<AuditResult> {
  return logAuditEvent({
    actor: params.actorId || params.actor || "system",
    actorRole: params.actorRole,
    action: params.action as AuditAction,
    target: params.target,
    ip: params.ip,
    metadata: {
      ...(params.details ? { details: params.details } : {}),
      ...(params.metadata || {}),
    },
  });
}

/**
 * Audit helper for cadet-register reads/exports. Register routes (Worker A)
 * and export routes must await this before returning register data; if it
 * returns `ok: false`, log loudly and consider failing the export.
 */
export async function auditRegisterAccess(params: {
  actorId: string;
  actorRole?: string;
  kind: "read" | "export";
  target: string;
  ip?: string;
  recordCount?: number;
}): Promise<AuditResult> {
  return logAuditEvent({
    actor: params.actorId,
    actorRole: params.actorRole,
    action: params.kind === "export" ? "register_export" : "register_read",
    target: params.target,
    ip: params.ip,
    metadata: params.recordCount !== undefined ? { recordCount: params.recordCount } : undefined,
  });
}

async function persistAuditEvent(
  event: AuditEvent,
  timestamp: string,
): Promise<{ ok: boolean; degraded?: boolean; error?: string }> {
  try {
    const admin = await getAdmin();
    const base = {
      actor: event.actor,
      action: event.action,
      target: event.target,
      ip: event.ip || "unknown",
      // jsonb column: pass the object itself, never a JSON string of it.
      metadata: event.metadata ?? null,
      created_at: timestamp,
    };
    const db = admin as unknown as {
      from: (table: string) => {
        insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
      };
    };
    const withRole = await db
      .from("audit_logs")
      .insert({ ...base, actor_role: event.actorRole ?? null });
    if (!withRole.error) return { ok: true };
    // Pre-migration schema (no actor_role column): retry legacy shape and
    // report degraded so the gap is visible until the migration is applied.
    const legacy = await db.from("audit_logs").insert(base);
    if (!legacy.error) return { ok: true, degraded: true };
    return { ok: false, error: legacy.error.message };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
