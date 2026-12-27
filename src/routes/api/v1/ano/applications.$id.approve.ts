import { createFileRoute } from "@tanstack/react-router";
import { extractClientIp } from "@backend/lib/validation.schemas";
import { filterDeliverableEmails, getAdmin, json } from "@backend/lib/ncc-db";
import { invalidateCachePrefix } from "@backend/lib/cache.server";
import { requireOfficer } from "@backend/lib/cadet-registry.server";
import { queueEmailJob } from "@backend/services/queue/queue.service";
import crypto from "crypto";

export const Route = createFileRoute("/api/v1/ano/applications/$id/approve")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const applicationId = params.id;
        if (!applicationId) {
          return json({ success: false, error: "Application ID is required" }, 400);
        }

        try {
          const admin = await getAdmin();

          // 1. Fetch application record
          const { data: app, error: fetchErr } = await admin
            .from("cadet_enrollments")
            .select("*")
            .eq("id", applicationId)
            .maybeSingle();

          if (fetchErr) throw fetchErr;
          if (!app) {
            return json({ success: false, error: "Application not found" }, 404);
          }

          if (app.status === "APPROVED" || app.status === "Enrolled") {
            return json({ success: false, error: "Application is already approved" }, 400);
          }

          // 2. Generate unique Cadet Regimental ID if not present
          const cadetId =
            app.enrollment_no ||
            `JH/${new Date().getFullYear().toString().slice(-2)}/${app.gender || "SD"}/${crypto.randomInt(100000, 1000000)}`;

          // 3. Create cadet_users record with status ACTIVATION_PENDING
          // Never derive an email address from Aadhaar.
          const deliverableEmail = filterDeliverableEmails([app.email])[0] ?? null;
          const cadetEmail = deliverableEmail || `cadet-${app.id}@unverified.invalid`;
          const { data: user, error: userErr } = await admin
            .from("cadet_users")
            .insert({
              cadet_id: cadetId,
              application_id: app.id,
              email: cadetEmail,
              role: "CADET",
              account_status: "ACTIVATION_PENDING",
            })
            .select("id")
            .single();

          if (userErr && userErr.code !== "23505" && !userErr.message.includes("duplicate")) {
            throw userErr;
          }

          let userId = user?.id;
          if (!userId) {
            const { data: existingUser, error: existingUserErr } = await admin
              .from("cadet_users")
              .select("id")
              .eq("cadet_id", cadetId)
              .single();
            if (existingUserErr) throw existingUserErr;
            userId = existingUser?.id;
          }

          // 4. Generate cryptographically random single-use activation token
          const rawToken = crypto.randomBytes(32).toString("hex");
          const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
          const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(); // 24 hours

          if (userId) {
            const { error: tokenErr } = await admin.from("account_activation_tokens").insert({
              user_id: userId,
              token_hash: tokenHash,
              expires_at: expiresAt,
            });
            if (tokenErr) throw tokenErr;
          }

          // 5. Update application status to APPROVED
          const { error: updateErr } = await admin
            .from("cadet_enrollments")
            .update({
              status: "APPROVED",
              enrollment_no: cadetId,
              officer_remarks: "Approved by ANO. Activation token issued.",
              updated_at: new Date().toISOString(),
            })
            .eq("id", applicationId);
          if (updateErr) throw updateErr;

          await invalidateCachePrefix("ncc:enrollment:");

          // 6. Enqueue Approval & Activation Email only when a real deliverable email exists
          const baseUrl = process.env.APP_URL || new URL(request.url).origin;
          const activationLink = `${baseUrl}/activate?token=${rawToken}`;
          let emailQueued = false;

          if (deliverableEmail) {
            const qRes = await queueEmailJob("sendApplicationApproved", deliverableEmail, {
              recipient: deliverableEmail,
              applicantName: app.full_name,
              cadetId,
              applicationId: app.id,
              activationLink,
              expiresInHours: 24,
            });
            emailQueued = qRes.success;
          }

          // 7. Audit log event
          const actor = gate.actorId || gate.officerName || "officer";
          await admin.from("audit_logs").insert({
            action: "APPROVE_CADET_APPLICATION",
            actor,
            actor_role: gate.role,
            target: applicationId,
            ip: extractClientIp(request),
            metadata: { cadetId, emailQueued },
          });

          return json({
            success: true,
            message: emailQueued
              ? "Cadet application approved successfully. Activation invitation queued."
              : "Cadet application approved. No deliverable email on file, so no activation email was queued.",
            data: {
              applicationId: app.id,
              cadetId,
              emailQueued,
              accountStatus: "ACTIVATION_PENDING",
            },
          });
        } catch (err: unknown) {
          console.error("[ANO Approve Error]", err);
          const errorMsg = "Failed to approve application";
          return json({ success: false, error: errorMsg }, 500);
        }
      },
    },
  },
});
