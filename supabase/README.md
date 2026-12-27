# Supabase schema — source of truth

- **Source of truth: `supabase/migrations/*`**, applied in filename order.
  Every schema change lands as a new, idempotent migration file.
- **`supabase/schema.sql` is a snapshot** for fresh installs / local bootstrap.
  It is not authoritative. When a migration adds or changes tables/columns,
  update `schema.sql` in the same change so a fresh install matches; if the
  two ever disagree, migrations win.
- Access pattern: RLS enabled on all tables, no anon/authenticated policies
  (deny-by-default), `service_role` only. The app reaches data exclusively
  through authenticated server routes using the service-role client, with
  ownership/officer checks enforced in the route layer.
- Seeds in `schema.sql` are **synthetic fixtures only**. Real cadet records
  must never be committed; load them directly into the database through a
  private channel. See `docs/PII_PURGE_RUNBOOK.md`.
- Latest migration: `20261218120000_elite_hardening.sql` (app_credentials
  role, leaves, discipline_records, cadet_attendance, notification_reads,
  activity_photos upload metadata, audit_logs actor_role).
