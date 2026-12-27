# Security Policy — NCC CRM

## Supported versions

Only the current `main` branch / latest 1.0.x release receives security
fixes. Older snapshots are not patched.

## Reporting a vulnerability

Do not open a public GitHub issue for a vulnerability or a suspected PII
exposure. Email the maintainers privately (repository owner via GitHub, or
the unit ANO office) with a description, affected routes/files, and steps to
reproduce. Do not include real cadet PII in the report — use synthetic
examples.

If real PII or a live secret was committed to git history, follow
`docs/PII_PURGE_RUNBOOK.md` for history purge and credential rotation; a
plain revert is not sufficient.

## Handling rules for contributors

- **Secrets**: only via environment variables (see `.env.example`).
  `VITE_`-prefixed variables are shipped to browsers — never put a Supabase
  service-role key or any secret in one. No fallback/default secret values
  in code, Docker, compose, or CI.
- **PII**: never commit real cadet records, Aadhaar numbers, bank details,
  or contact lists. Fixtures must be synthetic; Aadhaar-like fixture numbers
  must contain a `0000` group. `npm run scan:pii` gates this in CI and
  prints file:line only, never matched values.
- **Sessions**: `HttpOnly; SameSite=Strict; Secure` cookies; OTPs and
  passwords are stored only as salted hashes, with `OTP_SECRET` used for
  OTP HMAC. Rotate `OTP_SECRET` and the Supabase service-role key on any
  suspected leak.
- **Authorization**: every officer/cadet API route must check the session
  server-side; Supabase RLS is defense-in-depth, not the only control.
  The service-role key bypasses RLS and must stay server-only.
- **Proxy trust**: set `TRUST_PROXY=true` only behind a trusted reverse
  proxy (nginx/Vercel); otherwise client-IP rate limiting can be spoofed
  via `X-Forwarded-For`.
- **Dependencies**: `npm audit --omit=dev --audit-level=high` gates CI;
  Dependabot opens weekly grouped update PRs. The scheduled security-audit
  workflow opens/updates a tracking issue when the audit or PII scan fails.
