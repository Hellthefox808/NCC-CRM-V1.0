import { createFileRoute } from "@tanstack/react-router";
import { boundedJsonObjectSchema, validateRequestBody } from "@backend/lib/validation.schemas";
import { getAdmin, json } from "@backend/lib/ncc-db";
import { getOrSetCache, invalidateCachePrefix } from "@backend/lib/cache.server";

export const Route = createFileRoute("/api/v1/annual-plans")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const year = url.searchParams.get("year") || "2026";
        const parsedYear = parseInt(year, 10);
        if (isNaN(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
          return json({ success: false, error: "Invalid plan year parameter." }, 400);
        }

        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const officerGate = await requireOfficer(request);
        const audience = officerGate.ok ? "officer" : "public";
        const cacheKey = `ncc:annual_plans:${audience}:${parsedYear}`;

        try {
          const plans = await getOrSetCache(cacheKey, 120, async () => {
            const admin = await getAdmin();
            let query = admin
              .from("annual_plans")
              .select("*")
              .eq("plan_year", parsedYear)
              .order("created_at", { ascending: true })
              .limit(100);
            if (!officerGate.ok) query = query.neq("status", "DRAFT");
            const { data, error } = await query;

            if (error) throw error;
            return data ?? [];
          });

          return json(
            {
              success: true,
              data: { plans },
            },
            200,
            audience === "public"
              ? { "Cache-Control": "public, max-age=120, stale-while-revalidate=300" }
              : { "Cache-Control": "private, no-store" },
          );
        } catch {
          return json({ success: false, error: "Failed to fetch annual plans" }, 500);
        }
      },

      POST: async ({ request }) => {
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) return json({ success: false, error: gate.error }, gate.status);

        const rawBody = await request.json().catch(() => ({}));
        const validation = validateRequestBody(boundedJsonObjectSchema, rawBody, "request");
        if (!validation.success) {
          return json({ success: false, error: validation.error, code: "VALIDATION_FAILED" }, 400);
        }
        const body = validation.data as Record<string, unknown>;
        const title = typeof body.title === "string" ? body.title : "";
        const targetMonth = typeof body.targetMonth === "string" ? body.targetMonth : "";
        if (!title || !targetMonth) {
          return json({ success: false, error: "Title and targetMonth are required." }, 400);
        }

        const planYear = body.planYear === undefined ? 2026 : Number(body.planYear);
        if (!Number.isInteger(planYear) || planYear < 2000 || planYear > 2100) {
          return json({ success: false, error: "planYear must be between 2000 and 2100." }, 400);
        }

        try {
          const admin = await getAdmin();
          const { data, error } = await admin
            .from("annual_plans")
            .insert({
              plan_year: planYear,
              title,
              category: (body.category as string) || "Training",
              target_month: targetMonth,
              status: (body.status as string) || "PLANNED",
              remarks: (body.remarks as string) || "",
            })
            .select("*")
            .single();

          if (error) throw error;

          // Invalidate cached annual plans
          await invalidateCachePrefix("ncc:annual_plans");

          return json({ success: true, data: { plan: data } }, 201);
        } catch {
          return json({ success: false, error: "Failed to create annual plan entry" }, 500);
        }
      },
    },
  },
});
