import { createFileRoute } from "@tanstack/react-router";
import { json } from "@backend/lib/ncc-db";
import { parsePagination, postgrestOrClause } from "@backend/lib/auth-session.server";

export const Route = createFileRoute("/api/v1/cadets")({
  server: {
    handlers: {
      /** Officer-only listing of the unit cadet register. */
      GET: async ({ request }) => {
        const { mapCadet, requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const { getAdmin } = await import("@backend/lib/ncc-db");

        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const url = new URL(request.url);
        const search = url.searchParams.get("search")?.trim().slice(0, 100) || null;
        const batch = url.searchParams.get("batch");
        const wing = url.searchParams.get("wing");
        const course = url.searchParams.get("course");
        const { page, limit } = parsePagination(url.searchParams, 25, 100);

        try {
          const admin = await getAdmin();
          let query = admin.from("cadets").select("*", { count: "exact" });

          if (batch) query = query.eq("batch", batch);
          if (wing) query = query.eq("wing", wing);
          if (course) query = query.eq("course", course);
          if (search) {
            query = query.or(
              ["full_name", "enrollment_id", "sbu_id", "mobile", "email"]
                .map((column) => postgrestOrClause(column, "ilike", search, { contains: true }))
                .join(","),
            );
          }

          const { data, count, error } = await query
            .order("full_name", { ascending: true })
            .range((page - 1) * limit, page * limit - 1);
          if (error) throw error;

          const { auditRegisterAccess } = await import("@backend/lib/audit-log.server");
          const { extractClientIp } = await import("@backend/lib/validation.schemas");
          const audit = await auditRegisterAccess({
            actorId: gate.actorId || gate.officerName || "officer",
            actorRole: gate.role,
            kind: "read",
            target: "cadet_register",
            ip: extractClientIp(request),
            recordCount: (data ?? []).length,
          });
          if (!audit.ok) console.error("[cadets] register-read audit failed:", audit.error);

          return json({
            success: true,
            data: {
              cadets: (data ?? []).map((row) => mapCadet(row)),
              count: (data ?? []).length,
              total: count ?? 0,
              page,
              totalPages: Math.max(1, Math.ceil((count ?? 0) / limit)),
            },
          });
        } catch {
          return json({ success: false, error: "Database error fetching cadet register" }, 500);
        }
      },

      /** Officer-only sync of the shipped nominal roll into the register. */
      POST: async ({ request }) => {
        const { requireOfficer, syncRoster } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        try {
          const result = await syncRoster();
          return json({ success: true, data: result });
        } catch {
          return json({ success: false, error: "Roster sync failed" }, 500);
        }
      },
    },
  },
});
