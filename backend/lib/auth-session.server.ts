/**
 * Server-bound identity, session-token, CSRF and request-safety helpers.
 *
 * Security invariants enforced here (Worker A / P0 hardening):
 * - A client's `userType` is only a portal *hint*. Authorization role always
 *   comes from server records (`app_credentials.role`, then legacy officer /
 *   cadet records). Unknown role => fail closed.
 * - Raw session tokens are never stored or used as cache keys: only their
 *   SHA-256 hash is persisted (in the existing `app_sessions.token` column,
 *   so no migration is required for hashing; renaming that column to
 *   `token_hash` later is a cosmetic follow-up) and used for lookups.
 * - Session identity is cookie-only. Authorization headers, `x-user-*`
 *   headers and dev tokens are never accepted as identity.
 */
import crypto from "node:crypto";

export type ServerRole = "cadet" | "officer" | "admin";

/**
 * Legacy officer identifiers that predate `app_credentials.role`. These are
 * server-side records (already treated as the officer account by the OTP
 * request route), used ONLY as a fallback when the credential row carries
 * no role yet. Once Worker B's migration backfills `role`, the column wins.
 */
export const LEGACY_OFFICER_IDENTIFIERS = ["admin", "ano.sbu", "admin@sbu.ac.in"] as const;

export function normalizeCredentialRole(value: unknown): ServerRole | null {
  if (typeof value !== "string") return null;
  const role = value.trim().toLowerCase();
  if (role === "cadet" || role === "officer" || role === "admin") return role;
  return null;
}

export interface RoleResolutionInput {
  /** `app_credentials.role` when the column exists (Worker B migration). */
  credentialRole?: unknown;
  /** `cadet_users.role` legacy values: CADET | ANO | ADMIN | OFFICER. */
  cadetUserRole?: unknown;
  /** A matching row exists in the cadet register. */
  hasCadetRecord?: boolean;
  identifier?: string;
}

/**
 * Resolves the server-bound role for a verified credential.
 * Returns null when no server record establishes a role (fail closed).
 * The client-supplied portal hint is deliberately not an input.
 */
export function resolveServerRole(input: RoleResolutionInput): ServerRole | null {
  const credentialRole = normalizeCredentialRole(input.credentialRole);
  if (credentialRole) return credentialRole;

  if (typeof input.cadetUserRole === "string") {
    const legacy = input.cadetUserRole.trim().toUpperCase();
    if (legacy === "ANO" || legacy === "OFFICER") return "officer";
    if (legacy === "ADMIN" || legacy === "SUPER_ADMIN") return "admin";
    if (legacy === "CADET") return "cadet";
  }

  if (input.hasCadetRecord) return "cadet";

  const identifier = (input.identifier || "").trim().toLowerCase();
  if ((LEGACY_OFFICER_IDENTIFIERS as readonly string[]).includes(identifier)) {
    return "officer";
  }

  return null;
}

/**
 * Portal hint check. Officer/admin portal requires a server role of
 * officer|admin (admin counts as officer). Cadet portal is exact-match
 * cadet only (fail closed; officers use the officer portal).
 * No hint => any established server role may sign in.
 */
export function portalAllowed(serverRole: ServerRole | null, portalHint?: string | null): boolean {
  if (!serverRole) return false;
  if (portalHint === undefined || portalHint === null || portalHint === "") return true;
  const hint = portalHint.trim().toLowerCase();
  if (hint === "admin" || hint === "officer") {
    return serverRole === "officer" || serverRole === "admin";
  }
  if (hint === "cadet") return serverRole === "cadet";
  return false;
}

export function isOfficerRole(role: unknown): boolean {
  return role === "officer" || role === "admin";
}

// ── Session tokens ──────────────────────────────────────────────────────────

export function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** Cache key from an already-hashed SHA-256 session token. */
export function sessionCacheKeyFromHash(tokenHash: string): string {
  return `ncc:session:${tokenHash}`;
}

/** Cache keys contain the token hash, never the raw token. */
export function sessionCacheKey(token: string): string {
  return sessionCacheKeyFromHash(hashSessionToken(token));
}

export function generateSessionToken(): string {
  return `sess_${crypto.randomBytes(32).toString("hex")}`;
}

function cookieSecureSuffix(env: Record<string, string | undefined>): string {
  return env.NODE_ENV === "production" ? "; Secure" : "";
}

/** HttpOnly, SameSite=Strict session cookie; Secure in production. */
export function buildSessionCookie(
  token: string,
  maxAgeSeconds: number,
  env: Record<string, string | undefined> = process.env,
): string {
  return `ncc_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${cookieSecureSuffix(env)}`;
}

export function clearSessionCookie(env: Record<string, string | undefined> = process.env): string {
  return `ncc_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${cookieSecureSuffix(env)}`;
}

/** Cookie-only session identity. Bearer/dev/header identity is not accepted. */
export function sessionTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie") || "";
  const match = cookieHeader.match(/(?:^|;\s*)ncc_session=([^;]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// ── CSRF (Origin/Referer check for cookie-authenticated mutations) ─────────

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface CsrfCheck {
  ok: boolean;
  reason?: string;
}

/**
 * CSRF defence for cookie-authenticated mutating API routes.
 *
 * - Safe methods always pass.
 * - If an Origin (or Referer) header is present it must be same-origin with
 *   the request URL, or listed in `ALLOWED_ORIGINS` (comma-separated env).
 * - Requests carrying the session cookie must present a matching
 *   Origin/Referer (browsers always send Origin on cross-site POSTs, and
 *   SameSite=Strict already withholds the cookie cross-site; this is the
 *   second layer). Non-browser clients without a cookie (e.g. the public
 *   enrollment form's same-origin fetch sends Origin anyway) are unaffected
 *   unless they send a mismatched Origin.
 */
export function checkCsrf(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): CsrfCheck {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) return { ok: true };

  const allowed = new Set(
    (env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );

  const originHeader = request.headers.get("origin");
  const refererHeader = request.headers.get("referer");
  let sourceOrigin: string | null = null;
  if (originHeader) {
    sourceOrigin = originHeader;
  } else if (refererHeader) {
    try {
      sourceOrigin = new URL(refererHeader).origin;
    } catch {
      return { ok: false, reason: "invalid_referer" };
    }
  }

  if (sourceOrigin) {
    let requestOrigin: string;
    try {
      requestOrigin = new URL(request.url).origin;
    } catch {
      return { ok: false, reason: "invalid_request_url" };
    }
    if (sourceOrigin === requestOrigin || allowed.has(sourceOrigin)) return { ok: true };
    return { ok: false, reason: "cross_origin" };
  }

  if (sessionTokenFromRequest(request)) {
    return { ok: false, reason: "missing_origin" };
  }
  return { ok: true };
}

// ── Client IP (proxy headers only when explicitly trusted) ─────────────────

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-fA-F:]+$/;

export function isValidIp(value: string): boolean {
  if (IPV4_RE.test(value)) {
    return value.split(".").every((part) => Number(part) <= 255);
  }
  return value.includes(":") && IPV6_RE.test(value);
}

/**
 * Extracts the client IP for rate limiting / audit.
 *
 * `x-forwarded-for` / `x-real-ip` are attacker-controlled unless a trusted
 * proxy overwrites them, so they are honoured ONLY when `TRUST_PROXY` is set:
 * - unset / "false" / "0": ignore proxy headers, bucket as "unknown"
 *   (rate limits then apply per-account and to the shared unknown bucket).
 * - "true" / "1": trust the first `x-forwarded-for` entry (single proxy
 *   that sets/appends correctly), else `x-real-ip`.
 * - integer N > 1: trust N proxy hops; take the entry N positions from the
 *   right of `x-forwarded-for` (the address seen by the outermost trusted
 *   proxy).
 */
export function extractClientIpFromHeaders(
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): string {
  const trust = (env.TRUST_PROXY || "").trim().toLowerCase();
  if (!trust || trust === "false" || trust === "0") return "unknown";

  const forwardedFor = headers.get("x-forwarded-for");
  const entries = forwardedFor
    ? forwardedFor
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];

  let candidate: string | undefined;
  if (trust === "true" || trust === "1") {
    candidate = entries[0] || headers.get("x-real-ip")?.trim() || undefined;
  } else {
    const hops = Number.parseInt(trust, 10);
    if (Number.isInteger(hops) && hops > 1 && entries.length > 0) {
      candidate = entries[Math.max(0, entries.length - hops)];
    }
  }

  return candidate && isValidIp(candidate) ? candidate : "unknown";
}

// ── PostgREST filter escaping ───────────────────────────────────────────────

/** Escapes LIKE/ILIKE wildcards (`%`, `_`, `*`) and the escape char itself. */
export function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_*]/g, (ch) => `\\${ch}`);
}

/**
 * Builds one safely-quoted PostgREST `.or()` clause. Values are wrapped in
 * double quotes (escaping `"` and `\`) so commas/parentheses in user input
 * cannot break out into additional filter clauses. For ilike, wildcards in
 * the value are escaped; pass `contains: true` for a `%value%` search.
 */
export function postgrestOrClause(
  column: string,
  operator: "eq" | "ilike",
  value: string,
  options: { contains?: boolean; suffixWildcard?: boolean } = {},
): string {
  let pattern = operator === "ilike" ? escapeIlikePattern(value) : value;
  if (options.contains) pattern = `%${pattern}%`;
  if (options.suffixWildcard) pattern = `%${pattern}`;
  const quoted = `"${pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `${column}.${operator}.${quoted}`;
}

// ── Masking / pagination / misc ─────────────────────────────────────────────

/** Masks a mobile for logs/responses, keeping only the last 2 digits. */
export function maskMobile(value: string | null | undefined): string {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length <= 2) return "••";
  return `${"•".repeat(Math.min(8, digits.length - 2))}${digits.slice(-2)}`;
}

/** "A. S." style masked name for public status responses. */
export function maskPersonName(value: string | null | undefined): string {
  const parts = String(value || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "Applicant";
  return parts.map((part) => `${part[0].toUpperCase()}.`).join(" ");
}

export interface Pagination {
  page: number;
  limit: number;
}

/** Bounds list pagination: page >= 1, 1 <= limit <= 100. */
export function parsePagination(
  searchParams: URLSearchParams,
  defaultLimit = 50,
  maxLimit = 100,
): Pagination {
  const rawPage = Number.parseInt(searchParams.get("page") || "1", 10);
  const rawLimit = Number.parseInt(searchParams.get("limit") || String(defaultLimit), 10);
  return {
    page: Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1,
    limit: Number.isFinite(rawLimit) ? Math.min(maxLimit, Math.max(1, rawLimit)) : defaultLimit,
  };
}

/** Only idempotent methods may be retried automatically by the client SDK. */
export function isRetryableMethod(method: string | undefined): boolean {
  const normalized = (method || "GET").toUpperCase();
  return normalized === "GET" || normalized === "HEAD";
}

export interface AiHistoryMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * Forces client-supplied AI chat history to user/assistant turns only.
 * Any `system` (or other) role injected by the client is dropped, content
 * is bounded, and only the most recent turns are kept.
 */
export function sanitizeAiHistory(history: unknown, maxTurns = 6): AiHistoryMessage[] {
  if (!Array.isArray(history)) return [];
  const cleaned: AiHistoryMessage[] = [];
  for (const entry of history) {
    if (!entry || typeof entry !== "object") continue;
    const { role, content } = entry as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "assistant") continue;
    if (typeof content !== "string" || !content.trim()) continue;
    cleaned.push({ role, content: content.slice(0, 2000) });
  }
  return cleaned.slice(-maxTurns);
}
