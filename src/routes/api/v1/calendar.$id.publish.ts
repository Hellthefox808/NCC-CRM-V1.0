import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json } from "@backend/lib/ncc-db";
import { invalidateCachePrefix } from "@backend/lib/cache.server";
import { prompterEngine } from "@backend/services/prompter/prompter.service";
import { recordAuditLog } from "@backend/lib/audit-log.server";

export const Route = createFileRoute("/api/v1/calendar/$id/publish")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const { id } = params;

        try {
          const admin = await getAdmin();
          const { data: event, error } = await admin
            .from("calendar_events")
            .update({
              status: "PUBLISHED",
              published_at: new Date().toISOString(),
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

          // Ensure prompter reminders exist
          await prompterEngine.setupEventReminders(event.id, event.start_time);

          // Audit Log
          await recordAuditLog({
            actorId: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            action: "PUBLISH_CALENDAR_EVENT",
            target: id,
            details: `Published calendar event '${event.title}'`,
          });

          return json({ success: true, data: { event } });
        } catch (err: unknown) {
          console.error("[Calendar Publish Error]", err);
          return json({ success: false, error: "Failed to publish calendar event" }, 500);
        }
      },
    },
  },
});
