import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json } from "@backend/lib/ncc-db";

/**
 * Mark one notification read for the authenticated user only (H8).
 * Writes per-user state to `notification_reads`
 * (notification_id, user_id, read_at); never flips a global flag.
 */
export const Route = createFileRoute("/api/v1/notifications/$id/read")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        const { requireCadetSession, requireOfficer } =
          await import("@backend/lib/cadet-registry.server");
        const officerGate = await requireOfficer(request);
        const cadetGate = officerGate.ok ? null : await requireCadetSession(request);
        if (!officerGate.ok && !cadetGate?.ok) {
          return json({ success: false, error: "Authentication required" }, 401);
        }
        const userKey = officerGate.ok ? "officer_ano" : cadetGate?.cadetId || null;
        if (!userKey) {
          return json({ success: false, error: "Authentication required" }, 401);
        }

        const id = params.id?.trim().slice(0, 128) || "";
        if (!id) {
          return json({ success: false, error: "Notification ID required" }, 400);
        }

        try {
          const admin = await getAdmin();
          // Only notifications visible to this user can be marked read:
          // broadcasts, own targeted rows, or anything for an officer.
          const { data: notification, error: fetchError } = await admin
            .from("notifications")
            .select("id, user_id")
            .eq("id", id)
            .maybeSingle();
          if (fetchError) throw fetchError;
          if (!notification) {
            return json({ success: false, error: "Notification not found" }, 404);
          }
          const target = (notification as { user_id?: string | null }).user_id;
          if (!officerGate.ok && target && target !== userKey) {
            return json({ success: false, error: "Notification not found" }, 404);
          }

          // Table arrives with Worker B's migration; types may lag.
          const readsClient = admin as unknown as {
            from: (table: string) => {
              upsert: (
                record: Record<string, unknown>,
                opts: { onConflict: string },
              ) => Promise<{ error: unknown }>;
            };
          };
          const { error } = await readsClient.from("notification_reads").upsert(
            {
              notification_id: id,
              user_id: userKey,
              read_at: new Date().toISOString(),
            },
            { onConflict: "notification_id,user_id" },
          );
          if (error) throw error;

          return json({
            success: true,
            message: "Notification marked as read",
            data: { id, read: true },
          });
        } catch (err) {
          console.error("[notifications/read] failed", err);
          return json({ success: false, error: "Failed to mark notification as read" }, 500);
        }
      },
    },
  },
});
