import { createFileRoute } from "@tanstack/react-router";
import {
  createLeave,
  json,
  listLeaves,
  resolveCadetScope,
  updateLeaveStatus,
} from "@backend/lib/ncc-db";
import { extractClientIp } from "@backend/lib/validation.schemas";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export const Route = createFileRoute("/api/v1/leaves")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { requireOfficer, requireCadetSession } =
          await import("@backend/lib/cadet-registry.server");
        const requestedCadetId = new URL(request.url).searchParams.get("cadetId") || undefined;

        const officerGate = await requireOfficer(request);
        if (officerGate.ok) {
          try {
            const leaves = await listLeaves(requestedCadetId);
            return json({ success: true, data: { leaves, count: leaves.length } });
          } catch {
            return json({ success: false, error: "Failed to load leave records." }, 500);
          }
        }

        const cadetGate = await requireCadetSession(request);
        if (!cadetGate.ok) {
          return json({ success: false, error: "Authentication required" }, 401);
        }
        // Fail closed: unlinked cadet session (cadetId null) sees nothing.
        const scope = resolveCadetScope({
          officer: false,
          ownCadetId: cadetGate.cadetId,
          requestedCadetId,
        });
        if (!scope.ok) {
          if (requestedCadetId && cadetGate.cadetId && requestedCadetId !== cadetGate.cadetId) {
            const { recordSecurityEvent } = await import("@backend/services/ids/ids.service");
            recordSecurityEvent({
              eventType: "IDOR_ATTEMPT",
              actorId: cadetGate.cadetId,
              actorIp: extractClientIp(request),
              details: { target: requestedCadetId, resource: "leaves" },
            });
          }
          return json({ success: false, error: scope.error }, scope.status ?? 403);
        }
        try {
          const leaves = await listLeaves(scope.cadetId);
          return json({ success: true, data: { leaves, count: leaves.length } });
        } catch {
          return json({ success: false, error: "Failed to load leave records." }, 500);
        }
      },

      POST: async ({ request }) => {
        const { requireCadetSession, requireOfficer } =
          await import("@backend/lib/cadet-registry.server");
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const startDate = typeof body.startDate === "string" ? body.startDate : "";
        const endDate = typeof body.endDate === "string" ? body.endDate : "";
        const requestedCadetId = typeof body.cadetId === "string" ? body.cadetId : "";

        if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || endDate < startDate) {
          return json(
            { success: false, error: "Valid start date and end date are required." },
            400,
          );
        }

        const officerGate = await requireOfficer(request);
        let cadetId = requestedCadetId;
        let actorId = officerGate.actorId;
        let actorRole = officerGate.role;
        if (!officerGate.ok) {
          const cadetGate = await requireCadetSession(request);
          if (!cadetGate.ok) {
            return json({ success: false, error: "Authentication required" }, 401);
          }
          const scope = resolveCadetScope({
            officer: false,
            ownCadetId: cadetGate.cadetId,
            requestedCadetId: requestedCadetId || undefined,
          });
          if (!scope.ok || !scope.cadetId) {
            return json({ success: false, error: scope.error ?? "Access denied" }, 403);
          }
          cadetId = scope.cadetId;
          actorId = cadetGate.actorId;
          actorRole = cadetGate.role;
        }
        if (!cadetId) {
          return json({ success: false, error: "Cadet ID is required." }, 400);
        }

        try {
          const leave = await createLeave({
            cadetId,
            cadetName: typeof body.cadetName === "string" ? body.cadetName.slice(0, 100) : "",
            category: typeof body.category === "string" ? body.category.slice(0, 60) : "General",
            startDate,
            endDate,
            reason: typeof body.reason === "string" ? body.reason.slice(0, 1000) : "",
          });
          const { logAuditEvent } = await import("@backend/lib/audit-log.server");
          const audit = await logAuditEvent({
            actor: actorId || cadetId,
            actorRole,
            action: "leave_create",
            target: `leave:${leave.id}`,
            ip: extractClientIp(request),
            metadata: { cadetId, startDate, endDate },
          });
          if (!audit.ok) console.error("[leaves] audit write failed:", audit.error);
          return json({ success: true, data: { leave } }, 201);
        } catch {
          return json({ success: false, error: "Failed to submit leave application." }, 500);
        }
      },

      PATCH: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const body = (await request.json().catch(() => ({}))) as {
          id?: string;
          status?: string;
          remarks?: string;
        };
        if (!body.id || (body.status !== "Approved" && body.status !== "Rejected")) {
          return json(
            { success: false, error: "Leave ID and status (Approved|Rejected) are required." },
            400,
          );
        }
        try {
          // Officer identity comes from the session, never the request body.
          const updated = await updateLeaveStatus(
            body.id,
            body.status,
            (body.remarks || "Updated by ANO Office").slice(0, 1000),
            gate.officerName || "Officer",
            gate.actorId,
          );
          if (!updated) {
            return json({ success: false, error: "Leave record not found." }, 404);
          }
          const { logAuditEvent } = await import("@backend/lib/audit-log.server");
          const audit = await logAuditEvent({
            actor: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            action: "leave_decision",
            target: `leave:${updated.id}`,
            ip: extractClientIp(request),
            metadata: { cadetId: updated.cadetId, status: body.status },
          });
          if (!audit.ok) console.error("[leaves] audit write failed:", audit.error);
          return json({ success: true, data: { leave: updated } });
        } catch {
          return json({ success: false, error: "Failed to update leave record." }, 500);
        }
      },
    },
  },
});
