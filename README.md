# NCC CRM — 19 Jharkhand Battalion NCC Cadet Portal

Cadet lifecycle portal for the 19 Jharkhand Battalion NCC unit at Sarala
Birla University, Ranchi: Form 1 enrollment, application tracking, officer
review, cadet activation, attendance/calendar workflows, and nominal-roll
exports.

[![CI](https://github.com/Hellthefox808/NCC-CRM-V1.0/actions/workflows/ci.yml/badge.svg)](https://github.com/Hellthefox808/NCC-CRM-V1.0/actions/workflows/ci.yml)

## Stack

- **App**: TanStack Start (React 19, file-based routing, SSR) built with
  Vite and Nitro. Server code runs on Node.js >= 22.12.
- **Data/auth backend**: Supabase (PostgreSQL, Row Level Security, Storage),
  accessed through the Supabase JS clients. Schema lives in `supabase/`.
- **Styling**: Tailwind CSS v4 with Radix UI primitives.
- **Email**: Nodemailer over SMTP (optional; without SMTP config, mail is
  logged instead of sent).
- **Cache/rate limiting**: in-process memory by default; Redis (TCP) or
  Upstash Redis (REST) when configured.
- **Package manager**: npm (see `packageManager` in `package.json`).

There is **no realtime/WebSocket feature**: no Socket.IO server or client is
part of the current architecture, and no page should claim live updates.
Prisma and MongoDB are likewise not used; Supabase PostgreSQL is the only
datastore.

## Architecture

```mermaid
flowchart TD
    Browser["Browser (applicants, cadets, officers)"] --> SSR["TanStack Start SSR + API routes (Nitro)"]
    SSR --> Auth["Session auth: HttpOnly, SameSite=Strict, Secure cookies"]
    SSR --> Supabase["Supabase PostgreSQL (RLS) + Storage"]
    SSR --> Cache["Cache / rate limit: in-memory, Redis, or Upstash"]
    SSR --> Mail["Nodemailer SMTP (optional)"]
    SSR --> Health["GET /api/v1/health"]
```

## Setup

Prerequisites: Node.js >= 22.12, npm 10, and a Supabase project with the
schema from `supabase/` applied.

```bash
npm ci
cp .env.example .env   # fill in required values; see comments in the file
npm run dev
```

Required environment variables are documented in `.env.example`
(Supabase URL/keys and `OTP_SECRET` at minimum). Never commit `.env`, and
never put a service-role key in a `VITE_`-prefixed variable — those are
bundled into browser code.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build (Nitro preset from `NITRO_PRESET`, default `node-server`) |
| `npm run lint` | ESLint over `src`, `backend`, `frontend` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Unit/integration tests (`backend/tests/*.test.ts`) |
| `npm run test:e2e` | End-to-end tests (`e2e/*.test.ts`) |
| `npm run scan:pii` | PII/secret scan (prints file:line only, never values) |

## Deployment

- **Vercel (primary)**: `vercel.json` builds with `NITRO_PRESET=vercel` so
  Nitro emits Vercel's Build Output API format for SSR. There is no SPA
  fallback rewrite — unknown routes are handled by the SSR server. Set the
  required environment variables in the Vercel project settings.
- **Docker (self-hosted alternative)**: `Dockerfile` builds the Nitro
  `node-server` preset into a non-root image with a healthcheck on
  `/api/v1/health`. `docker-compose.yml` runs two app replicas behind nginx
  with Redis; all secrets must be supplied via the environment — the compose
  file has no default/fallback secret values.

CI and the (non-deploying) build-verification workflow are described in
[CI_CD.md](CI_CD.md).

## Security & privacy

- Sessions use `HttpOnly; SameSite=Strict; Secure` cookies.
- Public application-status lookup returns masked data only.
- Test fixtures must use synthetic data (Aadhaar-like fixtures must contain
  a `0000` group so `npm run scan:pii` can tell them from real numbers).
- See [SECURITY.md](SECURITY.md) for reporting and handling rules.

## Documentation

Design and operations notes live in `docs/`. Some older documents describe
superseded designs (Socket.IO realtime, Prisma, MongoDB, Netlify); those are
marked with a status banner and are kept for history, not as a description
of the current system.

## License

License pending: no license has been chosen yet and no `LICENSE` file is
included. Until one is added, all rights are reserved by the maintainers.
