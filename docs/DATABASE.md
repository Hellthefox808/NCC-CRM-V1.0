# NCC Platform — Database Schema & Data Model

**Engine**: Supabase / PostgreSQL (Prisma, MongoDB, and Socket.IO were removed in PR #30 `elite-hardening-e2e`)
**Data Access**: `getAdmin()` privileged server client (`@supabase/supabase-js`, bounded timeout via `SUPABASE_FETCH_TIMEOUT_MS`)
**Optional Cache / Rate-Limit Tier**: L1 LRU (`MAX_MEMORY_ITEMS = 5000`) + optional L2 Redis (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` → `REDIS_URL` → in-process fallback)

---

## 1. Core Entity Relationship Model

```text
┌────────────────────────┐         ┌────────────────────────┐
│   cadet_enrollments    │◄───────┐│      cadet_users       │
├────────────────────────┤        │├────────────────────────┤
│ id (PK)                │        ││ id (PK)                │
│ application_no         │        ││ cadet_id               │
│ sbu_roll_no            │        └┼application_id (FK)     │
│ full_name              │         │ email                  │
│ mobile                 │         │ password_hash          │
│ status                 │         │ account_status         │
└────────────────────────┘         └───────────┬────────────┘
                                               │
                                               ▼
┌────────────────────────┐         ┌────────────────────────┐
│     app_credentials    │         │   onboarding_progress  │
├────────────────────────┤         ├────────────────────────┤
│ identifier (PK)        │         │ user_id (PK, FK)       │
│ email                  │         │ profile_completed      │
│ password_hash (scrypt) │         │ contact_verified       │
│ role (CADET/ANO)       │         │ onboarding_completed   │
└────────────────────────┘         └────────────────────────┘
```

---

## 2. Table Definitions

### `app_credentials`

Stores primary portal authentication credentials for cadets and ANO officers.

- `identifier` (TEXT, PK): Unique login ID (e.g. `NCC2401001` or email).
- `email` (TEXT): Primary contact email.
- `password_hash` (TEXT): Salted scrypt hash (`scrypt$N=16384,r=8,p=1$...`).
- `role` (TEXT): System role (`CADET`, `ANO`, `ADMIN`).
- `updated_at` (TIMESTAMPTZ): Modification timestamp.

### `auth_otp_codes`

Stores temporary verification codes and cryptographic activation tokens.

- `id` (UUID, PK): Auto-generated key.
- `identifier` (TEXT): Target user identifier (lowercase).
- `purpose` (TEXT): `PASSWORD_RESET`, `ACCOUNT_ACTIVATION`, `LOGIN_OTP`.
- `code_hash` (TEXT): `SHA256(rawToken_or_code)`.
- `destination` (TEXT): Masked contact destination.
- `attempts` (INT): Attempt counter (max 5).
- `expires_at` (TIMESTAMPTZ): Expiration cutoff.
- `consumed_at` (TIMESTAMPTZ): Atomic single-use consumption timestamp.

### `audit_logs`

Immutable audit trail of security-sensitive administrative actions.

- `id` (UUID, PK): Event ID.
- `action` (TEXT): Action type (e.g. `SET_PORTAL_PASSWORD`, `APPROVE_APPLICATION`).
- `performed_by` (TEXT): Identifier of actor.
- `target_id` (TEXT): Target resource ID.
- `details` (JSONB): Structured contextual metadata.
- `created_at` (TIMESTAMPTZ): Event creation timestamp.

### `calendar_events` & `calendar_event_reminders`

Battalion training parades, drills, and prompter dispatch rules (24h, 2h, 30m, 0m).

- `calendar_events`: `id` (UUID, PK), `title`, `event_type`, `start_time`, `end_time`, `location`, `status`.
- `calendar_event_reminders`: `id` (UUID, PK), `event_id` (FK), `trigger_type`, `offset_minutes`, `scheduled_time`, `status`.

### `email_jobs` & `email_delivery_logs`

Asynchronous transactional email dispatch queue and delivery audit records.

- `email_jobs`: `id` (UUID, PK), `job_type`, `recipient`, `payload` (JSONB), `status`, `attempts`, `scheduled_at`.
- `email_delivery_logs`: `id` (UUID, PK), `email_job_id` (FK), `status`, `response`, `created_at`.

### `storage_tokens`

Time-limited opaque upload capability vouchers enforcing MIME type and byte size ceilings.

---

## 3. Migration Sequence & History

All migrations are located in `supabase/migrations/` and execute sequentially and idempotently:

1. `20260807173331_2255f582-0bbb-4b6f-8ef0-295e59bfe3e3.sql`: Base schema initialization (`cadet_enrollments`, `cadet_users`).
2. `20260807193603_2061835e-b7a5-40fb-b886-ae7bd487e9ab.sql`: Core tables RLS and constraint enhancements.
3. `20260807194829_40b5a2c3-a158-4c3c-ae46-685b31d950eb.sql`: Credentials, sessions, and OTP schemas.
4. `20260807202408_845b6f7a-3f4f-4e78-8f1b-6a7d00fe01e2.sql`: Onboarding progress tracking table.
5. `20260809143000_audit_logs.sql`: Immutable security audit logs schema.
6. `20260809150000_operations_schema.sql`: Email jobs and delivery logging engine.
7. `20260811000000_calendar_prompter_notifications.sql`: Calendar drills, event reminders, and notification feeds.
8. `20260811100000_cadet_lifecycle_activation_onboarding.sql`: Account activation token tables and scrypt constraints.
9. `20260811120000_bucket_tokenisation_storage_security.sql`: Upload capability tokens and storage security.
10. `20260811130000_intrusion_detection_system.sql`: Intrusion detection rules, scoring, and telemetry.
11. `20260812000000_communication_hub.sql`: Battalion messaging conversations, memberships, messages, reactions, and polls.
12. `20261218120000_elite_hardening.sql`: Adds `app_credentials.role` (`cadet`|`officer`|`admin`), `leaves`, `discipline_records`, `cadet_attendance` (`status IN ('present','absent','leave')`, unique `(cadet_enrollment_id, attendance_date, session)`), `notification_reads`, `activity_photos` verification status, `audit_logs.actor_role`, and deny-by-default RLS (`service_role` only).

### Retired Integrations (PR #30 `elite-hardening-e2e`)

- **Prisma ORM**: Removed (`prisma/schema.prisma`, `prisma.config.ts`, `@prisma/*` deleted). Supabase SQL migrations under `supabase/migrations/` are the sole schema authority.
- **MongoDB Atlas**: Removed (`scripts/init-mongodb.mjs`, `mongodb.server.ts`, `mongodb` package deleted).
- **Socket.IO**: Removed. Messaging and notices use authenticated HTTP endpoints with explicit refresh/polling.

### Table-Level Ownership & Environment Verification

- **Authoritative persistent store**: Supabase PostgreSQL (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_SECRET_KEY`). Local `.env` files hold placeholders only; hosted connectivity requires live credentials and applying migration `12` after promoting officer roles in `app_credentials`.
- **Optional L2 cache**: Redis (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`, or `REDIS_URL`). Core workflows degrade to bounded in-memory LRU when unset; authoritative records are never stored exclusively in memory or cache.
- **Private object storage**: Supabase Storage bucket (`ACTIVITY_PHOTOS_BUCKET`). Uploads return `503` honestly when unset.

---

## 4. Concurrency, Atomicity & Data Integrity Rules

1. **Atomic Token Consumption**: Verification and activation tokens are consumed via single-operation conditional queries (`UPDATE auth_otp_codes SET consumed_at = NOW() WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()`).
2. **Brute-Force Rate Limiting**: OTP codes are protected by atomic attempt counter increments (`UPDATE auth_otp_codes SET attempts = attempts + 1 WHERE id = $1`). When `attempts >= 5`, the token is invalidated.
3. **Public Data Masking**: The public `/api/v1/enrollments/status` endpoint strictly calls `maskPublicRecord()`, zeroing out Aadhaar, full bank accounts, and contact telephone numbers to prevent PII harvesting.
