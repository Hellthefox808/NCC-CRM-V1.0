CREATE TABLE IF NOT EXISTS public.cadet_enrollments (
  id TEXT PRIMARY KEY,
  enrollment_no TEXT UNIQUE,
  application_date DATE NOT NULL DEFAULT CURRENT_DATE,
  full_name TEXT NOT NULL,
  gender TEXT NOT NULL DEFAULT 'SD',
  dob DATE NOT NULL,
  aadhaar_number TEXT NOT NULL UNIQUE,
  mobile TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  blood_group TEXT NOT NULL DEFAULT 'O+',
  identification_mark TEXT NOT NULL DEFAULT 'NIL',
  status TEXT NOT NULL DEFAULT 'Submitted',
  officer_remarks TEXT,
  selection_rank INTEGER,
  sbu_course TEXT NOT NULL DEFAULT '',
  sbu_department TEXT NOT NULL DEFAULT 'Sarala Birla University',
  sbu_roll_no TEXT NOT NULL DEFAULT '',
  sbu_year TEXT NOT NULL DEFAULT '1st Year',
  sbu_semester TEXT NOT NULL DEFAULT '1st Sem',
  marks_percentage_10th NUMERIC NOT NULL DEFAULT 0,
  marks_percentage_12th NUMERIC NOT NULL DEFAULT 0,
  height_cm NUMERIC NOT NULL DEFAULT 0,
  weight_kg NUMERIC NOT NULL DEFAULT 0,
  run_1600m_time TEXT NOT NULL DEFAULT '',
  pushups_count INTEGER NOT NULL DEFAULT 0,
  has_junior_certificate BOOLEAN NOT NULL DEFAULT false,
  junior_certificate_no TEXT,
  sports_level TEXT NOT NULL DEFAULT 'None',
  sports_details TEXT,
  present_address TEXT NOT NULL DEFAULT '',
  permanent_address TEXT NOT NULL DEFAULT '',
  pin_code TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  ifsc_code TEXT NOT NULL DEFAULT '',
  guardian_name TEXT NOT NULL DEFAULT '',
  guardian_relation TEXT NOT NULL DEFAULT 'Father',
  guardian_mobile TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

GRANT ALL ON public.cadet_enrollments TO service_role;
ALTER TABLE public.cadet_enrollments ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_cadet_enrollments_status ON public.cadet_enrollments (status);
CREATE INDEX IF NOT EXISTS idx_cadet_enrollments_gender ON public.cadet_enrollments (gender);
CREATE INDEX IF NOT EXISTS idx_cadet_enrollments_roll ON public.cadet_enrollments (sbu_roll_no);

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Urgent Notice',
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  body TEXT NOT NULL,
  action_type TEXT DEFAULT 'general',
  action_label TEXT DEFAULT 'View Details',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

GRANT ALL ON public.notifications TO service_role;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.app_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'cadet',
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

GRANT ALL ON public.app_sessions TO service_role;
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

DROP TRIGGER IF EXISTS update_cadet_enrollments_updated_at ON public.cadet_enrollments;
CREATE TRIGGER update_cadet_enrollments_updated_at
BEFORE UPDATE ON public.cadet_enrollments
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_notifications_updated_at ON public.notifications;
CREATE TRIGGER update_notifications_updated_at
BEFORE UPDATE ON public.notifications
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Removed cadet_enrollments seed rows containing identifiable personal data.
-- Use synthetic fixtures in controlled seed files if demo data is required.

INSERT INTO public.notifications (title, category, priority, body, action_type, action_label)
VALUES
  ('Annual Training Camp (ATC) selection list published', 'Camp Selection', 'URGENT', 'The provisional nominal roll for ATC-1/2026 at 19 Jharkhand Battalion, Ranchi has been published. Selected cadets must report to the ANO office with medical fitness certificates by Friday 1700 hrs.', 'camp', 'View Nominal Roll'),
  ('Drill practice: 0.22 rifle stripping and assembly', 'Training Update', 'NORMAL', 'Subedar Major B.S. Gurung will conduct hands-on weapon handling and safety precautions at SBU Parade Ground tomorrow at 0600 hrs. Attendance mandatory for B and C certificate cadets.', 'schedule', 'View Drill Schedule'),
  ('B and C certificate examination date sheet', 'Examination', 'HIGH', 'Written examination for NCC B and C certificates will be held across three days in March 2026. Detailed date sheet and syllabus weightage are now available on the cadet dashboard.', 'exam', 'Open Date Sheet'),
  ('Uniform and boot issue drive', 'Administration', 'NORMAL', 'Fresh uniform sets, boots DMS and NCC belts will be issued at the NCC store room over two days. Cadets must carry their identity card and enrollment slip.', 'general', 'View Details');