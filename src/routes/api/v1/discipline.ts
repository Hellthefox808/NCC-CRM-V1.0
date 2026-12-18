import { createFileRoute } from "@tanstack/react-router";
import {
  createDiscipline,
  json,
  listDiscipline,
  resolveCadetScope,
  type DisciplineRecord,
} from "@backend/lib/ncc-db";
import { extractClientIp } from "@backend/lib/validation.schemas";

const ALLOWED_DISCIPLINE_TYPES = ["Appreciation", "Reward", "Warning", "Punishment"] as const;

export const Route = createFileRoute("/api/v1/discipline")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { requireOfficer, requireCadetSession } =
          await import("@backend/lib/cadet-registry.server");
        const requestedCadetId =
          new URL(request.url).searchParams.get("cadetId")?.trim() || undefined;

        const officerGate = await requireOfficer(request);
        if (officerGate.ok) {
          try {
            const records = await listDiscipline(requestedCadetId);
            return json({ success: true, data: { records, count: records.length } });
          } catch {
            return json({ success: false, error: "Failed to load discipline records." }, 500);
          }
        }

        const cadetGate = await requireCadetSession(request);
        if (!cadetGate.ok) {
          return json({ success: false, error: "Authentication required" }, 401);
        }
        // Fail closed: unlinked cadet session (cadetId null) sees nothing —
        // previously this fell through to the full unit list.
        const scope = resolveCadetScope({
          officer: false,
          ownCadetId: cadetGate.cadetId || cadetGate.enrollmentId,
          requestedCadetId,
        });
        if (!scope.ok) {
          if (requestedCadetId && scope.status === 403 && cadetGate.cadetId) {
            const { recordSecurityEvent } = await import("@backend/services/ids/ids.service");
            recordSecurityEvent({
              eventType: "IDOR_ATTEMPT",
              actorId: cadetGate.cadetId,
              actorIp: extractClientIp(request),
              details: { target: requestedCadetId, resource: "discipline" },
            });
          }
          return json({ success: false, error: scope.error }, scope.status ?? 403);
        }
        try {
          const records = await listDiscipline(scope.cadetId);
          return json({ success: true, data: { records, count: records.length } });
        } catch {
          return json({ success: false, error: "Failed to load discipline records." }, 500);
        }
      },

      POST: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const cadetId = typeof body.cadetId === "string" ? body.cadetId.trim() : "";
        const title = typeof body.title === "string" ? body.title.trim() : "";
        const rawType = typeof body.type === "string" ? body.type.trim() : "Appreciation";
        const remarks = typeof body.remarks === "string" ? body.remarks.trim() : "";
        const rawDate = typeof body.date === "string" ? body.date.trim() : "";
        const cadetName = typeof body.cadetName === "string" ? body.cadetName.trim() : "";

        if (!cadetId || !title) {
          return json({ success: false, error: "Cadet ID and title are required." }, 400);
        }
        if (cadetId.length > 50 || title.length > 200 || remarks.length > 1000) {
          return json(
            { success: false, error: "Input exceeds maximum permitted field length." },
            400,
          );
        }
        if (!ALLOWED_DISCIPLINE_TYPES.includes(rawType as DisciplineRecord["type"])) {
          return json({ success: false, error: "Invalid discipline record type." }, 400);
        }
        const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
          ? rawDate
          : new Date().toISOString().split("T")[0];

        try {
          const record = await createDiscipline({
            cadetId,
            cadetName: cadetName.slice(0, 100),
            type: rawType as DisciplineRecord["type"],
            title,
            date,
            remarks,
            officerName: gate.officerName || "Officer",
            recordedBy: gate.actorId,
          });
          const { logAuditEvent } = await import("@backend/lib/audit-log.server");
          const audit = await logAuditEvent({
            actor: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            action: "discipline_create",
            target: `discipline:${record.id}`,
            ip: extractClientIp(request),
            metadata: { cadetId, type: record.type },
          });
          if (!audit.ok) console.error("[discipline] audit write failed:", audit.error);
          return json({ success: true, data: { record } }, 201);
        } catch {
          return json({ success: false, error: "Failed to create discipline record." }, 500);
        }
      },
    },
  },
});
