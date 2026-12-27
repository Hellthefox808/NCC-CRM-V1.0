import { createFileRoute } from "@tanstack/react-router";
import { extractClientIp } from "@backend/lib/validation.schemas";
import { filterDeliverableEmails, getAdmin, json } from "@backend/lib/ncc-db";
import { invalidateCachePrefix } from "@backend/lib/cache.server";
import { requireOfficer } from "@backend/lib/cadet-registry.server";
import { queueEmailJob } from "@backend/services/queue/queue.service";

export const Route = createFileRoute("/api/v1/ano/applications/$id/reject")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const applicationId = params.id;
        if (!applicationId) {
          return json({ success: false, error: "Application ID is required" }, 400);
        }

        const body = (await request.json().catch(() => ({}))) as { reason?: string };
        const reason =
          (typeof body.reason === "string" ? body.reason.trim().slice(0, 1000) : "") ||
          "Application criteria not met during document review.";

        try {
          const admin = await getAdmin();
          const { data: app, error: fetchErr } = await admin
            .from("cadet_enrollments")
            .select("*")
            .eq("id", applicationId)
            .maybeSingle();

          if (fetchErr) throw fetchErr;
          if (!app) {
            return json({ success: false, error: "Application not found" }, 404);
          }

          // Update application status to REJECTED
          const { error: updateErr } = await admin
            .from("cadet_enrollments")
            .update({
              status: "REJECTED",
              officer_remarks: reason,
              updated_at: new Date().toISOString(),
            })
            .eq("id", applicationId);
          if (updateErr) throw updateErr;

          await invalidateCachePrefix("ncc:enrollment:");

          // Never derive an email address from Aadhaar.
          const deliverableEmail = filterDeliverableEmails([app.email])[0] ?? null;
          let emailQueued = false;
          if (deliverableEmail) {
            const qRes = await queueEmailJob("sendApplicationRejected", deliverableEmail, {
              recipient: deliverableEmail,
              applicantName: app.full_name,
              applicationId: app.id,
              reason,
            });
            emailQueued = qRes.success;
          }

          // Audit log event
          await admin.from("audit_logs").insert({
            action: "REJECT_CADET_APPLICATION",
            actor: gate.actorId || gate.officerName || "officer",
            actor_role: gate.role,
            target: applicationId,
            ip: extractClientIp(request),
            metadata: { reason, emailQueued },
          });

          return json({
            success: true,
            message: "Application rejected.",
            data: { applicationId: app.id, status: "REJECTED", emailQueued },
          });
        } catch (err: unknown) {
          console.error("[ANO Reject Error]", err);
          return json({ success: false, error: "Failed to reject application" }, 500);
        }
      },
    },
  },
});
