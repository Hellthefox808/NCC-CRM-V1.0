import { createFileRoute } from "@tanstack/react-router";
import { filterDeliverableEmails, getAdmin, json } from "@backend/lib/ncc-db";
import { postgrestOrClause } from "@backend/lib/auth-session.server";
import {
  extractClientIp,
  forgotPasswordSchema,
  validateRequestBody,
} from "@backend/lib/validation.schemas";
import { issueActivationToken } from "@backend/lib/auth-otp.server";
import { mailer } from "@backend/services/mail/mailer";
import { checkRateLimitAsync } from "@backend/lib/rate-limiter.server";

export const Route = createFileRoute("/api/v1/auth/forgot-password")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rawBody = await request.json().catch(() => ({}));
        const validation = validateRequestBody(forgotPasswordSchema, rawBody, "password recovery");
        const rawIdentifier = validation.success ? validation.data.identifier.toLowerCase() : "";

        // Rate limit check
        const ip = extractClientIp(request);
        const rateLimitResult = await checkRateLimitAsync(`forgot_pass:${ip}`, {
          maxAttempts: 5,
          windowMs: 300 * 1000,
        });
        if (!rateLimitResult.allowed) {
          return json(
            {
              success: false,
              error: "Too many password recovery requests. Please try again later.",
            },
            429,
          );
        }

        // Generic anti-enumeration response
        const genericSuccessMessage =
          "If an account matches the information provided, password recovery instructions will be sent to your registered email address.";

        const cleanIdentifier = rawIdentifier;
        if (!cleanIdentifier) {
          return json({ success: true, message: genericSuccessMessage });
        }

        try {
          const admin = await getAdmin();

          // Search in app_credentials, cadet_users, or cadet_enrollments
          let targetEmail: string | null = null;
          let targetName: string = "Cadet";
          let accountIdentifier: string = cleanIdentifier;

          const { data: cred } = await admin
            .from("app_credentials")
            .select("identifier")
            .eq("identifier", cleanIdentifier)
            .maybeSingle();

          if (cred) {
            targetEmail = cred.identifier.includes("@") ? cred.identifier : null;
            accountIdentifier = cred.identifier;
          }

          if (!targetEmail) {
            const { data: user } = await admin
              .from("cadet_users")
              .select("cadet_id, email, application_id")
              .or(
                [
                  postgrestOrClause("cadet_id", "eq", cleanIdentifier.toUpperCase()),
                  postgrestOrClause("email", "eq", cleanIdentifier),
                ].join(","),
              )
              .maybeSingle();

            if (user) {
              targetEmail = user.email;
              accountIdentifier = user.cadet_id || user.email;

              if (user.application_id) {
                const { data: app } = await admin
                  .from("cadet_enrollments")
                  .select("full_name")
                  .eq("id", user.application_id)
                  .maybeSingle();
                if (app?.full_name) targetName = app.full_name;
              }
            }
          }

          const deliverableEmail = filterDeliverableEmails([targetEmail])[0] ?? null;
          if (deliverableEmail) {
            const origin = new URL(request.url).origin;
            const { rawToken } = await issueActivationToken(
              accountIdentifier,
              deliverableEmail,
              "PASSWORD_RESET",
              30,
            );
            const resetLink = `${origin}/activate?token=${encodeURIComponent(rawToken)}&mode=reset`;

            await mailer.sendPasswordReset({
              recipient: deliverableEmail,
              recipientName: targetName,
              resetTokenOrLink: resetLink,
              expiresInMinutes: 30,
            });
          }

          return json({ success: true, message: genericSuccessMessage });
        } catch (err: unknown) {
          console.error("[Forgot Password Handler Error]", err);
          return json({ success: true, message: genericSuccessMessage });
        }
      },
    },
  },
});
