import { createFileRoute } from "@tanstack/react-router";
import { extractClientIp } from "@backend/lib/validation.schemas";
import { filterDeliverableEmails, getAdmin, json } from "@backend/lib/ncc-db";
import { invalidateCachePrefix } from "@backend/lib/cache.server";
import { requireOfficer } from "@backend/lib/cadet-registry.server";
import { queueEmailJob } from "@backend/services/queue/queue.service";

export const Route = createFileRoute("/api/v1/ano/applications/$id/request-correction")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const applicationId = params.id;
        if (!applicationId) {
          return json({ success: false, error: "Application ID is required" }, 400);
        }

        const body = (await request.json().catch(() => ({}))) as { remarks?: string };
        const remarks =
          (typeof body.remarks === "string" ? body.remarks.trim().slice(0, 1000) : "") ||
          "Please verify and re-upload clear document copies.";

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

          // Update application status to CORRECTION_REQUIRED
          const { error: updateErr } = await admin
            .from("cadet_enrollments")
            .update({
              status: "CORRECTION_REQUIRED",
              officer_remarks: remarks,
              updated_at: new Date().toISOString(),
            })
            .eq("id", applicationId);
          if (updateErr) throw updateErr;

          await invalidateCachePrefix("ncc:enrollment:");

          // Never derive an email address from Aadhaar.
          const deliverableEmail = filterDeliverableEmails([app.email])[0] ?? null;
          let emailQueued = false;
          if (deliverableEmail) {
            const qRes = await queueEmailJob("sendCorrectionRequired", deliverableEmail, {
              recipient: deliverableEmail,
              applicantName: app.full_name,
              applicationId: app.id,
              remarks,
            });
            emailQueued = qRes.success;
          }

          // Audit log event
          await admin.from("audit_logs").insert({
            action: "REQUEST_APPLICATION_CORRECTION",
            actor: gate.actorId || gate.officerName || "officer",
            actor_role: gate.role,
            target: applicationId,
            ip: extractClientIp(request),
            metadata: { remarks, emailQueued },
          });

          return json({
            success: true,
            message: "Correction requested from applicant.",
            data: { applicationId: app.id, status: "CORRECTION_REQUIRED", emailQueued },
          });
        } catch (err: unknown) {
          console.error("[ANO Correction Error]", err);
          return json({ success: false, error: "Failed to request correction" }, 500);
        }
      },
    },
  },
});
