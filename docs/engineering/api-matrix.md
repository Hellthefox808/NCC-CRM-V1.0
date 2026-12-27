# NCC CRM V1.0 — API Route & Contract Matrix

Generated empirically from all **51 route files** under `src/routes/api/v1/` on branch `feat/sync-all-in-elite-hardening` (base: `de23368` + PR #30 `elite-hardening-e2e`). Excludes generated duplicate entries in `src/routeTree.gen.ts`.

## Client Transport Notes

- Centralized SDK: `backend/services/dataPlatform.ts` (`EnterpriseDataPlatform`, `BASE_URL = "/api/v1"`).
  - Cookie-only auth (`credentials: "same-origin"`, `HttpOnly; SameSite=Strict; Secure` cookie `ncc_session`).
  - Correlation header `X-Request-ID`, `AbortSignal.timeout(15_000)` default timeout.
  - Safe `GET`/`HEAD` bounded exponential retry with jitter; mutations are never auto-retried.
  - Rejects `200 text/html` / non-JSON payloads with `INVALID_JSON_RESPONSE` instead of returning `{}`.
  - Handles `204 No Content` cleanly.
  - Clears in-memory `dataCache` on both `login()` and `logout()`.
- Direct callers verified: `PasswordSetupPortal.tsx` (`/api/v1/auth/activate`, `/api/v1/auth/set-password`), `forgot-password.tsx` (`/api/v1/auth/forgot-password`), `app-shell.tsx` (`/api/v1/auth/me`), `CadetDashboard.tsx` (`/api/v1/attendance`), `AdminDashboard.tsx` (`/api/v1/export-excel` via `EnterpriseDataPlatform.getExportExcelUrl()` — fixed from broken `/api/export-excel` 404).

## Route Matrix (51 Active Route Files)

| Route | Methods | Auth Gate | Validation | Primary Tables | Cache / Headers | Client Consumer |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `/api/v1/activities` | `GET, POST` | Public non-DRAFT `GET`; `officer` `POST` | Zod (`POST`) | `activities` | L1/L2 + prefix invalidate | `dataPlatform` |
| `/api/v1/ai-chat` | `POST` | Cadet/officer session (via `handleAiChatRequest`) | Manual | — | No | `dataPlatform` |
| `/api/v1/annual-plans` | `GET, POST` | Public non-DRAFT `GET`; `officer` `POST` | Year `2000–2100` + Zod | `annual_plans` | L1/L2 + prefix invalidate | `dataPlatform` |
| `/api/v1/ano/applications/$id/approve` | `POST` | `officer` | Manual | `cadet_enrollments`, `cadet_users`, `account_activation_tokens`, `audit_logs` | Invalidates `ncc:enrollment:` | Direct / ANO API |
| `/api/v1/ano/applications/$id/reject` | `POST` | `officer` | Manual (bounded) | `cadet_enrollments`, `audit_logs` | Invalidates `ncc:enrollment:` | Direct / ANO API |
| `/api/v1/ano/applications/$id/request-correction` | `POST` | `officer` | Manual (bounded) | `cadet_enrollments`, `audit_logs` | Invalidates `ncc:enrollment:` | Direct / ANO API |
| `/api/v1/attendance` | `GET, POST` | `officer` or scoped `cadet` | UTC `isValidIsoDate`, `?session=` filter, 1–500 marks | `cadet_attendance` (via `ncc-db.ts`) | No | `dataPlatform` + `AttendanceGridPanel.tsx` + `CadetDashboard.tsx` |
| `/api/v1/attendance/export` | `GET` | `officer` or scoped `cadet` (IDOR `403`) | UTC `isValidIsoDate`, `?date=&session=&cadetId=`, audited | `cadet_attendance` + `audit_logs` | `private, no-store`, `text/csv` (CWE-1236 safe via `backend/lib/csv.ts`) | `dataPlatform.getAttendanceExportUrl()` + `AttendanceGridPanel.tsx` |
| `/api/v1/audit` | `GET` | `officer` | `parsePagination` (no `NaN`) | `audit_logs` | No | `dataPlatform` |
| `/api/v1/auth/activate` | `POST` | Public (token required) | Zod | `account_activation_tokens`, `cadet_users`, `cadet_enrollments` | No | Direct (`PasswordSetupPortal.tsx`) |
| `/api/v1/auth/forgot-password` | `POST` | Public (rate-limited, anti-enum) | Zod | `app_credentials`, `cadet_users`, `cadet_enrollments` | No | Direct (`forgot-password.tsx`) |
| `/api/v1/auth/login` | `POST` | Public (dual IP/account rate-limited) | Zod | `app_credentials`, `cadet_users`, `app_sessions` | Cookie-only `Set-Cookie` | `dataPlatform` |
| `/api/v1/auth/logout` | `POST` | Public/session | Manual | `app_sessions` | Clears cookie | `dataPlatform` |
| `/api/v1/auth/me` | `GET` | Session cookie | Manual | `app_sessions` | L1/L2 session cache | Direct (`app-shell.tsx`) |
| `/api/v1/auth/otp/request` | `POST` | Public (cooldown + rate-limit) | Zod | `auth_otp_codes` (via `auth-otp.server.ts`) | No | `dataPlatform` |
| `/api/v1/auth/otp/verify` | `POST` | Public (attempt lockout) | Zod | `auth_otp_codes`, `cadet_users`, `onboarding_progress` | No | `dataPlatform` |
| `/api/v1/auth/set-password` | `POST` | Public (single-use token) | Zod | `account_activation_tokens`, `cadet_users`, `app_credentials`, `onboarding_progress`, `app_sessions`, `audit_logs` | Revokes prior sessions | Direct (`PasswordSetupPortal.tsx`) |
| `/api/v1/cadets` | `GET, POST` | `officer` | `parsePagination` | `cadets` | No | `dataPlatform` |
| `/api/v1/cadets/me` | `GET` | `cadet` (or `officer` w/ `?enrollmentId=`) | Manual | `cadets` (via `cadet-registry.server.ts`) | No | `dataPlatform` |
| `/api/v1/calendar` | `GET, POST` | Public PUBLISHED `GET`; `officer` `POST` | Zod (`POST`) | `calendar_events`, `cadet_enrollments` | L1/L2 + prefix invalidate | `dataPlatform` |
| `/api/v1/calendar/$id` | `GET, PATCH, DELETE` | Public PUBLISHED `GET`; `officer` mutate | Zod (`PATCH`) | `calendar_events`, `calendar_event_attendees`, `calendar_event_reminders`, `cadet_enrollments` | Invalidates `ncc:calendar` | `dataPlatform` |
| `/api/v1/calendar/$id/cancel` | `POST` | `officer` | Zod | `calendar_events`, `cadet_enrollments` | Invalidates `ncc:calendar` | Direct / Calendar API |
| `/api/v1/calendar/$id/publish` | `POST` | `officer` | Manual | `calendar_events` | Invalidates `ncc:calendar` | Direct / Calendar API |
| `/api/v1/calendar/$id/reminders` | `POST` | `officer` | Zod | `calendar_events` | No | Direct / Calendar API |
| `/api/v1/discipline` | `GET, POST` | `officer` or scoped `cadet` `GET`; `officer` `POST` | Manual (type + length) | `discipline_records` (via `ncc-db.ts`) | No | `dataPlatform` |
| `/api/v1/enrollments` | `GET, POST` | `officer` `GET`; public rate-limited `POST` | Zod (`POST`) | `cadet_enrollments` | Invalidates `ncc:enrollment:` | `dataPlatform` |
| `/api/v1/enrollments/status` | `PATCH` | `officer` | Zod + status allowlist | `cadet_enrollments` | Invalidates `ncc:enrollment:` | `dataPlatform` |
| `/api/v1/enrollments/status/$query` | `POST, GET` | Public (requires appNo + DOB, rate-limited) | Zod | `cadet_enrollments` | `private, no-store` | `dataPlatform` |
| `/api/v1/export-excel` | `GET` | `officer` (awaited export audit gate) | Manual | `cadet_enrollments` | `private, no-store`, `text/csv; charset=utf-8` (CWE-1236 safe via `backend/lib/csv.ts`) | `dataPlatform.getExportExcelUrl()` + `AdminDashboard.tsx` |
| `/api/v1/health` | `GET` | Public minimal & `?type=liveness` (`ALIVE`); `officer` `?type=detail`/`readiness` | Manual | Supabase + Redis concurrent bounded probes | `no-cache, no-store` | `dataPlatform` + Docker/CI |
| `/api/v1/leaves` | `GET, POST, PATCH` | `officer` or scoped `cadet` `GET`/`POST`; `officer` `PATCH` | UTC `isValidIsoDate` + date order | `leaves` (via `ncc-db.ts`) | No | `dataPlatform` |
| `/api/v1/messages/contacts` | `GET` | `chat-session` (cookie-only) | Manual | Chat tables (via `chat.service.ts`) | No | `dataPlatform` |
| `/api/v1/messages/conversations` | `GET, POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/conversations/$id` | `GET, PATCH` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/conversations/$id/members` | `POST, DELETE, PATCH` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/conversations/$id/messages` | `GET, POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/conversations/$id/poll` | `POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/conversations/$id/read` | `POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/messages/$id` | `PATCH, DELETE` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/messages/$id/convert-task` | `POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/messages/$id/pin` | `POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/messages/$id/poll-vote` | `POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/messages/$id/reactions` | `POST` | `chat-session` | Zod | Chat tables | No | `dataPlatform` |
| `/api/v1/messages/search` | `GET` | `chat-session` | Manual | Chat tables | No | `dataPlatform` |
| `/api/v1/metrics` | `GET` | `officer` | Manual (checks all 8 `.error`) | `cadet_enrollments`, `calendar_events`, `notifications`, `app_sessions` | No | `dataPlatform` |
| `/api/v1/notifications` | `GET, POST` | Public broadcasts `GET`; `officer`/`cadet` scoped; `officer` `POST` | Zod (`POST`) | `notifications`, `notification_reads` | `private, no-store` (auth) / `public, max-age=30` (broadcast) | `dataPlatform` |
| `/api/v1/notifications/$id/read` | `PATCH` | `officer` or `cadet` | Manual | `notifications`, `notification_reads` | No | Direct / `dataPlatform` |
| `/api/v1/onboarding` | `GET, PATCH` | `cadet` | Zod (`PATCH`) | `cadet_users`, `onboarding_progress` | Canonical array `checklist` via `backend/lib/onboarding-contract.ts` | `dataPlatform` + `CadetOnboardingCard.tsx` |
| `/api/v1/onboarding/$step` | `PATCH` | `cadet` | Zod + step allowlist | `cadet_users`, `onboarding_progress` | Canonical array `checklist` via `backend/lib/onboarding-contract.ts` | `dataPlatform` + `CadetOnboardingCard.tsx` |
| `/api/v1/photos` | `POST` | `officer` or linked `cadet` | Magic bytes + 10MB cap | `activities`, `activity_photos`, private bucket | No (503 when unset) | Direct multipart |
| `/api/v1/staff-attendance` | `GET, POST` | `officer` | `YYYY-MM-DD` + action check | `staff_attendance` | No | `dataPlatform` |

## Contract Gaps Noted (Do Not Break Existing Callers)

- `/api/v1/export-excel` retains its legacy route name for backward compatibility, but returns RFC 4180 CSV (`text/csv; charset=utf-8`) with formula-injection neutralization (CWE-1236). Filtered parade-attendance CSV export is served separately at `/api/v1/attendance/export` (both share `backend/lib/csv.ts`).
- Unknown `/api/*` paths are normalized in `src/server.ts` to JSON `404` (`code: "NOT_FOUND"`, `Cache-Control: no-store`, `X-Frame-Options: DENY`, `default-src 'none'` CSP); unhandled `/api/*` errors return JSON `500` (`code: "INTERNAL_ERROR"`).
- `/api/v1/onboarding` and `/api/v1/onboarding/$step` were aligned to the canonical array `checklist` shape (`backend/lib/onboarding-contract.ts`), resolving a runtime crash (`TypeError: r.checklist.map is not a function`) on `/cadet`. They retain an in-memory fallback map for offline dev until all hosted environments apply `20261218120000_elite_hardening.sql`.
- `/api/v1/ano/applications/$id/approve`, `/reject`, and `/request-correction` use manual checks rather than Zod schemas; consider adding strict Zod schemas in a dedicated cleanup PR.
- `/api/v1/enrollments/status` intentionally excludes raw `"APPROVED"` so generic status patches cannot bypass activation-token provisioning in `POST /api/v1/ano/applications/$id/approve`. Unifying `"Enrolled"` / `"APPROVED"` remains documented follow-up work.
