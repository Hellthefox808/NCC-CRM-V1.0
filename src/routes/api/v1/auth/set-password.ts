import { createFileRoute } from "@tanstack/react-router";
import { filterDeliverableEmails, getAdmin, json } from "@backend/lib/ncc-db";
import { hashPassword } from "@backend/lib/auth-otp.server";
import { queueEmailJob } from "@backend/services/queue/queue.service";
import crypto from "crypto";

export const Route = createFileRoute("/api/v1/auth/set-password")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const rawBody = await request.json().catch(() => ({}));
        const { setPasswordSchema, validateRequestBody } =
          await import("@backend/lib/validation.schemas");
        const validation = validateRequestBody(setPasswordSchema, rawBody, "set password");
        if (!validation.success) {
          return json(
            {
              success: false,
              error: validation.error || "Activation token and a strong password are required.",
              code: "WEAK_PASSWORD",
            },
            400,
          );
        }
        const rawToken = validation.data.token;
        const password = validation.data.password;

        try {
          const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
          const admin = await getAdmin();
          const now = new Date().toISOString();

          // 1. Try account_activation_tokens table first
          const { data: tokRecord } = await admin
            .from("account_activation_tokens")
            .select("*")
            .eq("token_hash", tokenHash)
            .maybeSingle();

          let userIdentifier: string = "";
          let userEmail: string = "";
          let cadetUserId: string | null = null;

          if (tokRecord) {
            if (tokRecord.used_at) {
              return json(
                {
                  success: false,
                  error: "This activation link has already been used.",
                  code: "TOKEN_ALREADY_USED",
                },
                400,
              );
            }
            if (new Date(tokRecord.expires_at) < new Date()) {
              return json(
                {
                  success: false,
                  error: "This activation link has expired.",
                  code: "TOKEN_EXPIRED",
                },
                400,
              );
            }

            const { data: user } = await admin
              .from("cadet_users")
              .select("*")
              .eq("id", tokRecord.user_id)
              .maybeSingle();

            if (user) {
              cadetUserId = user.id;
              userIdentifier = user.cadet_id || user.email;
              userEmail = user.email;
            }

            // Atomically mark token as used (single-use under concurrency)
            const { data: consumedRows } = await admin
              .from("account_activation_tokens")
              .update({ used_at: now })
              .eq("id", tokRecord.id)
              .is("used_at", null)
              .select("id");
            if (!consumedRows || consumedRows.length === 0) {
              return json(
                {
                  success: false,
                  error: "This activation link has already been used.",
                  code: "TOKEN_ALREADY_USED",
                },
                400,
              );
            }
          } else {
            // 2. Fallback to auth_otp_codes tokens
            const { consumeActivationToken } = await import("@backend/lib/auth-otp.server");
            const consumeResult = await consumeActivationToken(rawToken);
            if (!consumeResult.ok) {
              return json(
                {
                  success: false,
                  error: consumeResult.error || "Invalid or expired activation link.",
                  code: consumeResult.code || "INVALID_TOKEN",
                },
                400,
              );
            }
            userIdentifier = consumeResult.identifier || "";
          }

          if (!userIdentifier) {
            return json(
              { success: false, error: "Target user account identifier not found." },
              404,
            );
          }

          // Generate salted scrypt hash
          const saltedHash = await hashPassword(password, userIdentifier);

          // Update app_credentials
          userEmail = userEmail || (userIdentifier.includes("@") ? userIdentifier : "");

          const { error: credErr } = await admin.from("app_credentials").upsert(
            {
              identifier: userIdentifier,
              password_hash: saltedHash,
              updated_at: now,
            },
            { onConflict: "identifier" },
          );
          if (credErr) throw credErr;

          // If linked cadet_users row exists, activate account
          if (cadetUserId) {
            const { error: userUpdateErr } = await admin
              .from("cadet_users")
              .update({
                password_hash: saltedHash,
                account_status: "ACTIVE",
                activated_at: now,
                updated_at: now,
              })
              .eq("id", cadetUserId);
            if (userUpdateErr) throw userUpdateErr;

            await admin.from("onboarding_progress").upsert(
              {
                user_id: cadetUserId,
                profile_completed: false,
                contact_verified: true,
                documents_verified: true,
                declaration_accepted: false,
                orientation_completed: false,
                onboarding_completed: false,
                updated_at: now,
              },
              { onConflict: "user_id" },
            );
          }

          // Invalidate any prior sessions for this account after password reset/activation.
          const { postgrestOrClause } = await import("@backend/lib/auth-session.server");
          const sessionFilters = [postgrestOrClause("email", "eq", userIdentifier)];
          if (userEmail && userEmail !== userIdentifier) {
            sessionFilters.push(postgrestOrClause("email", "eq", userEmail));
          }
          await admin.from("app_sessions").delete().or(sessionFilters.join(","));

          // Send confirmation email only to a deliverable address
          const deliverableEmail = filterDeliverableEmails([userEmail])[0] ?? null;
          if (deliverableEmail) {
            const { mailer } = await import("@backend/services/mail/mailer");
            await mailer.sendPasswordChanged({
              recipient: deliverableEmail,
              username: userIdentifier.toUpperCase(),
              timestamp: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
            });
          }

          // Audit log
          await admin.from("audit_logs").insert({
            action: "SET_PORTAL_PASSWORD",
            actor: userIdentifier,
            target: userIdentifier,
            ip: (await import("@backend/lib/validation.schemas")).extractClientIp(request),
            metadata: { identifier: userIdentifier },
          });

          return json({
            success: true,
            message:
              "Account activated / password set successfully. You can now sign in using your username and password.",
            data: {
              identifier: userIdentifier,
              accountStatus: "ACTIVE",
            },
          });
        } catch (err: unknown) {
          console.error("[Set Password Error]", err);
          const errorMsg = "Failed to set password and activate account";
          return json(
            {
              success: false,
              error: errorMsg,
            },
            500,
          );
        }
      },
    },
  },
});
