import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json } from "@backend/lib/ncc-db";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const Route = createFileRoute("/api/v1/staff-attendance")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const url = new URL(request.url);
        const date = url.searchParams.get("date") || new Date().toISOString().slice(0, 10);
        if (!DATE_RE.test(date)) {
          return json({ success: false, error: "date must be YYYY-MM-DD." }, 400);
        }

        try {
          const admin = await getAdmin();
          const { data, error } = await admin
            .from("staff_attendance")
            .select("*")
            .eq("date", date)
            .order("clock_in", { ascending: false });

          if (error) throw error;

          return json({
            success: true,
            data: { attendance: data ?? [] },
          });
        } catch {
          return json({ success: false, error: "Failed to fetch staff attendance" }, 500);
        }
      },

      POST: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const staffName = typeof body.staffName === "string" ? body.staffName.trim() : "";
        const staffRole = typeof body.staffRole === "string" ? body.staffRole.trim() : "PI Staff";
        const action = typeof body.action === "string" ? body.action.trim() : "";
        const dutyLocation =
          typeof body.dutyLocation === "string" ? body.dutyLocation.trim() : "SBU Parade Ground";
        const remarks = typeof body.remarks === "string" ? body.remarks.trim().slice(0, 500) : "";

        if (!staffName || (action !== "clock_in" && action !== "clock_out")) {
          return json(
            { success: false, error: "staffName and action ('clock_in' | 'clock_out') required." },
            400,
          );
        }

        const today = new Date().toISOString().slice(0, 10);
        const actor = gate.actorId || gate.officerName || "officer";

        try {
          const admin = await getAdmin();
          const { logAuditEvent } = await import("@backend/lib/audit-log.server");
          const { extractClientIp } = await import("@backend/lib/validation.schemas");

          if (action === "clock_in") {
            const { data, error } = await admin
              .from("staff_attendance")
              .insert({
                staff_name: staffName.slice(0, 120),
                staff_role: (staffRole || "PI Staff").slice(0, 60),
                date: today,
                clock_in: new Date().toISOString(),
                duty_location: (dutyLocation || "SBU Parade Ground").slice(0, 120),
                remarks,
              })
              .select("*")
              .single();

            if (error) throw error;

            await logAuditEvent({
              actor,
              actorRole: gate.role,
              action: "attendance_mark",
              target: `staff_attendance:${data.id}`,
              ip: extractClientIp(request),
              metadata: { staffAction: "clock_in", date: today },
            });

            return json({
              success: true,
              message: `${staffName} clocked in successfully.`,
              data: { record: data },
            });
          }

          // Find latest active clock_in for this staff member today
          const { data: existing, error: findError } = await admin
            .from("staff_attendance")
            .select("id")
            .eq("staff_name", staffName)
            .eq("date", today)
            .is("clock_out", null)
            .order("clock_in", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (findError) throw findError;
          if (!existing) {
            return json(
              { success: false, error: "No active clock-in session found for today." },
              404,
            );
          }

          const { data, error } = await admin
            .from("staff_attendance")
            .update({
              clock_out: new Date().toISOString(),
              remarks,
            })
            .eq("id", existing.id)
            .select("*")
            .single();

          if (error) throw error;

          await logAuditEvent({
            actor,
            actorRole: gate.role,
            action: "attendance_mark",
            target: `staff_attendance:${data.id}`,
            ip: extractClientIp(request),
            metadata: { staffAction: "clock_out", date: today },
          });

          return json({
            success: true,
            message: `${staffName} clocked out successfully.`,
            data: { record: data },
          });
        } catch {
          return json({ success: false, error: "Failed to update staff attendance" }, 500);
        }
      },
    },
  },
});
