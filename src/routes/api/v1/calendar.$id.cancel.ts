import { createFileRoute } from "@tanstack/react-router";
import { boundedJsonObjectSchema, validateRequestBody } from "@backend/lib/validation.schemas";
import { filterDeliverableEmails, getAdmin, json } from "@backend/lib/ncc-db";
import { invalidateCachePrefix } from "@backend/lib/cache.server";
import { prompterEngine } from "@backend/services/prompter/prompter.service";
import { queueEmailJobsBatch } from "@backend/services/queue/queue.service";
import { recordAuditLog } from "@backend/lib/audit-log.server";

export const Route = createFileRoute("/api/v1/calendar/$id/cancel")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const { id } = params;
        const rawBody = await request.json().catch(() => ({}));
        const validation = validateRequestBody(boundedJsonObjectSchema, rawBody, "request");
        if (!validation.success) {
          return json({ success: false, error: validation.error, code: "VALIDATION_FAILED" }, 400);
        }
        const body = validation.data as Record<string, unknown>;
        const reason = (body.reason as string) || "Cancelled by battalion officer";

        try {
          const admin = await getAdmin();
          const { data: event, error } = await admin
            .from("calendar_events")
            .update({
              status: "CANCELLED",
              cancelled_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              updated_by: gate.actorId || gate.officerName || "officer",
            })
            .eq("id", id)
            .select("*")
            .single();

          if (error || !event) {
            return json(
              { success: false, error: "Calendar event not found or update failed" },
              404,
            );
          }

          await invalidateCachePrefix("ncc:calendar");

          // 1. Cancel pending Prompter reminders
          await prompterEngine.cancelEventReminders(id);

          // 2. Non-blocking Async Cancellation Email Job (skip when no deliverable recipients exist)
          const { data: cadets } = await admin.from("cadet_enrollments").select("email");
          const emailTargets = filterDeliverableEmails(
            (cadets ?? []).map((c: Record<string, unknown>) => c.email),
          );

          if (emailTargets.length > 0) {
            const emailJobs = emailTargets.map((email) => ({
              jobType: "sendEventCancelled",
              recipient: email,
              payload: {
                eventTitle: event.title,
                startTime: event.start_time,
                reason,
                eventId: event.id,
              },
            }));

            await queueEmailJobsBatch(emailJobs);
          }

          // 3. Audit Log
          await recordAuditLog({
            actorId: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            action: "CANCEL_CALENDAR_EVENT",
            target: id,
            details: `Cancelled calendar event '${event.title}'. Reason: ${reason}`,
          });

          return json({ success: true, data: { event } });
        } catch (err: unknown) {
          console.error("[Calendar Cancel Error]", err);
          return json({ success: false, error: "Failed to cancel calendar event" }, 500);
        }
      },
    },
  },
});
