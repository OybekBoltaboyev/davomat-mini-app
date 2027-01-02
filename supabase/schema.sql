-- ============================================================================
-- Davomat Nazorati v4 — Ish haqi (Payroll), HR Profil, Audit va Realtime SQL
-- ============================================================================
-- Xususiyatlar:
--   1. Clean v4 Payroll & Attendance Reset (app_secrets, settings, users va
--      faol app_sessions saqlangan holda davomat/maosh jadvallari toza v4 ga o'tadi).
--   2. Soatlik stavka, me'yoriy kunlik soat, overtime koeffitsiyenti,
--      vaqtinchalik chiqishlar (paid/unpaid exits), vazifa mukofotlari (task_rewards),
--      bonus va jarimalar (payroll_adjustments) hamda davr qulflash (pay_periods).
--   3. Har bir admin tahriri uchun shaffof audit_logs tarixi.
--   4. Qat'iy RLS + kriptografik Telegram HMAC-SHA256 + 256-bit sessiya himoyasi.
--   5. Supabase Realtime (supabase_realtime publication) uchun PII-siz signal jadvali.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

-- ============================================================================
-- 1. SAQLANUVCHI KONFIGURATSIYA VA FOYDALANUVCHI JADVALLARI (Auth + HR)
-- ============================================================================

-- 1.1. Maxfiy kalitlar (Telegram Bot Token va Webhook siri)
CREATE TABLE IF NOT EXISTS public.app_secrets (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  telegram_bot_token text NOT NULL DEFAULT '',
  telegram_bot_username text NOT NULL DEFAULT 'Qrupni_davomat_bot',
  telegram_webhook_secret text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.app_secrets ADD COLUMN IF NOT EXISTS telegram_bot_username text NOT NULL DEFAULT 'Qrupni_davomat_bot';
ALTER TABLE public.app_secrets ADD COLUMN IF NOT EXISTS telegram_webhook_secret text NOT NULL DEFAULT '';

INSERT INTO public.app_secrets (id, telegram_bot_token, telegram_bot_username, telegram_webhook_secret)
VALUES (1, '', 'Qrupni_davomat_bot', encode(extensions.gen_random_bytes(32), 'hex'))
ON CONFLICT (id) DO NOTHING;

UPDATE public.app_secrets
SET telegram_webhook_secret = encode(extensions.gen_random_bytes(32), 'hex')
WHERE id = 1 AND length(trim(coalesce(telegram_webhook_secret, ''))) < 32;

-- 1.2. Tizim, ishxona va kunlik Telegram eslatmalar sozlamalari
CREATE TABLE IF NOT EXISTS public.settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  work_start text NOT NULL DEFAULT '09:00',
  work_end text NOT NULL DEFAULT '18:00',
  timezone text NOT NULL DEFAULT 'Asia/Tashkent',
  office_name text NOT NULL DEFAULT 'Asosiy ishxona',
  office_lat double precision NOT NULL DEFAULT 41.311081,
  office_lng double precision NOT NULL DEFAULT 69.240562,
  geofence_radius_m integer NOT NULL DEFAULT 100 CHECK (geofence_radius_m >= 10 AND geofence_radius_m <= 50000),
  require_gps boolean NOT NULL DEFAULT false,
  auto_approve_users boolean NOT NULL DEFAULT false,
  admin_telegram_ids bigint[] NOT NULL DEFAULT '{}'::bigint[],
  default_hourly_rate_uzs bigint NOT NULL DEFAULT 25000 CHECK (default_hourly_rate_uzs >= 0),
  default_daily_hours numeric(4,2) NOT NULL DEFAULT 9.00 CHECK (default_daily_hours > 0 AND default_daily_hours <= 24),
  default_overtime_multiplier numeric(4,2) NOT NULL DEFAULT 1.00 CHECK (default_overtime_multiplier >= 0 AND default_overtime_multiplier <= 5),
  max_shift_hours numeric(4,2) NOT NULL DEFAULT 14.00 CHECK (max_shift_hours >= 1 AND max_shift_hours <= 24),
  reminders_enabled boolean NOT NULL DEFAULT true,
  reminder_checkin_time text NOT NULL DEFAULT '08:50',
  reminder_late_checkin_enabled boolean NOT NULL DEFAULT true,
  reminder_late_checkin_time text NOT NULL DEFAULT '09:15',
  reminder_checkout_time text NOT NULL DEFAULT '18:00',
  reminder_unclosed_enabled boolean NOT NULL DEFAULT true,
  reminder_unclosed_time text NOT NULL DEFAULT '20:30',
  reminder_days integer[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}'::integer[],
  reminder_include_admins boolean NOT NULL DEFAULT false,
  webapp_url text NOT NULL DEFAULT 'https://davomat-mini-app-davomat-mini-app.vercel.app',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS default_hourly_rate_uzs bigint NOT NULL DEFAULT 25000;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS default_daily_hours numeric(4,2) NOT NULL DEFAULT 9.00;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS default_overtime_multiplier numeric(4,2) NOT NULL DEFAULT 1.00;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS max_shift_hours numeric(4,2) NOT NULL DEFAULT 14.00;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminders_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_checkin_time text NOT NULL DEFAULT '08:50';
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_late_checkin_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_late_checkin_time text NOT NULL DEFAULT '09:15';
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_checkout_time text NOT NULL DEFAULT '18:00';
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_unclosed_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_unclosed_time text NOT NULL DEFAULT '20:30';
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_days integer[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}'::integer[];
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS reminder_include_admins boolean NOT NULL DEFAULT false;
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS webapp_url text NOT NULL DEFAULT 'https://davomat-mini-app-davomat-mini-app.vercel.app';

INSERT INTO public.settings (
  id, work_start, work_end, timezone, office_name, office_lat, office_lng,
  geofence_radius_m, require_gps, auto_approve_users, admin_telegram_ids,
  default_hourly_rate_uzs, default_daily_hours, default_overtime_multiplier, max_shift_hours
)
VALUES (
  1, '09:00', '18:00', 'Asia/Tashkent', 'Asosiy ishxona', 41.311081, 69.240562,
  100, false, false, '{}'::bigint[], 25000, 9.00, 1.00, 14.00
)
ON CONFLICT (id) DO NOTHING;

-- 1.3. Xodimlar va HR profillar jadvali
CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_id bigint UNIQUE,
  telegram_username text,
  telegram_photo_url text NOT NULL DEFAULT '',
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'employee' CHECK (role IN ('admin', 'employee')),
  position_title text NOT NULL DEFAULT 'Xodim',
  phone text NOT NULL DEFAULT '',
  hire_date date,
  hourly_rate_uzs bigint NOT NULL DEFAULT 25000 CHECK (hourly_rate_uzs >= 0),
  standard_daily_hours numeric(4,2) NOT NULL DEFAULT 9.00 CHECK (standard_daily_hours > 0 AND standard_daily_hours <= 24),
  overtime_multiplier numeric(4,2) NOT NULL DEFAULT 1.00 CHECK (overtime_multiplier >= 0 AND overtime_multiplier <= 5),
  payment_notes text NOT NULL DEFAULT '',
  emergency_contact text NOT NULL DEFAULT '',
  employment_status text NOT NULL DEFAULT 'active' CHECK (employment_status IN ('active', 'inactive')),
  hr_notes text NOT NULL DEFAULT '',
  pin_hash text,
  invite_code text,
  invite_expires_at timestamptz,
  failed_pin_attempts integer NOT NULL DEFAULT 0,
  pin_locked_until timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  is_approved boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS telegram_photo_url text NOT NULL DEFAULT '';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS position_title text NOT NULL DEFAULT 'Xodim';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS hire_date date;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS hourly_rate_uzs bigint NOT NULL DEFAULT 25000;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS standard_daily_hours numeric(4,2) NOT NULL DEFAULT 9.00;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS overtime_multiplier numeric(4,2) NOT NULL DEFAULT 1.00;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS payment_notes text NOT NULL DEFAULT '';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS emergency_contact text NOT NULL DEFAULT '';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS employment_status text NOT NULL DEFAULT 'active';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS hr_notes text NOT NULL DEFAULT '';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS pin_hash text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS invite_code text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS invite_expires_at timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS failed_pin_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS pin_locked_until timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE public.users
SET employment_status = CASE WHEN is_active THEN 'active' ELSE 'inactive' END
WHERE employment_status IS DISTINCT FROM (CASE WHEN is_active THEN 'active' ELSE 'inactive' END);

UPDATE public.users
SET position_title = 'Administrator'
WHERE role = 'admin' AND position_title = 'Xodim';

CREATE INDEX IF NOT EXISTS idx_users_telegram_id ON public.users (telegram_id);
CREATE INDEX IF NOT EXISTS idx_users_role_active ON public.users (role, is_active);
CREATE INDEX IF NOT EXISTS idx_users_employment_status ON public.users (employment_status);
CREATE INDEX IF NOT EXISTS idx_users_invite_code ON public.users (invite_code) WHERE invite_code IS NOT NULL;

INSERT INTO public.users (full_name, role, position_title, is_active, is_approved)
SELECT seed.full_name, seed.role, CASE WHEN seed.role = 'admin' THEN 'Administrator' ELSE 'Xodim' END, true, true
FROM (
  VALUES
    ('Otabek',    'admin'),
    ('Azizbek',   'employee'),
    ('Ahrorbek',  'employee'),
    ('Ğofurjon',  'employee'),
    ('Oybek',     'admin'),
    ('Muzaffar',  'employee'),
    ('Jörabek',   'employee'),
    ('Suhbatjon', 'employee'),
    ('Sardor',    'employee'),
    ('Ixtiyor',   'employee'),
    ('Ganjavoy',  'employee'),
    ('Mirzobek',  'employee'),
    ('Oşpaz',     'employee')
) AS seed(full_name, role)
WHERE NOT EXISTS (SELECT 1 FROM public.users LIMIT 1);

-- 1.4. Sessiyalar jadvali (256-bit token hash)
CREATE TABLE IF NOT EXISTS public.app_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  telegram_id bigint,
  auth_method text NOT NULL DEFAULT 'telegram_webapp'
    CHECK (auth_method IN ('telegram_webapp', 'telegram_pin', 'invite_code', 'bootstrap')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_app_sessions_user_id ON public.app_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_app_sessions_expires ON public.app_sessions (expires_at);

-- ============================================================================
-- 2. TOZA V4 DAVOMAT, ISH HAQI, RUXSATLAR, MUKOFOT, AUDIT VA REALTIME JADVALLARI
-- ============================================================================

DROP TABLE IF EXISTS public.shift_exits CASCADE;
DROP TABLE IF EXISTS public.task_rewards CASCADE;
DROP TABLE IF EXISTS public.payroll_adjustments CASCADE;
DROP TABLE IF EXISTS public.pay_periods CASCADE;
DROP TABLE IF EXISTS public.audit_logs CASCADE;
DROP TABLE IF EXISTS public.realtime_events CASCADE;
DROP TABLE IF EXISTS public.attendance_logs CASCADE;

-- 2.1. Oylik hisob-kitob davrlari va Period Lock
CREATE TABLE public.pay_periods (
  period_key text PRIMARY KEY CHECK (period_key ~ '^\d{4}-\d{2}$'),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'LOCKED', 'PAID')),
  locked_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  locked_at timestamptz,
  paid_at timestamptz,
  snapshot_totals jsonb,
  note text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2.2. Kunlik smena va davomat yozuvlari (tarixiy stavka snapshot bilan)
CREATE TABLE public.attendance_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  status text NOT NULL DEFAULT 'Ishda'
    CHECK (status IN ('Ishda', 'Ruxsatli', 'Dam olish', 'Sababsiz kelmadi')),

  -- Kelish (Check-in)
  check_in_at timestamptz,
  arrival_time text NOT NULL DEFAULT '',
  arrival_status text NOT NULL DEFAULT '',
  late_minutes integer NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  early_arrival_minutes integer NOT NULL DEFAULT 0 CHECK (early_arrival_minutes >= 0),
  check_in_selfie_url text NOT NULL DEFAULT '',
  lat double precision,
  lng double precision,
  distance_meters integer CHECK (distance_meters IS NULL OR distance_meters >= 0),
  check_in_note text NOT NULL DEFAULT '',

  -- Ketish (Check-out)
  check_out_at timestamptz,
  departure_time text NOT NULL DEFAULT '',
  departure_status text NOT NULL DEFAULT '',
  early_minutes integer NOT NULL DEFAULT 0 CHECK (early_minutes >= 0),
  late_departure_minutes integer NOT NULL DEFAULT 0 CHECK (late_departure_minutes >= 0),
  check_out_selfie_url text NOT NULL DEFAULT '',
  check_out_lat double precision,
  check_out_lng double precision,
  check_out_distance_meters integer CHECK (check_out_distance_meters IS NULL OR check_out_distance_meters >= 0),
  check_out_note text NOT NULL DEFAULT '',

  -- Rejadagi ish vaqti va o'sha kundagi stavka snapshotlari
  scheduled_start text NOT NULL DEFAULT '09:00',
  scheduled_end text NOT NULL DEFAULT '18:00',
  hourly_rate_snapshot bigint NOT NULL DEFAULT 25000 CHECK (hourly_rate_snapshot >= 0),
  standard_hours_snapshot numeric(4,2) NOT NULL DEFAULT 9.00 CHECK (standard_hours_snapshot > 0 AND standard_hours_snapshot <= 24),
  overtime_multiplier_snapshot numeric(4,2) NOT NULL DEFAULT 1.00 CHECK (overtime_multiplier_snapshot >= 0 AND overtime_multiplier_snapshot <= 5),

  -- Smena soatlari va ish haqi hisob-kitobi
  gross_minutes integer NOT NULL DEFAULT 0 CHECK (gross_minutes >= 0),
  unpaid_exit_minutes integer NOT NULL DEFAULT 0 CHECK (unpaid_exit_minutes >= 0),
  paid_exit_minutes integer NOT NULL DEFAULT 0 CHECK (paid_exit_minutes >= 0),
  net_worked_minutes integer NOT NULL DEFAULT 0 CHECK (net_worked_minutes >= 0),
  regular_minutes integer NOT NULL DEFAULT 0 CHECK (regular_minutes >= 0),
  overtime_minutes integer NOT NULL DEFAULT 0 CHECK (overtime_minutes >= 0),
  overtime_approved boolean NOT NULL DEFAULT true,
  regular_pay_uzs bigint NOT NULL DEFAULT 0 CHECK (regular_pay_uzs >= 0),
  overtime_pay_uzs bigint NOT NULL DEFAULT 0 CHECK (overtime_pay_uzs >= 0),
  is_open_shift boolean NOT NULL DEFAULT false,
  flagged_long_shift boolean NOT NULL DEFAULT false,

  -- Selfi tasdiqlash va izohlar
  verification_status text NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'approved', 'rejected', 'admin_entry')),
  verified_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  rejection_reason text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  extra_note text NOT NULL DEFAULT '',

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT attendance_logs_user_date_uniq UNIQUE (user_id, work_date)
);

CREATE INDEX idx_attendance_work_date ON public.attendance_logs (work_date DESC);
CREATE INDEX idx_attendance_user_date ON public.attendance_logs (user_id, work_date DESC);
CREATE INDEX idx_attendance_verification ON public.attendance_logs (verification_status);
CREATE INDEX idx_attendance_open_flagged ON public.attendance_logs (is_open_shift, flagged_long_shift);

-- 2.3. Smena davomidagi vaqtinchalik chiqishlar (Approved Mid-Shift Exits)
CREATE TABLE public.shift_exits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attendance_id uuid NOT NULL REFERENCES public.attendance_logs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  exit_time text NOT NULL,
  return_time text NOT NULL DEFAULT '',
  duration_minutes integer NOT NULL DEFAULT 0 CHECK (duration_minutes >= 0),
  reason text NOT NULL DEFAULT '',
  exit_selfie_url text NOT NULL DEFAULT '',
  exit_lat double precision,
  exit_lng double precision,
  exit_distance_meters integer CHECK (exit_distance_meters IS NULL OR exit_distance_meters >= 0),
  return_selfie_url text NOT NULL DEFAULT '',
  return_lat double precision,
  return_lng double precision,
  return_distance_meters integer CHECK (return_distance_meters IS NULL OR return_distance_meters >= 0),
  is_paid boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  rejection_reason text NOT NULL DEFAULT '',
  approved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_shift_exits_attendance ON public.shift_exits (attendance_id);
CREATE INDEX idx_shift_exits_user_date ON public.shift_exits (user_id, work_date DESC);

-- 2.4. Qo'shimcha vazifa mukofotlari (Extra Task Rewards)
CREATE TABLE public.task_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  task_title text NOT NULL,
  amount_uzs bigint NOT NULL CHECK (amount_uzs >= 0),
  note text NOT NULL DEFAULT '',
  approved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_task_rewards_user_date ON public.task_rewards (user_id, work_date DESC);
CREATE INDEX idx_task_rewards_date ON public.task_rewards (work_date DESC);

-- 2.5. Bonuslar va Jarimalar (Penalties & Bonuses)
CREATE TABLE public.payroll_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('bonus', 'penalty')),
  title text NOT NULL,
  amount_uzs bigint NOT NULL CHECK (amount_uzs >= 0),
  note text NOT NULL DEFAULT '',
  approved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_payroll_adj_user_date ON public.payroll_adjustments (user_id, work_date DESC);
CREATE INDEX idx_payroll_adj_date ON public.payroll_adjustments (work_date DESC);

-- 2.6. Audit jurnali (Barcha admin o'zgartirishlari shaffof tarixi)
CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  actor_name text NOT NULL DEFAULT '',
  target_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  target_table text NOT NULL,
  record_id text NOT NULL,
  action text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_created ON public.audit_logs (created_at DESC);
CREATE INDEX idx_audit_logs_target_user ON public.audit_logs (target_user_id, created_at DESC);

-- 2.7. Realtime WebSocket signal jadvali (0 ta shaxsiy ma'lumot — faqat sinxronizatsiya signali)
CREATE TABLE public.realtime_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic text NOT NULL,
  target_user_id uuid,
  work_date date,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_realtime_events_created ON public.realtime_events (created_at DESC);

-- 2.8. Telegram bot kunlik eslatmalar jurnali (deduplikatsiya va yetkazish holati)
CREATE TABLE IF NOT EXISTS public.telegram_reminder_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  telegram_id bigint NOT NULL,
  work_date date NOT NULL,
  reminder_kind text NOT NULL
    CHECK (reminder_kind IN ('checkin', 'late_checkin', 'checkout', 'unclosed', 'admin_test', 'bot_reply')),
  scheduled_time text NOT NULL DEFAULT '',
  pg_net_request_id bigint,
  delivery_status text NOT NULL DEFAULT 'queued'
    CHECK (delivery_status IN ('queued', 'sent', 'failed')),
  error_detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_telegram_reminder_daily
  ON public.telegram_reminder_logs (user_id, work_date, reminder_kind)
  WHERE reminder_kind IN ('checkin', 'late_checkin', 'checkout', 'unclosed');

CREATE INDEX IF NOT EXISTS idx_telegram_reminder_work_date
  ON public.telegram_reminder_logs (work_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_telegram_reminder_queued
  ON public.telegram_reminder_logs (pg_net_request_id)
  WHERE delivery_status = 'queued' AND pg_net_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_telegram_reminder_user_id
  ON public.telegram_reminder_logs (user_id);

-- ============================================================================
-- 3. QAT'IY RLS SIYOSATLARI VA SUPABASE REALTIME PUBLICATION
-- ============================================================================

ALTER TABLE public.app_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_exits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.realtime_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_reminder_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.app_secrets,
  public.app_sessions,
  public.settings,
  public.users,
  public.pay_periods,
  public.attendance_logs,
  public.shift_exits,
  public.task_rewards,
  public.payroll_adjustments,
  public.audit_logs,
  public.realtime_events,
  public.telegram_reminder_logs
FROM PUBLIC, anon, authenticated;

-- Barcha ichki jadvallarga to'g'ridan-to'g'ri PostgREST kirishini yopuvchi aniq RLS siyosatlar
DROP POLICY IF EXISTS deny_direct_app_secrets ON public.app_secrets;
CREATE POLICY deny_direct_app_secrets ON public.app_secrets FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_app_sessions ON public.app_sessions;
CREATE POLICY deny_direct_app_sessions ON public.app_sessions FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_settings ON public.settings;
CREATE POLICY deny_direct_settings ON public.settings FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_users ON public.users;
CREATE POLICY deny_direct_users ON public.users FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_pay_periods ON public.pay_periods;
CREATE POLICY deny_direct_pay_periods ON public.pay_periods FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_attendance_logs ON public.attendance_logs;
CREATE POLICY deny_direct_attendance_logs ON public.attendance_logs FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_shift_exits ON public.shift_exits;
CREATE POLICY deny_direct_shift_exits ON public.shift_exits FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_task_rewards ON public.task_rewards;
CREATE POLICY deny_direct_task_rewards ON public.task_rewards FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_payroll_adjustments ON public.payroll_adjustments;
CREATE POLICY deny_direct_payroll_adjustments ON public.payroll_adjustments FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_audit_logs ON public.audit_logs;
CREATE POLICY deny_direct_audit_logs ON public.audit_logs FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_direct_telegram_reminder_logs ON public.telegram_reminder_logs;
CREATE POLICY deny_direct_telegram_reminder_logs ON public.telegram_reminder_logs FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

-- Realtime signal jadvali uchun faqat o'qish ruxsati (yozish faqat ichki trigger orqali)
GRANT SELECT ON TABLE public.realtime_events TO anon, authenticated;
DROP POLICY IF EXISTS allow_read_realtime_events ON public.realtime_events;
CREATE POLICY allow_read_realtime_events ON public.realtime_events
  FOR SELECT TO anon, authenticated USING (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'realtime_events'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.realtime_events;
    END IF;
  END IF;
END;
$$;

-- Realtime trigger funksiyasi (avtomatik tozalash bilan — Free tier kvotasini tejaydi)
CREATE OR REPLACE FUNCTION public.emit_realtime_event_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_topic text := coalesce(TG_ARGV[0], TG_TABLE_NAME);
  v_uid uuid := NULL;
  v_date date := NULL;
  v_rec jsonb;
BEGIN
  v_rec := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;

  IF v_topic = 'users' THEN
    v_uid := (v_rec->>'id')::uuid;
  ELSIF v_rec ? 'user_id' AND v_rec->>'user_id' IS NOT NULL THEN
    v_uid := (v_rec->>'user_id')::uuid;
  END IF;

  IF v_rec ? 'work_date' AND v_rec->>'work_date' IS NOT NULL THEN
    v_date := (v_rec->>'work_date')::date;
  ELSIF v_rec ? 'start_date' AND v_rec->>'start_date' IS NOT NULL THEN
    v_date := (v_rec->>'start_date')::date;
  END IF;

  INSERT INTO public.realtime_events (topic, target_user_id, work_date, action)
  VALUES (v_topic, v_uid, v_date, TG_OP);

  -- Jadval shishib ketmasligi uchun faqat oxirgi 200 ta signalni saqlash
  DELETE FROM public.realtime_events
  WHERE id < (SELECT coalesce(max(id), 0) - 200 FROM public.realtime_events);

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.emit_realtime_event_fn() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rt_users ON public.users;
CREATE TRIGGER trg_rt_users AFTER INSERT OR UPDATE OR DELETE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('users');

DROP TRIGGER IF EXISTS trg_rt_settings ON public.settings;
CREATE TRIGGER trg_rt_settings AFTER INSERT OR UPDATE ON public.settings
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('settings');

DROP TRIGGER IF EXISTS trg_rt_attendance ON public.attendance_logs;
CREATE TRIGGER trg_rt_attendance AFTER INSERT OR UPDATE OR DELETE ON public.attendance_logs
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('attendance');

DROP TRIGGER IF EXISTS trg_rt_exits ON public.shift_exits;
CREATE TRIGGER trg_rt_exits AFTER INSERT OR UPDATE OR DELETE ON public.shift_exits
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('exits');

DROP TRIGGER IF EXISTS trg_rt_tasks ON public.task_rewards;
CREATE TRIGGER trg_rt_tasks AFTER INSERT OR UPDATE OR DELETE ON public.task_rewards
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('tasks');

DROP TRIGGER IF EXISTS trg_rt_adjustments ON public.payroll_adjustments;
CREATE TRIGGER trg_rt_adjustments AFTER INSERT OR UPDATE OR DELETE ON public.payroll_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('adjustments');

DROP TRIGGER IF EXISTS trg_rt_periods ON public.pay_periods;
CREATE TRIGGER trg_rt_periods AFTER INSERT OR UPDATE OR DELETE ON public.pay_periods
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('periods');

-- ============================================================================
-- 4. ICHKI YORDAMCHI, DAVR QULFI, AUDIT VA ISH HAQI HISOBLASH FUNKSIYALARI
-- ============================================================================

CREATE OR REPLACE FUNCTION public.url_decode_utf8(p_input text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_str text := replace(coalesce(p_input, ''), '+', ' ');
  v_len integer;
  v_i integer := 1;
  v_ch text;
  v_hex text;
  v_bytes bytea := ''::bytea;
BEGIN
  v_len := char_length(v_str);
  WHILE v_i <= v_len LOOP
    v_ch := substr(v_str, v_i, 1);
    IF v_ch = '%' AND v_i + 2 <= v_len THEN
      v_hex := substr(v_str, v_i + 1, 2);
      IF v_hex ~ '^[0-9A-Fa-f]{2}$' THEN
        v_bytes := v_bytes || decode(v_hex, 'hex');
        v_i := v_i + 3;
        CONTINUE;
      END IF;
    END IF;
    v_bytes := v_bytes || convert_to(v_ch, 'UTF8');
    v_i := v_i + 1;
  END LOOP;
  RETURN convert_from(v_bytes, 'UTF8');
END;
$$;

CREATE OR REPLACE FUNCTION public.parse_hhmm_minutes(p_hhmm text, p_default integer DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_clean text := trim(coalesce(p_hhmm, ''));
  v_h integer;
  v_m integer;
BEGIN
  IF v_clean !~ '^\d{1,2}:\d{2}$' THEN
    RETURN p_default;
  END IF;
  v_h := split_part(v_clean, ':', 1)::integer;
  v_m := split_part(v_clean, ':', 2)::integer;
  IF v_h < 0 OR v_h > 23 OR v_m < 0 OR v_m > 59 THEN
    RETURN p_default;
  END IF;
  RETURN v_h * 60 + v_m;
END;
$$;

CREATE OR REPLACE FUNCTION public.calculate_distance_meters(
  lat1 double precision,
  lng1 double precision,
  lat2 double precision,
  lng2 double precision
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $$
  SELECT CASE
    WHEN lat1 IS NULL OR lng1 IS NULL OR lat2 IS NULL OR lng2 IS NULL THEN NULL
    ELSE round(
      2.0 * 6371000.0 * asin(
        least(
          1.0,
          sqrt(
            power(sin(radians(lat2 - lat1) / 2.0), 2) +
            cos(radians(lat1)) * cos(radians(lat2)) *
            power(sin(radians(lng2 - lng1) / 2.0), 2)
          )
        )
      )
    )::integer
  END;
$$;

-- To'lov / karta ma'lumotini xodimning o'zi uchun maskalash (admin to'liq ko'radi)
CREATE OR REPLACE FUNCTION public.mask_payment_notes(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_clean text := trim(coalesce(p_raw, ''));
  v_digits text;
BEGIN
  IF v_clean = '' THEN
    RETURN '';
  END IF;
  v_digits := regexp_replace(v_clean, '\D', '', 'g');
  IF char_length(v_digits) >= 4 THEN
    RETURN '•••• ' || right(v_digits, 4);
  END IF;
  RETURN '•••• (Kiritilgan)';
END;
$$;

CREATE OR REPLACE FUNCTION public.sanitize_user_json(
  p_user public.users,
  p_for_admin boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_has_valid_code boolean;
BEGIN
  IF p_user.id IS NULL THEN
    RETURN NULL;
  END IF;

  v_has_valid_code := (
    p_for_admin
    AND coalesce(p_user.invite_code, '') <> ''
    AND p_user.invite_expires_at IS NOT NULL
    AND p_user.invite_expires_at > now()
  );

  RETURN jsonb_build_object(
    'id', p_user.id,
    'telegram_id', p_user.telegram_id,
    'telegram_username', coalesce(p_user.telegram_username, ''),
    'telegram_photo_url', coalesce(p_user.telegram_photo_url, ''),
    'full_name', p_user.full_name,
    'role', p_user.role,
    'position_title', coalesce(p_user.position_title, 'Xodim'),
    'phone', coalesce(p_user.phone, ''),
    'hire_date', p_user.hire_date,
    'hourly_rate_uzs', coalesce(p_user.hourly_rate_uzs, 0),
    'standard_daily_hours', coalesce(p_user.standard_daily_hours, 9.00),
    'overtime_multiplier', coalesce(p_user.overtime_multiplier, 1.00),
    'payment_notes', CASE
      WHEN p_for_admin THEN coalesce(p_user.payment_notes, '')
      ELSE public.mask_payment_notes(p_user.payment_notes)
    END,
    'emergency_contact', coalesce(p_user.emergency_contact, ''),
    'employment_status', coalesce(p_user.employment_status, CASE WHEN p_user.is_active THEN 'active' ELSE 'inactive' END),
    'hr_notes', CASE WHEN p_for_admin THEN coalesce(p_user.hr_notes, '') ELSE '' END,
    'has_pin', (p_user.pin_hash IS NOT NULL AND p_user.pin_hash <> ''),
    'is_active', p_user.is_active,
    'is_approved', p_user.is_approved,
    'created_at', p_user.created_at,
    'updated_at', p_user.updated_at,
    'last_login_at', p_user.last_login_at,
    'invite_code', CASE WHEN v_has_valid_code THEN p_user.invite_code ELSE NULL END,
    'invite_expires_at', CASE WHEN v_has_valid_code THEN p_user.invite_expires_at ELSE NULL END
  );
END;
$$;

-- Hisob-kitob davri qulflangan yoki to'langan bo'lsa o'zgartirishni bloklash
CREATE OR REPLACE FUNCTION public.assert_date_unlocked(p_work_date date)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key text;
  v_status text;
BEGIN
  IF p_work_date IS NULL THEN
    RETURN;
  END IF;
  v_key := to_char(p_work_date, 'YYYY-MM');
  SELECT status INTO v_status
  FROM public.pay_periods
  WHERE period_key = v_key
  LIMIT 1;

  IF v_status IN ('LOCKED', 'PAID') THEN
    RAISE EXCEPTION 'Ushbu hisob-kitob davri (%) % holatida qulflangan. O''zgartirish kiritish uchun avval "Oylik" bo''limidan davr qulfini oching.', v_key, v_status;
  END IF;
END;
$$;

-- Audit yozuvini qo'shish
CREATE OR REPLACE FUNCTION public.write_audit_log(
  p_actor_id uuid,
  p_actor_name text,
  p_target_user_id uuid,
  p_target_table text,
  p_record_id text,
  p_action text,
  p_old jsonb,
  p_new jsonb,
  p_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.audit_logs (
    actor_id, actor_name, target_user_id, target_table, record_id,
    action, old_value, new_value, reason
  )
  VALUES (
    p_actor_id,
    coalesce(p_actor_name, ''),
    p_target_user_id,
    p_target_table,
    coalesce(p_record_id, ''),
    p_action,
    p_old,
    p_new,
    trim(coalesce(p_reason, ''))
  );
END;
$$;

-- Smena davomiyligi, to'lanmaydigan chiqishlar, overtime va maoshni aniq qayta hisoblash
CREATE OR REPLACE FUNCTION public.recalculate_shift_payroll(p_attendance_id uuid)
RETURNS public.attendance_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_log public.attendance_logs%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_max_min integer := 840;
  v_arr_min integer;
  v_dep_min integer;
  v_start_min integer;
  v_end_min integer;
  v_late_min integer := 0;
  v_early_arr_min integer := 0;
  v_early_min integer := 0;
  v_late_dep_min integer := 0;
  v_arr_status text := '';
  v_dep_status text := '';
  v_gross integer := 0;
  v_unpaid_exits integer := 0;
  v_paid_exits integer := 0;
  v_net integer := 0;
  v_std_min integer := 540;
  v_reg_min integer := 0;
  v_ot_min integer := 0;
  v_reg_pay bigint := 0;
  v_ot_pay bigint := 0;
  v_is_open boolean := false;
  v_flagged_long boolean := false;
BEGIN
  SELECT * INTO v_log FROM public.attendance_logs WHERE id = p_attendance_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  v_max_min := round(coalesce(v_settings.max_shift_hours, 14.00) * 60.0)::integer;

  SELECT
    coalesce(sum(duration_minutes) FILTER (WHERE status <> 'rejected' AND return_time <> '' AND NOT is_paid), 0)::integer,
    coalesce(sum(duration_minutes) FILTER (WHERE status = 'approved' AND return_time <> '' AND is_paid), 0)::integer
  INTO v_unpaid_exits, v_paid_exits
  FROM public.shift_exits
  WHERE attendance_id = v_log.id;

  IF v_log.status = 'Ishda' THEN
    v_start_min := coalesce(public.parse_hhmm_minutes(v_log.scheduled_start, 540), 540);
    v_end_min := coalesce(public.parse_hhmm_minutes(v_log.scheduled_end, 1080), 1080);
    v_arr_min := public.parse_hhmm_minutes(v_log.arrival_time, NULL);
    v_dep_min := public.parse_hhmm_minutes(v_log.departure_time, NULL);

    IF v_arr_min IS NOT NULL THEN
      v_late_min := greatest(0, v_arr_min - v_start_min);
      v_early_arr_min := greatest(0, v_start_min - v_arr_min);
      v_arr_status := CASE
        WHEN v_late_min > 0 THEN 'Kech qoldi'
        WHEN v_early_arr_min > 0 THEN 'Erta keldi'
        ELSE 'Vaqtida'
      END;
    END IF;

    IF v_dep_min IS NOT NULL THEN
      v_early_min := greatest(0, v_end_min - v_dep_min);
      v_late_dep_min := greatest(0, v_dep_min - v_end_min);
      v_dep_status := CASE
        WHEN v_early_min > 0 THEN 'Erta ketdi'
        WHEN v_late_dep_min > 0 THEN 'Kech ketdi'
        ELSE 'Vaqtida'
      END;
    END IF;

    IF v_arr_min IS NOT NULL AND v_dep_min IS NULL THEN
      -- Ochiq smena: ketish qayd etilmaguncha yakuniy maoshga qo'shilmaydi
      v_is_open := true;
      IF v_log.check_in_at IS NOT NULL AND (extract(epoch FROM (now() - v_log.check_in_at)) / 60.0) > v_max_min THEN
        v_flagged_long := true;
      END IF;
    ELSIF v_arr_min IS NOT NULL AND v_dep_min IS NOT NULL THEN
      v_is_open := false;
      IF v_dep_min >= v_arr_min THEN
        v_gross := v_dep_min - v_arr_min;
      ELSE
        v_gross := (v_dep_min + 1440) - v_arr_min;
      END IF;

      v_flagged_long := (v_gross > v_max_min);
      v_net := greatest(0, v_gross - v_unpaid_exits);
      v_std_min := greatest(1, round(coalesce(v_log.standard_hours_snapshot, 9.00) * 60.0)::integer);
      v_reg_min := least(v_net, v_std_min);
      v_ot_min := CASE WHEN v_log.overtime_approved THEN greatest(0, v_net - v_std_min) ELSE 0 END;

      v_reg_pay := round((v_reg_min::numeric / 60.0) * coalesce(v_log.hourly_rate_snapshot, 0)::numeric)::bigint;
      v_ot_pay := round(
        (v_ot_min::numeric / 60.0) *
        coalesce(v_log.hourly_rate_snapshot, 0)::numeric *
        coalesce(v_log.overtime_multiplier_snapshot, 1.00)
      )::bigint;
    END IF;
  END IF;

  UPDATE public.attendance_logs
  SET arrival_status = v_arr_status,
      late_minutes = v_late_min,
      early_arrival_minutes = v_early_arr_min,
      departure_status = v_dep_status,
      early_minutes = v_early_min,
      late_departure_minutes = v_late_dep_min,
      gross_minutes = v_gross,
      unpaid_exit_minutes = v_unpaid_exits,
      paid_exit_minutes = v_paid_exits,
      net_worked_minutes = v_net,
      regular_minutes = v_reg_min,
      overtime_minutes = v_ot_min,
      regular_pay_uzs = v_reg_pay,
      overtime_pay_uzs = v_ot_pay,
      is_open_shift = v_is_open,
      flagged_long_shift = v_flagged_long,
      updated_at = now()
  WHERE id = v_log.id
  RETURNING * INTO v_log;

  RETURN v_log;
END;
$$;

-- Server vaqti va Health Ping (Asia/Tashkent UTC+5)
CREATE OR REPLACE FUNCTION public.get_server_now()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_s public.settings%ROWTYPE;
  v_local timestamp;
BEGIN
  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  IF NOT FOUND THEN
    v_s.timezone := 'Asia/Tashkent';
    v_s.work_start := '09:00';
    v_s.work_end := '18:00';
    v_s.geofence_radius_m := 100;
  END IF;

  v_local := now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent');

  RETURN jsonb_build_object(
    'server_ts', now(),
    'local_date', to_char(v_local, 'YYYY-MM-DD'),
    'local_time', to_char(v_local, 'HH24:MI'),
    'timezone', coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent'),
    'work_start', v_s.work_start,
    'work_end', v_s.work_end,
    'geofence_radius_m', v_s.geofence_radius_m
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_health_ping()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tz text;
  v_local timestamp;
BEGIN
  SELECT coalesce(nullif(timezone, ''), 'Asia/Tashkent') INTO v_tz
  FROM public.settings WHERE id = 1;
  v_tz := coalesce(v_tz, 'Asia/Tashkent');
  v_local := now() AT TIME ZONE v_tz;

  RETURN jsonb_build_object(
    'ok', true,
    'version', '4.0.0',
    'server_ts', now(),
    'local_date', to_char(v_local, 'YYYY-MM-DD'),
    'local_time', to_char(v_local, 'HH24:MI'),
    'timezone', v_tz
  );
END;
$$;

-- Telegram WebApp initData HMAC-SHA256 tekshiruvi
CREATE OR REPLACE FUNCTION public.verify_telegram_init_data(
  p_init_data text,
  p_override_bot_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_raw text := trim(coalesce(p_init_data, ''));
  v_bot_token text;
  v_hash text;
  v_auth_date_txt text;
  v_auth_date bigint;
  v_user_raw text;
  v_data_check text;
  v_secret_key bytea;
  v_calc_hash text;
  v_user_json jsonb;
  v_tg_id_txt text;
  v_hmac_verified boolean := false;
BEGIN
  IF v_raw = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram initData bo''sh.');
  END IF;

  IF p_override_bot_token IS NOT NULL THEN
    v_bot_token := trim(p_override_bot_token);
  ELSE
    SELECT trim(coalesce(telegram_bot_token, '')) INTO v_bot_token
    FROM public.app_secrets
    WHERE id = 1;
  END IF;

  WITH pairs AS (
    SELECT
      public.url_decode_utf8(split_part(elem, '=', 1)) AS k,
      public.url_decode_utf8(substring(elem FROM strpos(elem, '=') + 1)) AS v
    FROM unnest(string_to_array(v_raw, '&')) AS elem
    WHERE strpos(elem, '=') > 0
  )
  SELECT
    max(v) FILTER (WHERE k = 'hash'),
    max(v) FILTER (WHERE k = 'auth_date'),
    max(v) FILTER (WHERE k = 'user'),
    string_agg(k || '=' || v, E'\n' ORDER BY k COLLATE "C" ASC) FILTER (WHERE k <> 'hash')
  INTO v_hash, v_auth_date_txt, v_user_raw, v_data_check
  FROM pairs;

  IF coalesce(v_hash, '') = '' OR coalesce(v_user_raw, '') = '' OR coalesce(v_data_check, '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram initData formati noto''g''ri.');
  END IF;

  IF v_auth_date_txt !~ '^\d+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram auth_date noto''g''ri.');
  END IF;

  v_auth_date := v_auth_date_txt::bigint;

  IF coalesce(v_bot_token, '') <> '' THEN
    v_secret_key := hmac(convert_to(v_bot_token, 'UTF8'), convert_to('WebAppData', 'UTF8'), 'sha256');
    v_calc_hash := encode(hmac(convert_to(v_data_check, 'UTF8'), v_secret_key, 'sha256'), 'hex');

    IF lower(v_calc_hash) <> lower(v_hash) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Telegram kriptografik imzosi (HMAC) mos kelmadi. Bot Token shu botga tegishli ekanini tekshiring.'
      );
    END IF;

    IF abs(extract(epoch FROM now())::bigint - v_auth_date) > 172800 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Telegram sessiyasi eskirgan. Mini App''ni yopib qaytadan oching.'
      );
    END IF;

    v_hmac_verified := true;
  ELSE
    IF v_hash !~ '^[0-9A-Fa-f]{64}$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Telegram hash noto''g''ri.');
    END IF;
  END IF;

  BEGIN
    v_user_json := v_user_raw::jsonb;
    v_tg_id_txt := coalesce(v_user_json->>'id', '');
    IF v_tg_id_txt !~ '^\d+$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Telegram user.id topilmadi.');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram user JSON o''qib bo''lmadi.');
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'hmac_verified', v_hmac_verified,
    'telegram_id', v_tg_id_txt::bigint,
    'first_name', trim(coalesce(v_user_json->>'first_name', '')),
    'last_name', trim(coalesce(v_user_json->>'last_name', '')),
    'username', ltrim(trim(coalesce(v_user_json->>'username', '')), '@'),
    'photo_url', trim(coalesce(v_user_json->>'photo_url', ''))
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.issue_user_session(
  p_user_id uuid,
  p_telegram_id bigint,
  p_method text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_raw_token text;
  v_token_hash text;
BEGIN
  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_token_hash := encode(digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');

  DELETE FROM public.app_sessions
  WHERE expires_at < now()
     OR (user_id = p_user_id AND revoked_at IS NOT NULL);

  INSERT INTO public.app_sessions (
    token_hash, user_id, telegram_id, auth_method, expires_at
  )
  VALUES (
    v_token_hash, p_user_id, p_telegram_id, p_method, now() + interval '30 days'
  );

  UPDATE public.users
  SET last_login_at = now(),
      failed_pin_attempts = 0,
      pin_locked_until = NULL
  WHERE id = p_user_id;

  RETURN v_raw_token;
END;
$$;

CREATE OR REPLACE FUNCTION public.require_session_user(
  p_session_token text,
  p_require_admin boolean DEFAULT false
)
RETURNS public.users
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean text := trim(coalesce(p_session_token, ''));
  v_hash text;
  v_sess public.app_sessions%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_admin_ids bigint[];
BEGIN
  IF v_clean = '' THEN
    RAISE EXCEPTION 'Avtorizatsiya talab etiladi. Tizimga qayta kiring.';
  END IF;

  v_hash := encode(digest(convert_to(v_clean, 'UTF8'), 'sha256'), 'hex');

  SELECT * INTO v_sess
  FROM public.app_sessions
  WHERE token_hash = v_hash
    AND revoked_at IS NULL
    AND expires_at > now()
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sessiya muddati tugagan. Tizimga qayta kiring.';
  END IF;

  SELECT * INTO v_user
  FROM public.users
  WHERE id = v_sess.user_id
  LIMIT 1;

  IF NOT FOUND OR NOT v_user.is_active OR v_user.employment_status = 'inactive' OR NOT v_user.is_approved THEN
    RAISE EXCEPTION 'Foydalanuvchi profili faol emas yoki tasdiqlanmagan.';
  END IF;

  SELECT coalesce(admin_telegram_ids, '{}'::bigint[]) INTO v_admin_ids
  FROM public.settings
  WHERE id = 1;

  IF v_user.telegram_id IS NOT NULL AND v_user.telegram_id = ANY(v_admin_ids) AND v_user.role <> 'admin' THEN
    UPDATE public.users SET role = 'admin' WHERE id = v_user.id RETURNING * INTO v_user;
  END IF;

  IF v_sess.last_seen_at < now() - interval '5 minutes' THEN
    UPDATE public.app_sessions SET last_seen_at = now() WHERE id = v_sess.id;
  END IF;

  IF p_require_admin AND v_user.role <> 'admin' THEN
    RAISE EXCEPTION 'Ruxsat yo''q: ushbu amal faqat administrator uchun.';
  END IF;

  RETURN v_user;
END;
$$;

REVOKE ALL ON FUNCTION
  public.mask_payment_notes(text),
  public.sanitize_user_json(public.users, boolean),
  public.assert_date_unlocked(date),
  public.write_audit_log(uuid, text, uuid, text, text, text, jsonb, jsonb, text),
  public.recalculate_shift_payroll(uuid),
  public.verify_telegram_init_data(text, text),
  public.issue_user_session(uuid, bigint, text),
  public.require_session_user(text, boolean)
FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. TELEGRAM ID AVTORIZATSIYA RPC FUNKSIYALARI
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rpc_auth_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_settings public.settings%ROWTYPE;
  v_bot_token text;
  v_has_linked_admin boolean;
  v_candidates jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  SELECT trim(coalesce(telegram_bot_token, '')) INTO v_bot_token FROM public.app_secrets WHERE id = 1;

  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE role = 'admin'
      AND telegram_id IS NOT NULL
      AND is_active = true
      AND is_approved = true
  ) INTO v_has_linked_admin;

  IF NOT v_has_linked_admin THEN
    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object('id', u.id, 'full_name', u.full_name, 'role', u.role)
        ORDER BY (u.role = 'admin') DESC, u.created_at ASC
      ),
      '[]'::jsonb
    )
    INTO v_candidates
    FROM public.users u
    WHERE u.telegram_id IS NULL AND u.is_active = true;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'version', '4.0.0',
    'has_linked_admin', v_has_linked_admin,
    'bot_token_configured', (coalesce(v_bot_token, '') <> ''),
    'server_now', public.get_server_now(),
    'office_name', coalesce(v_settings.office_name, 'Asosiy ishxona'),
    'work_start', coalesce(v_settings.work_start, '09:00'),
    'work_end', coalesce(v_settings.work_end, '18:00'),
    'geofence_radius_m', coalesce(v_settings.geofence_radius_m, 100),
    'bootstrap_candidates', v_candidates
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_bootstrap_admin(
  p_user_id uuid DEFAULT NULL,
  p_full_name text DEFAULT '',
  p_telegram_id bigint DEFAULT NULL,
  p_username text DEFAULT '',
  p_pin text DEFAULT '',
  p_bot_token text DEFAULT '',
  p_init_data text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_has_linked_admin boolean;
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_token text := trim(coalesce(p_bot_token, ''));
  v_clean_name text := trim(coalesce(p_full_name, ''));
  v_clean_username text := nullif(ltrim(trim(coalesce(p_username, '')), '@'), '');
  v_verify jsonb;
  v_user public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_token text;
  v_bot_configured boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE role = 'admin'
      AND telegram_id IS NOT NULL
      AND is_active = true
      AND is_approved = true
  ) INTO v_has_linked_admin;

  IF v_has_linked_admin THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Boshlang''ich administrator allaqachon sozlangan. Telegram ID va PIN orqali tizimga kiring.'
    );
  END IF;

  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID raqamingizni to''g''ri kiriting.');
  END IF;

  IF char_length(v_clean_pin) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Kamida 4 belgili PIN yoki parol o''rnating.');
  END IF;

  IF v_clean_token <> '' THEN
    IF v_clean_token !~ '^\d+:[A-Za-z0-9_-]{20,}$' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Bot Token formati noto''g''ri.');
    END IF;

    IF trim(coalesce(p_init_data, '')) <> '' THEN
      v_verify := public.verify_telegram_init_data(p_init_data, v_clean_token);
      IF NOT coalesce((v_verify->>'ok')::boolean, false) THEN
        RETURN v_verify;
      END IF;
      IF (v_verify->>'telegram_id')::bigint <> p_telegram_id THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID joriy Telegram hisobingizga mos kelmadi.');
      END IF;
    END IF;

    UPDATE public.app_secrets
    SET telegram_bot_token = v_clean_token, updated_at = now()
    WHERE id = 1;
  END IF;

  IF p_user_id IS NOT NULL THEN
    DELETE FROM public.users WHERE telegram_id = p_telegram_id AND id <> p_user_id;

    UPDATE public.users
    SET telegram_id = p_telegram_id,
        telegram_username = coalesce(v_clean_username, telegram_username),
        full_name = CASE WHEN v_clean_name <> '' THEN v_clean_name ELSE full_name END,
        role = 'admin',
        position_title = CASE WHEN position_title = 'Xodim' THEN 'Administrator' ELSE position_title END,
        pin_hash = crypt(v_clean_pin, gen_salt('bf', 8)),
        is_active = true,
        employment_status = 'active',
        is_approved = true,
        invite_code = NULL,
        invite_expires_at = NULL,
        updated_at = now()
    WHERE id = p_user_id
    RETURNING * INTO v_user;
  END IF;

  IF v_user.id IS NULL THEN
    IF v_clean_name = '' THEN
      v_clean_name := coalesce(v_clean_username, 'Admin ' || p_telegram_id::text);
    END IF;

    INSERT INTO public.users (
      telegram_id, telegram_username, full_name, role, position_title, pin_hash, is_active, employment_status, is_approved
    )
    VALUES (
      p_telegram_id, v_clean_username, v_clean_name, 'admin', 'Administrator',
      crypt(v_clean_pin, gen_salt('bf', 8)), true, 'active', true
    )
    ON CONFLICT (telegram_id) DO UPDATE SET
      telegram_username = coalesce(EXCLUDED.telegram_username, public.users.telegram_username),
      full_name = EXCLUDED.full_name,
      role = 'admin',
      pin_hash = EXCLUDED.pin_hash,
      is_active = true,
      employment_status = 'active',
      is_approved = true,
      updated_at = now()
    RETURNING * INTO v_user;
  END IF;

  UPDATE public.settings
  SET admin_telegram_ids = (
        SELECT array_agg(DISTINCT x)
        FROM unnest(array_append(coalesce(admin_telegram_ids, '{}'::bigint[]), p_telegram_id)) AS x
      ),
      updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_settings;

  v_token := public.issue_user_session(v_user.id, v_user.telegram_id, 'bootstrap');

  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'session_token', v_token,
    'user', public.sanitize_user_json(v_user, true),
    'bot_token_configured', v_bot_configured,
    'server_now', public.get_server_now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_auth_telegram_webapp(p_init_data text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_verify jsonb;
  v_tg_id bigint;
  v_username text;
  v_first_name text;
  v_last_name text;
  v_photo_url text;
  v_full_name text;
  v_settings public.settings%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_has_linked_admin boolean;
  v_candidates jsonb := '[]'::jsonb;
  v_token text;
  v_is_listed_admin boolean := false;
BEGIN
  v_verify := public.verify_telegram_init_data(p_init_data, NULL);
  IF NOT coalesce((v_verify->>'ok')::boolean, false) THEN
    RETURN v_verify;
  END IF;

  v_tg_id := (v_verify->>'telegram_id')::bigint;
  v_username := nullif(trim(coalesce(v_verify->>'username', '')), '');
  v_first_name := trim(coalesce(v_verify->>'first_name', ''));
  v_last_name := trim(coalesce(v_verify->>'last_name', ''));
  v_photo_url := trim(coalesce(v_verify->>'photo_url', ''));
  v_full_name := trim(v_first_name || ' ' || v_last_name);
  IF v_full_name = '' THEN
    v_full_name := coalesce(v_username, 'Xodim ' || v_tg_id::text);
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  v_is_listed_admin := (v_tg_id = ANY(coalesce(v_settings.admin_telegram_ids, '{}'::bigint[])));

  SELECT * INTO v_user FROM public.users WHERE telegram_id = v_tg_id LIMIT 1;

  IF FOUND THEN
    UPDATE public.users
    SET telegram_username = coalesce(v_username, telegram_username),
        telegram_photo_url = CASE WHEN v_photo_url <> '' THEN v_photo_url ELSE telegram_photo_url END,
        role = CASE WHEN v_is_listed_admin THEN 'admin' ELSE role END,
        is_approved = CASE WHEN v_is_listed_admin THEN true ELSE is_approved END
    WHERE id = v_user.id
    RETURNING * INTO v_user;

    IF NOT v_user.is_active OR v_user.employment_status = 'inactive' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Sizning profilingiz arxivlangan (nofaol). Administratorga murojaat qiling.'
      );
    END IF;

    IF NOT v_user.is_approved THEN
      RETURN jsonb_build_object(
        'ok', true,
        'status', 'pending_approval',
        'telegram_user', v_verify,
        'user', public.sanitize_user_json(v_user, false)
      );
    END IF;

    v_token := public.issue_user_session(v_user.id, v_user.telegram_id, 'telegram_webapp');
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'authenticated',
      'hmac_verified', coalesce((v_verify->>'hmac_verified')::boolean, false),
      'session_token', v_token,
      'user', public.sanitize_user_json(v_user, v_user.role = 'admin'),
      'server_now', public.get_server_now()
    );
  END IF;

  IF v_is_listed_admin THEN
    INSERT INTO public.users (
      telegram_id, telegram_username, telegram_photo_url, full_name, role, position_title,
      hourly_rate_uzs, standard_daily_hours, overtime_multiplier, is_active, employment_status, is_approved
    )
    VALUES (
      v_tg_id, v_username, v_photo_url, v_full_name, 'admin', 'Administrator',
      coalesce(v_settings.default_hourly_rate_uzs, 25000),
      coalesce(v_settings.default_daily_hours, 9.00),
      coalesce(v_settings.default_overtime_multiplier, 1.00),
      true, 'active', true
    )
    RETURNING * INTO v_user;

    v_token := public.issue_user_session(v_user.id, v_user.telegram_id, 'telegram_webapp');
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'authenticated',
      'hmac_verified', coalesce((v_verify->>'hmac_verified')::boolean, false),
      'session_token', v_token,
      'user', public.sanitize_user_json(v_user, true),
      'server_now', public.get_server_now()
    );
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE role = 'admin' AND telegram_id IS NOT NULL AND is_active = true AND is_approved = true
  ) INTO v_has_linked_admin;

  IF NOT v_has_linked_admin THEN
    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object('id', u.id, 'full_name', u.full_name, 'role', u.role)
        ORDER BY (u.role = 'admin') DESC, u.created_at ASC
      ),
      '[]'::jsonb
    )
    INTO v_candidates
    FROM public.users u
    WHERE u.telegram_id IS NULL AND u.is_active = true;

    RETURN jsonb_build_object(
      'ok', true,
      'status', 'needs_bootstrap',
      'telegram_user', v_verify,
      'bootstrap_candidates', v_candidates,
      'server_now', public.get_server_now()
    );
  END IF;

  IF coalesce(v_settings.auto_approve_users, false) THEN
    INSERT INTO public.users (
      telegram_id, telegram_username, telegram_photo_url, full_name, role, position_title,
      hourly_rate_uzs, standard_daily_hours, overtime_multiplier, is_active, employment_status, is_approved
    )
    VALUES (
      v_tg_id, v_username, v_photo_url, v_full_name, 'employee', 'Xodim',
      coalesce(v_settings.default_hourly_rate_uzs, 25000),
      coalesce(v_settings.default_daily_hours, 9.00),
      coalesce(v_settings.default_overtime_multiplier, 1.00),
      true, 'active', true
    )
    RETURNING * INTO v_user;

    v_token := public.issue_user_session(v_user.id, v_user.telegram_id, 'telegram_webapp');
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'authenticated',
      'hmac_verified', coalesce((v_verify->>'hmac_verified')::boolean, false),
      'session_token', v_token,
      'user', public.sanitize_user_json(v_user, false),
      'server_now', public.get_server_now()
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'unregistered',
    'telegram_user', v_verify,
    'server_now', public.get_server_now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_auth_telegram_pin(
  p_telegram_id bigint,
  p_pin text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_attempts integer;
  v_token text;
BEGIN
  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID raqamingizni kiriting.');
  END IF;

  IF v_clean_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PIN yoki parolni kiriting.');
  END IF;

  SELECT * INTO v_user FROM public.users WHERE telegram_id = p_telegram_id LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Ushbu Telegram ID tizimga bog''lanmagan. 6-xonali kod orqali bog''lang yoki so''rov yuboring.'
    );
  END IF;

  IF NOT v_user.is_active OR v_user.employment_status = 'inactive' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Profilingiz faol emas.');
  END IF;

  IF NOT v_user.is_approved THEN
    RETURN jsonb_build_object('ok', false, 'error', 'So''rovingiz hali administrator tomonidan tasdiqlanmagan.');
  END IF;

  IF v_user.pin_locked_until IS NOT NULL AND v_user.pin_locked_until > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Ko''p marta xato PIN kiritildi. Bir necha daqiqadan so''ng qayta urinib ko''ring.'
    );
  END IF;

  IF coalesce(v_user.pin_hash, '') = '' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Sizda hali veb-PIN o''rnatilmagan. Ilovani Telegram bot ichidan ochib PIN o''rnating yoki admindan yangi PIN so''rang.'
    );
  END IF;

  IF v_user.pin_hash <> crypt(v_clean_pin, v_user.pin_hash) THEN
    v_attempts := coalesce(v_user.failed_pin_attempts, 0) + 1;
    UPDATE public.users
    SET failed_pin_attempts = v_attempts,
        pin_locked_until = CASE WHEN v_attempts >= 5 THEN now() + interval '10 minutes' ELSE NULL END
    WHERE id = v_user.id;

    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID yoki PIN-parol noto''g''ri.');
  END IF;

  v_token := public.issue_user_session(v_user.id, v_user.telegram_id, 'telegram_pin');

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'session_token', v_token,
    'user', public.sanitize_user_json(v_user, v_user.role = 'admin'),
    'server_now', public.get_server_now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_claim_invite_code(
  p_invite_code text,
  p_telegram_id bigint,
  p_username text DEFAULT '',
  p_pin text DEFAULT '',
  p_init_data text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_code text := regexp_replace(trim(coalesce(p_invite_code, '')), '\s+', '', 'g');
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_username text := nullif(ltrim(trim(coalesce(p_username, '')), '@'), '');
  v_photo_url text := '';
  v_verify jsonb;
  v_target public.users%ROWTYPE;
  v_conflict public.users%ROWTYPE;
  v_token text;
BEGIN
  IF v_code !~ '^\d{6}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', '6-xonali bog''lash kodini to''liq kiriting.');
  END IF;

  IF trim(coalesce(p_init_data, '')) <> '' THEN
    v_verify := public.verify_telegram_init_data(p_init_data, NULL);
    IF NOT coalesce((v_verify->>'ok')::boolean, false) THEN
      RETURN v_verify;
    END IF;
    p_telegram_id := (v_verify->>'telegram_id')::bigint;
    v_clean_username := coalesce(nullif(v_verify->>'username', ''), v_clean_username);
    v_photo_url := coalesce(v_verify->>'photo_url', '');
  END IF;

  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID raqamingizni kiriting.');
  END IF;

  IF v_clean_pin <> '' AND char_length(v_clean_pin) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PIN-parol kamida 4 belgidan iborat bo''lishi kerak.');
  END IF;

  SELECT * INTO v_target
  FROM public.users
  WHERE invite_code = v_code
    AND invite_expires_at IS NOT NULL
    AND invite_expires_at > now()
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', '6-xonali kod noto''g''ri yoki muddati tugagan.');
  END IF;

  SELECT * INTO v_conflict
  FROM public.users
  WHERE telegram_id = p_telegram_id AND id <> v_target.id
  LIMIT 1;

  IF FOUND THEN
    IF NOT v_conflict.is_approved THEN
      DELETE FROM public.users WHERE id = v_conflict.id;
    ELSE
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Ushbu Telegram ID allaqachon "' || v_conflict.full_name || '" profiliga biriktirilgan.'
      );
    END IF;
  END IF;

  UPDATE public.users
  SET telegram_id = p_telegram_id,
      telegram_username = coalesce(v_clean_username, telegram_username),
      telegram_photo_url = CASE WHEN v_photo_url <> '' THEN v_photo_url ELSE telegram_photo_url END,
      pin_hash = CASE
        WHEN v_clean_pin <> '' THEN crypt(v_clean_pin, gen_salt('bf', 8))
        ELSE pin_hash
      END,
      invite_code = NULL,
      invite_expires_at = NULL,
      is_approved = true,
      is_active = true,
      employment_status = 'active',
      updated_at = now()
  WHERE id = v_target.id
  RETURNING * INTO v_target;

  v_token := public.issue_user_session(v_target.id, v_target.telegram_id, 'invite_code');

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'session_token', v_token,
    'user', public.sanitize_user_json(v_target, v_target.role = 'admin'),
    'server_now', public.get_server_now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_request_access(
  p_telegram_id bigint,
  p_full_name text,
  p_username text DEFAULT '',
  p_pin text DEFAULT '',
  p_init_data text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_name text := trim(coalesce(p_full_name, ''));
  v_clean_username text := nullif(ltrim(trim(coalesce(p_username, '')), '@'), '');
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_photo_url text := '';
  v_verify jsonb;
  v_existing public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
BEGIN
  IF trim(coalesce(p_init_data, '')) <> '' THEN
    v_verify := public.verify_telegram_init_data(p_init_data, NULL);
    IF NOT coalesce((v_verify->>'ok')::boolean, false) THEN
      RETURN v_verify;
    END IF;
    p_telegram_id := (v_verify->>'telegram_id')::bigint;
    v_clean_username := coalesce(nullif(v_verify->>'username', ''), v_clean_username);
    v_photo_url := coalesce(v_verify->>'photo_url', '');
  END IF;

  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID raqamingizni kiriting.');
  END IF;

  IF char_length(v_clean_name) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Ism-familiyangizni to''liq kiriting.');
  END IF;

  IF v_clean_pin <> '' AND char_length(v_clean_pin) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PIN kamida 4 belgidan iborat bo''lishi kerak.');
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  SELECT * INTO v_existing FROM public.users WHERE telegram_id = p_telegram_id LIMIT 1;

  IF FOUND THEN
    IF v_existing.is_approved AND v_existing.is_active THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Sizning Telegram ID allaqachon tasdiqlangan ("' || v_existing.full_name || '").'
      );
    END IF;

    UPDATE public.users
    SET full_name = v_clean_name,
        telegram_username = coalesce(v_clean_username, telegram_username),
        telegram_photo_url = CASE WHEN v_photo_url <> '' THEN v_photo_url ELSE telegram_photo_url END,
        pin_hash = CASE WHEN v_clean_pin <> '' THEN crypt(v_clean_pin, gen_salt('bf', 8)) ELSE pin_hash END,
        updated_at = now()
    WHERE id = v_existing.id
    RETURNING * INTO v_existing;
  ELSE
    INSERT INTO public.users (
      telegram_id, telegram_username, telegram_photo_url, full_name,
      role, position_title, hourly_rate_uzs, standard_daily_hours, overtime_multiplier,
      pin_hash, is_active, employment_status, is_approved
    )
    VALUES (
      p_telegram_id, v_clean_username, v_photo_url, v_clean_name,
      'employee', 'Xodim',
      coalesce(v_settings.default_hourly_rate_uzs, 25000),
      coalesce(v_settings.default_daily_hours, 9.00),
      coalesce(v_settings.default_overtime_multiplier, 1.00),
      CASE WHEN v_clean_pin <> '' THEN crypt(v_clean_pin, gen_salt('bf', 8)) ELSE NULL END,
      true, 'active', false
    )
    RETURNING * INTO v_existing;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'pending_approval',
    'user', public.sanitize_user_json(v_existing, false)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_validate_session(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  BEGIN
    v_user := public.require_session_user(p_session_token, false);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('ok', false, 'error', SQLERRM);
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'user', public.sanitize_user_json(v_user, v_user.role = 'admin'),
    'server_now', public.get_server_now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_logout(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean text := trim(coalesce(p_session_token, ''));
  v_hash text;
BEGIN
  IF v_clean <> '' THEN
    v_hash := encode(digest(convert_to(v_clean, 'UTF8'), 'sha256'), 'hex');
    UPDATE public.app_sessions SET revoked_at = now() WHERE token_hash = v_hash;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_set_own_pin(
  p_session_token text,
  p_new_pin text,
  p_current_pin text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_sess public.app_sessions%ROWTYPE;
  v_hash text;
  v_clean_new text := trim(coalesce(p_new_pin, ''));
  v_clean_cur text := trim(coalesce(p_current_pin, ''));
BEGIN
  v_user := public.require_session_user(p_session_token, false);

  IF char_length(v_clean_new) < 4 THEN
    RAISE EXCEPTION 'Yangi PIN yoki parol kamida 4 belgidan iborat bo''lishi kerak.';
  END IF;

  v_hash := encode(digest(convert_to(trim(p_session_token), 'UTF8'), 'sha256'), 'hex');
  SELECT * INTO v_sess FROM public.app_sessions WHERE token_hash = v_hash LIMIT 1;

  IF coalesce(v_user.pin_hash, '') <> '' AND v_sess.auth_method <> 'telegram_webapp' THEN
    IF v_clean_cur = '' OR v_user.pin_hash <> crypt(v_clean_cur, v_user.pin_hash) THEN
      RAISE EXCEPTION 'Joriy PIN-parol noto''g''ri kiritildi.';
    END IF;
  END IF;

  UPDATE public.users
  SET pin_hash = crypt(v_clean_new, gen_salt('bf', 8)),
      failed_pin_attempts = 0,
      pin_locked_until = NULL,
      updated_at = now()
  WHERE id = v_user.id
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'ok', true,
    'user', public.sanitize_user_json(v_user, v_user.role = 'admin')
  );
END;
$$;

-- ============================================================================
-- 6. ISHCHI MAYDON, DAVOMAT, ISH HAQI, HR VA AUDIT RPC FUNKSIYALARI
-- ============================================================================

-- 6.1. Barcha ishchi ma'lumotlarni olish (Admin uchun to'liq, Xodim uchun faqat o'ziniki)
CREATE OR REPLACE FUNCTION public.rpc_get_workspace_data(
  p_session_token text,
  p_from_date date DEFAULT NULL,
  p_to_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_bot_configured boolean;
  v_bot_username text;
  v_today date;
  v_max_min integer;
  v_users jsonb;
  v_logs jsonb;
  v_exits jsonb;
  v_rewards jsonb;
  v_adjustments jsonb;
  v_periods jsonb;
  v_audits jsonb;
  v_settings_json jsonb;
  v_reminder_stats jsonb := NULL;
  v_cron_active boolean := false;
BEGIN
  v_me := public.require_session_user(p_session_token, false);
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  SELECT
    (trim(coalesce(telegram_bot_token, '')) <> ''),
    coalesce(nullif(trim(telegram_bot_username), ''), 'Qrupni_davomat_bot')
  INTO v_bot_configured, v_bot_username
  FROM public.app_secrets WHERE id = 1;

  v_today := (now() AT TIME ZONE coalesce(nullif(v_settings.timezone, ''), 'Asia/Tashkent'))::date;
  v_max_min := round(coalesce(v_settings.max_shift_hours, 14.00) * 60.0)::integer;

  -- 14 soatdan oshib ketgan ochiq smenalarni avtomatik bayroqlash
  UPDATE public.attendance_logs
  SET flagged_long_shift = true
  WHERE is_open_shift = true
    AND NOT flagged_long_shift
    AND check_in_at IS NOT NULL
    AND (extract(epoch FROM (now() - check_in_at)) / 60.0) > v_max_min;

  IF v_me.role = 'admin' THEN
    PERFORM public.reconcile_telegram_reminder_statuses();
    v_settings_json := to_jsonb(v_settings);

    BEGIN
      SELECT EXISTS (
        SELECT 1 FROM cron.job
        WHERE jobname = 'davomat_daily_telegram_reminders' AND active = true
      ) INTO v_cron_active;
    EXCEPTION WHEN OTHERS THEN
      v_cron_active := false;
    END;

    SELECT jsonb_build_object(
      'cron_active', v_cron_active,
      'bot_username', v_bot_username,
      'today_sent', (
        SELECT count(*) FROM public.telegram_reminder_logs
        WHERE work_date = v_today AND delivery_status = 'sent' AND reminder_kind <> 'bot_reply'
      ),
      'today_queued', (
        SELECT count(*) FROM public.telegram_reminder_logs
        WHERE work_date = v_today AND delivery_status = 'queued' AND reminder_kind <> 'bot_reply'
      ),
      'today_failed', (
        SELECT count(*) FROM public.telegram_reminder_logs
        WHERE work_date = v_today AND delivery_status = 'failed' AND reminder_kind <> 'bot_reply'
      ),
      'linked_recipients', (
        SELECT count(*) FROM public.users
        WHERE is_active = true AND employment_status = 'active' AND is_approved = true
          AND telegram_id IS NOT NULL
          AND (v_settings.reminder_include_admins OR role = 'employee')
      ),
      'unlinked_recipients', (
        SELECT count(*) FROM public.users
        WHERE is_active = true AND employment_status = 'active' AND is_approved = true
          AND telegram_id IS NULL
          AND (v_settings.reminder_include_admins OR role = 'employee')
      ),
      'recent_logs', coalesce((
        SELECT jsonb_agg(row_to_json(sub))
        FROM (
          SELECT
            rl.id,
            coalesce(u.full_name, 'ID: ' || rl.telegram_id::text) AS full_name,
            rl.reminder_kind,
            rl.scheduled_time,
            rl.delivery_status,
            rl.error_detail,
            rl.created_at
          FROM public.telegram_reminder_logs rl
          LEFT JOIN public.users u ON u.id = rl.user_id
          WHERE rl.reminder_kind <> 'bot_reply'
          ORDER BY rl.created_at DESC
          LIMIT 15
        ) sub
      ), '[]'::jsonb)
    ) INTO v_reminder_stats;

    SELECT coalesce(
      jsonb_agg(
        public.sanitize_user_json(u, true)
        ORDER BY u.is_approved ASC, (u.employment_status = 'active') DESC, u.full_name ASC
      ),
      '[]'::jsonb
    )
    INTO v_users
    FROM public.users u;

    SELECT coalesce(
      jsonb_agg(to_jsonb(l) ORDER BY l.work_date DESC, l.updated_at DESC),
      '[]'::jsonb
    )
    INTO v_logs
    FROM public.attendance_logs l
    WHERE l.work_date = v_today
       OR ((p_from_date IS NULL OR l.work_date >= p_from_date)
           AND (p_to_date IS NULL OR l.work_date <= p_to_date));

    SELECT coalesce(
      jsonb_agg(to_jsonb(e) ORDER BY e.work_date DESC, e.exit_time ASC),
      '[]'::jsonb
    )
    INTO v_exits
    FROM public.shift_exits e
    WHERE e.work_date = v_today
       OR ((p_from_date IS NULL OR e.work_date >= p_from_date)
           AND (p_to_date IS NULL OR e.work_date <= p_to_date));

    SELECT coalesce(
      jsonb_agg(to_jsonb(r) ORDER BY r.work_date DESC, r.created_at DESC),
      '[]'::jsonb
    )
    INTO v_rewards
    FROM public.task_rewards r
    WHERE (p_from_date IS NULL OR r.work_date >= p_from_date)
      AND (p_to_date IS NULL OR r.work_date <= p_to_date);

    SELECT coalesce(
      jsonb_agg(to_jsonb(a) ORDER BY a.work_date DESC, a.created_at DESC),
      '[]'::jsonb
    )
    INTO v_adjustments
    FROM public.payroll_adjustments a
    WHERE (p_from_date IS NULL OR a.work_date >= p_from_date)
      AND (p_to_date IS NULL OR a.work_date <= p_to_date);

    SELECT coalesce(
      jsonb_agg(to_jsonb(p) ORDER BY p.period_key DESC),
      '[]'::jsonb
    )
    INTO v_periods
    FROM public.pay_periods p;

    SELECT coalesce(
      jsonb_agg(to_jsonb(al) ORDER BY al.created_at DESC),
      '[]'::jsonb
    )
    INTO v_audits
    FROM (
      SELECT * FROM public.audit_logs
      ORDER BY created_at DESC
      LIMIT 150
    ) al;
  ELSE
    -- Xodim faqat o'z ma'lumotlarini ko'radi; boshqa xodimlar va admin ID'lari uzatilmaydi
    v_settings_json := to_jsonb(v_settings) - 'admin_telegram_ids';
    v_users := jsonb_build_array(public.sanitize_user_json(v_me, false));

    SELECT coalesce(
      jsonb_agg(to_jsonb(l) ORDER BY l.work_date DESC, l.updated_at DESC),
      '[]'::jsonb
    )
    INTO v_logs
    FROM public.attendance_logs l
    WHERE l.user_id = v_me.id
      AND (l.work_date = v_today
           OR ((p_from_date IS NULL OR l.work_date >= p_from_date)
               AND (p_to_date IS NULL OR l.work_date <= p_to_date)));

    SELECT coalesce(
      jsonb_agg(to_jsonb(e) ORDER BY e.work_date DESC, e.exit_time ASC),
      '[]'::jsonb
    )
    INTO v_exits
    FROM public.shift_exits e
    WHERE e.user_id = v_me.id
      AND (e.work_date = v_today
           OR ((p_from_date IS NULL OR e.work_date >= p_from_date)
               AND (p_to_date IS NULL OR e.work_date <= p_to_date)));

    SELECT coalesce(
      jsonb_agg(to_jsonb(r) ORDER BY r.work_date DESC, r.created_at DESC),
      '[]'::jsonb
    )
    INTO v_rewards
    FROM public.task_rewards r
    WHERE r.user_id = v_me.id
      AND (p_from_date IS NULL OR r.work_date >= p_from_date)
      AND (p_to_date IS NULL OR r.work_date <= p_to_date);

    SELECT coalesce(
      jsonb_agg(to_jsonb(a) ORDER BY a.work_date DESC, a.created_at DESC),
      '[]'::jsonb
    )
    INTO v_adjustments
    FROM public.payroll_adjustments a
    WHERE a.user_id = v_me.id
      AND (p_from_date IS NULL OR a.work_date >= p_from_date)
      AND (p_to_date IS NULL OR a.work_date <= p_to_date);

    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object(
          'period_key', p.period_key,
          'start_date', p.start_date,
          'end_date', p.end_date,
          'status', p.status,
          'locked_at', p.locked_at,
          'paid_at', p.paid_at,
          'note', p.note
        )
        ORDER BY p.period_key DESC
      ),
      '[]'::jsonb
    )
    INTO v_periods
    FROM public.pay_periods p;

    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', al.id,
          'actor_name', al.actor_name,
          'target_table', al.target_table,
          'action', al.action,
          'reason', al.reason,
          'created_at', al.created_at
        )
        ORDER BY al.created_at DESC
      ),
      '[]'::jsonb
    )
    INTO v_audits
    FROM (
      SELECT * FROM public.audit_logs
      WHERE target_user_id = v_me.id
      ORDER BY created_at DESC
      LIMIT 40
    ) al;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'version', '4.0.0',
    'server_now', public.get_server_now(),
    'bot_token_configured', v_bot_configured,
    'bot_username', v_bot_username,
    'reminder_stats', v_reminder_stats,
    'settings', v_settings_json,
    'me', public.sanitize_user_json(v_me, v_me.role = 'admin'),
    'users', v_users,
    'logs', v_logs,
    'shift_exits', v_exits,
    'task_rewards', v_rewards,
    'payroll_adjustments', v_adjustments,
    'pay_periods', v_periods,
    'audit_logs', v_audits
  );
END;
$$;

-- 6.2. Xodim: Kelish / Ketish selfisi (Idempotent + Rate Snapshot + Asia/Tashkent)
CREATE OR REPLACE FUNCTION public.rpc_employee_submit_check(
  p_session_token text,
  p_action text,
  p_selfie_url text,
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL,
  p_note text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_existing public.attendance_logs%ROWTYPE;
  v_result public.attendance_logs%ROWTYPE;
  v_open_exit public.shift_exits%ROWTYPE;
  v_exit_start integer;
  v_exit_end integer;
  v_exit_dur integer;
  v_local timestamp;
  v_work_date date;
  v_local_time text;
  v_distance integer := NULL;
  v_clean_note text := trim(coalesce(p_note, ''));
  v_merged_note text;
BEGIN
  v_user := public.require_session_user(p_session_token, false);

  IF p_action NOT IN ('check_in', 'check_out') THEN
    RAISE EXCEPTION 'Noto''g''ri amal turi: %', p_action;
  END IF;

  IF trim(coalesce(p_selfie_url, '')) = '' THEN
    RAISE EXCEPTION 'Selfi rasmi yuklanishi shart.';
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  IF v_settings.require_gps AND (p_lat IS NULL OR p_lng IS NULL) THEN
    RAISE EXCEPTION 'GPS joylashuv majburiy. Telefoningizda geolokatsiyaga ruxsat bering.';
  END IF;

  v_local := now() AT TIME ZONE coalesce(nullif(v_settings.timezone, ''), 'Asia/Tashkent');
  v_work_date := v_local::date;
  v_local_time := to_char(v_local, 'HH24:MI');

  -- Ikki marta tez bosish (double-tap) poygasini oldini oluvchi tranzaksiya qulfi
  PERFORM pg_advisory_xact_lock(hashtext('att:' || v_user.id::text || ':' || v_work_date::text));
  PERFORM public.assert_date_unlocked(v_work_date);

  IF p_lat IS NOT NULL AND p_lng IS NOT NULL THEN
    v_distance := public.calculate_distance_meters(p_lat, p_lng, v_settings.office_lat, v_settings.office_lng);
  END IF;

  SELECT * INTO v_existing
  FROM public.attendance_logs
  WHERE user_id = v_user.id AND work_date = v_work_date
  LIMIT 1;

  IF p_action = 'check_in' THEN
    IF v_existing.id IS NOT NULL AND v_existing.check_in_at IS NOT NULL THEN
      -- Sekin mobil internetda qayta yuborilgan so'rov uchun idempotent javob
      IF now() - v_existing.check_in_at < interval '90 seconds' THEN
        RETURN jsonb_build_object(
          'ok', true,
          'idempotent', true,
          'log', to_jsonb(v_existing),
          'server_now', public.get_server_now()
        );
      END IF;
      RAISE EXCEPTION 'Bugun kelish allaqachon qayd etilgan (%).', v_existing.arrival_time;
    END IF;

    v_merged_note := CASE
      WHEN v_clean_note = '' THEN coalesce(v_existing.note, '')
      WHEN coalesce(v_existing.note, '') = '' THEN v_clean_note
      ELSE v_existing.note || ' | Kelish: ' || v_clean_note
    END;

    INSERT INTO public.attendance_logs (
      user_id, work_date, status,
      check_in_at, arrival_time,
      check_in_selfie_url, lat, lng, distance_meters, check_in_note,
      verification_status, rejection_reason, note,
      scheduled_start, scheduled_end,
      hourly_rate_snapshot, standard_hours_snapshot, overtime_multiplier_snapshot,
      is_open_shift, updated_at
    )
    VALUES (
      v_user.id, v_work_date, 'Ishda',
      now(), v_local_time,
      p_selfie_url, p_lat, p_lng, v_distance, v_clean_note,
      'pending', '', v_merged_note,
      v_settings.work_start, v_settings.work_end,
      coalesce(v_user.hourly_rate_uzs, v_settings.default_hourly_rate_uzs, 25000),
      coalesce(v_user.standard_daily_hours, v_settings.default_daily_hours, 9.00),
      coalesce(v_user.overtime_multiplier, v_settings.default_overtime_multiplier, 1.00),
      true, now()
    )
    ON CONFLICT (user_id, work_date) DO UPDATE SET
      status = 'Ishda',
      check_in_at = now(),
      arrival_time = EXCLUDED.arrival_time,
      check_in_selfie_url = EXCLUDED.check_in_selfie_url,
      lat = EXCLUDED.lat,
      lng = EXCLUDED.lng,
      distance_meters = EXCLUDED.distance_meters,
      check_in_note = EXCLUDED.check_in_note,
      verification_status = 'pending',
      rejection_reason = '',
      note = EXCLUDED.note,
      scheduled_start = EXCLUDED.scheduled_start,
      scheduled_end = EXCLUDED.scheduled_end,
      hourly_rate_snapshot = EXCLUDED.hourly_rate_snapshot,
      standard_hours_snapshot = EXCLUDED.standard_hours_snapshot,
      overtime_multiplier_snapshot = EXCLUDED.overtime_multiplier_snapshot,
      updated_at = now()
    RETURNING * INTO v_result;

    v_result := public.recalculate_shift_payroll(v_result.id);
  ELSE
    IF v_existing.id IS NULL OR (v_existing.check_in_at IS NULL AND coalesce(v_existing.arrival_time, '') = '') THEN
      RAISE EXCEPTION 'Avval "Keldim (Selfi)" tugmasi orqali kelishni qayd eting.';
    END IF;

    IF v_existing.check_out_at IS NOT NULL THEN
      IF now() - v_existing.check_out_at < interval '90 seconds' THEN
        RETURN jsonb_build_object(
          'ok', true,
          'idempotent', true,
          'log', to_jsonb(v_existing),
          'server_now', public.get_server_now()
        );
      END IF;
      RAISE EXCEPTION 'Bugun ketish allaqachon qayd etilgan (%).', v_existing.departure_time;
    END IF;

    -- Agar xodim vaqtincha chiqishni yopmasdan "Ketdim" bossa, chiqishni shu ketish selfisi bilan avtomatik yopish
    FOR v_open_exit IN
      SELECT * FROM public.shift_exits
      WHERE attendance_id = v_existing.id AND return_time = ''
    LOOP
      v_exit_start := coalesce(public.parse_hhmm_minutes(v_open_exit.exit_time, 0), 0);
      v_exit_end := coalesce(public.parse_hhmm_minutes(v_local_time, v_exit_start), v_exit_start);
      v_exit_dur := CASE WHEN v_exit_end >= v_exit_start THEN v_exit_end - v_exit_start ELSE (v_exit_end + 1440) - v_exit_start END;
      UPDATE public.shift_exits
      SET return_time = v_local_time,
          duration_minutes = greatest(0, v_exit_dur),
          return_selfie_url = CASE WHEN coalesce(return_selfie_url, '') = '' THEN p_selfie_url ELSE return_selfie_url END,
          return_lat = coalesce(return_lat, p_lat),
          return_lng = coalesce(return_lng, p_lng),
          return_distance_meters = coalesce(return_distance_meters, v_distance),
          updated_at = now()
      WHERE id = v_open_exit.id;
    END LOOP;

    v_merged_note := CASE
      WHEN v_clean_note = '' THEN coalesce(v_existing.note, '')
      WHEN coalesce(v_existing.note, '') = '' THEN 'Ketish: ' || v_clean_note
      ELSE v_existing.note || ' | Ketish: ' || v_clean_note
    END;

    UPDATE public.attendance_logs
    SET check_out_at = now(),
        departure_time = v_local_time,
        check_out_selfie_url = p_selfie_url,
        check_out_lat = p_lat,
        check_out_lng = p_lng,
        check_out_distance_meters = v_distance,
        check_out_note = v_clean_note,
        verification_status = 'pending',
        note = v_merged_note,
        updated_at = now()
    WHERE id = v_existing.id
    RETURNING * INTO v_result;

    v_result := public.recalculate_shift_payroll(v_result.id);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'log', to_jsonb(v_result),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 6.3. Xodim: Faol smena davomida vaqtincha chiqish va qaytishni jonli selfi bilan belgilash
DROP FUNCTION IF EXISTS public.rpc_employee_log_exit(text, text, text, uuid);
CREATE OR REPLACE FUNCTION public.rpc_employee_log_exit(
  p_session_token text,
  p_action text,
  p_reason text DEFAULT '',
  p_exit_id uuid DEFAULT NULL,
  p_selfie_url text DEFAULT '',
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_local timestamp;
  v_work_date date;
  v_local_time text;
  v_log public.attendance_logs%ROWTYPE;
  v_exit public.shift_exits%ROWTYPE;
  v_start_m integer;
  v_end_m integer;
  v_dur integer;
  v_distance integer := NULL;
  v_clean_reason text := trim(coalesce(p_reason, ''));
  v_clean_selfie text := trim(coalesce(p_selfie_url, ''));
BEGIN
  v_user := public.require_session_user(p_session_token, false);

  IF p_action NOT IN ('start_exit', 'end_exit') THEN
    RAISE EXCEPTION 'Noto''g''ri amal: %', p_action;
  END IF;

  IF v_clean_selfie = '' THEN
    RAISE EXCEPTION 'Vaqtincha chiqish va qaytishni tasdiqlash uchun jonli selfi yuborish shart.';
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  IF v_settings.require_gps AND (p_lat IS NULL OR p_lng IS NULL) THEN
    RAISE EXCEPTION 'GPS joylashuv majburiy. Telefoningizda geolokatsiyaga ruxsat bering.';
  END IF;

  IF p_lat IS NOT NULL AND p_lng IS NOT NULL THEN
    v_distance := public.calculate_distance_meters(p_lat, p_lng, v_settings.office_lat, v_settings.office_lng);
  END IF;

  v_local := now() AT TIME ZONE coalesce(nullif(v_settings.timezone, ''), 'Asia/Tashkent');
  v_work_date := v_local::date;
  v_local_time := to_char(v_local, 'HH24:MI');

  PERFORM pg_advisory_xact_lock(hashtext('exit:' || v_user.id::text || ':' || v_work_date::text));
  PERFORM public.assert_date_unlocked(v_work_date);

  SELECT * INTO v_log
  FROM public.attendance_logs
  WHERE user_id = v_user.id AND work_date = v_work_date
  LIMIT 1;

  IF NOT FOUND OR v_log.status <> 'Ishda' OR coalesce(v_log.arrival_time, '') = '' THEN
    RAISE EXCEPTION 'Vaqtincha chiqish faqat ishga kelish qayd etilgandan keyin mumkin.';
  END IF;

  IF coalesce(v_log.departure_time, '') <> '' THEN
    RAISE EXCEPTION 'Bugungi smenangiz allaqachon yakunlangan.';
  END IF;

  IF p_action = 'start_exit' THEN
    SELECT * INTO v_exit
    FROM public.shift_exits
    WHERE attendance_id = v_log.id AND return_time = ''
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'exit', to_jsonb(v_exit),
        'server_now', public.get_server_now()
      );
    END IF;

    IF char_length(v_clean_reason) < 2 THEN
      RAISE EXCEPTION 'Vaqtincha chiqish sababini kiriting.';
    END IF;

    INSERT INTO public.shift_exits (
      attendance_id, user_id, work_date, exit_time, return_time,
      duration_minutes, reason,
      exit_selfie_url, exit_lat, exit_lng, exit_distance_meters,
      is_paid, status, rejection_reason
    )
    VALUES (
      v_log.id, v_user.id, v_work_date, v_local_time, '',
      0, v_clean_reason,
      v_clean_selfie, p_lat, p_lng, v_distance,
      false, 'pending', ''
    )
    RETURNING * INTO v_exit;
  ELSE
    SELECT * INTO v_exit
    FROM public.shift_exits
    WHERE attendance_id = v_log.id
      AND return_time = ''
      AND (p_exit_id IS NULL OR id = p_exit_id)
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Faol vaqtincha chiqish topilmadi.';
    END IF;

    v_start_m := coalesce(public.parse_hhmm_minutes(v_exit.exit_time, 0), 0);
    v_end_m := coalesce(public.parse_hhmm_minutes(v_local_time, v_start_m), v_start_m);
    v_dur := CASE WHEN v_end_m >= v_start_m THEN v_end_m - v_start_m ELSE (v_end_m + 1440) - v_start_m END;

    UPDATE public.shift_exits
    SET return_time = v_local_time,
        duration_minutes = greatest(1, v_dur),
        return_selfie_url = v_clean_selfie,
        return_lat = p_lat,
        return_lng = p_lng,
        return_distance_meters = v_distance,
        reason = CASE
          WHEN v_clean_reason = '' OR v_clean_reason = v_exit.reason THEN v_exit.reason
          WHEN coalesce(v_exit.reason, '') = '' THEN 'Qaytish: ' || v_clean_reason
          ELSE v_exit.reason || ' | Qaytish: ' || v_clean_reason
        END,
        status = 'pending',
        rejection_reason = '',
        updated_at = now()
    WHERE id = v_exit.id
    RETURNING * INTO v_exit;

    PERFORM public.recalculate_shift_payroll(v_log.id);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'exit', to_jsonb(v_exit),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 6.4. Admin: Tizim sozlamalarini saqlash (+ Audit)
CREATE OR REPLACE FUNCTION public.rpc_admin_save_settings(
  p_session_token text,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_old public.settings%ROWTYPE;
  v_cur public.settings%ROWTYPE;
  v_new_token text;
  v_admin_ids bigint[];
  v_days integer[];
  v_bot_configured boolean;
  v_old_start_min integer;
  v_new_start_min integer;
  v_old_end_min integer;
  v_new_end_min integer;
  v_delta integer;
  v_need_webhook_sync boolean := false;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_old FROM public.settings WHERE id = 1;
  v_cur := v_old;

  IF p_patch ? 'work_start' AND public.parse_hhmm_minutes(p_patch->>'work_start', NULL) IS NOT NULL THEN
    v_old_start_min := public.parse_hhmm_minutes(v_old.work_start, 540);
    v_cur.work_start := trim(p_patch->>'work_start');
    v_new_start_min := public.parse_hhmm_minutes(v_cur.work_start, 540);
    v_delta := v_new_start_min - v_old_start_min;
    IF v_delta <> 0 AND NOT (p_patch ? 'reminder_checkin_time') THEN
      v_cur.reminder_checkin_time := public.format_minutes_hhmm(
        public.parse_hhmm_minutes(v_cur.reminder_checkin_time, v_old_start_min - 10) + v_delta
      );
    END IF;
    IF v_delta <> 0 AND NOT (p_patch ? 'reminder_late_checkin_time') THEN
      v_cur.reminder_late_checkin_time := public.format_minutes_hhmm(
        public.parse_hhmm_minutes(v_cur.reminder_late_checkin_time, v_old_start_min + 15) + v_delta
      );
    END IF;
  END IF;

  IF p_patch ? 'work_end' AND public.parse_hhmm_minutes(p_patch->>'work_end', NULL) IS NOT NULL THEN
    v_old_end_min := public.parse_hhmm_minutes(v_old.work_end, 1080);
    v_cur.work_end := trim(p_patch->>'work_end');
    v_new_end_min := public.parse_hhmm_minutes(v_cur.work_end, 1080);
    v_delta := v_new_end_min - v_old_end_min;
    IF v_delta <> 0 AND NOT (p_patch ? 'reminder_checkout_time') THEN
      v_cur.reminder_checkout_time := public.format_minutes_hhmm(
        public.parse_hhmm_minutes(v_cur.reminder_checkout_time, v_old_end_min) + v_delta
      );
    END IF;
    IF v_delta <> 0 AND NOT (p_patch ? 'reminder_unclosed_time') THEN
      v_cur.reminder_unclosed_time := public.format_minutes_hhmm(
        public.parse_hhmm_minutes(v_cur.reminder_unclosed_time, v_old_end_min + 150) + v_delta
      );
    END IF;
  END IF;

  IF p_patch ? 'timezone' AND trim(coalesce(p_patch->>'timezone', '')) <> '' THEN
    v_cur.timezone := trim(p_patch->>'timezone');
  END IF;

  IF p_patch ? 'office_name' AND trim(coalesce(p_patch->>'office_name', '')) <> '' THEN
    v_cur.office_name := trim(p_patch->>'office_name');
  END IF;

  IF p_patch ? 'office_lat' AND (p_patch->>'office_lat') IS NOT NULL THEN
    v_cur.office_lat := (p_patch->>'office_lat')::double precision;
  END IF;

  IF p_patch ? 'office_lng' AND (p_patch->>'office_lng') IS NOT NULL THEN
    v_cur.office_lng := (p_patch->>'office_lng')::double precision;
  END IF;

  IF p_patch ? 'geofence_radius_m' AND (p_patch->>'geofence_radius_m') IS NOT NULL THEN
    v_cur.geofence_radius_m := least(50000, greatest(10, (p_patch->>'geofence_radius_m')::integer));
  END IF;

  IF p_patch ? 'require_gps' THEN
    v_cur.require_gps := coalesce((p_patch->>'require_gps')::boolean, false);
  END IF;

  IF p_patch ? 'auto_approve_users' THEN
    v_cur.auto_approve_users := coalesce((p_patch->>'auto_approve_users')::boolean, false);
  END IF;

  IF p_patch ? 'default_hourly_rate_uzs' AND (p_patch->>'default_hourly_rate_uzs') ~ '^\d+$' THEN
    v_cur.default_hourly_rate_uzs := greatest(0, (p_patch->>'default_hourly_rate_uzs')::bigint);
  END IF;

  IF p_patch ? 'default_daily_hours' AND (p_patch->>'default_daily_hours') ~ '^\d+(\.\d+)?$' THEN
    v_cur.default_daily_hours := least(24.00, greatest(0.50, (p_patch->>'default_daily_hours')::numeric(4,2)));
  END IF;

  IF p_patch ? 'default_overtime_multiplier' AND (p_patch->>'default_overtime_multiplier') ~ '^\d+(\.\d+)?$' THEN
    v_cur.default_overtime_multiplier := least(5.00, greatest(0.00, (p_patch->>'default_overtime_multiplier')::numeric(4,2)));
  END IF;

  IF p_patch ? 'admin_telegram_ids' AND jsonb_typeof(p_patch->'admin_telegram_ids') = 'array' THEN
    SELECT coalesce(array_agg(DISTINCT (elem)::bigint), '{}'::bigint[])
    INTO v_admin_ids
    FROM jsonb_array_elements_text(p_patch->'admin_telegram_ids') AS elem
    WHERE elem ~ '^\d+$';

    IF v_admin.telegram_id IS NOT NULL AND NOT (v_admin.telegram_id = ANY(v_admin_ids)) THEN
      v_admin_ids := array_append(v_admin_ids, v_admin.telegram_id);
    END IF;
    v_cur.admin_telegram_ids := v_admin_ids;
  END IF;

  IF p_patch ? 'reminders_enabled' THEN
    v_cur.reminders_enabled := coalesce((p_patch->>'reminders_enabled')::boolean, true);
  END IF;

  IF p_patch ? 'reminder_checkin_time' AND public.parse_hhmm_minutes(p_patch->>'reminder_checkin_time', NULL) IS NOT NULL THEN
    v_cur.reminder_checkin_time := trim(p_patch->>'reminder_checkin_time');
  END IF;

  IF p_patch ? 'reminder_late_checkin_enabled' THEN
    v_cur.reminder_late_checkin_enabled := coalesce((p_patch->>'reminder_late_checkin_enabled')::boolean, true);
  END IF;

  IF p_patch ? 'reminder_late_checkin_time' AND public.parse_hhmm_minutes(p_patch->>'reminder_late_checkin_time', NULL) IS NOT NULL THEN
    v_cur.reminder_late_checkin_time := trim(p_patch->>'reminder_late_checkin_time');
  END IF;

  IF p_patch ? 'reminder_checkout_time' AND public.parse_hhmm_minutes(p_patch->>'reminder_checkout_time', NULL) IS NOT NULL THEN
    v_cur.reminder_checkout_time := trim(p_patch->>'reminder_checkout_time');
  END IF;

  IF p_patch ? 'reminder_unclosed_enabled' THEN
    v_cur.reminder_unclosed_enabled := coalesce((p_patch->>'reminder_unclosed_enabled')::boolean, true);
  END IF;

  IF p_patch ? 'reminder_unclosed_time' AND public.parse_hhmm_minutes(p_patch->>'reminder_unclosed_time', NULL) IS NOT NULL THEN
    v_cur.reminder_unclosed_time := trim(p_patch->>'reminder_unclosed_time');
  END IF;

  IF p_patch ? 'reminder_include_admins' THEN
    v_cur.reminder_include_admins := coalesce((p_patch->>'reminder_include_admins')::boolean, false);
  END IF;

  IF p_patch ? 'reminder_days' AND jsonb_typeof(p_patch->'reminder_days') = 'array' THEN
    SELECT coalesce(array_agg(d ORDER BY d), '{}'::integer[])
    INTO v_days
    FROM (
      SELECT DISTINCT (elem)::integer AS d
      FROM jsonb_array_elements_text(p_patch->'reminder_days') AS elem
      WHERE elem ~ '^[1-7]$'
    ) sub;
    v_cur.reminder_days := v_days;
  END IF;

  IF p_patch ? 'webapp_url' AND trim(coalesce(p_patch->>'webapp_url', '')) ~ '^https://.+' THEN
    v_cur.webapp_url := rtrim(trim(p_patch->>'webapp_url'), '/');
    IF v_cur.webapp_url IS DISTINCT FROM v_old.webapp_url THEN
      v_need_webhook_sync := true;
    END IF;
  END IF;

  UPDATE public.settings
  SET work_start = v_cur.work_start,
      work_end = v_cur.work_end,
      timezone = v_cur.timezone,
      office_name = v_cur.office_name,
      office_lat = v_cur.office_lat,
      office_lng = v_cur.office_lng,
      geofence_radius_m = v_cur.geofence_radius_m,
      require_gps = v_cur.require_gps,
      auto_approve_users = v_cur.auto_approve_users,
      admin_telegram_ids = v_cur.admin_telegram_ids,
      default_hourly_rate_uzs = v_cur.default_hourly_rate_uzs,
      default_daily_hours = v_cur.default_daily_hours,
      default_overtime_multiplier = v_cur.default_overtime_multiplier,
      reminders_enabled = v_cur.reminders_enabled,
      reminder_checkin_time = v_cur.reminder_checkin_time,
      reminder_late_checkin_enabled = v_cur.reminder_late_checkin_enabled,
      reminder_late_checkin_time = v_cur.reminder_late_checkin_time,
      reminder_checkout_time = v_cur.reminder_checkout_time,
      reminder_unclosed_enabled = v_cur.reminder_unclosed_enabled,
      reminder_unclosed_time = v_cur.reminder_unclosed_time,
      reminder_days = v_cur.reminder_days,
      reminder_include_admins = v_cur.reminder_include_admins,
      webapp_url = v_cur.webapp_url,
      updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_cur;

  IF p_patch ? 'telegram_bot_token' THEN
    v_new_token := trim(coalesce(p_patch->>'telegram_bot_token', ''));
    IF v_new_token <> '' AND v_new_token !~ '^\d+:[A-Za-z0-9_-]{20,}$' THEN
      RAISE EXCEPTION 'Telegram Bot Token formati noto''g''ri.';
    END IF;
    UPDATE public.app_secrets SET telegram_bot_token = v_new_token, updated_at = now() WHERE id = 1;
    IF v_new_token <> '' THEN
      v_need_webhook_sync := true;
    END IF;
  END IF;

  IF v_need_webhook_sync THEN
    PERFORM public.register_telegram_bot_webhook();
  END IF;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, NULL, 'settings', '1', 'UPDATE',
    to_jsonb(v_old), to_jsonb(v_cur), coalesce(p_patch->>'audit_reason', 'Sozlamalar yangilandi')
  );

  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  RETURN jsonb_build_object(
    'ok', true,
    'settings', to_jsonb(v_cur),
    'bot_token_configured', v_bot_configured
  );
END;
$$;

-- 6.5. Admin: Xodim HR profili, stavkasi va ma'lumotlarini qo'shish/tahrirlash (+ Audit)
CREATE OR REPLACE FUNCTION public.rpc_admin_save_user(
  p_session_token text,
  p_user jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_id uuid := NULL;
  v_old public.users%ROWTYPE;
  v_saved public.users%ROWTYPE;
  v_has_old boolean := false;
  v_name text := trim(coalesce(p_user->>'full_name', ''));
  v_role text := coalesce(nullif(trim(coalesce(p_user->>'role', '')), ''), 'employee');
  v_position text := coalesce(nullif(trim(coalesce(p_user->>'position_title', '')), ''), CASE WHEN v_role = 'admin' THEN 'Administrator' ELSE 'Xodim' END);
  v_phone text := trim(coalesce(p_user->>'phone', ''));
  v_hire_date date := NULL;
  v_hourly_rate bigint;
  v_daily_hours numeric(4,2);
  v_ot_mult numeric(4,2);
  v_payment_notes text := trim(coalesce(p_user->>'payment_notes', ''));
  v_emergency text := trim(coalesce(p_user->>'emergency_contact', ''));
  v_emp_status text := coalesce(nullif(trim(coalesce(p_user->>'employment_status', '')), ''), 'active');
  v_hr_notes text := trim(coalesce(p_user->>'hr_notes', ''));
  v_tg_txt text := trim(coalesce(p_user->>'telegram_id', ''));
  v_tg_id bigint := NULL;
  v_username text := nullif(ltrim(trim(coalesce(p_user->>'telegram_username', '')), '@'), '');
  v_new_pin text := trim(coalesce(p_user->>'new_pin', ''));
  v_is_active boolean := true;
  v_is_approved boolean := coalesce((p_user->>'is_approved')::boolean, true);
  v_reason text := trim(coalesce(p_user->>'audit_reason', ''));
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  IF char_length(v_name) < 2 THEN
    RAISE EXCEPTION 'Xodim ismini to''liq kiriting.';
  END IF;

  IF v_role NOT IN ('admin', 'employee') THEN
    RAISE EXCEPTION 'Noto''g''ri rol: %', v_role;
  END IF;

  IF p_user ? 'is_active' AND p_user->>'is_active' IS NOT NULL THEN
    v_is_active := (p_user->>'is_active')::boolean;
    IF NOT (p_user ? 'employment_status') THEN
      v_emp_status := CASE WHEN v_is_active THEN 'active' ELSE 'inactive' END;
    END IF;
  END IF;

  IF v_emp_status NOT IN ('active', 'inactive') THEN
    v_emp_status := 'active';
  END IF;
  v_is_active := (v_emp_status = 'active');

  IF trim(coalesce(p_user->>'hire_date', '')) ~ '^\d{4}-\d{2}-\d{2}$' THEN
    v_hire_date := (p_user->>'hire_date')::date;
  END IF;

  v_hourly_rate := CASE
    WHEN trim(coalesce(p_user->>'hourly_rate_uzs', '')) ~ '^\d+$' THEN greatest(0, (p_user->>'hourly_rate_uzs')::bigint)
    ELSE coalesce(v_settings.default_hourly_rate_uzs, 25000)
  END;

  v_daily_hours := CASE
    WHEN trim(coalesce(p_user->>'standard_daily_hours', '')) ~ '^\d+(\.\d+)?$' THEN
      least(24.00, greatest(0.50, (p_user->>'standard_daily_hours')::numeric(4,2)))
    ELSE coalesce(v_settings.default_daily_hours, 9.00)
  END;

  v_ot_mult := CASE
    WHEN trim(coalesce(p_user->>'overtime_multiplier', '')) ~ '^\d+(\.\d+)?$' THEN
      least(5.00, greatest(0.00, (p_user->>'overtime_multiplier')::numeric(4,2)))
    ELSE coalesce(v_settings.default_overtime_multiplier, 1.00)
  END;

  IF v_tg_txt <> '' THEN
    IF v_tg_txt !~ '^\d+$' THEN
      RAISE EXCEPTION 'Telegram ID faqat raqamlardan iborat bo''lishi kerak.';
    END IF;
    v_tg_id := v_tg_txt::bigint;
  END IF;

  IF v_new_pin <> '' AND char_length(v_new_pin) < 4 THEN
    RAISE EXCEPTION 'PIN kamida 4 belgidan iborat bo''lishi kerak.';
  END IF;

  IF coalesce(p_user->>'id', '') <> '' THEN
    v_id := (p_user->>'id')::uuid;
    SELECT * INTO v_old FROM public.users WHERE id = v_id LIMIT 1;
    v_has_old := FOUND;
  END IF;

  IF v_id IS NOT NULL AND v_id = v_admin.id AND (NOT v_is_active OR v_role <> 'admin') THEN
    RAISE EXCEPTION 'O''zingizning administrator huquqingizni yoki faolligingizni o''chira olmaysiz.';
  END IF;

  IF v_tg_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.users u WHERE u.telegram_id = v_tg_id AND (v_id IS NULL OR u.id <> v_id)
  ) THEN
    RAISE EXCEPTION 'Ushbu Telegram ID (%) boshqa profilga biriktirilgan.', v_tg_id;
  END IF;

  IF v_id IS NOT NULL AND v_has_old THEN
    UPDATE public.users
    SET full_name = v_name,
        role = v_role,
        position_title = v_position,
        phone = v_phone,
        hire_date = v_hire_date,
        hourly_rate_uzs = v_hourly_rate,
        standard_daily_hours = v_daily_hours,
        overtime_multiplier = v_ot_mult,
        payment_notes = v_payment_notes,
        emergency_contact = v_emergency,
        employment_status = v_emp_status,
        hr_notes = v_hr_notes,
        telegram_id = v_tg_id,
        telegram_username = v_username,
        is_active = v_is_active,
        is_approved = v_is_approved,
        pin_hash = CASE
          WHEN v_new_pin <> '' THEN crypt(v_new_pin, gen_salt('bf', 8))
          ELSE pin_hash
        END,
        failed_pin_attempts = CASE WHEN v_new_pin <> '' THEN 0 ELSE failed_pin_attempts END,
        pin_locked_until = CASE WHEN v_new_pin <> '' THEN NULL ELSE pin_locked_until END,
        updated_at = now()
    WHERE id = v_id
    RETURNING * INTO v_saved;

    IF NOT v_is_active THEN
      UPDATE public.app_sessions SET revoked_at = now() WHERE user_id = v_saved.id AND revoked_at IS NULL;
    END IF;

    PERFORM public.write_audit_log(
      v_admin.id, v_admin.full_name, v_saved.id, 'users', v_saved.id::text, 'UPDATE',
      public.sanitize_user_json(v_old, true),
      public.sanitize_user_json(v_saved, true),
      coalesce(nullif(v_reason, ''), 'Xodim HR profili / stavkasi yangilandi')
    );
  ELSE
    INSERT INTO public.users (
      full_name, role, position_title, phone, hire_date,
      hourly_rate_uzs, standard_daily_hours, overtime_multiplier,
      payment_notes, emergency_contact, employment_status, hr_notes,
      telegram_id, telegram_username, pin_hash, is_active, is_approved
    )
    VALUES (
      v_name, v_role, v_position, v_phone, v_hire_date,
      v_hourly_rate, v_daily_hours, v_ot_mult,
      v_payment_notes, v_emergency, v_emp_status, v_hr_notes,
      v_tg_id, v_username,
      CASE WHEN v_new_pin <> '' THEN crypt(v_new_pin, gen_salt('bf', 8)) ELSE NULL END,
      v_is_active, v_is_approved
    )
    RETURNING * INTO v_saved;

    PERFORM public.write_audit_log(
      v_admin.id, v_admin.full_name, v_saved.id, 'users', v_saved.id::text, 'CREATE',
      NULL,
      public.sanitize_user_json(v_saved, true),
      coalesce(nullif(v_reason, ''), 'Yangi xodim qo''shildi')
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'user', public.sanitize_user_json(v_saved, true)
  );
END;
$$;

-- 6.6. Admin: Xodimni arxivlash yoki o'chirish (tarixiy yozuvlar bo'lsa avtomatik arxivlaydi!)
CREATE OR REPLACE FUNCTION public.rpc_admin_delete_user(
  p_session_token text,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_target public.users%ROWTYPE;
  v_has_history boolean;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  IF p_user_id = v_admin.id THEN
    RAISE EXCEPTION 'O''z profilingizni o''chira olmaysiz.';
  END IF;

  SELECT * INTO v_target FROM public.users WHERE id = p_user_id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Xodim topilmadi.';
  END IF;

  SELECT (
    EXISTS (SELECT 1 FROM public.attendance_logs WHERE user_id = p_user_id) OR
    EXISTS (SELECT 1 FROM public.task_rewards WHERE user_id = p_user_id) OR
    EXISTS (SELECT 1 FROM public.payroll_adjustments WHERE user_id = p_user_id)
  ) INTO v_has_history;

  IF v_has_history THEN
    -- Tarixiy maosh va davomat ma'lumotlari yo'qolmasligi uchun arxivga o'tkazish
    UPDATE public.users
    SET is_active = false,
        employment_status = 'inactive',
        updated_at = now()
    WHERE id = p_user_id
    RETURNING * INTO v_target;

    UPDATE public.app_sessions SET revoked_at = now() WHERE user_id = p_user_id AND revoked_at IS NULL;

    PERFORM public.write_audit_log(
      v_admin.id, v_admin.full_name, v_target.id, 'users', v_target.id::text, 'ARCHIVE',
      NULL, public.sanitize_user_json(v_target, true),
      'Tarixiy davomat/maosh yozuvlari saqlanishi uchun xodim arxivlandi'
    );

    RETURN jsonb_build_object(
      'ok', true,
      'archived', true,
      'user', public.sanitize_user_json(v_target, true)
    );
  END IF;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, NULL, 'users', v_target.id::text, 'DELETE',
    public.sanitize_user_json(v_target, true), NULL, 'Tarixsiz profil o''chirildi'
  );

  DELETE FROM public.users WHERE id = p_user_id;
  RETURN jsonb_build_object('ok', true, 'archived', false);
END;
$$;

-- 6.7. Admin: 6-xonali bog'lash kodi
CREATE OR REPLACE FUNCTION public.rpc_admin_generate_invite_code(
  p_session_token text,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_code text;
  v_tries integer := 0;
  v_saved public.users%ROWTYPE;
BEGIN
  PERFORM public.require_session_user(p_session_token, true);

  LOOP
    v_tries := v_tries + 1;
    v_code := lpad((floor(random() * 900000) + 100000)::integer::text, 6, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.users WHERE invite_code = v_code AND invite_expires_at > now()
    ) OR v_tries > 20;
  END LOOP;

  UPDATE public.users
  SET invite_code = v_code,
      invite_expires_at = now() + interval '48 hours'
  WHERE id = p_user_id
  RETURNING * INTO v_saved;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Xodim topilmadi.';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'invite_code', v_saved.invite_code,
    'invite_expires_at', v_saved.invite_expires_at,
    'user', public.sanitize_user_json(v_saved, true)
  );
END;
$$;

-- 6.8. Admin: Kirish so'rovini tasdiqlash / biriktirish / rad etish
CREATE OR REPLACE FUNCTION public.rpc_admin_resolve_pending(
  p_session_token text,
  p_pending_user_id uuid,
  p_action text,
  p_target_employee_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_pending public.users%ROWTYPE;
  v_target public.users%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  SELECT * INTO v_pending FROM public.users WHERE id = p_pending_user_id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'So''rov topilmadi.';
  END IF;

  IF p_action = 'reject' THEN
    DELETE FROM public.users WHERE id = v_pending.id;
    RETURN jsonb_build_object('ok', true, 'action', 'rejected');
  ELSIF p_action = 'approve_new' THEN
    UPDATE public.users
    SET is_approved = true, is_active = true, employment_status = 'active', updated_at = now()
    WHERE id = v_pending.id
    RETURNING * INTO v_target;

    PERFORM public.write_audit_log(
      v_admin.id, v_admin.full_name, v_target.id, 'users', v_target.id::text, 'APPROVE',
      NULL, public.sanitize_user_json(v_target, true), 'Telegram kirish so''rovi tasdiqlandi'
    );

    RETURN jsonb_build_object('ok', true, 'action', 'approved_new', 'user', public.sanitize_user_json(v_target, true));
  ELSIF p_action = 'merge_into' THEN
    IF p_target_employee_id IS NULL THEN
      RAISE EXCEPTION 'Biriktirish uchun mavjud xodimni tanlang.';
    END IF;

    SELECT * INTO v_target FROM public.users WHERE id = p_target_employee_id LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Tanlangan xodim topilmadi.';
    END IF;

    DELETE FROM public.users WHERE id = v_pending.id;

    UPDATE public.users
    SET telegram_id = v_pending.telegram_id,
        telegram_username = coalesce(v_pending.telegram_username, telegram_username),
        telegram_photo_url = CASE
          WHEN coalesce(v_pending.telegram_photo_url, '') <> '' THEN v_pending.telegram_photo_url
          ELSE telegram_photo_url
        END,
        pin_hash = coalesce(v_pending.pin_hash, pin_hash),
        is_approved = true,
        is_active = true,
        employment_status = 'active',
        invite_code = NULL,
        invite_expires_at = NULL,
        updated_at = now()
    WHERE id = v_target.id
    RETURNING * INTO v_target;

    PERFORM public.write_audit_log(
      v_admin.id, v_admin.full_name, v_target.id, 'users', v_target.id::text, 'LINK_TG',
      NULL, public.sanitize_user_json(v_target, true), 'Telegram hisob mavjud xodimga biriktirildi'
    );

    RETURN jsonb_build_object('ok', true, 'action', 'merged', 'user', public.sanitize_user_json(v_target, true));
  ELSE
    RAISE EXCEPTION 'Noto''g''ri amal: %', p_action;
  END IF;
END;
$$;

-- 6.9. Admin: Smena va davomat yozuvini qo'shish/tahrirlash (+ Rate Snapshot + Audit + Period Lock)
CREATE OR REPLACE FUNCTION public.rpc_admin_upsert_log(
  p_session_token text,
  p_log jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_emp public.users%ROWTYPE;
  v_existing public.attendance_logs%ROWTYPE;
  v_has_existing boolean := false;
  v_user_id uuid;
  v_work_date date;
  v_status text;
  v_sched_start text;
  v_sched_end text;
  v_arr_time text := '';
  v_dep_time text := '';
  v_hourly_snap bigint;
  v_std_hours_snap numeric(4,2);
  v_ot_mult_snap numeric(4,2);
  v_ot_approved boolean := true;
  v_verify_status text;
  v_reason text := trim(coalesce(p_log->>'audit_reason', ''));
  v_saved public.attendance_logs%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  v_user_id := (p_log->>'user_id')::uuid;
  v_work_date := (p_log->>'work_date')::date;
  PERFORM public.assert_date_unlocked(v_work_date);

  SELECT * INTO v_emp FROM public.users WHERE id = v_user_id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Xodim topilmadi.';
  END IF;

  SELECT * INTO v_existing
  FROM public.attendance_logs
  WHERE user_id = v_user_id AND work_date = v_work_date
  LIMIT 1;
  v_has_existing := FOUND;

  v_status := coalesce(nullif(p_log->>'status', ''), 'Ishda');
  IF v_status NOT IN ('Ishda', 'Ruxsatli', 'Dam olish', 'Sababsiz kelmadi') THEN
    RAISE EXCEPTION 'Noto''g''ri davomat holati: %', v_status;
  END IF;

  v_sched_start := coalesce(
    nullif(trim(coalesce(p_log->>'scheduled_start', '')), ''),
    CASE WHEN v_has_existing THEN v_existing.scheduled_start ELSE NULL END,
    v_settings.work_start,
    '09:00'
  );
  v_sched_end := coalesce(
    nullif(trim(coalesce(p_log->>'scheduled_end', '')), ''),
    CASE WHEN v_has_existing THEN v_existing.scheduled_end ELSE NULL END,
    v_settings.work_end,
    '18:00'
  );

  -- Tarixiy stavka snapshot: mavjud yozuvda oldingi snapshot saqlanadi (agar admin atayin yangi qiymat bermasa)
  v_hourly_snap := CASE
    WHEN trim(coalesce(p_log->>'hourly_rate_snapshot', '')) ~ '^\d+$' THEN (p_log->>'hourly_rate_snapshot')::bigint
    WHEN v_has_existing THEN v_existing.hourly_rate_snapshot
    ELSE coalesce(v_emp.hourly_rate_uzs, v_settings.default_hourly_rate_uzs, 25000)
  END;

  v_std_hours_snap := CASE
    WHEN trim(coalesce(p_log->>'standard_hours_snapshot', '')) ~ '^\d+(\.\d+)?$' THEN (p_log->>'standard_hours_snapshot')::numeric(4,2)
    WHEN v_has_existing THEN v_existing.standard_hours_snapshot
    ELSE coalesce(v_emp.standard_daily_hours, v_settings.default_daily_hours, 9.00)
  END;

  v_ot_mult_snap := CASE
    WHEN trim(coalesce(p_log->>'overtime_multiplier_snapshot', '')) ~ '^\d+(\.\d+)?$' THEN (p_log->>'overtime_multiplier_snapshot')::numeric(4,2)
    WHEN v_has_existing THEN v_existing.overtime_multiplier_snapshot
    ELSE coalesce(v_emp.overtime_multiplier, v_settings.default_overtime_multiplier, 1.00)
  END;

  v_ot_approved := CASE
    WHEN p_log ? 'overtime_approved' AND p_log->>'overtime_approved' IS NOT NULL THEN (p_log->>'overtime_approved')::boolean
    WHEN v_has_existing THEN v_existing.overtime_approved
    ELSE true
  END;

  IF v_status = 'Ishda' THEN
    v_arr_time := trim(coalesce(p_log->>'arrival_time', ''));
    v_dep_time := trim(coalesce(p_log->>'departure_time', ''));
    IF public.parse_hhmm_minutes(v_arr_time, NULL) IS NULL THEN v_arr_time := ''; END IF;
    IF public.parse_hhmm_minutes(v_dep_time, NULL) IS NULL THEN v_dep_time := ''; END IF;
  END IF;

  v_verify_status := coalesce(
    nullif(p_log->>'verification_status', ''),
    CASE WHEN v_has_existing THEN v_existing.verification_status ELSE 'admin_entry' END
  );
  IF v_verify_status NOT IN ('pending', 'approved', 'rejected', 'admin_entry') THEN
    v_verify_status := 'admin_entry';
  END IF;

  INSERT INTO public.attendance_logs (
    user_id, work_date, status,
    arrival_time, departure_time,
    scheduled_start, scheduled_end,
    hourly_rate_snapshot, standard_hours_snapshot, overtime_multiplier_snapshot,
    overtime_approved,
    verification_status, verified_by, verified_at, rejection_reason,
    note, extra_note, updated_at
  )
  VALUES (
    v_user_id, v_work_date, v_status,
    v_arr_time, v_dep_time,
    v_sched_start, v_sched_end,
    v_hourly_snap, v_std_hours_snap, v_ot_mult_snap,
    v_ot_approved,
    v_verify_status,
    CASE WHEN v_verify_status IN ('approved', 'rejected') THEN v_admin.id ELSE NULL END,
    CASE WHEN v_verify_status IN ('approved', 'rejected') THEN now() ELSE NULL END,
    trim(coalesce(p_log->>'rejection_reason', '')),
    trim(coalesce(p_log->>'note', '')),
    trim(coalesce(p_log->>'extra_note', '')),
    now()
  )
  ON CONFLICT (user_id, work_date) DO UPDATE SET
    status = EXCLUDED.status,
    arrival_time = EXCLUDED.arrival_time,
    departure_time = EXCLUDED.departure_time,
    check_out_at = CASE
      WHEN EXCLUDED.departure_time <> '' AND public.attendance_logs.check_out_at IS NULL THEN now()
      WHEN EXCLUDED.departure_time = '' THEN NULL
      ELSE public.attendance_logs.check_out_at
    END,
    scheduled_start = EXCLUDED.scheduled_start,
    scheduled_end = EXCLUDED.scheduled_end,
    hourly_rate_snapshot = EXCLUDED.hourly_rate_snapshot,
    standard_hours_snapshot = EXCLUDED.standard_hours_snapshot,
    overtime_multiplier_snapshot = EXCLUDED.overtime_multiplier_snapshot,
    overtime_approved = EXCLUDED.overtime_approved,
    verification_status = EXCLUDED.verification_status,
    verified_by = COALESCE(EXCLUDED.verified_by, public.attendance_logs.verified_by),
    verified_at = COALESCE(EXCLUDED.verified_at, public.attendance_logs.verified_at),
    rejection_reason = EXCLUDED.rejection_reason,
    note = EXCLUDED.note,
    extra_note = EXCLUDED.extra_note,
    updated_at = now()
  RETURNING * INTO v_saved;

  v_saved := public.recalculate_shift_payroll(v_saved.id);

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_user_id, 'attendance_logs', v_saved.id::text,
    CASE WHEN v_has_existing THEN 'UPDATE' ELSE 'CREATE' END,
    CASE WHEN v_has_existing THEN to_jsonb(v_existing) ELSE NULL END,
    to_jsonb(v_saved),
    coalesce(nullif(v_reason, ''), 'Smena qaydi saqlandi (' || v_work_date::text || ')')
  );

  RETURN jsonb_build_object('ok', true, 'log', to_jsonb(v_saved));
END;
$$;

-- 6.10. Admin: Jamoaviy davomat belgilash
CREATE OR REPLACE FUNCTION public.rpc_admin_batch_upsert_logs(
  p_session_token text,
  p_entries jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_item jsonb;
  v_count integer := 0;
BEGIN
  PERFORM public.require_session_user(p_session_token, true);

  IF jsonb_typeof(p_entries) <> 'array' THEN
    RAISE EXCEPTION 'p_entries massiv bo''lishi kerak.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries) LOOP
    PERFORM public.rpc_admin_upsert_log(p_session_token, v_item);
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'saved_count', v_count);
END;
$$;

-- 6.11. Admin: Selfi tasdiqlash yoki rad etish (+ Audit)
CREATE OR REPLACE FUNCTION public.rpc_admin_verify_selfie(
  p_session_token text,
  p_log_id uuid,
  p_decision text,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_old public.attendance_logs%ROWTYPE;
  v_saved public.attendance_logs%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  IF p_decision NOT IN ('approved', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'Noto''g''ri qaror: %', p_decision;
  END IF;

  SELECT * INTO v_old FROM public.attendance_logs WHERE id = p_log_id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Davomat yozuvi topilmadi.';
  END IF;

  UPDATE public.attendance_logs
  SET verification_status = p_decision,
      verified_by = v_admin.id,
      verified_at = now(),
      rejection_reason = CASE WHEN p_decision = 'rejected' THEN trim(coalesce(p_reason, '')) ELSE '' END,
      updated_at = now()
  WHERE id = p_log_id
  RETURNING * INTO v_saved;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_saved.user_id, 'attendance_logs', v_saved.id::text, 'VERIFY',
    jsonb_build_object('verification_status', v_old.verification_status),
    jsonb_build_object('verification_status', v_saved.verification_status, 'rejection_reason', v_saved.rejection_reason),
    coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Selfi tekshiruvi: ' || p_decision)
  );

  RETURN jsonb_build_object('ok', true, 'log', to_jsonb(v_saved));
END;
$$;

-- 6.11b. Admin: Vaqtinchalik chiqish / qaytish selfisini tasdiqlash yoki rad etish (+ Recalculate + Audit)
CREATE OR REPLACE FUNCTION public.rpc_admin_verify_exit_selfie(
  p_session_token text,
  p_exit_id uuid,
  p_decision text,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_old public.shift_exits%ROWTYPE;
  v_saved public.shift_exits%ROWTYPE;
  v_log public.attendance_logs%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  IF p_decision NOT IN ('approved', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'Noto''g''ri qaror: %', p_decision;
  END IF;

  SELECT * INTO v_old FROM public.shift_exits WHERE id = p_exit_id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vaqtinchalik chiqish yozuvi topilmadi.';
  END IF;

  PERFORM public.assert_date_unlocked(v_old.work_date);

  UPDATE public.shift_exits
  SET status = p_decision,
      approved_by = v_admin.id,
      approved_at = now(),
      rejection_reason = CASE WHEN p_decision = 'rejected' THEN trim(coalesce(p_reason, '')) ELSE '' END,
      updated_at = now()
  WHERE id = p_exit_id
  RETURNING * INTO v_saved;

  v_log := public.recalculate_shift_payroll(v_saved.attendance_id);

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_saved.user_id, 'shift_exits', v_saved.id::text, 'VERIFY',
    jsonb_build_object('status', v_old.status),
    jsonb_build_object('status', v_saved.status, 'rejection_reason', v_saved.rejection_reason),
    coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Chiqish/qaytish selfi tekshiruvi: ' || p_decision)
  );

  RETURN jsonb_build_object('ok', true, 'exit', to_jsonb(v_saved), 'log', to_jsonb(v_log));
END;
$$;

-- 6.12. Admin: Smena yozuvini o'chirish (+ Period Lock + Audit)
DROP FUNCTION IF EXISTS public.rpc_admin_delete_log(text, uuid);
CREATE OR REPLACE FUNCTION public.rpc_admin_delete_log(
  p_session_token text,
  p_log_id uuid,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_old public.attendance_logs%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  SELECT * INTO v_old FROM public.attendance_logs WHERE id = p_log_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  PERFORM public.assert_date_unlocked(v_old.work_date);

  DELETE FROM public.attendance_logs WHERE id = p_log_id;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_old.user_id, 'attendance_logs', v_old.id::text, 'DELETE',
    to_jsonb(v_old), NULL, coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Smena yozuvi o''chirildi')
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.13. Admin: Vaqtinchalik chiqish (Mid-Shift Exit) qo'shish/tahrirlash (+ Recalculate + Audit)
CREATE OR REPLACE FUNCTION public.rpc_admin_save_shift_exit(
  p_session_token text,
  p_exit jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_emp public.users%ROWTYPE;
  v_log public.attendance_logs%ROWTYPE;
  v_old public.shift_exits%ROWTYPE;
  v_saved public.shift_exits%ROWTYPE;
  v_has_old boolean := false;
  v_id uuid := NULL;
  v_att_id uuid := NULL;
  v_user_id uuid;
  v_work_date date;
  v_exit_time text := trim(coalesce(p_exit->>'exit_time', ''));
  v_return_time text := trim(coalesce(p_exit->>'return_time', ''));
  v_start_m integer;
  v_end_m integer;
  v_dur integer := 0;
  v_is_paid boolean := coalesce((p_exit->>'is_paid')::boolean, false);
  v_status text := coalesce(nullif(trim(coalesce(p_exit->>'status', '')), ''), 'approved');
  v_reason_txt text := trim(coalesce(p_exit->>'reason', ''));
  v_audit_reason text := trim(coalesce(p_exit->>'audit_reason', ''));
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  IF coalesce(p_exit->>'id', '') <> '' THEN
    v_id := (p_exit->>'id')::uuid;
    SELECT * INTO v_old FROM public.shift_exits WHERE id = v_id LIMIT 1;
    v_has_old := FOUND;
  END IF;

  IF coalesce(p_exit->>'attendance_id', '') <> '' THEN
    v_att_id := (p_exit->>'attendance_id')::uuid;
    SELECT * INTO v_log FROM public.attendance_logs WHERE id = v_att_id LIMIT 1;
  END IF;

  IF v_log.id IS NOT NULL THEN
    v_user_id := v_log.user_id;
    v_work_date := v_log.work_date;
  ELSE
    v_user_id := (p_exit->>'user_id')::uuid;
    v_work_date := (p_exit->>'work_date')::date;
    SELECT * INTO v_log FROM public.attendance_logs WHERE user_id = v_user_id AND work_date = v_work_date LIMIT 1;
  END IF;

  PERFORM public.assert_date_unlocked(v_work_date);

  IF v_log.id IS NULL THEN
    SELECT * INTO v_emp FROM public.users WHERE id = v_user_id LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Xodim topilmadi.';
    END IF;

    INSERT INTO public.attendance_logs (
      user_id, work_date, status, scheduled_start, scheduled_end,
      hourly_rate_snapshot, standard_hours_snapshot, overtime_multiplier_snapshot,
      verification_status
    )
    VALUES (
      v_user_id, v_work_date, 'Ishda', v_settings.work_start, v_settings.work_end,
      coalesce(v_emp.hourly_rate_uzs, v_settings.default_hourly_rate_uzs, 25000),
      coalesce(v_emp.standard_daily_hours, v_settings.default_daily_hours, 9.00),
      coalesce(v_emp.overtime_multiplier, v_settings.default_overtime_multiplier, 1.00),
      'admin_entry'
    )
    RETURNING * INTO v_log;
  END IF;

  v_start_m := public.parse_hhmm_minutes(v_exit_time, NULL);
  IF v_start_m IS NULL THEN
    RAISE EXCEPTION 'Chiqish vaqtini HH:MM ko''rinishida to''g''ri kiriting.';
  END IF;

  IF v_return_time <> '' THEN
    v_end_m := public.parse_hhmm_minutes(v_return_time, NULL);
    IF v_end_m IS NULL THEN
      RAISE EXCEPTION 'Qaytish vaqtini HH:MM ko''rinishida to''g''ri kiriting.';
    END IF;
    v_dur := CASE WHEN v_end_m >= v_start_m THEN v_end_m - v_start_m ELSE (v_end_m + 1440) - v_start_m END;
  ELSE
    v_dur := 0;
  END IF;

  IF v_status NOT IN ('pending', 'approved', 'rejected') THEN
    v_status := 'approved';
  END IF;

  IF v_id IS NOT NULL AND v_has_old THEN
    UPDATE public.shift_exits
    SET exit_time = v_exit_time,
        return_time = v_return_time,
        duration_minutes = v_dur,
        reason = v_reason_txt,
        is_paid = v_is_paid,
        status = v_status,
        approved_by = v_admin.id,
        approved_at = now(),
        updated_at = now()
    WHERE id = v_id
    RETURNING * INTO v_saved;
  ELSE
    INSERT INTO public.shift_exits (
      attendance_id, user_id, work_date, exit_time, return_time,
      duration_minutes, reason, is_paid, status, approved_by, approved_at
    )
    VALUES (
      v_log.id, v_user_id, v_work_date, v_exit_time, v_return_time,
      v_dur, v_reason_txt, v_is_paid, v_status, v_admin.id, now()
    )
    RETURNING * INTO v_saved;
  END IF;

  v_log := public.recalculate_shift_payroll(v_log.id);

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_user_id, 'shift_exits', v_saved.id::text,
    CASE WHEN v_has_old THEN 'UPDATE' ELSE 'CREATE' END,
    CASE WHEN v_has_old THEN to_jsonb(v_old) ELSE NULL END,
    to_jsonb(v_saved),
    coalesce(nullif(v_audit_reason, ''), CASE WHEN v_is_paid THEN 'To''lanadigan ruxsat saqlandi' ELSE 'To''lanmaydigan chiqish saqlandi' END)
  );

  RETURN jsonb_build_object('ok', true, 'exit', to_jsonb(v_saved), 'log', to_jsonb(v_log));
END;
$$;

-- 6.14. Admin: Vaqtinchalik chiqishni o'chirish (+ Recalculate + Audit)
CREATE OR REPLACE FUNCTION public.rpc_admin_delete_shift_exit(
  p_session_token text,
  p_exit_id uuid,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_old public.shift_exits%ROWTYPE;
  v_log public.attendance_logs%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  SELECT * INTO v_old FROM public.shift_exits WHERE id = p_exit_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  PERFORM public.assert_date_unlocked(v_old.work_date);

  DELETE FROM public.shift_exits WHERE id = p_exit_id;
  v_log := public.recalculate_shift_payroll(v_old.attendance_id);

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_old.user_id, 'shift_exits', v_old.id::text, 'DELETE',
    to_jsonb(v_old), NULL, coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Vaqtincha chiqish o''chirildi')
  );

  RETURN jsonb_build_object('ok', true, 'log', to_jsonb(v_log));
END;
$$;

-- 6.15. Admin: Qo'shimcha vazifa mukofoti (Task Reward) qo'shish/tahrirlash (+ Audit + Period Lock)
CREATE OR REPLACE FUNCTION public.rpc_admin_save_task_reward(
  p_session_token text,
  p_reward jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_id uuid := NULL;
  v_old public.task_rewards%ROWTYPE;
  v_saved public.task_rewards%ROWTYPE;
  v_has_old boolean := false;
  v_user_id uuid := (p_reward->>'user_id')::uuid;
  v_work_date date := (p_reward->>'work_date')::date;
  v_title text := trim(coalesce(p_reward->>'task_title', ''));
  v_amount bigint;
  v_note text := trim(coalesce(p_reward->>'note', ''));
  v_reason text := trim(coalesce(p_reward->>'audit_reason', ''));
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  PERFORM public.assert_date_unlocked(v_work_date);

  IF char_length(v_title) < 2 THEN
    RAISE EXCEPTION 'Vazifa nomini kiriting.';
  END IF;

  IF trim(coalesce(p_reward->>'amount_uzs', '')) !~ '^\d+$' THEN
    RAISE EXCEPTION 'Mukofot summasini so''mda to''g''ri kiriting.';
  END IF;
  v_amount := (p_reward->>'amount_uzs')::bigint;

  IF coalesce(p_reward->>'id', '') <> '' THEN
    v_id := (p_reward->>'id')::uuid;
    SELECT * INTO v_old FROM public.task_rewards WHERE id = v_id LIMIT 1;
    v_has_old := FOUND;
  END IF;

  IF v_id IS NOT NULL AND v_has_old THEN
    UPDATE public.task_rewards
    SET user_id = v_user_id,
        work_date = v_work_date,
        task_title = v_title,
        amount_uzs = v_amount,
        note = v_note,
        approved_by = v_admin.id,
        updated_at = now()
    WHERE id = v_id
    RETURNING * INTO v_saved;
  ELSE
    INSERT INTO public.task_rewards (
      user_id, work_date, task_title, amount_uzs, note, approved_by
    )
    VALUES (
      v_user_id, v_work_date, v_title, v_amount, v_note, v_admin.id
    )
    RETURNING * INTO v_saved;
  END IF;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_user_id, 'task_rewards', v_saved.id::text,
    CASE WHEN v_has_old THEN 'UPDATE' ELSE 'CREATE' END,
    CASE WHEN v_has_old THEN to_jsonb(v_old) ELSE NULL END,
    to_jsonb(v_saved),
    coalesce(nullif(v_reason, ''), 'Qo''shimcha vazifa mukofoti: ' || v_title)
  );

  RETURN jsonb_build_object('ok', true, 'reward', to_jsonb(v_saved));
END;
$$;

-- 6.16. Admin: Vazifa mukofotini o'chirish
CREATE OR REPLACE FUNCTION public.rpc_admin_delete_task_reward(
  p_session_token text,
  p_reward_id uuid,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_old public.task_rewards%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  SELECT * INTO v_old FROM public.task_rewards WHERE id = p_reward_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  PERFORM public.assert_date_unlocked(v_old.work_date);
  DELETE FROM public.task_rewards WHERE id = p_reward_id;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_old.user_id, 'task_rewards', v_old.id::text, 'DELETE',
    to_jsonb(v_old), NULL, coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Vazifa mukofoti o''chirildi')
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.17. Admin: Bonus yoki Jarima qo'shish/tahrirlash (+ Audit + Period Lock)
CREATE OR REPLACE FUNCTION public.rpc_admin_save_adjustment(
  p_session_token text,
  p_adj jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_id uuid := NULL;
  v_old public.payroll_adjustments%ROWTYPE;
  v_saved public.payroll_adjustments%ROWTYPE;
  v_has_old boolean := false;
  v_user_id uuid := (p_adj->>'user_id')::uuid;
  v_work_date date := (p_adj->>'work_date')::date;
  v_kind text := trim(coalesce(p_adj->>'kind', 'penalty'));
  v_title text := trim(coalesce(p_adj->>'title', ''));
  v_amount bigint;
  v_note text := trim(coalesce(p_adj->>'note', ''));
  v_reason text := trim(coalesce(p_adj->>'audit_reason', ''));
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  PERFORM public.assert_date_unlocked(v_work_date);

  IF v_kind NOT IN ('bonus', 'penalty') THEN
    RAISE EXCEPTION 'Noto''g''ri tur: % (bonus yoki penalty bo''lishi kerak).', v_kind;
  END IF;

  IF char_length(v_title) < 2 THEN
    RAISE EXCEPTION 'Bonus yoki jarima sababini kiriting.';
  END IF;

  IF trim(coalesce(p_adj->>'amount_uzs', '')) !~ '^\d+$' THEN
    RAISE EXCEPTION 'Summani so''mda to''g''ri kiriting.';
  END IF;
  v_amount := (p_adj->>'amount_uzs')::bigint;

  IF coalesce(p_adj->>'id', '') <> '' THEN
    v_id := (p_adj->>'id')::uuid;
    SELECT * INTO v_old FROM public.payroll_adjustments WHERE id = v_id LIMIT 1;
    v_has_old := FOUND;
  END IF;

  IF v_id IS NOT NULL AND v_has_old THEN
    UPDATE public.payroll_adjustments
    SET user_id = v_user_id,
        work_date = v_work_date,
        kind = v_kind,
        title = v_title,
        amount_uzs = v_amount,
        note = v_note,
        approved_by = v_admin.id,
        updated_at = now()
    WHERE id = v_id
    RETURNING * INTO v_saved;
  ELSE
    INSERT INTO public.payroll_adjustments (
      user_id, work_date, kind, title, amount_uzs, note, approved_by
    )
    VALUES (
      v_user_id, v_work_date, v_kind, v_title, v_amount, v_note, v_admin.id
    )
    RETURNING * INTO v_saved;
  END IF;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_user_id, 'payroll_adjustments', v_saved.id::text,
    CASE WHEN v_has_old THEN 'UPDATE' ELSE 'CREATE' END,
    CASE WHEN v_has_old THEN to_jsonb(v_old) ELSE NULL END,
    to_jsonb(v_saved),
    coalesce(nullif(v_reason, ''), (CASE WHEN v_kind = 'bonus' THEN 'Bonus: ' ELSE 'Jarima: ' END) || v_title)
  );

  RETURN jsonb_build_object('ok', true, 'adjustment', to_jsonb(v_saved));
END;
$$;

-- 6.18. Admin: Bonus yoki Jarimani o'chirish
CREATE OR REPLACE FUNCTION public.rpc_admin_delete_adjustment(
  p_session_token text,
  p_adj_id uuid,
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_old public.payroll_adjustments%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  SELECT * INTO v_old FROM public.payroll_adjustments WHERE id = p_adj_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true);
  END IF;

  PERFORM public.assert_date_unlocked(v_old.work_date);
  DELETE FROM public.payroll_adjustments WHERE id = p_adj_id;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_old.user_id, 'payroll_adjustments', v_old.id::text, 'DELETE',
    to_jsonb(v_old), NULL, coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Bonus/jarima o''chirildi')
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.19. Admin: Hisob-kitob davrini Qulflash / To'landi deb belgilash / Ochish (Period Lock)
CREATE OR REPLACE FUNCTION public.rpc_admin_set_period_status(
  p_session_token text,
  p_period_key text,
  p_status text,
  p_note text DEFAULT '',
  p_snapshot jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_key text := trim(coalesce(p_period_key, ''));
  v_start date;
  v_end date;
  v_old public.pay_periods%ROWTYPE;
  v_saved public.pay_periods%ROWTYPE;
  v_has_old boolean := false;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  IF v_key !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'Davr kaliti YYYY-MM formatida bo''lishi kerak (masalan: 2027-01).';
  END IF;

  IF p_status NOT IN ('OPEN', 'LOCKED', 'PAID') THEN
    RAISE EXCEPTION 'Noto''g''ri davr holati: %', p_status;
  END IF;

  v_start := (v_key || '-01')::date;
  v_end := (v_start + interval '1 month - 1 day')::date;

  SELECT * INTO v_old FROM public.pay_periods WHERE period_key = v_key LIMIT 1;
  v_has_old := FOUND;

  INSERT INTO public.pay_periods (
    period_key, start_date, end_date, status, locked_by, locked_at, paid_at, snapshot_totals, note, updated_at
  )
  VALUES (
    v_key, v_start, v_end, p_status,
    CASE WHEN p_status IN ('LOCKED', 'PAID') THEN v_admin.id ELSE NULL END,
    CASE WHEN p_status IN ('LOCKED', 'PAID') THEN now() ELSE NULL END,
    CASE WHEN p_status = 'PAID' THEN now() ELSE NULL END,
    CASE WHEN p_status IN ('LOCKED', 'PAID') THEN p_snapshot ELSE NULL END,
    trim(coalesce(p_note, '')),
    now()
  )
  ON CONFLICT (period_key) DO UPDATE SET
    status = EXCLUDED.status,
    locked_by = CASE WHEN EXCLUDED.status IN ('LOCKED', 'PAID') THEN v_admin.id ELSE NULL END,
    locked_at = CASE
      WHEN EXCLUDED.status IN ('LOCKED', 'PAID') THEN coalesce(public.pay_periods.locked_at, now())
      ELSE NULL
    END,
    paid_at = CASE WHEN EXCLUDED.status = 'PAID' THEN now() ELSE NULL END,
    snapshot_totals = CASE
      WHEN EXCLUDED.status IN ('LOCKED', 'PAID') THEN coalesce(EXCLUDED.snapshot_totals, public.pay_periods.snapshot_totals)
      ELSE public.pay_periods.snapshot_totals
    END,
    note = EXCLUDED.note,
    updated_at = now()
  RETURNING * INTO v_saved;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, NULL, 'pay_periods', v_key, p_status,
    CASE WHEN v_has_old THEN to_jsonb(v_old) - 'snapshot_totals' ELSE NULL END,
    to_jsonb(v_saved) - 'snapshot_totals',
    coalesce(nullif(trim(coalesce(p_note, '')), ''), 'Hisob-kitob davri holati: ' || p_status)
  );

  RETURN jsonb_build_object('ok', true, 'period', to_jsonb(v_saved));
END;
$$;

-- 6.18. Telegram Bot Kunlik Keldi-Ketdi Eslatmalar, Webhook va pg_cron
CREATE OR REPLACE FUNCTION public.escape_tg_html(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT replace(
    replace(
      replace(coalesce(p_text, ''), '&', '&amp;'),
      '<', '&lt;'
    ),
    '>', '&gt;'
  );
$$;

CREATE OR REPLACE FUNCTION public.format_minutes_hhmm(p_total_minutes integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT lpad((((((coalesce(p_total_minutes, 0) % 1440) + 1440) % 1440) / 60))::text, 2, '0')
         || ':' ||
         lpad((((((coalesce(p_total_minutes, 0) % 1440) + 1440) % 1440) % 60))::text, 2, '0');
$$;

CREATE OR REPLACE FUNCTION public.try_parse_jsonb(p_raw text)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_raw IS NULL OR trim(p_raw) = '' THEN
    RETURN NULL;
  END IF;
  RETURN p_raw::jsonb;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_telegram_reminder_statuses()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_updated integer := 0;
BEGIN
  WITH parsed AS (
    SELECT
      l.id AS log_id,
      r.status_code,
      r.timed_out,
      r.error_msg,
      public.try_parse_jsonb(r.content) AS body_json
    FROM public.telegram_reminder_logs l
    JOIN net._http_response r ON r.id = l.pg_net_request_id
    WHERE l.delivery_status = 'queued'
      AND l.pg_net_request_id IS NOT NULL
  ),
  resolved AS (
    UPDATE public.telegram_reminder_logs tgt
    SET
      delivery_status = CASE
        WHEN coalesce(p.timed_out, false) = false
             AND p.error_msg IS NULL
             AND p.status_code = 200
             AND coalesce((p.body_json->>'ok')::boolean, false) = true
          THEN 'sent'
        ELSE 'failed'
      END,
      error_detail = CASE
        WHEN coalesce(p.timed_out, false) = false
             AND p.error_msg IS NULL
             AND p.status_code = 200
             AND coalesce((p.body_json->>'ok')::boolean, false) = true
          THEN ''
        ELSE left(
          coalesce(
            nullif(p.body_json->>'description', ''),
            nullif(p.error_msg, ''),
            CASE WHEN coalesce(p.timed_out, false) THEN 'So''rov vaqti tugadi (timeout)' ELSE NULL END,
            'HTTP ' || coalesce(p.status_code::text, 'xatolik')
          ),
          240
        )
      END
    FROM parsed p
    WHERE tgt.id = p.log_id
    RETURNING 1
  )
  SELECT count(*) INTO v_updated FROM resolved;

  DELETE FROM public.telegram_reminder_logs
  WHERE created_at < (now() - interval '45 days');

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.enqueue_telegram_message(
  p_user_id uuid,
  p_telegram_id bigint,
  p_work_date date,
  p_kind text,
  p_scheduled_time text,
  p_text text,
  p_button_text text DEFAULT '📲 Davomatni qayd etish',
  p_webapp_url text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_token text;
  v_url text;
  v_log_id uuid;
  v_req_id bigint;
  v_body jsonb;
BEGIN
  IF p_telegram_id IS NULL OR trim(coalesce(p_text, '')) = '' THEN
    RETURN NULL;
  END IF;

  SELECT trim(coalesce(telegram_bot_token, ''))
  INTO v_token
  FROM public.app_secrets
  WHERE id = 1;

  IF v_token = '' THEN
    RETURN NULL;
  END IF;

  SELECT coalesce(
    nullif(trim(coalesce(p_webapp_url, '')), ''),
    nullif(trim(coalesce(webapp_url, '')), ''),
    'https://davomat-mini-app-davomat-mini-app.vercel.app'
  )
  INTO v_url
  FROM public.settings
  WHERE id = 1;

  IF p_kind IN ('checkin', 'late_checkin', 'checkout', 'unclosed') THEN
    INSERT INTO public.telegram_reminder_logs (
      user_id, telegram_id, work_date, reminder_kind, scheduled_time, delivery_status
    )
    VALUES (
      p_user_id, p_telegram_id, p_work_date, p_kind, coalesce(p_scheduled_time, ''), 'queued'
    )
    ON CONFLICT (user_id, work_date, reminder_kind)
      WHERE reminder_kind IN ('checkin', 'late_checkin', 'checkout', 'unclosed')
    DO NOTHING
    RETURNING id INTO v_log_id;

    IF v_log_id IS NULL THEN
      RETURN NULL;
    END IF;
  ELSE
    INSERT INTO public.telegram_reminder_logs (
      user_id, telegram_id, work_date, reminder_kind, scheduled_time, delivery_status
    )
    VALUES (
      p_user_id, p_telegram_id, p_work_date, p_kind, coalesce(p_scheduled_time, ''), 'queued'
    )
    RETURNING id INTO v_log_id;
  END IF;

  v_body := jsonb_build_object(
    'chat_id', p_telegram_id,
    'text', p_text,
    'parse_mode', 'HTML',
    'disable_web_page_preview', true
  );

  IF v_url ~ '^https://' AND trim(coalesce(p_button_text, '')) <> '' THEN
    v_body := v_body || jsonb_build_object(
      'reply_markup',
      jsonb_build_object(
        'inline_keyboard',
        jsonb_build_array(
          jsonb_build_array(
            jsonb_build_object(
              'text', trim(p_button_text),
              'web_app', jsonb_build_object('url', v_url)
            )
          )
        )
      )
    );
  END IF;

  SELECT net.http_post(
    url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
    body := v_body,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 5000
  ) INTO v_req_id;

  UPDATE public.telegram_reminder_logs
  SET pg_net_request_id = v_req_id
  WHERE id = v_log_id;

  RETURN v_req_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_telegram_bot_webhook()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_token text;
  v_secret text;
  v_webapp_url text;
  v_webhook_url text;
  v_req_id bigint;
BEGIN
  SELECT trim(coalesce(telegram_bot_token, '')), trim(coalesce(telegram_webhook_secret, ''))
  INTO v_token, v_secret
  FROM public.app_secrets
  WHERE id = 1;

  IF v_token = '' THEN
    RETURN NULL;
  END IF;

  IF length(v_secret) < 32 THEN
    v_secret := encode(extensions.gen_random_bytes(32), 'hex');
    UPDATE public.app_secrets SET telegram_webhook_secret = v_secret WHERE id = 1;
  END IF;

  SELECT rtrim(coalesce(nullif(trim(webapp_url), ''), 'https://davomat-mini-app-davomat-mini-app.vercel.app'), '/')
  INTO v_webapp_url
  FROM public.settings
  WHERE id = 1;

  IF v_webapp_url !~ '^https://' THEN
    RETURN NULL;
  END IF;

  v_webhook_url := v_webapp_url || '/api/telegram-webhook';

  SELECT net.http_post(
    url := 'https://api.telegram.org/bot' || v_token || '/setWebhook',
    body := jsonb_build_object(
      'url', v_webhook_url,
      'secret_token', v_secret,
      'allowed_updates', jsonb_build_array('message'),
      'drop_pending_updates', false
    ),
    headers := '{"Content-Type": "application/json"}'::jsonb,
    timeout_milliseconds := 5000
  ) INTO v_req_id;

  RETURN v_req_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.dispatch_scheduled_telegram_reminders()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_s public.settings%ROWTYPE;
  v_token text;
  v_now_local timestamp;
  v_today date;
  v_unclosed_date date;
  v_now_min integer;
  v_isodow integer;
  v_checkin_min integer;
  v_late_min integer;
  v_checkout_min integer;
  v_unclosed_min integer;
  v_office_html text;
  v_rec record;
  v_req_id bigint;
  v_sent_checkin integer := 0;
  v_sent_late integer := 0;
  v_sent_checkout integer := 0;
  v_sent_unclosed integer := 0;
BEGIN
  PERFORM public.reconcile_telegram_reminder_statuses();

  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  IF NOT FOUND OR NOT coalesce(v_s.reminders_enabled, true) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'disabled');
  END IF;

  SELECT trim(coalesce(telegram_bot_token, '')) INTO v_token FROM public.app_secrets WHERE id = 1;
  IF v_token = '' THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'no_bot_token');
  END IF;

  v_now_local := now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent');
  v_today := v_now_local::date;
  v_now_min := (EXTRACT(HOUR FROM v_now_local)::integer * 60) + EXTRACT(MINUTE FROM v_now_local)::integer;
  v_isodow := EXTRACT(ISODOW FROM v_now_local)::integer;

  IF NOT (v_isodow = ANY(coalesce(v_s.reminder_days, '{1,2,3,4,5,6,7}'::integer[]))) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'day_off', 'isodow', v_isodow);
  END IF;

  v_office_html := public.escape_tg_html(coalesce(nullif(v_s.office_name, ''), 'Ishxona'));
  v_checkin_min := public.parse_hhmm_minutes(v_s.reminder_checkin_time, NULL);
  v_late_min := public.parse_hhmm_minutes(v_s.reminder_late_checkin_time, NULL);
  v_checkout_min := public.parse_hhmm_minutes(v_s.reminder_checkout_time, NULL);
  v_unclosed_min := public.parse_hhmm_minutes(v_s.reminder_unclosed_time, NULL);

  IF v_checkin_min IS NOT NULL AND (v_now_min - v_checkin_min) BETWEEN 0 AND 20 THEN
    FOR v_rec IN
      SELECT u.id, u.telegram_id, u.full_name
      FROM public.users u
      WHERE u.is_active = true
        AND u.employment_status = 'active'
        AND u.is_approved = true
        AND u.telegram_id IS NOT NULL
        AND (v_s.reminder_include_admins OR u.role = 'employee')
        AND NOT EXISTS (
          SELECT 1 FROM public.attendance_logs l
          WHERE l.user_id = u.id
            AND l.work_date = v_today
            AND (l.status <> 'Ishda' OR l.check_in_at IS NOT NULL OR trim(coalesce(l.arrival_time, '')) <> '')
        )
    LOOP
      v_req_id := public.enqueue_telegram_message(
        v_rec.id,
        v_rec.telegram_id,
        v_today,
        'checkin',
        v_s.reminder_checkin_time,
        format(
          E'🌅 <b>Xayrli tong, %s!</b>\n\n🏢 <b>%s</b> — ish boshlanish vaqti: <b>%s</b>.\nIsh joyiga yetib kelganingizda <b>«Keldim»</b> jonli selfisini yuborishni unutmang.',
          public.escape_tg_html(v_rec.full_name),
          v_office_html,
          public.escape_tg_html(v_s.work_start)
        ),
        '🟢 Keldim (Davomatni ochish)',
        v_s.webapp_url
      );
      IF v_req_id IS NOT NULL THEN
        v_sent_checkin := v_sent_checkin + 1;
      END IF;
    END LOOP;
  END IF;

  IF coalesce(v_s.reminder_late_checkin_enabled, true)
     AND v_late_min IS NOT NULL
     AND (v_now_min - v_late_min) BETWEEN 0 AND 20 THEN
    FOR v_rec IN
      SELECT u.id, u.telegram_id, u.full_name
      FROM public.users u
      WHERE u.is_active = true
        AND u.employment_status = 'active'
        AND u.is_approved = true
        AND u.telegram_id IS NOT NULL
        AND (v_s.reminder_include_admins OR u.role = 'employee')
        AND NOT EXISTS (
          SELECT 1 FROM public.attendance_logs l
          WHERE l.user_id = u.id
            AND l.work_date = v_today
            AND (l.status <> 'Ishda' OR l.check_in_at IS NOT NULL OR trim(coalesce(l.arrival_time, '')) <> '')
        )
    LOOP
      v_req_id := public.enqueue_telegram_message(
        v_rec.id,
        v_rec.telegram_id,
        v_today,
        'late_checkin',
        v_s.reminder_late_checkin_time,
        format(
          E'⏰ <b>Davomat eslatmasi, %s!</b>\n\nBugungi kelish vaqtingiz hali qayd etilmadi (reja: <b>%s</b>).\nAgar ishda bo''lsangiz, ilovani ochib <b>«Keldim»</b> selfisini hozir tasdiqlang.',
          public.escape_tg_html(v_rec.full_name),
          public.escape_tg_html(v_s.work_start)
        ),
        '📸 Kelishni tasdiqlash',
        v_s.webapp_url
      );
      IF v_req_id IS NOT NULL THEN
        v_sent_late := v_sent_late + 1;
      END IF;
    END LOOP;
  END IF;

  IF v_checkout_min IS NOT NULL AND (v_now_min - v_checkout_min) BETWEEN 0 AND 20 THEN
    FOR v_rec IN
      SELECT
        u.id,
        u.telegram_id,
        u.full_name,
        coalesce(nullif(l.arrival_time, ''), '—') AS arrival_time,
        EXISTS (
          SELECT 1 FROM public.shift_exits e
          WHERE e.attendance_id = l.id AND trim(coalesce(e.return_time, '')) = ''
        ) AS has_open_exit
      FROM public.attendance_logs l
      JOIN public.users u ON u.id = l.user_id
      WHERE l.work_date = v_today
        AND l.status = 'Ishda'
        AND (l.check_in_at IS NOT NULL OR trim(coalesce(l.arrival_time, '')) <> '')
        AND l.check_out_at IS NULL
        AND trim(coalesce(l.departure_time, '')) = ''
        AND u.is_active = true
        AND u.employment_status = 'active'
        AND u.telegram_id IS NOT NULL
    LOOP
      v_req_id := public.enqueue_telegram_message(
        v_rec.id,
        v_rec.telegram_id,
        v_today,
        'checkout',
        v_s.reminder_checkout_time,
        CASE
          WHEN v_rec.has_open_exit THEN
            format(
              E'🌇 <b>Ish vaqti yakunlandi, %s!</b>\n\n🏢 <b>%s</b> (%s – %s)\nSizda vaqtincha chiqish va bugungi smena hali ochiq turibdi (kelish: <b>%s</b>). Ishdan ketayotganda ilovani ochib qaytish/ketishni tasdiqlashni unutmang.',
              public.escape_tg_html(v_rec.full_name),
              v_office_html,
              public.escape_tg_html(v_s.work_start),
              public.escape_tg_html(v_s.work_end),
              public.escape_tg_html(v_rec.arrival_time)
            )
          ELSE
            format(
              E'🌇 <b>Ish vaqti yakunlandi, %s!</b>\n\n🏢 <b>%s</b> — rejadagi tugash vaqti: <b>%s</b>.\nIshdan chiqayotganda <b>«Ketdim»</b> selfisini yuborishni unutmang — shunda bugungi ish soatlaringiz va maoshingiz aniq hisoblanadi.',
              public.escape_tg_html(v_rec.full_name),
              v_office_html,
              public.escape_tg_html(v_s.work_end)
            )
        END,
        '🔴 Ketdim (Smenani yopish)',
        v_s.webapp_url
      );
      IF v_req_id IS NOT NULL THEN
        v_sent_checkout := v_sent_checkout + 1;
      END IF;
    END LOOP;
  END IF;

  IF coalesce(v_s.reminder_unclosed_enabled, true)
     AND v_unclosed_min IS NOT NULL
     AND (v_now_min - v_unclosed_min) BETWEEN 0 AND 20 THEN
    v_unclosed_date := CASE WHEN v_unclosed_min < 240 THEN (v_today - 1) ELSE v_today END;
    FOR v_rec IN
      SELECT
        u.id,
        u.telegram_id,
        u.full_name,
        coalesce(nullif(l.arrival_time, ''), '—') AS arrival_time
      FROM public.attendance_logs l
      JOIN public.users u ON u.id = l.user_id
      WHERE l.work_date = v_unclosed_date
        AND l.status = 'Ishda'
        AND (l.check_in_at IS NOT NULL OR trim(coalesce(l.arrival_time, '')) <> '')
        AND l.check_out_at IS NULL
        AND trim(coalesce(l.departure_time, '')) = ''
        AND u.is_active = true
        AND u.employment_status = 'active'
        AND u.telegram_id IS NOT NULL
    LOOP
      v_req_id := public.enqueue_telegram_message(
        v_rec.id,
        v_rec.telegram_id,
        v_unclosed_date,
        'unclosed',
        v_s.reminder_unclosed_time,
        format(
          E'⚠️ <b>Smenangiz hali yopilmagan, %s!</b>\n\nSoat <b>%s</b> da «Keldim» qilgansiz, ammo <b>«Ketdim»</b> qayd etilmagan.\nOchiq qolgan smena yakuniy maosh hisobiga qo''shilmaydi — iltimos, hozir smenani yoping yoki adminga xabar bering.',
          public.escape_tg_html(v_rec.full_name),
          public.escape_tg_html(v_rec.arrival_time)
        ),
        '📲 Smenani tekshirish va yopish',
        v_s.webapp_url
      );
      IF v_req_id IS NOT NULL THEN
        v_sent_unclosed := v_sent_unclosed + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'local_date', v_today,
    'local_time', to_char(v_now_local, 'HH24:MI'),
    'queued', jsonb_build_object(
      'checkin', v_sent_checkin,
      'late_checkin', v_sent_late,
      'checkout', v_sent_checkout,
      'unclosed', v_sent_unclosed
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_test_telegram_reminder(
  p_session_token text,
  p_target text DEFAULT 'self'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_s public.settings%ROWTYPE;
  v_token text;
  v_now_local timestamp;
  v_today date;
  v_now_hhmm text;
  v_office_html text;
  v_mode text;
  v_rec record;
  v_req_id bigint;
  v_count integer := 0;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  SELECT trim(coalesce(telegram_bot_token, '')) INTO v_token FROM public.app_secrets WHERE id = 1;

  IF v_token = '' THEN
    RAISE EXCEPTION 'Telegram Bot Token kiritilmagan. Avval Sozlamalarda Bot Tokenni saqlang.';
  END IF;

  v_now_local := now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent');
  v_today := v_now_local::date;
  v_now_hhmm := to_char(v_now_local, 'HH24:MI');
  v_office_html := public.escape_tg_html(coalesce(nullif(v_s.office_name, ''), 'Ishxona'));
  v_mode := coalesce(nullif(trim(p_target), ''), 'self');

  IF v_mode = 'self' THEN
    IF v_admin.telegram_id IS NULL THEN
      RAISE EXCEPTION 'Sizning admin profilingizga Telegram ID biriktirilmagan.';
    END IF;
    v_req_id := public.enqueue_telegram_message(
      v_admin.id,
      v_admin.telegram_id,
      v_today,
      'admin_test',
      v_now_hhmm,
      format(
        E'✅ <b>Sinov eslatmasi muvaffaqiyatli!</b>\n\n🏢 <b>%s</b>\n🔔 Kunlik jadval:\n• Kelish eslatmasi: <b>%s</b>%s\n• Ketish eslatmasi: <b>%s</b>%s\n\nBot har kuni belgilangan vaqtlarda xodimlarga keldi-ketdini eslatib turadi.',
        v_office_html,
        public.escape_tg_html(v_s.reminder_checkin_time),
        CASE WHEN v_s.reminder_late_checkin_enabled THEN ' (qayta: ' || public.escape_tg_html(v_s.reminder_late_checkin_time) || ')' ELSE '' END,
        public.escape_tg_html(v_s.reminder_checkout_time),
        CASE WHEN v_s.reminder_unclosed_enabled THEN ' (ochiq smena: ' || public.escape_tg_html(v_s.reminder_unclosed_time) || ')' ELSE '' END
      ),
      '📲 Davomat ilovasini ochish',
      v_s.webapp_url
    );
    IF v_req_id IS NOT NULL THEN
      v_count := 1;
    END IF;
  ELSIF v_mode = 'missing_checkin' THEN
    FOR v_rec IN
      SELECT u.id, u.telegram_id, u.full_name
      FROM public.users u
      WHERE u.is_active = true
        AND u.employment_status = 'active'
        AND u.is_approved = true
        AND u.telegram_id IS NOT NULL
        AND (v_s.reminder_include_admins OR u.role = 'employee')
        AND NOT EXISTS (
          SELECT 1 FROM public.attendance_logs l
          WHERE l.user_id = u.id
            AND l.work_date = v_today
            AND (l.status <> 'Ishda' OR l.check_in_at IS NOT NULL OR trim(coalesce(l.arrival_time, '')) <> '')
        )
    LOOP
      v_req_id := public.enqueue_telegram_message(
        v_rec.id,
        v_rec.telegram_id,
        v_today,
        'admin_test',
        v_now_hhmm,
        format(
          E'📢 <b>Davomat eslatmasi, %s!</b>\n\n🏢 <b>%s</b> — bugungi kelish davomatingiz hali qayd etilmagan (reja: <b>%s</b>).\nIlovani ochib <b>«Keldim»</b> jonli selfisini yuboring.',
          public.escape_tg_html(v_rec.full_name),
          v_office_html,
          public.escape_tg_html(v_s.work_start)
        ),
        '🟢 Keldim (Davomatni ochish)',
        v_s.webapp_url
      );
      IF v_req_id IS NOT NULL THEN
        v_count := v_count + 1;
      END IF;
    END LOOP;
  ELSIF v_mode = 'open_checkout' THEN
    FOR v_rec IN
      SELECT u.id, u.telegram_id, u.full_name, coalesce(nullif(l.arrival_time, ''), '—') AS arrival_time
      FROM public.attendance_logs l
      JOIN public.users u ON u.id = l.user_id
      WHERE l.work_date = v_today
        AND l.status = 'Ishda'
        AND (l.check_in_at IS NOT NULL OR trim(coalesce(l.arrival_time, '')) <> '')
        AND l.check_out_at IS NULL
        AND trim(coalesce(l.departure_time, '')) = ''
        AND u.is_active = true
        AND u.employment_status = 'active'
        AND u.telegram_id IS NOT NULL
    LOOP
      v_req_id := public.enqueue_telegram_message(
        v_rec.id,
        v_rec.telegram_id,
        v_today,
        'admin_test',
        v_now_hhmm,
        format(
          E'📢 <b>Smenani yopish eslatmasi, %s!</b>\n\n🏢 <b>%s</b> — bugungi smenangiz hali ochiq (kelish: <b>%s</b>).\nIshni yakunlagan bo''lsangiz, ilovani ochib <b>«Ketdim»</b> selfisini tasdiqlang.',
          public.escape_tg_html(v_rec.full_name),
          v_office_html,
          public.escape_tg_html(v_rec.arrival_time)
        ),
        '🔴 Ketdim (Smenani yopish)',
        v_s.webapp_url
      );
      IF v_req_id IS NOT NULL THEN
        v_count := v_count + 1;
      END IF;
    END LOOP;
  ELSE
    RAISE EXCEPTION 'Noto''g''ri eslatma rejimi: %', v_mode;
  END IF;

  PERFORM public.write_audit_log(
    v_admin.id,
    v_admin.full_name,
    NULL,
    'telegram_reminders',
    v_mode,
    'MANUAL_REMINDER',
    NULL,
    jsonb_build_object('target', v_mode, 'queued_count', v_count),
    format('Telegram eslatma yuborildi (%s: %s ta)', v_mode, v_count)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'target', v_mode,
    'queued_count', v_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_telegram_bot_webhook(
  p_secret_token text,
  p_update jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_expected_secret text;
  v_s public.settings%ROWTYPE;
  v_msg jsonb;
  v_chat_id bigint;
  v_chat_type text;
  v_text text;
  v_first_name text;
  v_user public.users%ROWTYPE;
  v_has_user boolean := false;
  v_today date;
  v_log public.attendance_logs%ROWTYPE;
  v_has_log boolean := false;
  v_status_line text;
  v_reply text;
BEGIN
  SELECT trim(coalesce(telegram_webhook_secret, ''))
  INTO v_expected_secret
  FROM public.app_secrets
  WHERE id = 1;

  IF v_expected_secret = '' OR coalesce(trim(p_secret_token), '') <> v_expected_secret THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  v_msg := p_update->'message';
  IF v_msg IS NULL OR jsonb_typeof(v_msg) <> 'object' THEN
    RETURN jsonb_build_object('ok', true, 'ignored', 'not_message');
  END IF;

  v_chat_type := coalesce(v_msg->'chat'->>'type', '');
  IF v_chat_type <> 'private' THEN
    RETURN jsonb_build_object('ok', true, 'ignored', 'not_private');
  END IF;

  IF coalesce((v_msg->'from'->>'is_bot')::boolean, false) THEN
    RETURN jsonb_build_object('ok', true, 'ignored', 'from_bot');
  END IF;

  v_chat_id := (v_msg->'chat'->>'id')::bigint;
  v_text := trim(coalesce(v_msg->>'text', ''));
  v_first_name := trim(coalesce(v_msg->'from'->>'first_name', 'Xodim'));

  IF v_chat_id IS NULL OR v_text = '' THEN
    RETURN jsonb_build_object('ok', true, 'ignored', 'empty');
  END IF;

  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  v_today := (now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent'))::date;

  SELECT * INTO v_user FROM public.users WHERE telegram_id = v_chat_id LIMIT 1;
  v_has_user := FOUND;

  IF v_has_user THEN
    SELECT * INTO v_log FROM public.attendance_logs WHERE user_id = v_user.id AND work_date = v_today LIMIT 1;
    v_has_log := FOUND;
  END IF;

  IF NOT v_has_user THEN
    v_status_line := E'ℹ️ Telegram ID raqamingiz: <code>' || v_chat_id::text || E'</code>.\nIlovani ochib taklif kodi yoki so''rov orqali profilingizni ulang.';
  ELSIF NOT v_has_log OR (v_log.status = 'Ishda' AND v_log.check_in_at IS NULL AND trim(coalesce(v_log.arrival_time, '')) = '') THEN
    v_status_line := '📌 Bugungi holat: <b>Hali kelish qayd etilmagan</b>';
  ELSIF v_log.status <> 'Ishda' THEN
    v_status_line := '📌 Bugungi holat: <b>' || public.escape_tg_html(v_log.status) || '</b>';
  ELSIF v_log.check_out_at IS NULL AND trim(coalesce(v_log.departure_time, '')) = '' THEN
    v_status_line := '🟢 Bugungi holat: <b>Ishda</b> (kelish: <b>' || public.escape_tg_html(v_log.arrival_time) || '</b>, smena ochiq)';
  ELSE
    v_status_line := '✅ Bugungi smena yopilgan: <b>' || public.escape_tg_html(v_log.arrival_time) || ' – ' || public.escape_tg_html(v_log.departure_time) || '</b>';
  END IF;

  v_reply := format(
    E'Assalomu alaykum, <b>%s</b>! 👋\n\n🏢 <b>%s</b> (%s – %s)\n%s\n\n🔔 <b>Kunlik bot eslatmalari %s:</b>\n• Kelish eslatmasi: <b>%s</b>\n• Ketish eslatmasi: <b>%s</b>\n\nDavomatni qayd etish uchun quyidagi tugmani bosing:',
    public.escape_tg_html(CASE WHEN v_has_user THEN v_user.full_name ELSE v_first_name END),
    public.escape_tg_html(coalesce(nullif(v_s.office_name, ''), 'Ishxona')),
    public.escape_tg_html(v_s.work_start),
    public.escape_tg_html(v_s.work_end),
    v_status_line,
    CASE WHEN coalesce(v_s.reminders_enabled, true) THEN 'faol' ELSE 'vaqtincha o''chirilgan' END,
    public.escape_tg_html(v_s.reminder_checkin_time),
    public.escape_tg_html(v_s.reminder_checkout_time)
  );

  PERFORM public.enqueue_telegram_message(
    CASE WHEN v_has_user THEN v_user.id ELSE NULL END,
    v_chat_id,
    v_today,
    'bot_reply',
    to_char(now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent'), 'HH24:MI'),
    v_reply,
    '📲 Davomat ilovasini ochish',
    v_s.webapp_url
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ============================================================================
-- 6.19. Dam Olish va Ruxsat Kunlari (Xodim So'rovi + Admin E'loni + Bot /dam)
-- ============================================================================

ALTER TABLE public.telegram_reminder_logs
  DROP CONSTRAINT IF EXISTS telegram_reminder_logs_reminder_kind_check;

ALTER TABLE public.telegram_reminder_logs
  ADD CONSTRAINT telegram_reminder_logs_reminder_kind_check
  CHECK (reminder_kind IN ('checkin', 'late_checkin', 'checkout', 'unclosed', 'admin_test', 'bot_reply', 'day_off_notify'));

CREATE TABLE IF NOT EXISTS public.day_off_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  leave_kind text NOT NULL DEFAULT 'Dam olish'
    CHECK (leave_kind IN ('Dam olish', 'Ruxsatli')),
  source text NOT NULL DEFAULT 'employee_request'
    CHECK (source IN ('employee_request', 'admin_assigned')),
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'canceled')),
  admin_note text NOT NULL DEFAULT '',
  decided_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT day_off_requests_user_date_uniq UNIQUE (user_id, work_date)
);

CREATE INDEX IF NOT EXISTS idx_day_off_requests_date ON public.day_off_requests (work_date DESC, status);
CREATE INDEX IF NOT EXISTS idx_day_off_requests_user_date ON public.day_off_requests (user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_day_off_requests_pending ON public.day_off_requests (status, created_at DESC) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_day_off_requests_decided_by ON public.day_off_requests (decided_by);

ALTER TABLE public.day_off_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.day_off_requests FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS deny_direct_day_off_requests ON public.day_off_requests;
CREATE POLICY deny_direct_day_off_requests ON public.day_off_requests
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

DROP TRIGGER IF EXISTS trg_rt_day_off_requests ON public.day_off_requests;
CREATE TRIGGER trg_rt_day_off_requests
  AFTER INSERT OR UPDATE OR DELETE ON public.day_off_requests
  FOR EACH ROW EXECUTE FUNCTION public.emit_realtime_event_fn('day_off_requests');

CREATE OR REPLACE FUNCTION public.apply_day_off_to_attendance(
  p_user_id uuid,
  p_work_date date,
  p_leave_kind text,
  p_note text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_s public.settings%ROWTYPE;
  v_u public.users%ROWTYPE;
  v_existing public.attendance_logs%ROWTYPE;
  v_kind text;
  v_saved public.attendance_logs%ROWTYPE;
BEGIN
  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  SELECT * INTO v_u FROM public.users WHERE id = p_user_id LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  v_kind := CASE WHEN p_leave_kind = 'Ruxsatli' THEN 'Ruxsatli' ELSE 'Dam olish' END;

  SELECT * INTO v_existing FROM public.attendance_logs
  WHERE user_id = p_user_id AND work_date = p_work_date LIMIT 1;

  IF FOUND AND v_existing.status = 'Ishda' AND (v_existing.check_in_at IS NOT NULL OR trim(coalesce(v_existing.arrival_time, '')) <> '') THEN
    RETURN v_existing.id;
  END IF;

  INSERT INTO public.attendance_logs (
    user_id, work_date, status, arrival_time, departure_time,
    scheduled_start, scheduled_end,
    hourly_rate_snapshot, standard_hours_snapshot, overtime_multiplier_snapshot,
    overtime_approved, verification_status, note, updated_at
  )
  VALUES (
    p_user_id, p_work_date, v_kind, '', '',
    coalesce(nullif(v_s.work_start, ''), '09:00'),
    coalesce(nullif(v_s.work_end, ''), '18:00'),
    coalesce(v_u.hourly_rate_uzs, v_s.default_hourly_rate_uzs, 25000),
    coalesce(v_u.standard_daily_hours, v_s.default_daily_hours, 9.00),
    coalesce(v_u.overtime_multiplier, v_s.default_overtime_multiplier, 1.00),
    true, 'admin_entry', trim(coalesce(p_note, '')), now()
  )
  ON CONFLICT (user_id, work_date) DO UPDATE SET
    status = EXCLUDED.status,
    arrival_time = '',
    departure_time = '',
    check_in_at = NULL,
    check_out_at = NULL,
    verification_status = 'admin_entry',
    note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE public.attendance_logs.note END,
    updated_at = now()
  RETURNING * INTO v_saved;

  PERFORM public.recalculate_shift_payroll(v_saved.id);
  RETURN v_saved.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_employee_request_day_off(
  p_session_token text,
  p_from_date date,
  p_to_date date DEFAULT NULL,
  p_leave_kind text DEFAULT 'Dam olish',
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_s public.settings%ROWTYPE;
  v_today date;
  v_from date;
  v_to date;
  v_days integer;
  v_kind text;
  v_reason text;
  v_d date;
  v_date_label text;
  v_now_hhmm text;
  v_admin record;
  v_notified integer := 0;
  v_saved_ids uuid[] := '{}'::uuid[];
  v_row_id uuid;
BEGIN
  v_me := public.require_session_user(p_session_token, false);
  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  v_today := (now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent'))::date;
  v_now_hhmm := to_char(now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent'), 'HH24:MI');

  IF p_from_date IS NULL THEN RAISE EXCEPTION 'Dam olish sanasini tanlang.'; END IF;
  v_from := p_from_date;
  v_to := coalesce(p_to_date, p_from_date);
  IF v_to < v_from THEN RAISE EXCEPTION 'Tugash sanasi boshlanish sanasidan oldin bo''lishi mumkin emas.'; END IF;

  v_days := (v_to - v_from) + 1;
  IF v_days > 14 THEN RAISE EXCEPTION 'Bir martada ko''pi bilan 14 kungacha so''rov yuborish mumkin.'; END IF;
  IF v_from < (v_today - 3) THEN RAISE EXCEPTION 'O''tib ketgan sanalar uchun dam olish so''rovi yuborib bo''lmaydi.'; END IF;
  IF v_to > (v_today + 120) THEN RAISE EXCEPTION 'Sana juda uzoq kelajakda (120 kundan ortiq).'; END IF;

  v_kind := CASE WHEN trim(coalesce(p_leave_kind, '')) = 'Ruxsatli' THEN 'Ruxsatli' ELSE 'Dam olish' END;
  v_reason := trim(coalesce(p_reason, ''));
  IF length(v_reason) < 2 THEN RAISE EXCEPTION 'Iltimos, dam olish yoki ruxsat sababini qisqacha yozing.'; END IF;

  v_d := v_from;
  WHILE v_d <= v_to LOOP
    PERFORM public.assert_date_unlocked(v_d);
    IF EXISTS (
      SELECT 1 FROM public.attendance_logs l
      WHERE l.user_id = v_me.id AND l.work_date = v_d AND l.status = 'Ishda'
        AND (l.check_in_at IS NOT NULL OR trim(coalesce(l.arrival_time, '')) <> '')
    ) THEN
      RAISE EXCEPTION '% sanada allaqachon ishga kelish qayd etilgan.', to_char(v_d, 'DD.MM.YYYY');
    END IF;

    INSERT INTO public.day_off_requests (
      user_id, work_date, leave_kind, source, reason, status, admin_note, decided_by, decided_at, updated_at
    )
    VALUES (v_me.id, v_d, v_kind, 'employee_request', v_reason, 'pending', '', NULL, NULL, now())
    ON CONFLICT (user_id, work_date) DO UPDATE SET
      leave_kind = EXCLUDED.leave_kind,
      source = 'employee_request',
      reason = EXCLUDED.reason,
      status = 'pending',
      admin_note = '',
      decided_by = NULL,
      decided_at = NULL,
      updated_at = now()
    RETURNING id INTO v_row_id;

    v_saved_ids := array_append(v_saved_ids, v_row_id);
    v_d := v_d + 1;
  END LOOP;

  v_date_label := CASE
    WHEN v_from = v_to THEN to_char(v_from, 'DD.MM.YYYY')
    ELSE to_char(v_from, 'DD.MM.YYYY') || ' – ' || to_char(v_to, 'DD.MM.YYYY') || ' (' || v_days::text || ' kun)'
  END;

  FOR v_admin IN
    SELECT u.id, u.telegram_id FROM public.users u
    WHERE u.role = 'admin' AND u.is_active = true AND u.telegram_id IS NOT NULL
  LOOP
    IF public.enqueue_telegram_message(
      v_admin.id, v_admin.telegram_id, v_from, 'day_off_notify', v_now_hhmm,
      format(
        E'🗓 <b>Yangi dam olish / ruxsat xabarnomasi!</b>\n\n👤 Xodim: <b>%s</b> (%s)\n📅 Sana: <b>%s</b>\n🏷 Turi: <b>%s</b>\n💬 Sabab: <i>%s</i>\n\nTasdiqlash yoki rad etish uchun ilovani oching:',
        public.escape_tg_html(v_me.full_name),
        public.escape_tg_html(coalesce(nullif(v_me.position_title, ''), 'Xodim')),
        public.escape_tg_html(v_date_label),
        public.escape_tg_html(v_kind),
        public.escape_tg_html(v_reason)
      ),
      '📋 So''rovni ko''rib chiqish', v_s.webapp_url
    ) IS NOT NULL THEN
      v_notified := v_notified + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'days_count', v_days, 'admins_notified', v_notified, 'request_ids', to_jsonb(v_saved_ids));
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_employee_cancel_day_off(
  p_session_token text,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_me public.users%ROWTYPE;
  v_req public.day_off_requests%ROWTYPE;
BEGIN
  v_me := public.require_session_user(p_session_token, false);
  SELECT * INTO v_req FROM public.day_off_requests WHERE id = p_request_id LIMIT 1;
  IF NOT FOUND OR v_req.user_id <> v_me.id THEN RAISE EXCEPTION 'So''rov topilmadi.'; END IF;
  IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'Faqat kutilayotgan so''rovni bekor qilish mumkin.'; END IF;
  DELETE FROM public.day_off_requests WHERE id = v_req.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_resolve_day_off(
  p_session_token text,
  p_request_id uuid,
  p_decision text,
  p_admin_note text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_s public.settings%ROWTYPE;
  v_req public.day_off_requests%ROWTYPE;
  v_emp public.users%ROWTYPE;
  v_decision text;
  v_note text;
  v_now_hhmm text;
  v_note_line text := '';
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  v_now_hhmm := to_char(now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent'), 'HH24:MI');

  SELECT * INTO v_req FROM public.day_off_requests WHERE id = p_request_id LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Dam olish so''rovi topilmadi.'; END IF;

  v_decision := trim(coalesce(p_decision, ''));
  IF v_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Qaror noto''g''ri.'; END IF;

  PERFORM public.assert_date_unlocked(v_req.work_date);
  SELECT * INTO v_emp FROM public.users WHERE id = v_req.user_id LIMIT 1;
  v_note := trim(coalesce(p_admin_note, ''));

  UPDATE public.day_off_requests
  SET status = v_decision, admin_note = v_note, decided_by = v_admin.id, decided_at = now(), updated_at = now()
  WHERE id = v_req.id
  RETURNING * INTO v_req;

  IF v_decision = 'approved' THEN
    PERFORM public.apply_day_off_to_attendance(
      v_req.user_id, v_req.work_date, v_req.leave_kind,
      trim(v_req.leave_kind || ': ' || v_req.reason || CASE WHEN v_note <> '' THEN ' (' || v_note || ')' ELSE '' END)
    );
  END IF;

  IF v_note <> '' THEN
    v_note_line := E'\n💬 Admin izohi: <i>' || public.escape_tg_html(v_note) || '</i>';
  END IF;

  IF v_emp.telegram_id IS NOT NULL THEN
    PERFORM public.enqueue_telegram_message(
      v_emp.id, v_emp.telegram_id, v_req.work_date, 'day_off_notify', v_now_hhmm,
      CASE
        WHEN v_decision = 'approved' THEN
          format(
            E'✅ <b>%s so''rovingiz tasdiqlandi!</b>\n\n📅 Sana: <b>%s</b>\n🏷 Holat: <b>%s</b>\n👤 Tasdiqladi: <b>%s</b>%s\n\nShu kuni sizga keldi-ketdi eslatmalari yuborilmaydi. Yaxshi dam oling!',
            public.escape_tg_html(v_req.leave_kind), to_char(v_req.work_date, 'DD.MM.YYYY'),
            public.escape_tg_html(v_req.leave_kind), public.escape_tg_html(v_admin.full_name), v_note_line
          )
        ELSE
          format(
            E'❌ <b>%s so''rovingiz rad etildi</b>\n\n📅 Sana: <b>%s</b>\n👤 Ko''rib chiqdi: <b>%s</b>%s',
            public.escape_tg_html(v_req.leave_kind), to_char(v_req.work_date, 'DD.MM.YYYY'),
            public.escape_tg_html(v_admin.full_name), v_note_line
          )
      END,
      '📲 Davomat ilovasini ochish', v_s.webapp_url
    );
  END IF;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, v_req.user_id, 'day_off_requests', v_req.id::text, upper(v_decision),
    NULL, to_jsonb(v_req),
    format('%s (%s): %s', v_req.leave_kind, to_char(v_req.work_date, 'DD.MM.YYYY'), CASE WHEN v_decision = 'approved' THEN 'Tasdiqlandi' ELSE 'Rad etildi' END)
  );

  RETURN jsonb_build_object('ok', true, 'request', to_jsonb(v_req));
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_admin_announce_day_off(
  p_session_token text,
  p_from_date date,
  p_to_date date DEFAULT NULL,
  p_user_ids uuid[] DEFAULT NULL,
  p_leave_kind text DEFAULT 'Dam olish',
  p_reason text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users%ROWTYPE;
  v_s public.settings%ROWTYPE;
  v_from date;
  v_to date;
  v_days integer;
  v_kind text;
  v_reason text;
  v_date_label text;
  v_office_html text;
  v_now_hhmm text;
  v_all_staff boolean;
  v_d date;
  v_u record;
  v_users_count integer := 0;
  v_notified_count integer := 0;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_s FROM public.settings WHERE id = 1;
  v_now_hhmm := to_char(now() AT TIME ZONE coalesce(nullif(v_s.timezone, ''), 'Asia/Tashkent'), 'HH24:MI');

  IF p_from_date IS NULL THEN RAISE EXCEPTION 'Dam olish sanasini tanlang.'; END IF;
  v_from := p_from_date;
  v_to := coalesce(p_to_date, p_from_date);
  IF v_to < v_from THEN RAISE EXCEPTION 'Tugash sanasi boshlanish sanasidan oldin bo''lishi mumkin emas.'; END IF;

  v_days := (v_to - v_from) + 1;
  IF v_days > 31 THEN RAISE EXCEPTION 'Bir martada ko''pi bilan 31 kungacha e''lon qilish mumkin.'; END IF;

  v_d := v_from;
  WHILE v_d <= v_to LOOP
    PERFORM public.assert_date_unlocked(v_d);
    v_d := v_d + 1;
  END LOOP;

  v_kind := CASE WHEN trim(coalesce(p_leave_kind, '')) = 'Ruxsatli' THEN 'Ruxsatli' ELSE 'Dam olish' END;
  v_reason := coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Ma''muriyat tomonidan belgilangan dam olish kuni');
  v_all_staff := (p_user_ids IS NULL OR coalesce(cardinality(p_user_ids), 0) = 0);
  v_office_html := public.escape_tg_html(coalesce(nullif(v_s.office_name, ''), 'Ishxona'));

  v_date_label := CASE
    WHEN v_from = v_to THEN to_char(v_from, 'DD.MM.YYYY')
    ELSE to_char(v_from, 'DD.MM.YYYY') || ' – ' || to_char(v_to, 'DD.MM.YYYY') || ' (' || v_days::text || ' kun)'
  END;

  FOR v_u IN
    SELECT u.id, u.full_name, u.telegram_id
    FROM public.users u
    WHERE u.is_active = true AND u.employment_status = 'active' AND u.is_approved = true
      AND ((v_all_staff AND (v_s.reminder_include_admins OR u.role = 'employee')) OR (NOT v_all_staff AND u.id = ANY(p_user_ids)))
  LOOP
    v_users_count := v_users_count + 1;
    v_d := v_from;
    WHILE v_d <= v_to LOOP
      INSERT INTO public.day_off_requests (
        user_id, work_date, leave_kind, source, reason, status, admin_note, decided_by, decided_at, updated_at
      )
      VALUES (v_u.id, v_d, v_kind, 'admin_assigned', v_reason, 'approved', '', v_admin.id, now(), now())
      ON CONFLICT (user_id, work_date) DO UPDATE SET
        leave_kind = EXCLUDED.leave_kind,
        source = 'admin_assigned',
        reason = EXCLUDED.reason,
        status = 'approved',
        decided_by = v_admin.id,
        decided_at = now(),
        updated_at = now();

      PERFORM public.apply_day_off_to_attendance(v_u.id, v_d, v_kind, v_reason);
      v_d := v_d + 1;
    END LOOP;

    IF v_u.telegram_id IS NOT NULL THEN
      IF public.enqueue_telegram_message(
        v_u.id, v_u.telegram_id, v_from, 'day_off_notify', v_now_hhmm,
        format(
          E'🏖 <b>%s kuni e''loni!</b>\n\nAssalomu alaykum, <b>%s</b>!\n🏢 <b>%s</b> ma''muriyati xabarnomasi:\n\n📅 Sana: <b>%s</b>\n🏷 Holat: <b>%s</b>\n💬 Izoh: <i>%s</i>\n\nDavomat jurnalida avtomatik <b>«%s»</b> belgilandi va shu kuni keldi-ketdi eslatmalari yuborilmaydi. Maroqli dam oling! 🌟',
          public.escape_tg_html(v_kind), public.escape_tg_html(v_u.full_name), v_office_html,
          public.escape_tg_html(v_date_label), public.escape_tg_html(v_kind),
          public.escape_tg_html(v_reason), public.escape_tg_html(v_kind)
        ),
        '📲 Davomat jadvalini ko''rish', v_s.webapp_url
      ) IS NOT NULL THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END IF;
  END LOOP;

  PERFORM public.write_audit_log(
    v_admin.id, v_admin.full_name, NULL, 'day_off_requests', v_from::text, 'ANNOUNCE_DAY_OFF',
    NULL, jsonb_build_object('from_date', v_from, 'to_date', v_to, 'leave_kind', v_kind, 'users_count', v_users_count, 'notified_count', v_notified_count),
    format('%s e''lon qilindi (%s, %s xodim): %s', v_kind, v_date_label, v_users_count, v_reason)
  );

  RETURN jsonb_build_object('ok', true, 'users_count', v_users_count, 'days_count', v_days, 'notified_count', v_notified_count);
END;
$$;

-- ============================================================================
-- 7. RUXSATLAR (Grants — faqat ruxsat etilgan RPC funksiyalar) VA PG_CRON
-- ============================================================================

REVOKE ALL ON FUNCTION
  public.escape_tg_html(text),
  public.format_minutes_hhmm(integer),
  public.try_parse_jsonb(text),
  public.reconcile_telegram_reminder_statuses(),
  public.enqueue_telegram_message(uuid, bigint, date, text, text, text, text, text),
  public.dispatch_scheduled_telegram_reminders(),
  public.register_telegram_bot_webhook(),
  public.apply_day_off_to_attendance(uuid, date, text, text)
FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.url_decode_utf8(text),
  public.parse_hhmm_minutes(text, integer),
  public.calculate_distance_meters(double precision, double precision, double precision, double precision),
  public.get_server_now(),
  public.rpc_health_ping(),
  public.rpc_auth_status(),
  public.rpc_bootstrap_admin(uuid, text, bigint, text, text, text, text),
  public.rpc_auth_telegram_webapp(text),
  public.rpc_auth_telegram_pin(bigint, text),
  public.rpc_claim_invite_code(text, bigint, text, text, text),
  public.rpc_request_access(bigint, text, text, text, text),
  public.rpc_validate_session(text),
  public.rpc_logout(text),
  public.rpc_set_own_pin(text, text, text),
  public.rpc_get_workspace_data(text, date, date),
  public.rpc_employee_submit_check(text, text, text, double precision, double precision, text),
  public.rpc_employee_log_exit(text, text, text, uuid, text, double precision, double precision),
  public.rpc_admin_save_settings(text, jsonb),
  public.rpc_admin_save_user(text, jsonb),
  public.rpc_admin_delete_user(text, uuid),
  public.rpc_admin_generate_invite_code(text, uuid),
  public.rpc_admin_resolve_pending(text, uuid, text, uuid),
  public.rpc_admin_upsert_log(text, jsonb),
  public.rpc_admin_batch_upsert_logs(text, jsonb),
  public.rpc_admin_verify_selfie(text, uuid, text, text),
  public.rpc_admin_verify_exit_selfie(text, uuid, text, text),
  public.rpc_admin_delete_log(text, uuid, text),
  public.rpc_admin_save_shift_exit(text, jsonb),
  public.rpc_admin_delete_shift_exit(text, uuid, text),
  public.rpc_admin_save_task_reward(text, jsonb),
  public.rpc_admin_delete_task_reward(text, uuid, text),
  public.rpc_admin_save_adjustment(text, jsonb),
  public.rpc_admin_delete_adjustment(text, uuid, text),
  public.rpc_admin_set_period_status(text, text, text, text, jsonb),
  public.rpc_admin_test_telegram_reminder(text, text),
  public.rpc_telegram_bot_webhook(text, jsonb),
  public.rpc_employee_request_day_off(text, date, date, text, text),
  public.rpc_employee_cancel_day_off(text, uuid),
  public.rpc_admin_resolve_day_off(text, uuid, text, text),
  public.rpc_admin_announce_day_off(text, date, date, uuid[], text, text)
TO anon, authenticated;

SELECT cron.schedule(
  'davomat_daily_telegram_reminders',
  '* * * * *',
  $$SELECT public.dispatch_scheduled_telegram_reminders();$$
);

-- ============================================================================
-- 8. SUPABASE STORAGE: "selfies" BUCKET (Siqilgan JPEG selfilar, max 512 KB)
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'selfies',
  'selfies',
  true,
  524288,
  ARRAY['image/jpeg', 'image/webp', 'image/png']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 524288,
  allowed_mime_types = ARRAY['image/jpeg', 'image/webp', 'image/png'];

DROP POLICY IF EXISTS selfies_delete_policy ON storage.objects;
DROP POLICY IF EXISTS selfies_public_read_policy ON storage.objects;
DROP POLICY IF EXISTS selfies_upload_policy ON storage.objects;

CREATE POLICY selfies_public_read_policy ON storage.objects
  FOR SELECT TO public
  USING (bucket_id = 'selfies');

CREATE POLICY selfies_upload_policy ON storage.objects
  FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'selfies');
