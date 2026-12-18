import { createFileRoute } from "@tanstack/react-router";
import { getAdmin, json, mapNotification } from "@backend/lib/ncc-db";
import { invalidateCache } from "@backend/lib/cache.server";
import { parsePagination } from "@backend/lib/auth-session.server";
import {
  extractClientIp,
  notificationCreateSchema,
  validateRequestBody,
} from "@backend/lib/validation.schemas";

/**
 * Notifications feed (H8).
 * - Unauthenticated: broadcast notifications only (`user_id IS NULL`).
 * - Authenticated cadet: broadcasts + notifications targeted at them.
 * - Officer: all notifications.
 * Read state is per-user via `notification_reads`
 * (notification_id, user_id, read_at) — never a global flag.
 */
export const Route = createFileRoute("/api/v1/notifications")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const { requireCadetSession, requireOfficer } =
            await import("@backend/lib/cadet-registry.server");
          const officerGate = await requireOfficer(request);
          const cadetGate = officerGate.ok ? null : await requireCadetSession(request);
          const authenticated = officerGate.ok || Boolean(cadetGate?.ok);
          const userKey = officerGate.ok ? "officer_ano" : cadetGate?.cadetId || null;

          const url = new URL(request.url);
          const { limit } = parsePagination(url.searchParams, 50, 100);

          const admin = await getAdmin();
          let query = admin
            .from("notifications")
            .select("*")
            .order("created_at", { ascending: false })
            .limit(limit);

          if (!authenticated) {
            query = query.is("user_id", null);
          } else if (!officerGate.ok) {
            // Broadcasts plus own targeted notifications.
            const { postgrestOrClause } = await import("@backend/lib/auth-session.server");
            query = userKey
              ? query.or(["user_id.is.null", postgrestOrClause("user_id", "eq", userKey)].join(","))
              : query.is("user_id", null);
          }

          const { data, error } = await query;
          if (error) throw error;
          const rows = data ?? [];

          // Per-user read state (defensive: table added by migration).
          const readIds = new Set<string>();
          if (authenticated && userKey && rows.length > 0) {
            try {
              // Table arrives with Worker B's migration; types may lag.
              const readsClient = admin as unknown as {
                from: (table: string) => {
                  select: (cols: string) => {
                    eq: (
                      col: string,
                      value: string,
                    ) => {
                      in: (
                        col: string,
                        values: string[],
                      ) => Promise<{ data: Array<Record<string, unknown>> | null }>;
                    };
                  };
                };
              };
              const { data: reads } = await readsClient
                .from("notification_reads")
                .select("notification_id")
                .eq("user_id", userKey)
                .in(
                  "notification_id",
                  rows.map((row: Record<string, unknown>) => row.id as string),
                );
              for (const read of reads ?? []) {
                readIds.add(String((read as Record<string, unknown>).notification_id));
              }
            } catch {
              // notification_reads not migrated yet: everything unread.
            }
          }

          const notifications = rows.map((row: Record<string, unknown>) => ({
            ...mapNotification(row as never),
            read: readIds.has(String(row.id)),
          }));
          const unreadCount = notifications.filter((n) => !n.read).length;

          return json(
            { success: true, data: { notifications, unreadCount } },
            200,
            authenticated
              ? { "Cache-Control": "private, no-store" }
              : { "Cache-Control": "public, max-age=30, stale-while-revalidate=60" },
          );
        } catch (err) {
          console.error("[notifications] feed failed", err);
          return json({ success: false, error: "Failed to fetch notifications" }, 500);
        }
      },

      POST: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const rawBody = await request.json().catch(() => ({}));
        const validation = validateRequestBody(notificationCreateSchema, rawBody, "notification");
        if (!validation.success) {
          return json({ success: false, error: validation.error, code: "VALIDATION_FAILED" }, 400);
        }
        const { title, body, category, priority, actionType, actionLabel } = validation.data;

        try {
          const admin = await getAdmin();
          const { data, error } = await admin
            .from("notifications")
            .insert({
              title,
              category: category || "Urgent Notice",
              priority: priority || "NORMAL",
              body,
              action_type: actionType || "general",
              action_label: actionLabel || "View Details",
            })
            .select("*")
            .single();

          if (error) throw error;

          await invalidateCache("ncc:notifications:feed");

          const { logAuditEvent } = await import("@backend/lib/audit-log.server");
          logAuditEvent({
            actor: gate.officerName || "Officer",
            action: "notification_broadcast",
            target: `notification:${data.id}`,
            ip: extractClientIp(request),
            metadata: { priority: priority || "NORMAL" },
          });

          return json({ success: true, data: { notification: mapNotification(data) } }, 201);
        } catch (err) {
          console.error("[notifications] broadcast failed", err);
          return json({ success: false, error: "Failed to broadcast notification" }, 500);
        }
      },
    },
  },
});
