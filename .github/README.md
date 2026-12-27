# `.github/` Organization & Automation Guide

This directory standardizes automation, code governance, dependency hygiene, and contributor templates for **19 Jharkhand Battalion NCC (`Hellthefox808/NCC-CRM-V1.0`)**.

## Workflows ([`workflows/`](workflows/))

| Workflow | Trigger | Purpose |
| :--- | :--- | :--- |
| [CI Quality Pipeline](workflows/ci.yml) | Push & PR to `main`, manual | Runs `lint`, `typecheck`, `test`, `prisma:validate`, secret/audit security checks, Nitro SSR `build`, and Docker build verification. |
| [Production Deployment](workflows/deploy.yml) | Push to `main`, manual | Builds immutable production bundle, skips Prisma deploy safely when SQL migrations live under `supabase/migrations/`, builds container, and verifies `/api/v1/health` & smoke routes. |
| [PR Quality Gate](workflows/pr-validation.yml) | Pull requests (`opened`, `synchronize`, `reopened`, `edited`) | Validates Conventional Commit titles, flags >2,500-line PRs, runs `git diff --check`, and blocks accidental `.env`/key file commits. |
| [Scheduled Security Audit](workflows/security-audit.yml) | Weekly Sunday `00:00 UTC`, manual | Executes `npm audit --audit-level=critical` and scans recent git patches for private key/credential leaks. |

## Templates & Governance

- [Pull Request Template](PULL_REQUEST_TEMPLATE.md) — Enforces empirical validation metrics, zero-PII checks, and Lovable git-history rules (`AGENTS.md`).
- [Issue Templates](ISSUE_TEMPLATE/) — Structured YAML forms ([Bug Report](ISSUE_TEMPLATE/bug_report.yml), [Feature Request](ISSUE_TEMPLATE/feature_request.yml)) with blank issues disabled ([config.yml](ISSUE_TEMPLATE/config.yml)) so security disclosures route cleanly to [SECURITY.md](../SECURITY.md).
- [CODEOWNERS](CODEOWNERS) — Automatically assigns mandatory review ownership on auth, OTP, ANO routes, email/queue/storage services, Supabase migrations, containers, and workflows.
- [Dependabot Config](dependabot.yml) — Grouped weekly updates for `npm` and `github-actions`, plus monthly updates for Docker base images.
- [Copilot Instructions](copilot-instructions.md) — Repository AI assistant safety & truthpack rules.
