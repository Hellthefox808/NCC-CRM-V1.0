/**
 * Shared `fetch` for every Supabase client (server admin, auth middleware,
 * browser client).
 *
 * Two jobs:
 *  1. API-key header handling for new-format Supabase keys
 *     (`sb_publishable_…` / `sb_secret_…` are opaque strings, not bearer
 *     JWTs, so they must not be sent as `Authorization: Bearer …`).
 *  2. A bounded per-request timeout. Without it, an unreachable Supabase
 *     (DB outage, DNS black hole, stalled connection) hangs the calling
 *     API route until some outer proxy/client timeout fires — requests
 *     must instead fail fast and surface as the route's normal generic
 *     error (401/404/500 as designed).
 *
 * The timeout is configurable via `SUPABASE_FETCH_TIMEOUT_MS` on the
 * server (or `VITE_SUPABASE_FETCH_TIMEOUT_MS` in the browser bundle,
 * where only `VITE_`-prefixed variables exist). It is resolved per
 * request so the cached server client honours env changes, and clamped
 * to a sane range so a typo can neither disable the bound nor make
 * every query fail instantly.
 *
 * Note on retries: postgrest-js retries idempotent (GET/HEAD/OPTIONS)
 * requests on fetch errors, and a timeout abort (`TimeoutError`) is not
 * treated as a manual cancellation, so clients using this fetch also set
 * `db: { retry: false }`. Otherwise one timed-out GET would be retried
 * up to 3 more times with backoff and the effective bound would be
 * ~4× the configured timeout instead of the timeout itself.
 */

export const DEFAULT_SUPABASE_FETCH_TIMEOUT_MS = 5_000;
export const MIN_SUPABASE_FETCH_TIMEOUT_MS = 100;
export const MAX_SUPABASE_FETCH_TIMEOUT_MS = 30_000;

/**
 * Resolves the fetch timeout from an explicit value or the environment.
 * Unset / non-numeric / non-positive values fall back to the default;
 * valid values are clamped to [MIN, MAX].
 */
export function resolveSupabaseFetchTimeoutMs(raw?: string | number | null): number {
  const value =
    raw ??
    (typeof process !== "undefined" ? process.env?.["SUPABASE_FETCH_TIMEOUT_MS"] : undefined) ??
    (typeof import.meta !== "undefined"
      ? import.meta.env?.["VITE_SUPABASE_FETCH_TIMEOUT_MS"]
      : undefined);

  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;
  }
  return Math.min(
    MAX_SUPABASE_FETCH_TIMEOUT_MS,
    Math.max(MIN_SUPABASE_FETCH_TIMEOUT_MS, Math.round(parsed)),
  );
}

function isNewSupabaseApiKey(value: string): boolean {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
}

export interface SupabaseFetchOptions {
  /** Underlying fetch implementation; defaults to the global fetch. */
  baseFetch?: typeof fetch;
  /** Fixed timeout; defaults to `resolveSupabaseFetchTimeoutMs()` per request. */
  timeoutMs?: number;
}

export function createSupabaseFetch(
  supabaseKey: string,
  options: SupabaseFetchOptions = {},
): typeof fetch {
  const baseFetch = options.baseFetch ?? ((...args) => globalThis.fetch(...args));

  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );

    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }

    // New Supabase API keys are opaque strings, not bearer JWTs.
    if (
      isNewSupabaseApiKey(supabaseKey) &&
      headers.get("Authorization") === `Bearer ${supabaseKey}`
    ) {
      headers.delete("Authorization");
    }

    headers.set("apikey", supabaseKey);

    // Bound the request, preserving any caller-supplied cancellation:
    // abort when the caller aborts OR the timeout elapses, whichever first.
    // A hand-rolled controller + ref'd timer is used instead of
    // AbortSignal.timeout(): its timer is unref'd, so in a process with
    // nothing else keeping the event loop alive (tests, short-lived
    // serverless invocations) the timeout may never fire.
    const timeoutMs =
      options.timeoutMs !== undefined
        ? resolveSupabaseFetchTimeoutMs(options.timeoutMs)
        : resolveSupabaseFetchTimeoutMs();

    const callerSignals: AbortSignal[] = [];
    if (init?.signal) callerSignals.push(init.signal);
    if (typeof Request !== "undefined" && input instanceof Request && input.signal) {
      if (!callerSignals.includes(input.signal)) callerSignals.push(input.signal);
    }

    const controller = new AbortController();
    const onCallerAbort = (event: Event) => {
      controller.abort((event.target as AbortSignal).reason);
    };
    for (const callerSignal of callerSignals) {
      if (callerSignal.aborted) {
        controller.abort(callerSignal.reason);
        break;
      }
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const timer = controller.signal.aborted
      ? undefined
      : setTimeout(() => {
          controller.abort(
            new DOMException(`Supabase request timed out after ${timeoutMs}ms`, "TimeoutError"),
          );
        }, timeoutMs);

    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      for (const callerSignal of callerSignals) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    };

    return baseFetch(input, { ...init, headers, signal: controller.signal }).then(
      (response) => {
        cleanup();
        return response;
      },
      (error: unknown) => {
        cleanup();
        throw error;
      },
    );
  };
}
