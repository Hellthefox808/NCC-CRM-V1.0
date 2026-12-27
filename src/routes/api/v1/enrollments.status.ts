import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json, mapToCadetRecord } from "@backend/lib/ncc-db";
import { invalidateCachePrefix } from "@backend/lib/cache.server";
import { recordAuditLog } from "@backend/lib/audit-log.server";

// Note: "APPROVED" is intentionally excluded here so generic status edits
// cannot bypass activation-token provisioning in POST /api/v1/ano/applications/$id/approve.
const VALID_CADET_STATUSES = new Set([
  "Submitted",
  "Physical Scheduled",
  "Medical Cleared",
  "Selected",
  "Enrolled",
  "Rejected",
]);

export const Route = createFileRoute("/api/v1/enrollments/status")({
  server: {
    handlers: {
      PATCH: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const rawBody = await request.json().catch(() => ({}));
        const { boundedJsonObjectSchema, validateRequestBody } =
          await import("@backend/lib/validation.schemas");
        const validation = validateRequestBody(boundedJsonObjectSchema, rawBody, "status update");
        if (!validation.success) {
          return json({ success: false, error: validation.error, code: "VALIDATION_FAILED" }, 400);
        }
        const { id, status, remarks, enrollmentNo } = validation.data as Record<string, unknown>;

        if (!id || typeof id !== "string") {
          return json({ success: false, error: "Enrollment id is required." }, 400);
        }

        if (
          status !== undefined &&
          (typeof status !== "string" || !VALID_CADET_STATUSES.has(status))
        ) {
          return json(
            {
              success: false,
              error: `Invalid status. Permitted values: ${Array.from(VALID_CADET_STATUSES).join(", ")}`,
              code: "INVALID_STATUS",
            },
            400,
          );
        }

        try {
          const admin = await getAdmin();
          const patch: {
            status?: string;
            officer_remarks?: string | null;
            enrollment_no?: string | null;
          } = {};
          if (typeof status === "string") patch.status = status;
          if (remarks !== undefined)
            patch.officer_remarks = typeof remarks === "string" ? remarks : null;
          if (enrollmentNo !== undefined)
            patch.enrollment_no = typeof enrollmentNo === "string" ? enrollmentNo : null;

          const { data, error } = await admin
            .from("cadet_enrollments")
            .update(patch)
            .eq("id", id)
            .select("*")
            .maybeSingle();

          if (error) throw error;
          if (!data) {
            return json(
              { success: false, error: "Enrollment record not found.", code: "NOT_FOUND" },
              404,
            );
          }

          const mapped = mapToCadetRecord(data);

          // Invalidate Multi-tier cache so public search and roster queries immediately reflect the change
          await invalidateCachePrefix("ncc:enrollment:");
          // Record security audit log entry
          await recordAuditLog({
            actorId: gate.actorId || gate.officerName || "officer",
            actor: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            action: "enrollment_status_change",
            target: id,
            details: `Status transitioned to ${patch.status || "updated"}`,
            metadata: { status: patch.status },
          });

          return json({ success: true, data: { updated: mapped } });
        } catch (err) {
          console.error("[enrollments/status] update failed:", err);
          return json(
            { success: false, error: "Failed to update enrollment status.", code: "DB_ERROR" },
            500,
          );
        }
      },
    },
  },
});
