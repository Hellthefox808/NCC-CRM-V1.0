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

        // Fast liveness probe: no dependency queries, no auth required.
        if (probeType === "liveness") {
          return json(
            { status: "ALIVE", timestamp: new Date().toISOString() },
            200,
            noCacheHeaders,
          );
        }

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

        // Run independent dependency probes concurrently with bounded deadlines.
        const withTimeout = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
          new Promise((resolve) => {
            const timer = setTimeout(() => resolve(fallback), ms);
            promise
              .then((val) => {
                clearTimeout(timer);
                resolve(val);
              })
              .catch(() => {
                clearTimeout(timer);
                resolve(fallback);
              });
          });

        const [supabaseHealth, redisStatus] = await Promise.all([
          withTimeout(checkSupabaseAdminHealth(), 5000, {
            status: "DISCONNECTED" as const,
            connected: false,
            error: "Probe timed out",
          }),
          withTimeout<{ mode: string; connected: boolean; error?: string }>(
            getRedisStatus(),
            3000,
            { mode: "memory", connected: false, error: "Cache service degraded" },
          ),
        ]);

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
