## Summary

<!-- Describe what changed and why. Link related issue(s) if applicable. -->

- **Type**: `feat` / `fix` / `docs` / `refactor` / `test` / `chore`
- **Subsystem(s) Affected**: <!-- e.g., Auth/OTP, Email Follow-Ups, Frontend Portal, Supabase Schema, CI/CD -->

---

## Changes Made

-
-

---

## Validation & Evidence (Executed After Final Edit)

- [ ] `git diff --check` (0 whitespace/conflict issues)
- [ ] `npm run lint` (0 ESLint/Prettier errors)
- [ ] `npm run typecheck` (`tsc --noEmit` 0 errors)
- [ ] `npm run prisma:validate` (valid Prisma schema)
- [ ] `npm test` (all suites passing — attach observed count & duration)
- [ ] `npm run build` (clean client & Nitro SSR bundle)

**Observed Check Summary:**

```text
npm test -> ...
```

---

## Security, Privacy & Migration Checklist

- [ ] No API keys, passwords, service-role tokens, or real cadet PII committed
- [ ] New mutations validate inputs strictly with Zod and preserve RBAC guards (`requireOfficer` / `requireCadetSession`)
- [ ] Any SQL migration in `supabase/migrations/` is idempotent (`IF NOT EXISTS`) and enables PostgreSQL RLS
- [ ] Repository git history was **not** rewritten (`--force`, `rebase`, or `amend` avoided per Lovable sync rules)
- [ ] All documentation links use repository-relative paths (no machine-local filesystem URIs)
