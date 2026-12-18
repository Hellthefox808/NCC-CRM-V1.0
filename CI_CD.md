# CI/CD — NCC CRM

## Workflows

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `.github/workflows/ci.yml` | push/PR to `main`, manual | Jobs: lint + typecheck + unit tests; PII/secret scan (`npm run scan:pii`); `npm audit --omit=dev --audit-level=high`; e2e tests (`npm run test:e2e` after a production build); production build (needs quality/scan/audit). |
| `.github/workflows/pr-validation.yml` | pull request | Conventional-commit PR title check; warning on very large PRs. |
| `.github/workflows/security-audit.yml` | weekly (Mon 00:00 UTC), manual | Production dependency audit (high+) and PII/secret scan. On failure it opens or updates a tracking GitHub issue (the only job with `issues: write`) and fails the run. |
| `.github/workflows/deploy.yml` | push to `main`, manual | **Build verification only — it does not deploy.** Builds the Nitro `node-server` preset, starts it, and smoke-tests `/api/v1/health` and `/`. |

All workflows use least-privilege `permissions: contents: read` (except the
security-audit issue step), per-job timeouts, and synthetic placeholder
environment values. No workflow contains real Supabase URLs/keys or fallback
secrets, and none runs database migrations.

## Deployment

Production deployment is via **Vercel**: `vercel.json` sets
`NITRO_PRESET=vercel` so Nitro emits SSR output in Vercel's Build Output API
format (no SPA rewrite). Required environment variables (see
`.env.example`) are configured in the Vercel project, not in GitHub.

The Docker image (`Dockerfile`, Nitro `node-server`, non-root, healthcheck
on `/api/v1/health`) and `docker-compose.yml` are a self-hosted alternative;
compose requires all secrets from the environment and defines no defaults.

## Local equivalent

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run scan:pii
npm audit --omit=dev --audit-level=high
npm run build
npm run test:e2e
```

## Dependency updates

Dependabot (`.github/dependabot.yml`) checks npm and GitHub Actions weekly;
npm minor/patch updates are grouped into one PR, majors arrive individually.
