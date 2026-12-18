import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json } from "@backend/lib/ncc-db";
import {
  clearSessionCookie,
  hashSessionToken,
  sessionTokenFromRequest,
} from "@backend/lib/auth-session.server";
import { extractClientIp } from "@backend/lib/validation.schemas";

export const Route = createFileRoute("/api/v1/auth/logout")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Cookie-only: a token in the body/header is not accepted.
        const token = sessionTokenFromRequest(request);

        if (token) {
          try {
            const admin = await getAdmin();
            const tokenHash = hashSessionToken(token);
            const { data: session } = (await admin
              .from("app_sessions")
              .select("email, role")
              .eq("token", tokenHash)
              .maybeSingle()) as { data: { email: string; role: string } | null };

            await admin.from("app_sessions").delete().eq("token", tokenHash);

            const { invalidateSessionCache } = await import("@backend/lib/cadet-registry.server");
            await invalidateSessionCache(token);

            if (session) {
              const { logAuditEvent } = await import("@backend/lib/audit-log.server");
              logAuditEvent({
                actor: session.email || "unknown",
                action: "logout",
                target: session.role || "unknown",
                ip: extractClientIp(request),
              });
            }
          } catch {
            /* session already terminated */
          }
        }

        return json({ success: true, message: "Session terminated successfully." }, 200, {
          "Set-Cookie": clearSessionCookie(),
        });
      },
    },
  },
});
