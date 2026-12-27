# End-to-end security-flow tests

HTTP-level tests for the unauthenticated / negative security flows of the
API. They use only `node:test` + global `fetch` (Node >= 22) — no extra
test dependencies.

## How to run

```bash
npm ci
npm run test:e2e
```

`test:e2e` is `node --import tsx --test e2e/*.test.ts`.

By default the suite boots the app itself:

- spawns Vite's JS entrypoint (`node_modules/vite/bin/vite.js`) via `process.execPath`
  with `--port 4173 --host 127.0.0.1 --strictPort` (cross-platform on Windows and POSIX
  without `shell: true`, chosen over the built `.output` server for CI simplicity —
  no build step or Nitro preset needed);
- with a fully synthetic environment: `SUPABASE_URL=https://example.invalid`,
  synthetic service-role/anon keys, `OTP_SECRET`/`SESSION_SECRET` synthetic,
  `NODE_ENV=development`. Inherited env vars that could reach a real
  backend (`SUPABASE_*`, `DATABASE_*`, `MONGODB_*`, `REDIS_*`, `SMTP_*`,
  `ALLOWED_ORIGINS`, …) are stripped first, so the suite cannot touch
  production data even if your shell has real credentials exported;
- polls `GET /api/v1/health` until it returns 200 (default timeout 120 s),
  then runs the tests and kills the whole server process group afterwards;
- if the server fails to boot, the suite **fails** with the captured
  stdout/stderr tail — it never silently skips.

### Targeting an already-running server

```bash
E2E_BASE_URL=http://127.0.0.1:4173 npm run test:e2e
```

With `E2E_BASE_URL` set nothing is spawned; the suite just waits for that
server's health endpoint. Use this against a seeded staging instance (see
"Extending" below). Note the rate limits on a long-lived server: enrollment
submission allows 5 invalid attempts / 15 min per IP bucket and status
lookup 10 / min, so repeated runs against the same server can eventually
see 429s. The login test uses a unique synthetic identifier per run to
avoid the per-account login bucket.

### Environment knobs

| Variable              | Default | Purpose                                             |
| --------------------- | ------- | --------------------------------------------------- |
| `E2E_BASE_URL`        | unset   | Test this server instead of spawning one.           |
| `E2E_PORT`            | `4173`  | Port for the spawned dev server.                    |
| `E2E_BOOT_TIMEOUT_MS` | `120000`| How long to wait for `/api/v1/health` to return 200.|

## What is covered

All fixtures are synthetic (application number, date of birth, identifier,
password) — no real credentials or PII. Assertions were checked against the
route code in `src/routes/api/v1` (plus `src/server.ts` and the auth
helpers) so each expected status is produced **before** any database
access, except where noted:

1. **Health** — `GET /api/v1/health` → 200 with exactly
   `{status, timestamp}` (no version/memory/topology), and
   `?type=detail` without a session stays equally minimal.
2. **AI chat** — `POST /api/v1/ai-chat` without a session → 401.
3. **CSRF** — mutating requests with a cross-origin `Origin` → 403
   `CSRF_BLOCKED`, including on a route that would otherwise 401 (the
   check is central in `src/server.ts`).
4. **Status lookup** — without `dateOfBirth` → 400; application number
   only via GET → 400/404 uniform rejection; with synthetic number + DOB →
   404 (real DB, no such record) or 500 (no DB), never a record, never
   officer-remarks/Aadhaar fields, never publicly cacheable.
5. **Messaging** — `GET /api/v1/messages/conversations` and
   `.../contacts`, plus `POST .../conversations`, without a session → 401,
   and still 401 with forged `x-user-id` / `x-user-role: ADMIN` /
   `Authorization: Bearer dev-officer-token` headers (dev-token bypass
   stays dead; sessions are cookie-only).
6. **Login** — `userType: "admin"` with bogus credentials → 401, no
   field-specific error leak, no password echo, no token in the body, no
   session cookie set. (Softened: the route currently distinguishes
   `INVALID_CREDENTIALS` from `ACCOUNT_NOT_ACTIVATED` — the latter is also
   what an unreachable DB yields — so the test accepts either code and
   asserts the no-leak/no-token properties. Tighten to a single generic
   code if those are unified.)
7. **Notifications** — unauthenticated `GET /api/v1/notifications` → 200
   or DB-error 500 (this feed queries the DB even unauthenticated). On any
   200: only broadcast rows (`user_id` null/absent), and a `public`
   cache header only ever accompanies broadcast-only data.
8. **Leaves / discipline** — unauthenticated GETs → 401.
9. **Enrollment** — `POST /api/v1/enrollments` with an invalid payload →
   400 `VALIDATION_FAILED`, submitted values not echoed, no record /
   application number issued.

## Extending: happy paths need a seeded Supabase

Officer/cadet happy paths (real login + session cookie, enrollment submit
→ status lookup round-trip, officer approval, cadet-scoped leaves,
targeted notifications, messaging between seeded users) cannot run
against `example.invalid`. To add them:

1. Provision a throwaway Supabase project (or local Supabase) and apply
   the migrations in `supabase/`.
2. Seed synthetic officer + cadet credential rows (`app_credentials`),
   a cadet enrollment, and broadcast + targeted notifications. Keep all
   seed data obviously synthetic.
3. Start the app against it and run with `E2E_BASE_URL` pointing at that
   server — or extend the boot logic with an opt-in
   `E2E_SEEDED=1` mode that passes the seeded project's env through
   instead of the synthetic overrides. Never point the suite at
   production.

## CI note

Add (or keep) a CI job that runs `npm ci` then `npm run test:e2e` on
Node >= 22. No secrets are required: the suite supplies its own synthetic
env and needs no database, so it is safe on pull requests from forks. The
first Vite dev boot compiles routes on demand, so give the job a few
minutes; `E2E_BOOT_TIMEOUT_MS` can be raised on slow runners. Port 4173
must be free, or set `E2E_PORT`.
