import { createFileRoute } from "@tanstack/react-router";
import { json, listCadetAttendance, resolveCadetScope } from "@backend/lib/ncc-db";
import { buildCsvDocument } from "@backend/lib/csv";
import { extractClientIp, isValidIsoDate } from "@backend/lib/validation.schemas";

const ATTENDANCE_CSV_HEADERS = [
  "S.No",
  "Cadet ID",
  "Attendance Date",
  "Session",
  "Status",
  "Remarks",
  "Marked By",
];

/**
 * Filtered parade-attendance CSV export.
 * GET ?date=YYYY-MM-DD&session=...&cadetId=...
 * - Officer: exports full unit or filtered rows (audited as attendance_export).
 * - Cadet: scoped strictly to own enrollment ID (fail-closed 403 on IDOR).
 */
export const Route = createFileRoute("/api/v1/attendance/export")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { requireOfficer, requireCadetSession } =
          await import("@backend/lib/cadet-registry.server");
        const url = new URL(request.url);
        const requestedCadetId = url.searchParams.get("cadetId")?.trim() || undefined;
        const date = url.searchParams.get("date")?.trim() || undefined;
        const session = url.searchParams.get("session")?.trim() || undefined;

        if (date && !isValidIsoDate(date)) {
          return json({ success: false, error: "date must be a valid YYYY-MM-DD value." }, 400);
        }

        const officerGate = await requireOfficer(request);
        let scopedCadetId = requestedCadetId;
        let actorId = officerGate.actorId || officerGate.officerName || "officer";
        let actorRole = officerGate.role;

        if (!officerGate.ok) {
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
          scopedCadetId = scope.cadetId;
          actorId = cadetGate.actorId || scope.cadetId;
          actorRole = cadetGate.role;
        }

        try {
          let records = await listCadetAttendance({ cadetId: scopedCadetId, date });
          if (session) {
            const targetSession = session.toLowerCase();
            records = records.filter((r) => r.session.toLowerCase() === targetSession);
          }

          const rows = records.map((r, idx) => ({
            "S.No": idx + 1,
            "Cadet ID": r.cadetId,
            "Attendance Date": r.date,
            Session: r.session,
            Status: r.status.toUpperCase(),
            Remarks: r.remarks || "",
            "Marked By": r.markedBy,
          }));

          const csvContent = buildCsvDocument(rows, ATTENDANCE_CSV_HEADERS);

          const { auditRegisterAccess } = await import("@backend/lib/audit-log.server");
          const audit = await auditRegisterAccess({
            actorId,
            actorRole,
            kind: "export",
            target: `cadet_attendance_csv:${date || "all"}:${session || "all"}`,
            ip: extractClientIp(request),
            recordCount: rows.length,
          });
          if (!audit.ok) {
            console.error("[attendance/export] audit failed:", audit.error);
            return json({ success: false, error: "Attendance export could not be audited." }, 500);
          }

          const filename = `NCC_19JHR_BN_Attendance${date ? `_${date}` : ""}.csv`;
          return new Response(csvContent, {
            headers: {
              "Cache-Control": "private, no-store",
              "Content-Disposition": `attachment; filename="${filename}"`,
              "Content-Type": "text/csv; charset=utf-8",
            },
          });
        } catch {
          return json({ success: false, error: "Failed to export attendance." }, 500);
        }
      },
    },
  },
});
