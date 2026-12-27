import { createFileRoute } from "@tanstack/react-router";
import { json } from "@backend/lib/ncc-db";
import { getRedisStatus } from "@backend/lib/redis.server";
import { checkSupabaseAdminHealth } from "@backend/integrations/supabase/client.server";

const STARTED_AT = Date.now();

export const Route = createFileRoute("/api/v1/health")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const probeType = url.searchParams.get("type") || "health";
        const noCacheHeaders = {
          "Cache-Control": "no-cache, no-store, must-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        };

        // Public response is minimal: status + timestamp only. Detailed
        // dependency/memory diagnostics require an officer session
        // (?type=detail) and never leak raw error messages.
        const wantsDetail = probeType === "detail" || probeType === "readiness";
        if (!wantsDetail) {
          return json({ status: "ok", timestamp: new Date().toISOString() }, 200, noCacheHeaders);
        }
        const { requireOfficer } = await import("@backend/lib/cadet-registry.server");
        const gate = await requireOfficer(request);
        if (!gate.ok) {
          return json({ status: "ok", timestamp: new Date().toISOString() }, 200, noCacheHeaders);
        }

        // Primary Database (Supabase PostgreSQL) readiness check
        const supabaseHealth = await checkSupabaseAdminHealth();

        // Redis cache status probe
        let redisStatus: { mode: string; connected: boolean; error?: string } = {
          mode: "unknown",
          connected: false,
        };
        try {
          redisStatus = await getRedisStatus();
        } catch (err) {
          console.error("[health] redis probe failed", err);
          redisStatus = { mode: "memory", connected: false, error: "Cache service degraded" };
        }

        const mem = process.memoryUsage();
        const memoryUsageMb = Math.round((mem.heapUsed / 1024 / 1024) * 100) / 100;
        const rssMb = Math.round((mem.rss / 1024 / 1024) * 100) / 100;

        // Overall system readiness: Primary Supabase DB must be operational
        const isHealthy = supabaseHealth.connected;

        return json(
          {
            success: isHealthy,
            status: isHealthy ? "HEALTHY" : "DEGRADED",
            probe: probeType,
            service: "19 JHR BN NCC SBU Data Engine",
            version: "3.2.0",
            timestamp: new Date().toISOString(),
            uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
            checks: {
              database: {
                status: supabaseHealth.status,
                connected: supabaseHealth.connected,
                latencyMs: supabaseHealth.latencyMs ?? 0,
                ...(supabaseHealth.error ? { error: "Primary database unreachable" } : {}),
              },
              redis: {
                mode: redisStatus.mode,
                connected: redisStatus.connected,
                ...(redisStatus.error ? { error: "Cache service degraded" } : {}),
              },
              memory: {
                heapUsedMb: memoryUsageMb,
                rssMb,
              },
            },
          },
          isHealthy ? 200 : 503,
          noCacheHeaders,
        );
      },
    },
  },
});
