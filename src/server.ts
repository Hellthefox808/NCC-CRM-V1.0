import "@backend/lib/error-capture";

import { consumeLastCapturedError } from "@backend/lib/error-capture";
import { renderErrorPage } from "@backend/lib/error-page";
import { checkCsrf } from "@backend/lib/auth-session.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export const ALLOWED_ORIGINS = ["https://19th-jh-ncc-crm-v1-0.vercel.app", "https://ncc.sbu.ac.in"];

export function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  const extra = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (extra.includes(origin)) return true;
  // Localhost origins are trusted only outside production.
  if (
    process.env.NODE_ENV !== "production" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  ) {
    return true;
  }
  return false;
}

// CSP: eval-based script execution removed. `unsafe-inline` for scripts is retained only
// because TanStack Start SSR emits inline hydration scripts and there is no
// nonce plumbing yet; styles need it for inline style attributes/Tailwind.
// Follow-up: nonce-based script-src, then drop script unsafe-inline.
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' ws: wss: https:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";

export function getCorsOrigin(origin: string | null): string {
  if (origin && isAllowedOrigin(origin)) {
    return origin;
  }
  return ALLOWED_ORIGINS[0];
}

function mergeVary(headers: Headers, required: string[]): void {
  const existing = (headers.get("Vary") || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const seen = new Set(existing.map((v) => v.toLowerCase()));
  for (const token of required) {
    if (!seen.has(token.toLowerCase())) {
      existing.push(token);
      seen.add(token.toLowerCase());
    }
  }
  headers.set("Vary", existing.join(", "));
}

const API_ERROR_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

function apiJsonError(status: number, error: string, code: string): Response {
  return new Response(JSON.stringify({ success: false, error, code }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": API_ERROR_CSP,
    },
  });
}

function applyCorsHeaders(response: Response, origin: string | null): Response {
  const newHeaders = new Headers(response.headers);
  const allowOrigin = getCorsOrigin(origin);
  newHeaders.set("Access-Control-Allow-Origin", allowOrigin);
  newHeaders.set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD");
  newHeaders.set(
    "Access-Control-Allow-Headers",
    "Content-Type, X-Requested-With, X-CSRF-Token, X-Request-ID, X-Client-Version, Idempotency-Key",
  );
  newHeaders.set("Access-Control-Allow-Credentials", "true");
  if (!newHeaders.has("X-Content-Type-Options")) {
    newHeaders.set("X-Content-Type-Options", "nosniff");
  }
  if (!newHeaders.has("X-Frame-Options")) {
    newHeaders.set("X-Frame-Options", "SAMEORIGIN");
  }
  newHeaders.set("X-XSS-Protection", "1; mode=block");
  if (!newHeaders.has("Referrer-Policy")) {
    newHeaders.set("Referrer-Policy", "strict-origin-when-cross-origin");
  }
  if (!newHeaders.has("Permissions-Policy")) {
    newHeaders.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  }
  if (!newHeaders.has("Strict-Transport-Security")) {
    newHeaders.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
  }
  if (!newHeaders.has("Content-Security-Policy")) {
    newHeaders.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  }
  mergeVary(newHeaders, ["Accept-Encoding", "Origin"]);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    const origin = request.headers.get("origin");

    // Handle CORS preflight requests
    if (request.method === "OPTIONS") {
      const allowOrigin = getCorsOrigin(origin);
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": allowOrigin,
          "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD",
          "Access-Control-Allow-Headers":
            "Content-Type, X-Requested-With, X-CSRF-Token, X-Request-ID, X-Client-Version, Idempotency-Key",
          "Access-Control-Allow-Credentials": "true",
          "Access-Control-Max-Age": "86400",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "SAMEORIGIN",
          "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
          "Referrer-Policy": "strict-origin-when-cross-origin",
          "Content-Security-Policy": CONTENT_SECURITY_POLICY,
        },
      });
    }

    // CSRF: cookie-authenticated mutating API routes require a same-origin
    // Origin/Referer (see checkCsrf). Covers every /api/ handler centrally.
    const pathname = new URL(request.url).pathname;
    const isApi = pathname.startsWith("/api/");
    if (isApi) {
      const csrf = checkCsrf(request);
      if (!csrf.ok) {
        return applyCorsHeaders(
          apiJsonError(403, "Cross-site request blocked.", "CSRF_BLOCKED"),
          origin,
        );
      }
    }

    try {
      const handler = await getServerEntry();
      const rawResponse = await handler.fetch(request, env, ctx);
      const normalized = await normalizeCatastrophicSsrResponse(rawResponse);
      // Unknown /api/* routes fall through to TanStack Router's HTML NotFound page;
      // normalize them to a strict JSON 404 envelope so API clients never parse HTML.
      if (
        isApi &&
        normalized.status === 404 &&
        (normalized.headers.get("content-type") ?? "").includes("text/html")
      ) {
        return applyCorsHeaders(apiJsonError(404, "API endpoint not found.", "NOT_FOUND"), origin);
      }
      return applyCorsHeaders(normalized, origin);
    } catch (error) {
      console.error(error);
      const errorResp = isApi
        ? apiJsonError(500, "Internal server error.", "INTERNAL_ERROR")
        : new Response(renderErrorPage(), {
            status: 500,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
      return applyCorsHeaders(errorResp, origin);
    }
  },
};
