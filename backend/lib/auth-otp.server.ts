import crypto from "node:crypto";
import { getAdmin } from "./ncc-db.ts";

export const OTP_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
/** Throttle window — one code per identifier per 45 seconds. */
const RESEND_COOLDOWN_MS = 45 * 1000;

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * OTP codes are stored as HMAC-SHA256 keyed by a server secret, so a leaked
 * `auth_otp_codes` table cannot be brute-forced offline (6-digit space).
 * Secret source: `OTP_SECRET`, falling back to `SESSION_SECRET`. In
 * production a missing secret fails closed; outside production a fixed
 * dev-only secret keeps local flows working. Rotating the secret simply
 * invalidates outstanding codes (10-minute TTL).
 */
function otpSecret(): string {
  const secret = process.env.OTP_SECRET || process.env.SESSION_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("OTP_SECRET (or SESSION_SECRET) must be configured in production");
  }
  return "dev-only-otp-secret-not-for-production";
}

export const hashCode = async (code: string, identifier: string): Promise<string> =>
  crypto
    .createHmac("sha256", otpSecret())
    .update(`${code}:${identifier.trim().toLowerCase()}`)
    .digest("hex");

export async function hashPassword(password: string, _identifier?: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt$N=16384,r=8,p=1$${salt}$${derived}`;
}

export async function verifyPasswordHash(
  password: string,
  storedHash: string,
  identifier?: string,
): Promise<boolean> {
  if (!storedHash) return false;
  if (storedHash.startsWith("scrypt$")) {
    const parts = storedHash.split("$");
    if (parts.length < 4) return false;
    const salt = parts[2];
    const originalHash = parts[3];
    const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
    try {
      return crypto.timingSafeEqual(Buffer.from(derived, "hex"), Buffer.from(originalHash, "hex"));
    } catch {
      return false;
    }
  }
  // Backward compatibility check for legacy SHA-256 hashes during migration
  const legacyHash = await sha256(
    `ncc-portal:${(identifier || "").trim().toLowerCase()}:${password}`,
  );
  return (
    legacyHash.length === storedHash.length &&
    crypto.timingSafeEqual(Buffer.from(legacyHash), Buffer.from(storedHash))
  );
}

export function generateOtp(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}

/** Masks an email or mobile so the UI can confirm the destination safely. */
export function maskDestination(value: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "your registered contact";
  if (raw.includes("@")) {
    const [user, domain] = raw.split("@");
    const head = user.slice(0, 2);
    return `${head}${"•".repeat(Math.max(2, user.length - 2))}@${domain}`;
  }
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 4
    ? `${"•".repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`
    : raw;
}

export interface IssuedOtp {
  code: string;
  destination: string;
  expiresAt: string;
}

interface MemoryOtpRecord {
  id: string;
  identifier: string;
  purpose: string;
  codeHash: string;
  destination: string;
  attempts: number;
  expiresAt: Date;
  consumedAt?: Date;
  createdAt: Date;
}

const MAX_MEMORY_OTPS = 1000;
const memoryOtps: MemoryOtpRecord[] = [];

/** Clears all in-memory OTP codes (used in tests and state resets). */
export function clearMemoryOtps(): void {
  memoryOtps.length = 0;
}

/** Prunes expired and consumed in-memory OTPs. */
function pruneMemoryOtps(): void {
  const now = Date.now();
  for (let i = memoryOtps.length - 1; i >= 0; i--) {
    const t = memoryOtps[i];
    if (t.consumedAt || t.expiresAt.getTime() < now) {
      memoryOtps.splice(i, 1);
    }
  }
  if (memoryOtps.length > MAX_MEMORY_OTPS) {
    memoryOtps.splice(0, memoryOtps.length - MAX_MEMORY_OTPS);
  }
}

/** Creates and stores a fresh code. Returns null when throttled. Resilient to DB offline. */
export async function issueOtp(
  identifier: string,
  destination: string,
  purpose = "password_reset",
): Promise<IssuedOtp | null> {
  const key = identifier.trim().toLowerCase();
  const now = Date.now();

  // Check in-memory cooldown first
  pruneMemoryOtps();
  const recentMem = memoryOtps
    .filter((o) => o.identifier === key && o.purpose === purpose)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

  if (recentMem && now - recentMem.createdAt.getTime() < RESEND_COOLDOWN_MS) {
    return null;
  }

  // Check database cooldown if DB is reachable
  try {
    const admin = await getAdmin();
    const { data: recent } = await admin
      .from("auth_otp_codes")
      .select("created_at")
      .eq("identifier", key)
      .eq("purpose", purpose)
      .order("created_at", { ascending: false })
      .limit(1);

    const last = recent?.[0]?.created_at;
    if (last && now - new Date(last).getTime() < RESEND_COOLDOWN_MS) return null;
  } catch {
    // DB offline/unconfigured: fallback to memory check done above
  }

  const code = generateOtp();
  const expiresAt = new Date(now + OTP_TTL_MINUTES * 60 * 1000);
  const codeHash = await hashCode(code, key);

  // Store in memory cache
  const memoryRecord: MemoryOtpRecord = {
    id: crypto.randomUUID(),
    identifier: key,
    purpose,
    codeHash,
    destination,
    attempts: 0,
    expiresAt,
    createdAt: new Date(now),
  };
  memoryOtps.push(memoryRecord);

  // Attempt database persistence
  try {
    const admin = await getAdmin();
    await admin.from("auth_otp_codes").insert({
      identifier: key,
      purpose,
      code_hash: codeHash,
      destination,
      expires_at: expiresAt.toISOString(),
    });
  } catch {
    // Database unconfigured or unreachable — memory fallback active
  }

  return { code, destination, expiresAt: expiresAt.toISOString() };
}

export interface VerifyResult {
  ok: boolean;
  error?: string;
  code?: string;
}

/** Checks a submitted code against the newest unconsumed code for the identifier. */
export async function verifyOtp(
  identifier: string,
  code: string,
  purpose = "password_reset",
): Promise<VerifyResult> {
  const key = identifier.trim().toLowerCase();
  const submitted = await hashCode(String(code).trim(), key);

  // 1. Try querying primary database
  try {
    const admin = await getAdmin();
    const { data: rows, error } = await admin
      .from("auth_otp_codes")
      .select("id, code_hash, attempts, consumed_at, expires_at")
      .eq("identifier", key)
      .eq("purpose", purpose)
      .is("consumed_at", null)
      .order("created_at", { ascending: false })
      .limit(1);

    if (!error && rows && rows.length > 0) {
      const row = rows[0] as {
        id: string;
        code_hash: string;
        attempts: number;
        consumed_at: string | null;
        expires_at: string;
      };

      if (new Date(row.expires_at).getTime() < Date.now()) {
        return {
          ok: false,
          error: "This code has expired. Request a new one.",
          code: "OTP_EXPIRED",
        };
      }
      if (row.attempts >= MAX_ATTEMPTS) {
        return {
          ok: false,
          error: "Too many incorrect attempts. Request a new code.",
          code: "OTP_LOCKED",
        };
      }

      let hashesMatch = false;
      try {
        hashesMatch =
          submitted.length === row.code_hash.length &&
          crypto.timingSafeEqual(Buffer.from(submitted), Buffer.from(row.code_hash));
      } catch {
        hashesMatch = false;
      }

      if (!hashesMatch) {
        // Atomic conditional increment: only applies if attempts has not
        // moved since our read and the code is still unconsumed, so
        // parallel guesses cannot exceed MAX_ATTEMPTS.
        const { data: bumped } = await admin
          .from("auth_otp_codes")
          .update({ attempts: row.attempts + 1 })
          .eq("id", row.id)
          .eq("attempts", row.attempts)
          .is("consumed_at", null)
          .select("id");
        if (!bumped || bumped.length === 0) {
          return {
            ok: false,
            error: "Incorrect code. Request a new code.",
            code: "OTP_INVALID",
          };
        }
        const left = MAX_ATTEMPTS - (row.attempts + 1);
        return {
          ok: false,
          error: `Incorrect code. ${left > 0 ? `${left} attempt${left === 1 ? "" : "s"} remaining.` : "Request a new code."}`,
          code: "OTP_INVALID",
        };
      }

      // Atomic consumption: exactly one concurrent verifier wins.
      const { data: consumedRows } = await admin
        .from("auth_otp_codes")
        .update({ consumed_at: new Date().toISOString() })
        .eq("id", row.id)
        .is("consumed_at", null)
        .lt("attempts", MAX_ATTEMPTS)
        .select("id");
      if (!consumedRows || consumedRows.length === 0) {
        return {
          ok: false,
          error: "This code has already been used. Request a new one.",
          code: "OTP_CONSUMED",
        };
      }

      // Also consume in memory if mirrored
      const memMatch = memoryOtps.find((m) => m.identifier === key && m.codeHash === row.code_hash);
      if (memMatch) memMatch.consumedAt = new Date();

      return { ok: true };
    }
  } catch {
    // Database error or offline — fall through to in-memory verification
  }

  // 2. Fallback to in-memory OTP verification
  pruneMemoryOtps();
  const memRec = memoryOtps
    .filter((o) => o.identifier === key && o.purpose === purpose && !o.consumedAt)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

  if (!memRec) {
    return {
      ok: false,
      error: "No active verification code. Request a new one.",
      code: "OTP_NOT_FOUND",
    };
  }

  if (memRec.expiresAt.getTime() < Date.now()) {
    return { ok: false, error: "This code has expired. Request a new one.", code: "OTP_EXPIRED" };
  }

  if (memRec.attempts >= MAX_ATTEMPTS) {
    return {
      ok: false,
      error: "Too many incorrect attempts. Request a new code.",
      code: "OTP_LOCKED",
    };
  }

  let memHashesMatch = false;
  try {
    memHashesMatch =
      submitted.length === memRec.codeHash.length &&
      crypto.timingSafeEqual(Buffer.from(submitted), Buffer.from(memRec.codeHash));
  } catch {
    memHashesMatch = false;
  }

  if (!memHashesMatch) {
    memRec.attempts += 1;
    const left = MAX_ATTEMPTS - memRec.attempts;
    return {
      ok: false,
      error: `Incorrect code. ${left > 0 ? `${left} attempt${left === 1 ? "" : "s"} remaining.` : "Request a new code."}`,
      code: "OTP_INVALID",
    };
  }

  memRec.consumedAt = new Date();
  return { ok: true };
}

/** Stores (or replaces) the portal password for an identifier. */
export async function setPortalPassword(identifier: string, password: string) {
  const admin = await getAdmin();
  const key = identifier.trim().toLowerCase();
  const { error } = await admin.from("app_credentials").upsert(
    {
      identifier: key,
      password_hash: await hashPassword(password, key),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "identifier" },
  );
  if (error) throw error;
}

/**
 * Returns true/false when a stored password exists for the identifier,
 * or null when the account has never set one.
 */
export async function checkPortalPassword(
  identifier: string,
  password: string,
): Promise<boolean | null> {
  const result = await verifyPortalCredential(identifier, password);
  if (result.status === "not_activated") return null;
  return result.status === "ok";
}

/**
 * True only when PostgREST/Postgres reports that `app_credentials.role`
 * does not exist yet (pre-migration deployment): SQLSTATE 42703
 * (undefined_column) or PGRST204 (column not in schema cache). Timeouts
 * and other fetch/DB errors return false so callers fail fast instead of
 * retrying against an unreachable database.
 */
function isMissingRoleColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "42703" || code === "PGRST204") return true;
  return (
    typeof message === "string" &&
    /column\s+.*\brole\b.*does not exist|could not find the 'role' column/i.test(message)
  );
}

export interface PortalCredentialResult {
  status: "ok" | "invalid" | "not_activated";
  /** Server-bound role from `app_credentials.role`; null pre-migration. */
  credentialRole: string | null;
}

/**
 * Verifies a portal password and returns the server-bound credential role.
 * Reads `app_credentials.role` when present (Worker B migration); falls back
 * to a role-less select on deployments without the column yet, in which case
 * the caller resolves the role from officer/cadet records. A successful
 * legacy unsalted-SHA-256 match is transparently upgraded to scrypt.
 */
export async function verifyPortalCredential(
  identifier: string,
  password: string,
): Promise<PortalCredentialResult> {
  const admin = await getAdmin();
  const key = identifier.trim().toLowerCase();

  // Named row type: `role` is added by migration, so it stays optional here
  // and generated Supabase types may not include it yet.
  type CredentialRow = { password_hash: string; role?: string | null };
  let row: CredentialRow | null = null;
  // `role` arrives with Worker B's migration; generated types may lag.
  const untypedAdmin = admin as unknown as {
    from: (table: string) => {
      select: (cols: string) => {
        eq: (
          col: string,
          value: string,
        ) => {
          maybeSingle: () => Promise<{
            data: CredentialRow | null;
            error: unknown;
          }>;
        };
      };
    };
  };
  const withRole = await untypedAdmin
    .from("app_credentials")
    .select("password_hash, role")
    .eq("identifier", key)
    .maybeSingle();
  if (!withRole.error) {
    row = withRole.data;
  } else if (isMissingRoleColumnError(withRole.error)) {
    // Pre-migration deployment without app_credentials.role: retry
    // role-less. Any other error (timeout, DB unreachable, 5xx) must NOT
    // trigger a second query — it would just hang/time out again and
    // double the login latency during an outage. Falling through with
    // row=null yields the same generic not_activated 401 as an unknown
    // identifier, so an outage leaks nothing about the account.
    const withoutRole = await admin
      .from("app_credentials")
      .select("password_hash")
      .eq("identifier", key)
      .maybeSingle();
    row = withoutRole.data as CredentialRow | null;
  }

  if (!row) return { status: "not_activated", credentialRole: null };
  const credentialRole = typeof row.role === "string" ? row.role : null;
  const ok = await verifyPasswordHash(password, row.password_hash, key);
  if (!ok) return { status: "invalid", credentialRole };

  if (!row.password_hash.startsWith("scrypt$")) {
    // Upgrade-on-login: replace the legacy hash with scrypt (best effort;
    // a failed upgrade must not block a valid sign-in).
    try {
      await admin
        .from("app_credentials")
        .update({
          password_hash: await hashPassword(password, key),
          updated_at: new Date().toISOString(),
        })
        .eq("identifier", key)
        .eq("password_hash", row.password_hash);
    } catch {
      // Retried on next successful login.
    }
  }

  return { status: "ok", credentialRole };
}

export interface ActivationTokenResult {
  rawToken: string;
  expiresAt: string;
}

interface TokenRecord {
  identifier: string;
  purpose: string;
  tokenHash: string;
  destination: string;
  expiresAt: Date;
  consumedAt?: Date;
}

const MAX_MEMORY_TOKENS = 1000;
const memoryTokens: TokenRecord[] = [];

/** Clears all in-memory token fallbacks (used in tests and state reset). */
export function clearMemoryTokens(): void {
  memoryTokens.length = 0;
}

/** Prunes expired and consumed tokens to prevent memory leaks under sustained operation. */
function pruneMemoryTokens(): void {
  const now = Date.now();
  for (let i = memoryTokens.length - 1; i >= 0; i--) {
    const t = memoryTokens[i];
    if (t.consumedAt || t.expiresAt.getTime() < now) {
      memoryTokens.splice(i, 1);
    }
  }
  if (memoryTokens.length > MAX_MEMORY_TOKENS) {
    memoryTokens.splice(0, memoryTokens.length - MAX_MEMORY_TOKENS);
  }
}

/** Issues a high-entropy, single-use activation/reset token. Returns rawToken (only HASH stored). */
export async function issueActivationToken(
  identifier: string,
  destination = "",
  purpose = "ACCOUNT_ACTIVATION",
  ttlMinutes = 30,
): Promise<ActivationTokenResult> {
  const key = identifier.trim().toLowerCase();
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = await sha256(rawToken);
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);

  pruneMemoryTokens();
  memoryTokens.push({
    identifier: key,
    purpose,
    tokenHash,
    destination,
    expiresAt,
  });

  try {
    const admin = await getAdmin();
    await admin.from("auth_otp_codes").insert({
      identifier: key,
      purpose,
      code_hash: tokenHash,
      destination,
      expires_at: expiresAt.toISOString(),
    });
  } catch {
    // Supabase unconfigured or offline
  }

  return { rawToken, expiresAt: expiresAt.toISOString() };
}

/** Verifies a raw token without consuming it (useful for activation page pre-check). */
export async function verifyActivationToken(
  rawToken: string,
  purpose?: string,
): Promise<{ ok: boolean; error?: string; identifier?: string; code?: string }> {
  if (!rawToken || typeof rawToken !== "string") {
    return { ok: false, error: "Missing or invalid activation token", code: "INVALID_TOKEN" };
  }
  const tokenHash = await sha256(rawToken.trim());

  try {
    const admin = await getAdmin();
    let query = admin
      .from("auth_otp_codes")
      .select("id, identifier, purpose, expires_at, consumed_at")
      .eq("code_hash", tokenHash)
      .is("consumed_at", null);

    if (purpose) {
      query = query.eq("purpose", purpose);
    }

    const { data: rows, error } = await query.limit(1);
    if (error) throw error;

    const row = rows?.[0] as
      | {
          id: string;
          identifier: string;
          purpose: string;
          expires_at: string;
          consumed_at: string | null;
        }
      | undefined;
    if (row) {
      if (new Date(row.expires_at).getTime() < Date.now()) {
        return {
          ok: false,
          error: "This activation link has expired. Request a new link.",
          code: "TOKEN_EXPIRED",
        };
      }
      return { ok: true, identifier: row.identifier };
    }
  } catch {
    // Fallthrough to memory store check
  }

  const memRec = memoryTokens.find(
    (t) => t.tokenHash === tokenHash && (!purpose || t.purpose === purpose) && !t.consumedAt,
  );

  if (!memRec) {
    return {
      ok: false,
      error: "Invalid or already used activation token.",
      code: "TOKEN_NOT_FOUND",
    };
  }

  if (memRec.expiresAt.getTime() < Date.now()) {
    return {
      ok: false,
      error: "This activation link has expired. Request a new link.",
      code: "TOKEN_EXPIRED",
    };
  }

  return { ok: true, identifier: memRec.identifier };
}

/** Atomically verifies and consumes a raw activation token. */
export async function consumeActivationToken(
  rawToken: string,
  purpose?: string,
): Promise<{ ok: boolean; error?: string; identifier?: string; code?: string }> {
  const check = await verifyActivationToken(rawToken, purpose);
  if (!check.ok) return check;

  const tokenHash = await sha256(rawToken.trim());

  let consumedInDb = false;
  try {
    const admin = await getAdmin();
    // Atomic: only the first concurrent consumer updates a row.
    const { data: rows } = await admin
      .from("auth_otp_codes")
      .update({ consumed_at: new Date().toISOString() })
      .eq("code_hash", tokenHash)
      .is("consumed_at", null)
      .select("id");
    consumedInDb = Boolean(rows && rows.length > 0);
  } catch {
    consumedInDb = false;
  }
  // Always consume the in-memory mirror too, so a DB-consumed token cannot
  // be replayed through the memory fallback in verifyActivationToken.
  const memMirror = memoryTokens.find((t) => t.tokenHash === tokenHash && !t.consumedAt);
  if (consumedInDb && memMirror) memMirror.consumedAt = new Date();
  if (!consumedInDb) {
    const memRec = memMirror;
    if (memRec) {
      memRec.consumedAt = new Date();
    } else if (check.identifier) {
      // Token verified a moment ago but neither store could consume it:
      // it was already consumed concurrently.
      return {
        ok: false,
        error: "Invalid or already used activation token.",
        code: "TOKEN_ALREADY_USED",
      };
    }
  }

  return { ok: true, identifier: check.identifier };
}
