import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json } from "@backend/lib/ncc-db";
import {
  loginRequestSchema,
  validateRequestBody,
  extractClientIp,
} from "@backend/lib/validation.schemas";

export const Route = createFileRoute("/api/v1/auth/login")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Parse and validate request body with comprehensive schema validation
        const rawBody = await request.json().catch(() => ({}));
        const validation = validateRequestBody(loginRequestSchema, rawBody, "login request");

        if (!validation.success) {
          return json(
            {
              success: false,
              error: validation.error,
              code: "AUTH_VALIDATION_FAILED",
              details: validation.issues.map((issue) => ({
                field: issue.path.join("."),
                message: issue.message,
              })),
            },
            400,
          );
        }

        const { userType, username, email, password } = validation.data;

        // Normalize identifier for consistent processing
        const identifier = String(username || email || "")
          .trim()
          .toLowerCase();

        // Extract and validate client IP for rate limiting and audit logging
        const clientIp = extractClientIp(request);

        // ── Dual-Layer Rate Limiting (OWASP Credential Stuffing & Brute Force Defense) ──
        const { checkRateLimit } = await import("@backend/lib/rate-limiter.server");
        const { logAuditEvent } = await import("@backend/lib/audit-log.server");

        // Layer 1: Network-wide IP ceiling to prevent password spraying across many accounts
        const ipLimit = checkRateLimit(`login_ip:${clientIp}`, {
          maxAttempts: 25,
          windowMs: 15 * 60 * 1000,
        });

        if (!ipLimit.allowed) {
          logAuditEvent({
            actor: identifier || "anonymous",
            action: "login_failure",
            target: userType || "unspecified_portal",
            ip: clientIp,
            metadata: {
              reason: "ip_rate_limit_exceeded",
              retryAfter: Math.ceil(ipLimit.retryAfterMs / 1000),
            },
          });

          return json(
            {
              success: false,
              error: "Too many login attempts from this network. Please try again later.",
              code: "RATE_LIMIT_EXCEEDED",
              retryAfter: Math.ceil(ipLimit.retryAfterMs / 1000),
            },
            429,
          );
        }

        // Layer 2: Targeted account ceiling to prevent brute-forcing a specific officer or cadet
        const accountLimit = checkRateLimit(`login_account:${identifier}`, {
          maxAttempts: 5,
          windowMs: 15 * 60 * 1000,
        });

        if (!accountLimit.allowed) {
          logAuditEvent({
            actor: identifier,
            action: "login_failure",
            target: userType || "unspecified_portal",
            ip: clientIp,
            metadata: {
              reason: "account_rate_limit_exceeded",
              retryAfter: Math.ceil(accountLimit.retryAfterMs / 1000),
            },
          });

          return json(
            {
              success: false,
              error: "Too many login attempts for this account. Please try again later.",
              code: "RATE_LIMIT_EXCEEDED",
              retryAfter: Math.ceil(accountLimit.retryAfterMs / 1000),
            },
            429,
          );
        }

        // ── Server-bound role resolution (C1) ──────────────────────────
        // `userType` from the client is only a portal hint. The role comes
        // from app_credentials.role, falling back to legacy officer/cadet
        // records; a hint that does not match the server role is rejected.
        const { verifyPortalCredential } = await import("@backend/lib/auth-otp.server");
        const { resolveServerRole, portalAllowed } =
          await import("@backend/lib/auth-session.server");
        const credential = await verifyPortalCredential(identifier, String(password));

        if (credential.status === "invalid") {
          logAuditEvent({
            actor: identifier,
            action: "login_failure",
            target: userType || "unknown",
            ip: clientIp,
            metadata: { reason: "invalid_password" },
          });
          return json(
            {
              success: false,
              error: "Invalid email, username, or password.",
              code: "INVALID_CREDENTIALS",
            },
            401,
          );
        }

        if (credential.status === "not_activated") {
          logAuditEvent({
            actor: identifier,
            action: "login_failure",
            target: userType || "unknown",
            ip: clientIp,
            metadata: { reason: "account_not_activated" },
          });
          return json(
            {
              success: false,
              error:
                "Account not activated. Please use 'Forgot Password / Activate Account' to set up your portal password.",
              code: "ACCOUNT_NOT_ACTIVATED",
            },
            401,
          );
        }

        // Resolve identity records server-side (never from the request).
        const { findCadetByIdentifier } = await import("@backend/lib/cadet-registry.server");
        const cadetRecord = await findCadetByIdentifier(identifier).catch(() => null);

        let cadetUserRole: string | null = null;
        try {
          const admin = await getAdmin();
          const { postgrestOrClause } = await import("@backend/lib/auth-session.server");
          const { data: cadetUser } = await admin
            .from("cadet_users")
            .select("role")
            .or(
              [
                postgrestOrClause("cadet_id", "ilike", identifier),
                postgrestOrClause("email", "ilike", identifier),
              ].join(","),
            )
            .limit(1)
            .maybeSingle();
          cadetUserRole = (cadetUser as { role?: string } | null)?.role ?? null;
        } catch {
          cadetUserRole = null;
        }

        const role = resolveServerRole({
          credentialRole: credential.credentialRole,
          cadetUserRole,
          hasCadetRecord: Boolean(cadetRecord),
          identifier,
        });

        if (!role || !portalAllowed(role, userType)) {
          logAuditEvent({
            actor: identifier,
            action: "login_failure",
            target: userType || "unknown",
            ip: clientIp,
            metadata: { reason: role ? "portal_role_mismatch" : "role_unresolved" },
          });
          return json(
            {
              success: false,
              error: "Invalid email, username, or password.",
              code: "INVALID_CREDENTIALS",
            },
            401,
          );
        }

        let userName = "";
        let userEmail: string = email || username || "";
        let cadetEnrollmentId: string | null = null;
        if (role === "cadet") {
          if (cadetRecord) {
            cadetEnrollmentId = (cadetRecord["enrollment_id"] as string) ?? null;
            userName = (cadetRecord["full_name"] as string) || username || email || "SBU Cadet";
            userEmail = (cadetRecord["email"] as string) || userEmail;
          } else {
            userName = username || email || "SBU Cadet";
          }
        } else {
          userName = "Associate NCC Officer (ANO)";
          userEmail = identifier.includes("@") ? identifier : "admin@sbu.ac.in";
        }

        try {
          const admin = await getAdmin();
          const { generateSessionToken, hashSessionToken, buildSessionCookie } =
            await import("@backend/lib/auth-session.server");
          const token = generateSessionToken();
          const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000);

          const { data, error } = await admin
            .from("app_sessions")
            .insert({
              // Only SHA-256(token) is stored (existing `token` column);
              // the raw token exists solely in the HttpOnly cookie.
              token: hashSessionToken(token),
              email: userEmail,
              display_name: userName,
              role,
              cadet_enrollment_id: cadetEnrollmentId,
              expires_at: expiresAt.toISOString(),
            })
            .select("id")
            .single();

          if (error) throw error;

          // ── Audit: successful login ──────────────────────────────────
          const { logAuditEvent } = await import("@backend/lib/audit-log.server");
          logAuditEvent({
            actor: userEmail,
            action: "login_success",
            target: role,
            ip: clientIp,
            metadata: { sessionId: data.id },
          });

          const cookieHeader = buildSessionCookie(token, 8 * 3600);

          return json(
            {
              success: true,
              message: "Authentication successful.",
              data: {
                // No token in the body: cookie-only session.
                userType: role === "cadet" ? "cadet" : "admin",
                user: {
                  id: data.id,
                  name: userName,
                  email: userEmail,
                  role,
                  enrollmentId: cadetEnrollmentId,
                  registered: Boolean(cadetRecord),
                },
                expiresAt: expiresAt.toISOString(),
              },
            },
            200,
            { "Set-Cookie": cookieHeader },
          );
        } catch {
          return json(
            { success: false, error: "Authentication system error. Please try again." },
            500,
          );
        }
      },
    },
  },
});
