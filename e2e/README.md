# End-to-end test suite (`e2e/`)

HTTP-level security, SSR, full-journey, and failure-honesty tests using only
`node:test` + `fetch` (Node >= 22) — no extra dependencies.

## Suites

- `e2e/security-flows.test.ts` — Negative / unauthenticated surface against `example.invalid`: health & liveness (`ALIVE`), SSR page routes, unknown API `404`, cookie-only auth gates across all protected routes (incl. forged `x-user-*` / bearer dev-token rejection), CSRF across `POST`/`PATCH`/`DELETE`, CORS preflight rejection, status lookup anti-enumeration, auth validation & anti-enumeration, input boundaries, and strict API security headers.
- `e2e/full-journeys.test.ts` — Complete HTTP journeys wired to `e2e/helpers/fake-postgrest.ts` (in-process PostgREST double, zero external DB):
  1. Enrollment → status lookup (appNo + DOB) → wrong DOB `404` → ANO approve (`.invalid` skips email) → single-use activation token verify + set password + replay block → CSV export (formula neutralization, masked Aadhaar, `register_export` audit) → logout revocation.
  2. Server-bound RBAC (`cadet` cannot log into `admin` portal or call officer routes) & Aadhaar email non-derivation.
  3. Leave lifecycle + IDOR block (`403`) + officer decision + history sync.
  4. Two parade sessions on the same date → accurate cadet attendance summary.
  5. Notice isolation (broadcast vs user-targeted) & per-user read state.
  6. Calendar create → cached public read → cancel → immediate cache invalidation.
  7. Password reset revoking prior active sessions (`401` on `/api/v1/auth/me`).
  8. Officer health readiness (`HEALTHY`) & DB failure honesty (`500`, never fake `200`/`404`).

## How to run

```bash
npm ci
npm run test:e2e            # spawns Vite dev server via Node (cross-platform)
NODE_ENV=production npm run build
npm run test:e2e:prod       # spawns built .output/server/index.mjs (NODE_ENV=production)
```

Shared helpers live under `e2e/helpers/`:
- `server.ts` — scrubs inherited cloud/DB env vars, supports `dev`, `prod`, and `E2E_BASE_URL`.
- `fake-postgrest.ts` — minimal in-memory PostgREST HTTP server with fault injection.

## Environment knobs

| Variable | Default | Purpose |
| --- | --- | --- |
| `E2E_BASE_URL` | unset | Target an already-running server instead of spawning one. |
| `E2E_MODE` | `dev` | `dev` (Vite) or `prod` (`.output/server/index.mjs`). |
| `E2E_PORT` | `4173` | Port for `security-flows.test.ts`. |
| `E2E_JOURNEY_PORT` | `4174` | Port for `full-journeys.test.ts`. |
| `E2E_BOOT_TIMEOUT_MS` | `120000` | Wait deadline for `/api/v1/health?type=liveness`. |

Note: Hosted/seeded Supabase happy paths (real Postgres triggers, RLS, Storage, SMTP) still require pointing `E2E_BASE_URL` at a disposable seeded staging instance; these local suites never claim a hosted DB pass.
