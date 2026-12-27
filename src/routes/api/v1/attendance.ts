import { createFileRoute } from "@tanstack/react-router";
import {
  json,
  listCadetAttendance,
  markCadetAttendance,
  resolveCadetScope,
  summarizeAttendance,
  type AttendanceStatus,
} from "@backend/lib/ncc-db";
import { extractClientIp, isValidIsoDate } from "@backend/lib/validation.schemas";

/**
 * Cadet parade attendance.
 * GET  — officer: unit view (optional ?cadetId=&date=&session=); cadet: own only,
 *        fail-closed when the session is not linked to a cadet record.
 * POST — officer only. Body: { date, session?, entries: [{cadetId, status,
 *        remarks?}] } with status present|absent|leave. Re-marking the same
 *        cadet+date+session upserts.
 */
const STATUSES: AttendanceStatus[] = ["present", "absent", "leave"];

export const Route = createFileRoute("/api/v1/attendance")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { requireOfficer, requireCadetSession } =
          await import("@backend/lib/cadet-registry.server");
        const url = new URL(request.url);
        const requestedCadetId = url.searchParams.get("cadetId")?.trim() || undefined;
        const date = url.searchParams.get("date")?.trim() || undefined;
        const sessionFilter = url.searchParams.get("session")?.trim() || undefined;
        if (date && !isValidIsoDate(date)) {
          return json({ success: false, error: "date must be a valid YYYY-MM-DD value." }, 400);
        }

        const officerGate = await requireOfficer(request);
        if (officerGate.ok) {
          try {
            let records = await listCadetAttendance({ cadetId: requestedCadetId, date });
            if (sessionFilter) {
              const target = sessionFilter.toLowerCase();
              records = records.filter((r) => r.session.toLowerCase() === target);
            }
            return json({
              success: true,
              data: { records, count: records.length, summary: summarizeAttendance(records) },
            });
          } catch {
            return json({ success: false, error: "Failed to load attendance." }, 500);
          }
        }

        const cadetGate = await requireCadetSession(request);
        if (!cadetGate.ok) {
          return json({ success: false, error: "Authentication required" }, 401);
        }
        const scope = resolveCadetScope({
          officer: false,
          ownCadetId: cadetGate.cadetId,
          requestedCadetId,
        });
        if (!scope.ok || !scope.cadetId) {
          return json(
            { success: false, error: scope.error ?? "Access denied" },
            scope.status ?? 403,
          );
        }
        try {
          let records = await listCadetAttendance({ cadetId: scope.cadetId, date });
          if (sessionFilter) {
            const target = sessionFilter.toLowerCase();
            records = records.filter((r) => r.session.toLowerCase() === target);
          }
          return json({
            success: true,
            data: { records, count: records.length, summary: summarizeAttendance(records) },
          });
        } catch {
          return json({ success: false, error: "Failed to load attendance." }, 500);
        }
      },

      POST: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const date = typeof body.date === "string" ? body.date : "";
        const session =
          typeof body.session === "string" && body.session.trim()
            ? body.session.trim().slice(0, 40)
            : "parade";
        const rawEntries = Array.isArray(body.entries) ? body.entries : [];

        if (!isValidIsoDate(date)) {
          return json({ success: false, error: "Valid date (YYYY-MM-DD) is required." }, 400);
        }
        if (rawEntries.length === 0 || rawEntries.length > 500) {
          return json(
            { success: false, error: "entries must contain 1–500 attendance marks." },
            400,
          );
        }
        const entries: Array<{ cadetId: string; status: AttendanceStatus; remarks?: string }> = [];
        for (const raw of rawEntries) {
          const entry = raw as Record<string, unknown>;
          const cadetId = typeof entry.cadetId === "string" ? entry.cadetId.trim() : "";
          const status = typeof entry.status === "string" ? entry.status : "";
          if (!cadetId || cadetId.length > 50 || !STATUSES.includes(status as AttendanceStatus)) {
            return json(
              {
                success: false,
                error: "Each entry needs cadetId and status present|absent|leave.",
              },
              400,
            );
          }
          entries.push({
            cadetId,
            status: status as AttendanceStatus,
            remarks: typeof entry.remarks === "string" ? entry.remarks.slice(0, 500) : "",
          });
        }

        try {
          const records = await markCadetAttendance({
            date,
            session,
            markedBy: gate.actorId || gate.officerName || "officer",
            entries,
          });
          const { logAuditEvent } = await import("@backend/lib/audit-log.server");
          const audit = await logAuditEvent({
            actor: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            action: "attendance_mark",
            target: `attendance:${date}:${session}`,
            ip: extractClientIp(request),
            metadata: { date, session, count: records.length },
          });
          if (!audit.ok) console.error("[attendance] audit write failed:", audit.error);
          return json({ success: true, data: { records, count: records.length } }, 201);
        } catch {
          return json({ success: false, error: "Failed to mark attendance." }, 500);
        }
      },
    },
  },
});
