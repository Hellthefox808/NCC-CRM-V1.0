-- ============================================================================
-- Elite hardening (Worker B: PII / data layer)
-- Source of truth: supabase/migrations/* (applied in filename order).
-- supabase/schema.sql is a generated snapshot for fresh installs only; when
-- the two disagree, migrations win and schema.sql must be regenerated/updated
-- in the same change. See supabase/README.md.
--
-- Access pattern (consistent with existing schema): RLS enabled on every new
-- table, NO anon/authenticated policies (deny-by-default), full access only
-- for service_role. All reads/writes go through authenticated server routes
-- using the service-role client; ownership/officer checks live in the route.
-- Idempotent: safe to re-run.
-- ============================================================================

-- 1. app_credentials.role ------------------------------------------------------
-- Existing rows backfill to 'cadet' via the column default. Officers/admins
-- must be promoted manually by an admin running SQL in the Supabase SQL
-- editor (never by the app, never from client input). Template (fill in the
-- identifier privately; do not commit real identifiers):
--
--   UPDATE public.app_credentials SET role = 'officer'
--    WHERE identifier = '<officer-login-identifier>';
--   -- or role = 'admin' for the unit administrator account.
--
-- After promoting, invalidate existing app_sessions for that identifier so a
-- fresh session is issued with the new role.
ALTER TABLE public.app_credentials
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'cadet';

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'app_credentials_role_check'
       AND conrelid = 'public.app_credentials'::regclass
  ) THEN
    ALTER TABLE public.app_credentials
      ADD CONSTRAINT app_credentials_role_check
      CHECK (role IN ('cadet', 'officer', 'admin'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_app_credentials_role
  ON public.app_credentials (role);

-- 2. leaves --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.leaves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cadet_enrollment_id text NOT NULL
    REFERENCES public.cadets (enrollment_id) ON DELETE CASCADE,
  cadet_name text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'General',
  start_date date NOT NULL,
  end_date date NOT NULL,
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending', 'Approved', 'Rejected')),
  officer_remarks text,
  officer_name text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leaves_date_order CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_leaves_cadet ON public.leaves (cadet_enrollment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leaves_status ON public.leaves (status);
GRANT ALL ON public.leaves TO service_role;
ALTER TABLE public.leaves ENABLE ROW LEVEL SECURITY;

-- 3. discipline_records ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.discipline_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cadet_enrollment_id text NOT NULL
    REFERENCES public.cadets (enrollment_id) ON DELETE CASCADE,
  cadet_name text NOT NULL DEFAULT '',
  type text NOT NULL DEFAULT 'Appreciation'
    CHECK (type IN ('Appreciation', 'Reward', 'Warning', 'Punishment')),
  title text NOT NULL,
  record_date date NOT NULL DEFAULT CURRENT_DATE,
  remarks text NOT NULL DEFAULT '',
  officer_name text NOT NULL DEFAULT '',
  recorded_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_discipline_cadet
  ON public.discipline_records (cadet_enrollment_id, record_date DESC);
GRANT ALL ON public.discipline_records TO service_role;
ALTER TABLE public.discipline_records ENABLE ROW LEVEL SECURITY;

-- 4. cadet_attendance (parade attendance) ---------------------------------------
CREATE TABLE IF NOT EXISTS public.cadet_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cadet_enrollment_id text NOT NULL
    REFERENCES public.cadets (enrollment_id) ON DELETE CASCADE,
  attendance_date date NOT NULL,
  session text NOT NULL DEFAULT 'parade',
  status text NOT NULL CHECK (status IN ('present', 'absent', 'leave')),
  remarks text NOT NULL DEFAULT '',
  marked_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cadet_attendance_unique_mark
    UNIQUE (cadet_enrollment_id, attendance_date, session)
);
CREATE INDEX IF NOT EXISTS idx_cadet_attendance_cadet
  ON public.cadet_attendance (cadet_enrollment_id, attendance_date DESC);
CREATE INDEX IF NOT EXISTS idx_cadet_attendance_date
  ON public.cadet_attendance (attendance_date, session);
GRANT ALL ON public.cadet_attendance TO service_role;
ALTER TABLE public.cadet_attendance ENABLE ROW LEVEL SECURITY;

-- 5. notification_reads ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_reads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  notification_id uuid NOT NULL
    REFERENCES public.notifications (id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_reads_unique_pair UNIQUE (user_id, notification_id)
);
CREATE INDEX IF NOT EXISTS idx_notification_reads_user
  ON public.notification_reads (user_id, read_at DESC);
GRANT ALL ON public.notification_reads TO service_role;
ALTER TABLE public.notification_reads ENABLE ROW LEVEL SECURITY;

-- 6. activity_photos: verified-upload metadata ----------------------------------
-- Rows are inserted only after a successful storage upload (status
-- 'verified'); 'pending'/'failed' exist for cleanup sweeps of any legacy or
-- interrupted flow. photo_url holds the private storage object path, never a
-- public/presigned URL.
ALTER TABLE public.activity_photos
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'verified',
  ADD COLUMN IF NOT EXISTS storage_bucket text,
  ADD COLUMN IF NOT EXISTS object_key text,
  ADD COLUMN IF NOT EXISTS content_type text,
  ADD COLUMN IF NOT EXISTS size_bytes bigint,
  ADD COLUMN IF NOT EXISTS uploaded_by_enrollment_id text;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'activity_photos_status_check'
       AND conrelid = 'public.activity_photos'::regclass
  ) THEN
    ALTER TABLE public.activity_photos
      ADD CONSTRAINT activity_photos_status_check
      CHECK (status IN ('pending', 'verified', 'failed'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_activity_photos_status
  ON public.activity_photos (status, created_at DESC);

-- 7. audit_logs: real actor role -------------------------------------------------
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS actor_role text;

-- 8. Aadhaar minimisation (documentation-level; see docs/PII_PURGE_RUNBOOK.md) ---
COMMENT ON COLUMN public.cadets.aadhaar_number IS
  'Store last-4 only (e.g. XXXX-XXXX-1234) unless a documented, explicit basis for full storage exists. API responses always mask to last-4.';
COMMENT ON COLUMN public.cadet_enrollments.aadhaar_number IS
  'Store last-4 only unless a documented, explicit basis for full storage exists. API responses always mask to last-4.';
COMMENT ON COLUMN public.cadets.bank_account_number IS
  'Sensitive. API responses always mask to last-4.';
