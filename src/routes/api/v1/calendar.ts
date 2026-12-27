import { createFileRoute } from "@tanstack/react-router";
import { filterDeliverableEmails, getAdmin, json } from "@backend/lib/ncc-db";
import { prompterEngine } from "@backend/services/prompter/prompter.service";
import { queueEmailJobsBatch } from "@backend/services/queue/queue.service";
import { recordAuditLog } from "@backend/lib/audit-log.server";
import { getOrSetCache, invalidateCachePrefix } from "@backend/lib/cache.server";

export const Route = createFileRoute("/api/v1/calendar")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const statusFilter = url.searchParams.get("status") || "all";
          const typeFilter = url.searchParams.get("eventType") || "all";
          const startDate = url.searchParams.get("start") || "none";
          const endDate = url.searchParams.get("end") || "none";

          // Audience: unauthenticated/cadet see PUBLISHED only (the status
          // param cannot widen this); officers may see drafts/cancelled.
          const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
          const officerGate = await requireOfficer(request);
          const audience = officerGate.ok ? "officer" : "public";
          const cacheKey = `ncc:calendar:${audience}:${statusFilter}:${typeFilter}:${startDate}:${endDate}`;

          const events = await getOrSetCache(cacheKey, 60, async () => {
            const admin = await getAdmin();
            let query = admin.from("calendar_events").select("*").limit(100);

            if (!officerGate.ok) {
              query = query.eq("status", "PUBLISHED");
            } else if (statusFilter !== "all") {
              query = query.eq("status", statusFilter);
            }
            if (typeFilter !== "all") {
              query = query.eq("event_type", typeFilter);
            }
            if (startDate !== "none") {
              query = query.gte("start_time", startDate);
            }
            if (endDate !== "none") {
              query = query.lte("end_time", endDate);
            }

            const { data, error } = await query.order("start_time", { ascending: true });
            if (error) throw error;
            return data ?? [];
          });

          return json(
            {
              success: true,
              data: { events },
            },
            200,
            audience === "public"
              ? { "Cache-Control": "public, max-age=60, stale-while-revalidate=120" }
              : { "Cache-Control": "private, no-store" },
          );
        } catch {
          return json({ success: false, error: "Failed to fetch calendar events" }, 500);
        }
      },

      POST: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const rawBody = await request.json().catch(() => ({}));
        const { calendarEventSchema, validateRequestBody } =
          await import("@backend/lib/validation.schemas");
        const validation = validateRequestBody(calendarEventSchema, rawBody, "calendar event");
        if (!validation.success) {
          return json({ success: false, error: validation.error, code: "VALIDATION_FAILED" }, 400);
        }
        const body = validation.data as Record<string, unknown>;
        const title = validation.data.title;
        const startTime = validation.data.startTime;
        const endTime = validation.data.endTime;

        try {
          const admin = await getAdmin();
          const { data: event, error } = await admin
            .from("calendar_events")
            .insert({
              title,
              event_type: (body.eventType as string) || "Parade",
              start_time: startTime,
              end_time: endTime,
              timezone: (body.timezone as string) || "Asia/Kolkata",
              location: (body.location as string) || "SBU Campus",
              description: (body.description as string) || "",
              is_all_day: Boolean(body.isAllDay),
              status: (body.status as string) || "PUBLISHED",
              created_by: gate.actorId || gate.officerName || "officer",
              updated_by: gate.actorId || gate.officerName || "officer",
            })
            .select("*")
            .single();

          if (error) throw error;

          // Invalidate cached calendar lists across all nodes
          await invalidateCachePrefix("ncc:calendar");

          // 1. Prompter Engine: Setup automated 24h, 2h, 30m, start reminders
          await prompterEngine.setupEventReminders(event.id, event.start_time);

          // 3. Non-blocking Bulk Email Queue Dispatch (skip when no deliverable recipients exist)
          const { data: cadets } = await admin.from("cadet_enrollments").select("email");
          const emailTargets = filterDeliverableEmails(
            (cadets ?? []).map((c: Record<string, unknown>) => c.email),
          );

          if (emailTargets.length > 0) {
            const emailJobs = emailTargets.map((email) => ({
              jobType: "sendEventCreated",
              recipient: email,
              payload: {
                eventTitle: event.title,
                eventType: event.event_type,
                startTime: event.start_time,
                endTime: event.end_time,
                location: event.location,
                description: event.description,
                eventId: event.id,
              },
            }));

            await queueEmailJobsBatch(emailJobs);
          }

          // 4. Audit Log
          await recordAuditLog({
            actorId: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            action: "CREATE_CALENDAR_EVENT",
            target: event.id,
            details: `Created calendar event '${event.title}'`,
          });

          return json({ success: true, data: { event } }, 201);
        } catch (err: unknown) {
          console.error("[Calendar Event Create Error]", err);
          return json({ success: false, error: "Failed to create calendar event" }, 500);
        }
      },
    },
  },
});
