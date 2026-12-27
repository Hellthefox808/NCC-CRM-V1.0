# NCC CRM V1.0 — Release Verification & Engineering Evidence

**Branch:** `feat/sync-all-in-elite-hardening` (ahead of `main` `de23368` and exact PR #30 tree `3c2721f`)
**Release Status:** **NOT PRODUCTION-READY** — local unit (`260/260`), E2E (`31/31` dev & prod via in-process fake PostgREST), production build, security audit (`0` vulnerabilities), and dual-engine Chromium + Edge 6-viewport visual checks (`60/60`, `0px` overflow, `0` uncaught exceptions, `0` ErrorBoundary hits) all pass, while live hosted Supabase/Redis/SMTP connectivity, hosted DB happy-path E2E, and public Git-history PII purge remain unverified/pending owner action.

---

## 1. Baseline & Regression Leads Recheck (`de23368` → Current HEAD)

| Audit Lead (from `de23368`) | Current HEAD Result | Label | Evidence |
| :--- | :--- | :--- | :--- |
| `TS2322` in `src/routes/__root.tsx` | Uses installed `ErrorComponentProps`, handles unknown errors via `reportLovableError`, `try again` calls `router.invalidate(); reset()`. `tsc --noEmit` exits `0`. | **passed** | `npm run typecheck` → 0 errors |
| Local export `/api/export-excel` 404 | Fixed in `AdminDashboard.tsx`: now uses `EnterpriseDataPlatform.getExportExcelUrl()` (`/api/v1/export-excel`) with cookie auth, status + `text/csv` content-type checks, and honest CSV labeling. | **passed** | `.output/server/index.mjs` returns `401 application/json` unauthenticated (never `404` or HTML) |
| `/api/v1/health?type=liveness` → `200` JSON `ALIVE` | Added fast dependency-free `liveness` branch returning `{ status: "ALIVE", timestamp }`; `?type=detail` runs Supabase + Redis probes concurrently with bounded timeouts (officer-gated). | **passed** | Verified in both `npm run test:e2e` and `.output/server/index.mjs` |
| Automatic public PII notice broadcast on status change | Removed `autoDispatchAlert` checkbox calling `broadcastNotice()` with applicant name, ID, medical findings, and officer remarks. | **passed** | `AdminDashboard.tsx` |
| Fake pending IDs / fake success toasts | Removed invented `MSG-`, `CLS-`, `DISC-`, and `LV-2026-` IDs plus fake `setTimeout` consent PDF toast in `ActivitiesGallery.tsx`. Failed saves now preserve inputs and show honest error copy. | **passed** | `AdminDashboard.tsx`, `CadetDashboard.tsx`, `ActivitiesGallery.tsx` |
| `README` hosted URL health check | Not probed against live production host (outside local scope; no hosted deploy performed). | **untested** | Host check deferred to authorized deploy window |
| `NODE_ENV=development` local build bug (newly caught) | Local `.env` sets `NODE_ENV=development`. Running `npm run build` without `NODE_ENV=production` emits `jsxDEV` calls in `.output/server/_ssr/*`, crashing `GET /` with `500 TypeError: import_jsx_dev_runtime.jsxDEV is not a function` when booted with `NODE_ENV=production`. Rebuilding with `NODE_ENV=production` fixed all SSR pages cleanly. | **passed** (with `NODE_ENV=production`) | Re-tested live via `npm run test:e2e:prod` |
| Stale cached sessions surviving password reset (caught by new E2E suite) | `e2e/full-journeys.test.ts` exposed `GET /api/v1/auth/me` returning `200` after `POST /api/v1/auth/set-password` deleted `app_sessions` rows, because the 300s L1/L2 session cache (`ncc:session:<sha256>`) was not evicted; `POST /api/v1/auth/otp/verify` password reset also skipped revoking sessions. Added `sessionCacheKeyFromHash()` + shared `revokeSessionsForAccount()` deleting rows (`ilike` on `email` / `cadet_enrollment_id`) and evicting every deleted token hash across L1/L2 caches in both routes. | **passed** | `e2e/full-journeys.test.ts` (`401` + `0` rows in `app_sessions`) in both dev and prod |
| `/cadet` `TypeError: r.checklist.map is not a function` runtime crash (caught by headless Chrome screenshot review) | `/api/v1/onboarding` and `/api/v1/onboarding/$step` returned an object `checklist: { profileCompleted, ... }`, while `dataPlatform.ts` and `CadetOnboardingCard.tsx` expected an array `OnboardingStepDetail[]`. Extracted canonical `backend/lib/onboarding-contract.ts` (`buildOnboardingPayload` + defensive `normalizeOnboardingPayload`) and aligned both routes + client component. | **passed** | `backend/tests/attendance-export.test.ts`, `e2e/full-journeys.test.ts`, and `VISUAL_AUDIT_PASS` (60/60) |
| Nested `.dark` `.panel` white-on-white contrast bug & `390px` admin header clip (caught visually) | Tailwind v4 `@theme inline` kept `--color-card` evaluated at `:root` (`oklch(1 0 0)`), leaving `.panel` white inside nested `.dark` containers. Switched `@utility panel`, `surface-inverse`, `body`, and `:focus-visible` to raw `var(--card)` / `var(--border)` / `var(--inverse)` tokens and added `min-w-0` + `truncate` on `AdminDashboard.tsx` header. | **passed** | Re-verified live in `cadet-1440.png` and `admin-390.png` + `VISUAL_AUDIT_PASS` (60/60) |

---

## 2. Runtime & Node Version Comparison

| Target | Configured Node Version | Source |
| :--- | :--- | :--- |
| Package engine constraint | `>=22.12` | `package.json` (`engines.node`) |
| GitHub Actions CI (`ci.yml`, `deploy.yml`) | `22` (`actions/setup-node@v4`) | `.github/workflows/ci.yml`, `deploy.yml` |
| Docker (`Dockerfile`) | `node:22-alpine` (builder + runner) | `Dockerfile` |
| Local verification workstation | `v26.15.1` | `node -v` |
| Primary deploy target | Vercel SSR (`NITRO_PRESET=vercel`) | `vercel.json`, `vite.config.ts` |
| Self-hosted target | Nitro `node-server` (`.output/server/index.mjs`) | `Dockerfile`, `docker-compose.yml`, `nginx/nginx.conf` |
| Retired targets | Netlify, Bun, Prisma, MongoDB, Socket.IO | Removed in PR #30 (`elite-hardening-e2e`) |

---

## 3. Database & Service Connection Matrix (Empirical — Zero Fabricated Passes)

| Provider | Business Owner | Env Keys (Names Only — No Values) | Runtime / Path | Probe | Failure Behavior | Verified Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Supabase** (PostgREST + Storage) | Primary store for cadets, enrollments, sessions, OTPs, leaves, discipline, parade attendance, calendar, notices, chat, audit logs | `SUPABASE_URL` (alias `VITE_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_URL`), `SUPABASE_SERVICE_ROLE_KEY` (alias `SUPABASE_SECRET_KEY`), `VITE_SUPABASE_ANON_KEY`, `ACTIVITY_PHOTOS_BUCKET` | Server-only service role via `backend/integrations/supabase/client.server.ts` + `backend/lib/ncc-db.ts` | `checkSupabaseAdminHealth()` (bounded 5s in `health?type=detail`) | Fails closed (`500`/`503`) on DB routes; `photos` returns `503 STORAGE_NOT_CONFIGURED` if bucket unset | **blocked** — `.env` and `.env.local` contain placeholders only; hosted connection **untested** |
| **PostgreSQL** | Underlying engine for Supabase (35 tables in `supabase/migrations/*.sql`; 35/35 have `ENABLE ROW LEVEL SECURITY`) | No `DATABASE_URL` or `DIRECT_URL` configured | Supabase PostgreSQL (`pg` dependency installed) | Local port probe | N/A | **blocked** — local service `postgresql-x64-18` runs on port **`1930`** (`5432` closed) and is unlinked to app; personal DB untouched |
| **Prisma** | None (removed) | N/A | Removed in PR #30 (`prisma/`, `@prisma/*`, `prisma.server.ts` deleted) | N/A | N/A | **retired** (`npm run prisma:validate` / `prisma:generate` scripts no longer exist) |
| **MongoDB Atlas** | None (removed) | Legacy `MONGODB_URI` placeholder still in local `.env` (unused by code) | Removed in PR #30 (`mongodb` dep and `db:init:mongo` deleted) | Port `27017` closed; no service | N/A | **retired** (local `.env` key unused) |
| **Redis** (Upstash REST / `ioredis`) | Optional L2 cache & rate-limit store (L1 LRU `MAX_MEMORY_ITEMS=5000` fallback) | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `REDIS_URL` | `backend/lib/redis.server.ts` (precedence: Upstash REST → `REDIS_URL` → bounded in-memory LRU) | `getRedisStatus()` (bounded 3s in `health?type=detail`) | Degrades to in-memory LRU with warnings; checks `res.ok` and `Number.isFinite` on `incr` | **untested (live)** — env keys unset, port `6379` closed; in-memory fallback unit-tested |
| **SMTP / Nodemailer** | Optional transactional email queue | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` / `SMTP_PASS`, `SMTP_FROM`, `SMTP_REPLY_TO` | `backend/services/mail/mailer.ts` + `queue.service.ts` | Unit tests (dev-suppressed mode) | Rejects malformed & `.invalid` addresses; omits OTP code from subject; dev mode suppresses dispatch | **passed (unit mock)**; live SMTP **untested** |

### Missing Env Variable Names Required for Live Environment Verification
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `OTP_SECRET`, `SESSION_SECRET`, `TRUST_PROXY`, `ACTIVITY_PHOTOS_BUCKET`, and optionally `REDIS_URL` or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`, `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS`/`SMTP_FROM`, `APP_URL`, `ALLOWED_ORIGINS`.

---

## 4. Production Artifact Smoke Test (`.output/server/index.mjs`, `NODE_ENV=production`)

Built with `NODE_ENV=production npm run build` and started with synthetic env (`SUPABASE_URL=https://example.invalid`) on `127.0.0.1:4175`:

| Request | Status | Content-Type | Verification | Label |
| :--- | :--- | :--- | :--- | :--- |
| `GET /` | `200` | `text/html` | 233,513 bytes SSR HTML | **passed** |
| `GET /enroll` | `200` | `text/html` | 46,476 bytes SSR HTML | **passed** |
| `GET /login` | `200` | `text/html` | 15,626 bytes SSR HTML | **passed** |
| `GET /activate` | `307` | (redirect) | `Location: /activate?token=&mode=activation` | **passed** |
| `GET /admin` | `200` | `text/html` | 16,034 bytes SSR HTML | **passed** |
| `GET /cadet` | `200` | `text/html` | 16,109 bytes SSR HTML | **passed** |
| `GET /api/v1/health` | `200` | `application/json` | `{ status: "ok", timestamp }`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, HSTS present, CSP `frame-ancestors 'none'` | **passed** |
| `GET /api/v1/health?type=liveness` | `200` | `application/json` | `{ status: "ALIVE", timestamp }` | **passed** |
| `GET /api/v1/health?type=detail` | `200` | `application/json` | Unauthenticated stays minimal `{ status: "ok", timestamp }` | **passed** |
| `POST /api/v1/ai-chat` | `401` | `application/json` | `code: "UNAUTHORIZED"` (never `200` HTML shell) | **passed** |
| `GET /api/v1/export-excel` | `401` | `application/json` | `"Officer sign-in required."` (never `404` or HTML) | **passed** |
| `POST /api/v1/enrollments` (cross-origin) | `403` | `application/json` | `code: "CSRF_BLOCKED"` | **passed** |
| `GET /api/v1/does-not-exist` | `404` | `application/json` | `{ success: false, error: "API endpoint not found.", code: "NOT_FOUND" }`, `Cache-Control: no-store`, `X-Frame-Options: DENY`, strict API CSP | **passed** |

---

## 5. Measured Client Bundle Before vs. After

| Asset Chunk | Baseline (`ec50236` dev-env build) | After Rolldown Split + `NODE_ENV=production` | Delta |
| :--- | :--- | :--- | :--- |
| `index-*.js` (entry) | `889.48 kB` (`260.71 kB` gzip) | `654.04 kB` (`192.90 kB` gzip) | **−235.44 kB raw (−26.5%) / −67.81 kB gzip** |
| `admin-*.js` | `175.68 kB` (`28.17 kB` gzip) | `110.28 kB` (`20.62 kB` gzip) | **−65.40 kB raw (−37.2%)** |
| `cadet-*.js` | `164.93 kB` (`29.13 kB` gzip) | `103.34 kB` (`22.11 kB` gzip) | **−61.59 kB raw (−37.3%)** |
| `enroll-*.js` | `121.60 kB` (`28.97 kB` gzip) | `59.16 kB` (`14.15 kB` gzip) | **−62.44 kB raw (−51.3%)** |
| `CommunicationHub-*.js` | `93.49 kB` (`16.63 kB` gzip) | `60.26 kB` (`12.18 kB` gzip) | **−33.23 kB raw (−35.5%)** |
| `routes-*.js` | `159.38 kB` (`35.00 kB` gzip) | `108.07 kB` (`25.87 kB` gzip) | **−51.31 kB raw (−32.2%)** |
| Cacheable vendor chunks | (bundled into `index`) | `vendor-react` (`188.72 kB`), `vendor-radix` (`35.71 kB`), `vendor-icons` (`19.66 kB`), `vendor-forms` (`10.50 kB`), `vendor-motion` (`9.49 kB`) | Split cleanly for repeat-navigation caching |

---

## 6. Validation Matrix

| Command | Result | Label |
| :--- | :--- | :--- |
| `npm audit --omit=dev` | `found 0 vulnerabilities` | **passed** |
| `npm audit` (all deps) | `found 0 vulnerabilities` (after non-breaking `npm audit fix` resolved 12 advisories) | **passed** |
| `npm run scan:pii` | `scan-pii: clean` | **passed** |
| `npm run typecheck` | Exit `0` (0 errors) | **passed** |
| `npm run lint` | Exit `0` (0 errors, 0 warnings) | **passed** |
| `npm test` | `260 tests, 89 suites, 260 pass, 0 fail` (`2484.4121ms`) | **passed** |
| `npm run test:e2e` (dev, serial) | `31 tests, 12 suites, 31 pass, 0 fail` (`35710.9029ms`; 20 security-flow + 11 full HTTP journeys via `fake-postgrest.ts`, incl. `/api/v1/attendance/export` & `/api/v1/onboarding` array contract) | **passed** |
| `NODE_ENV=production npm run build` | Exit `0` (client `1.08s`, Nitro `495ms`; `index-*.js` `654.63 kB` / `192.99 kB` gzip) | **passed** |
| `npm run test:e2e:prod` (prod `.output/server/index.mjs`, serial) | `31 tests, 12 suites, 31 pass, 0 fail` (`22694.1947ms`; 20 security-flow + 11 full HTTP journeys via `fake-postgrest.ts`) | **passed** |
| `npm run test:visual` (`chromium` + `edge`, 6 viewports `360/390/768/1024/1440/1920`) | `VISUAL_AUDIT_PASS: 60 checks`, `Max horizontal overflow: 0px`, `Uncaught exceptions: 0`, `0` ErrorBoundary hits | **passed** |
| `git diff --check` | Exit `0` | **passed** |
| `npm run prisma:validate` / `prisma:generate` | Scripts removed with Prisma in PR #30 | **blocked (retired)** |
| Hosted Supabase E2E happy paths | In-process `fake-postgrest.ts` covers HTTP journeys locally; live/disposable Supabase with `20261218120000_elite_hardening.sql` still unverified | **untested** |
| `git push` / PR creation | `github.com` unreachable via DNS64-only hotspot; `gh` not authenticated | **blocked** |

---

## 7. Outstanding Risks & Rollback

1. **Public Git History PII:** GitHub reports `Hellthefox808/NCC-CRM-V1.0` is `private: False`. Working tree is clean (`scan-pii: clean`), but prior history contains real roster data — execute `docs/PII_PURGE_RUNBOOK.md` after owner/Lovable sign-off.
2. **Officer Role Migration Gate:** Applying `supabase/migrations/20261218120000_elite_hardening.sql` defaults `app_credentials.role` to `'cadet'`. Officers must be promoted via SQL before deploying.
3. **Local Build Pitfall:** Always run local production builds with `NODE_ENV=production npm run build` while `.env` contains `NODE_ENV=development` (otherwise Vite compiles JSX with `jsxDEV`).
4. **Minor UI Polish Follow-Up:** On `CadetDashboardOverview.tsx`, the `"Physical status"` metric tile badge reads `"RECORDED"` whenever `isRegisterLinked` is `true`, even if `fitnessStatus === "Not recorded"`. Local checklist `tasks` in `CadetDashboard.tsx` remain client-side until backed by a unit-tasks table.
5. **Rollback:** All commits are local forward commits on `feat/sync-all-in-elite-hardening`. To return to prior refs: `git checkout main` (`de23368`), `git checkout elite-hardening-e2e` (`3c2721f`), or `git checkout backup/local-wip-20261227` (`6f6985d`).

---

## 8. Separately Scoped Follow-Up Backlog (Post-Core Stabilization)

1. Unify `PATCH /api/v1/enrollments/status` with `POST /api/v1/ano/applications/$id/approve` so `Enrolled` cannot bypass account activation provisioning (raw `"APPROVED"` is already blocked from generic `PATCH`).
2. Add DB-level draft / finalize / lock / audited-correction columns to `cadet_attendance` (session marking with `Unmarked`/`Present`/`Absent`/`Leave`/`Official Duty`, batch/date/session filters, persistence, and `/api/v1/attendance/export` CSV are already shipped).
3. Continue splitting monolithic `AdminDashboard.tsx` (3,100+ lines), `CadetDashboard.tsx` (1,200+ lines), and `Enrollment.tsx` by workflow (`AttendanceGridPanel.tsx` and `attendanceHelpers.ts` are already extracted).
4. Add a `tasks` persistence table, tighten `Physical status` badge condition on `CadetDashboardOverview.tsx`, and consider offline parade drafts, configurable B/C certificate readiness rules, camp nominations, kit inventory tracking, and bilingual (Hindi/English) order acknowledgements.
