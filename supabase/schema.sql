-- ============================================================================
-- Davomat Nazorati — Supabase (PostgreSQL + Telegram ID Auth + Storage) SQL
-- ============================================================================
-- Qanday ishga tushiriladi:
--   1. Supabase Dashboard (supabase.com/dashboard) -> loyihangizni oching.
--   2. Chap menyudan "SQL Editor" -> "+ New query" tugmasini bosing.
--   3. Ushbu fayl ichidagi BARCHA kodni nusxalab joylashtiring va "Run" bosing.
--
-- Eslatma: Skript to'liq idempotent — yangi bazada ham, oldingi versiya
-- o'rnatilgan bazada ham ma'lumotlarni buzmasdan xavfsiz ishlaydi.
-- ============================================================================

-- 1. Kriptografiya kengaytmasi (HMAC-SHA256, bcrypt PIN hash, 256-bit token)
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ============================================================================
-- 2. JADVALLAR (Tables)
-- ============================================================================

-- 2.1. Maxfiy kalitlar jadvali (Telegram Bot Token shu yerda xavfsiz saqlanadi)
CREATE TABLE IF NOT EXISTS public.app_secrets (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  telegram_bot_token text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.app_secrets (id, telegram_bot_token)
VALUES (1, '')
ON CONFLICT (id) DO NOTHING;

-- 2.2. Tizim sozlamalari (ish vaqti, vaqt zonasi, GPS geofencing, admin ID'lar)
CREATE TABLE IF NOT EXISTS public.settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  work_start text NOT NULL DEFAULT '08:45',
  work_end text NOT NULL DEFAULT '18:30',
  timezone text NOT NULL DEFAULT 'Asia/Tashkent',
  office_name text NOT NULL DEFAULT 'Asosiy ishxona',
  office_lat double precision NOT NULL DEFAULT 41.311081,
  office_lng double precision NOT NULL DEFAULT 69.240562,
  geofence_radius_m integer NOT NULL DEFAULT 100 CHECK (geofence_radius_m >= 10 AND geofence_radius_m <= 50000),
  require_gps boolean NOT NULL DEFAULT false,
  auto_approve_users boolean NOT NULL DEFAULT false,
  admin_telegram_ids bigint[] NOT NULL DEFAULT '{}'::bigint[],
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.settings (
  id, work_start, work_end, timezone, office_name, office_lat, office_lng,
  geofence_radius_m, require_gps, auto_approve_users, admin_telegram_ids
)
VALUES (
  1, '08:45', '18:30', 'Asia/Tashkent', 'Asosiy ishxona', 41.311081, 69.240562,
  100, false, false, '{}'::bigint[]
)
ON CONFLICT (id) DO NOTHING;

-- 2.3. Foydalanuvchilar (Xodimlar va Administratorlar — Telegram ID RBAC)
CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_id bigint UNIQUE,
  telegram_username text,
  telegram_photo_url text NOT NULL DEFAULT '',
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'employee' CHECK (role IN ('admin', 'employee')),
  pin_hash text,
  invite_code text,
  invite_expires_at timestamptz,
  failed_pin_attempts integer NOT NULL DEFAULT 0,
  pin_locked_until timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  is_approved boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

-- Oldingi versiyadan migratsiya uchun yangi ustunlarni xavfsiz qo'shish
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS telegram_photo_url text NOT NULL DEFAULT '';
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS pin_hash text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS invite_code text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS invite_expires_at timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS failed_pin_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS pin_locked_until timestamptz;

CREATE INDEX IF NOT EXISTS idx_users_telegram_id ON public.users (telegram_id);
CREATE INDEX IF NOT EXISTS idx_users_role_active ON public.users (role, is_active);
CREATE INDEX IF NOT EXISTS idx_users_invite_code ON public.users (invite_code) WHERE invite_code IS NOT NULL;

-- Boshlang'ich 13 nafar jamoa a'zosini kiritish (faqat jadval bo'sh bo'lganda)
INSERT INTO public.users (full_name, role, is_active, is_approved)
SELECT seed.full_name, seed.role, true, true
FROM (
  VALUES
    ('Otabek',    'admin'),
    ('Azizbek',   'employee'),
    ('Ahrorbek',  'employee'),
    ('Ğofurjon',  'employee'),
    ('Oybek',     'employee'),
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

-- 2.4. Sessiyalar jadvali (CORS muammosiz kriptografik token avtorizatsiyasi)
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

-- 2.5. Kunlik davomat, selfi, GPS/geofencing va jarima/jazo jadvali
CREATE TABLE IF NOT EXISTS public.attendance_logs (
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

  -- Admin tekshiruvi (Selfi tasdiqlash / rad etish)
  verification_status text NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'approved', 'rejected', 'admin_entry')),
  verified_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  rejection_reason text NOT NULL DEFAULT '',

  -- Izoh va Jarima / Jazo nazorati
  note text NOT NULL DEFAULT '',
  penalty_status text NOT NULL DEFAULT 'Yo''q'
    CHECK (penalty_status IN ('Yo''q', 'Jarimaga tushdi', 'Qarz')),
  penalty_reason text NOT NULL DEFAULT '',
  punishment_status text NOT NULL DEFAULT 'Talab etilmaydi'
    CHECK (punishment_status IN ('Talab etilmaydi', 'O''tamagan', 'O''tadi')),
  extra_note text NOT NULL DEFAULT '',

  -- O'sha kundagi rejadagi ish vaqti
  scheduled_start text NOT NULL DEFAULT '08:45',
  scheduled_end text NOT NULL DEFAULT '18:30',

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT attendance_logs_user_date_uniq UNIQUE (user_id, work_date)
);

ALTER TABLE public.attendance_logs ADD COLUMN IF NOT EXISTS early_arrival_minutes integer NOT NULL DEFAULT 0 CHECK (early_arrival_minutes >= 0);
ALTER TABLE public.attendance_logs ADD COLUMN IF NOT EXISTS late_departure_minutes integer NOT NULL DEFAULT 0 CHECK (late_departure_minutes >= 0);

CREATE INDEX IF NOT EXISTS idx_attendance_work_date ON public.attendance_logs (work_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_user_date ON public.attendance_logs (user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_verification ON public.attendance_logs (verification_status);

-- ============================================================================
-- 3. JADVALLARNI TO'LIQ HIMOYALASH (RLS + To'g'ridan-to'g'ri kirishni yopish)
--    Barcha amallar faqat sessiya tokenini tekshiruvchi RPC orqali bajariladi.
-- ============================================================================

ALTER TABLE public.app_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_logs ENABLE ROW LEVEL SECURITY;

-- Oldingi versiyadan qolgan ochiq siyosat va funksiyalarni tozalash
DROP POLICY IF EXISTS settings_select_policy ON public.settings;
DROP POLICY IF EXISTS settings_admin_update_policy ON public.settings;
DROP POLICY IF EXISTS settings_admin_insert_policy ON public.settings;
DROP POLICY IF EXISTS users_select_policy ON public.users;
DROP POLICY IF EXISTS users_admin_insert_policy ON public.users;
DROP POLICY IF EXISTS users_admin_update_policy ON public.users;
DROP POLICY IF EXISTS users_admin_delete_policy ON public.users;
DROP POLICY IF EXISTS attendance_select_policy ON public.attendance_logs;
DROP POLICY IF EXISTS attendance_admin_insert_policy ON public.attendance_logs;
DROP POLICY IF EXISTS attendance_admin_update_policy ON public.attendance_logs;
DROP POLICY IF EXISTS attendance_admin_delete_policy ON public.attendance_logs;

DROP FUNCTION IF EXISTS public.sync_telegram_user(text, text, text, boolean);
DROP FUNCTION IF EXISTS public.employee_submit_check(text, text, double precision, double precision, text);
DROP FUNCTION IF EXISTS public.current_telegram_id();
DROP FUNCTION IF EXISTS public.is_admin();

REVOKE ALL ON TABLE
  public.app_secrets,
  public.app_sessions,
  public.settings,
  public.users,
  public.attendance_logs
FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. ICHKI YORDAMCHI FUNKSIYALAR
-- ============================================================================

-- 4.1. URL percent-encodingni UTF-8 matnga aylantirish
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

-- 4.2. HH:MM matnini daqiqaga aylantirish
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

-- 4.3. Haversine formulasi: ikki GPS koordinata orasidagi masofa (metrda)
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

-- 4.4. Foydalanuvchi obyektidan maxfiy ustunlarni (pin_hash va h.k.) olib tashlash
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
    'has_pin', (p_user.pin_hash IS NOT NULL AND p_user.pin_hash <> ''),
    'is_active', p_user.is_active,
    'is_approved', p_user.is_approved,
    'created_at', p_user.created_at,
    'last_login_at', p_user.last_login_at,
    'invite_code', CASE WHEN v_has_valid_code THEN p_user.invite_code ELSE NULL END,
    'invite_expires_at', CASE WHEN v_has_valid_code THEN p_user.invite_expires_at ELSE NULL END
  );
END;
$$;

-- 4.5. Server vaqtini olish (sozlamadagi timezone bo'yicha)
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
    v_s.work_start := '08:45';
    v_s.work_end := '18:30';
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

-- 4.6. Telegram WebApp initData satrini tekshirish (HMAC-SHA256 + muddati)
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
    -- Kriptografik HMAC-SHA256 tekshiruvi (Telegram rasmiy spetsifikatsiyasi)
    v_secret_key := hmac(convert_to(v_bot_token, 'UTF8'), convert_to('WebAppData', 'UTF8'), 'sha256');
    v_calc_hash := encode(hmac(convert_to(v_data_check, 'UTF8'), v_secret_key, 'sha256'), 'hex');

    IF lower(v_calc_hash) <> lower(v_hash) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Telegram kriptografik imzosi (HMAC) mos kelmadi. Bot Token shu botga tegishli ekanini tekshiring.'
      );
    END IF;

    -- 48 soatdan eski initData qabul qilinmaydi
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

-- 4.7. Foydalanuvchiga yangi 256-bit sessiya tokenini yaratish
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

-- 4.8. Sessiya tokenini tekshirish va joriy foydalanuvchini qaytarish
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

  IF NOT FOUND OR NOT v_user.is_active OR NOT v_user.is_approved THEN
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

-- Ichki funksiyalarni tashqi chaqiruvdan yopish
REVOKE ALL ON FUNCTION
  public.sanitize_user_json(public.users, boolean),
  public.verify_telegram_init_data(text, text),
  public.issue_user_session(uuid, bigint, text),
  public.require_session_user(text, boolean)
FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. TELEGRAM ID AVTORIZATSIYA RPC FUNKSIYALARI
-- ============================================================================

-- 5.1. Tizim va avtorizatsiya holatini tekshirish (ochish paytida chaqiriladi)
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

  -- Agar birorta ham admin hali Telegram ID bog'lamagan bo'lsa, birinchi admin
  -- o'z profilini tanlashi uchun ro'yxat qaytariladi
  IF NOT v_has_linked_admin THEN
    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', u.id,
          'full_name', u.full_name,
          'role', u.role
        )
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
    'has_linked_admin', v_has_linked_admin,
    'bot_token_configured', (coalesce(v_bot_token, '') <> ''),
    'server_now', public.get_server_now(),
    'office_name', coalesce(v_settings.office_name, 'Asosiy ishxona'),
    'work_start', coalesce(v_settings.work_start, '08:45'),
    'work_end', coalesce(v_settings.work_end, '18:30'),
    'geofence_radius_m', coalesce(v_settings.geofence_radius_m, 100),
    'bootstrap_candidates', v_candidates
  );
END;
$$;

-- 5.2. Birinchi Administratorni faollashtirish (faqat bazada admin bog'lanmagan bo'lsa ishlaydi)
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
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID raqamingizni to''g''ri kiriting (masalan: 123456789).');
  END IF;

  IF char_length(v_clean_pin) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Veb-brauzerdan ham kira olish uchun kamida 4 belgili PIN yoki parol o''rnating.');
  END IF;

  IF v_clean_token <> '' THEN
    IF v_clean_token !~ '^\d+:[A-Za-z0-9_-]{20,}$' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Bot Token formati noto''g''ri. @BotFather bergan 123456:ABC-DEF... ko''rinishidagi tokenni kiriting (yoki bo''sh qoldiring).'
      );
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
    SET telegram_bot_token = v_clean_token,
        updated_at = now()
    WHERE id = 1;
  END IF;

  -- Agar shu telegram_id bilan tasdiqlanmagan vaqtinchalik yozuv bo'lsa va boshqa profil tanlansa, uni tozalash
  IF p_user_id IS NOT NULL THEN
    DELETE FROM public.users
    WHERE telegram_id = p_telegram_id AND id <> p_user_id;

    UPDATE public.users
    SET telegram_id = p_telegram_id,
        telegram_username = coalesce(v_clean_username, telegram_username),
        full_name = CASE WHEN v_clean_name <> '' THEN v_clean_name ELSE full_name END,
        role = 'admin',
        pin_hash = crypt(v_clean_pin, gen_salt('bf', 8)),
        is_active = true,
        is_approved = true,
        invite_code = NULL,
        invite_expires_at = NULL
    WHERE id = p_user_id
    RETURNING * INTO v_user;
  END IF;

  IF v_user.id IS NULL THEN
    IF v_clean_name = '' THEN
      v_clean_name := coalesce(v_clean_username, 'Admin ' || p_telegram_id::text);
    END IF;

    INSERT INTO public.users (
      telegram_id, telegram_username, full_name, role, pin_hash, is_active, is_approved
    )
    VALUES (
      p_telegram_id, v_clean_username, v_clean_name, 'admin',
      crypt(v_clean_pin, gen_salt('bf', 8)), true, true
    )
    ON CONFLICT (telegram_id) DO UPDATE SET
      telegram_username = coalesce(EXCLUDED.telegram_username, public.users.telegram_username),
      full_name = EXCLUDED.full_name,
      role = 'admin',
      pin_hash = EXCLUDED.pin_hash,
      is_active = true,
      is_approved = true
    RETURNING * INTO v_user;
  END IF;

  UPDATE public.settings
  SET admin_telegram_ids = (
        SELECT array_agg(DISTINCT x)
        FROM unnest( array_append(coalesce(admin_telegram_ids, '{}'::bigint[]), p_telegram_id) ) AS x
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
    'settings', to_jsonb(v_settings),
    'bot_token_configured', v_bot_configured,
    'server_now', public.get_server_now()
  );
END;
$$;

-- 5.3. Telegram Mini App orqali avtomatik kirish (initData + Telegram ID)
CREATE OR REPLACE FUNCTION public.rpc_auth_telegram_webapp(p_init_data text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_verify jsonb;
  v_tg_id bigint;
  v_first text;
  v_last text;
  v_username text;
  v_photo text;
  v_full_name text;
  v_settings public.settings%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_has_linked_admin boolean;
  v_is_cfg_admin boolean;
  v_candidates jsonb;
  v_token text;
  v_bot_configured boolean;
BEGIN
  v_verify := public.verify_telegram_init_data(p_init_data, NULL);
  IF NOT coalesce((v_verify->>'ok')::boolean, false) THEN
    RETURN v_verify;
  END IF;

  v_tg_id := (v_verify->>'telegram_id')::bigint;
  v_first := coalesce(v_verify->>'first_name', '');
  v_last := coalesce(v_verify->>'last_name', '');
  v_username := nullif(coalesce(v_verify->>'username', ''), '');
  v_photo := coalesce(v_verify->>'photo_url', '');
  v_full_name := trim(concat_ws(' ', nullif(v_first, ''), nullif(v_last, '')));
  IF v_full_name = '' THEN
    v_full_name := coalesce(v_username, 'Xodim ' || v_tg_id::text);
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  v_is_cfg_admin := (v_tg_id = ANY(coalesce(v_settings.admin_telegram_ids, '{}'::bigint[])));

  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  -- 1) Mavjud telegram_id bo'yicha qidirish
  SELECT * INTO v_user FROM public.users WHERE telegram_id = v_tg_id LIMIT 1;

  -- 2) Agar topilmasa va admin oldindan @username yozib qo'ygan bo'lsa, avtomatik ulash
  IF NOT FOUND AND v_username IS NOT NULL THEN
    SELECT * INTO v_user
    FROM public.users
    WHERE telegram_id IS NULL
      AND is_active = true
      AND lower(ltrim(coalesce(telegram_username, ''), '@')) = lower(v_username)
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.users
      SET telegram_id = v_tg_id,
          telegram_username = v_username,
          telegram_photo_url = CASE WHEN v_photo <> '' THEN v_photo ELSE telegram_photo_url END,
          is_approved = true,
          invite_code = NULL,
          invite_expires_at = NULL
      WHERE id = v_user.id
      RETURNING * INTO v_user;
    END IF;
  END IF;

  -- 3) Agar bazada hali birorta ham admin ulanmagan bo'lsa — Birinchi Admin oynasini ko'rsatish
  IF v_user.id IS NULL AND NOT v_is_cfg_admin THEN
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
        'hmac_verified', coalesce((v_verify->>'hmac_verified')::boolean, false),
        'bot_token_configured', v_bot_configured,
        'telegram_user', jsonb_build_object(
          'telegram_id', v_tg_id,
          'full_name', v_full_name,
          'username', coalesce(v_username, ''),
          'photo_url', v_photo
        ),
        'bootstrap_candidates', v_candidates,
        'server_now', public.get_server_now()
      );
    END IF;
  END IF;

  -- 4) Agar settings.admin_telegram_ids ichida bo'lsa yoki auto_approve yoqilgan bo'lsa
  IF v_user.id IS NULL AND (v_is_cfg_admin OR coalesce(v_settings.auto_approve_users, false)) THEN
    INSERT INTO public.users (
      telegram_id, telegram_username, telegram_photo_url, full_name, role, is_active, is_approved
    )
    VALUES (
      v_tg_id, v_username, v_photo, v_full_name,
      CASE WHEN v_is_cfg_admin THEN 'admin' ELSE 'employee' END,
      true, true
    )
    RETURNING * INTO v_user;
  END IF;

  -- 5) Hali ham ro'yxatda yo'q bo'lsa — 6-xonali kod kiritish yoki so'rov yuborish ekrani
  IF v_user.id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'unregistered',
      'hmac_verified', coalesce((v_verify->>'hmac_verified')::boolean, false),
      'telegram_user', jsonb_build_object(
        'telegram_id', v_tg_id,
        'full_name', v_full_name,
        'username', coalesce(v_username, ''),
        'photo_url', v_photo
      ),
      'server_now', public.get_server_now()
    );
  END IF;

  -- 6) Faol emas yoki tasdiqlash kutilmoqda
  IF NOT v_user.is_active THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 'deactivated',
      'error', 'Sizning hisobingiz faolsizlantirilgan. Administratorga murojaat qiling.'
    );
  END IF;

  IF NOT v_user.is_approved AND NOT v_is_cfg_admin THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'pending_approval',
      'telegram_user', jsonb_build_object(
        'telegram_id', v_tg_id,
        'full_name', v_user.full_name,
        'username', coalesce(v_username, v_user.telegram_username, '')
      ),
      'server_now', public.get_server_now()
    );
  END IF;

  -- 7) Tasdiqlangan foydalanuvchi — profil ma'lumotlarini yangilash va sessiya berish
  UPDATE public.users
  SET telegram_username = coalesce(v_username, telegram_username),
      telegram_photo_url = CASE WHEN v_photo <> '' THEN v_photo ELSE telegram_photo_url END,
      role = CASE WHEN v_is_cfg_admin THEN 'admin' ELSE role END,
      is_approved = CASE WHEN v_is_cfg_admin THEN true ELSE is_approved END
  WHERE id = v_user.id
  RETURNING * INTO v_user;

  v_token := public.issue_user_session(v_user.id, v_user.telegram_id, 'telegram_webapp');

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'hmac_verified', coalesce((v_verify->>'hmac_verified')::boolean, false),
    'bot_token_configured', v_bot_configured,
    'session_token', v_token,
    'user', public.sanitize_user_json(v_user, v_user.role = 'admin'),
    'settings', to_jsonb(v_settings),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 5.4. Telegram ID + PIN / Parol orqali kirish (Veb-brauzer va qo'shimcha kirish uchun)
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
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_user public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_attempts integer;
  v_token text;
  v_bot_configured boolean;
BEGIN
  IF p_telegram_id IS NULL OR p_telegram_id <= 0 OR v_clean_pin = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID va PIN-parolni kiriting.');
  END IF;

  SELECT * INTO v_user FROM public.users WHERE telegram_id = p_telegram_id LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Ushbu Telegram ID tizimda topilmadi. Avval Telegram bot orqali kiring yoki 6-xonali bog''lash kodidan foydalaning.'
    );
  END IF;

  IF v_user.pin_locked_until IS NOT NULL AND v_user.pin_locked_until > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Ko''p marta xato PIN kiritildi. 5 daqiqadan keyin qayta urinib ko''ring yoki Telegram bot ichidan kiring.'
    );
  END IF;

  IF NOT v_user.is_active THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Hisobingiz faol emas. Administratorga murojaat qiling.');
  END IF;

  IF NOT v_user.is_approved THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 'pending_approval',
      'error', 'So''rovingiz hali administrator tomonidan tasdiqlanmagan.'
    );
  END IF;

  IF coalesce(v_user.pin_hash, '') = '' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Ushbu profilga hali PIN-parol o''rnatilmagan. Ilovani Telegram ichidan ochib "Profil -> PIN o''rnatish" bo''limida PIN yarating yoki administratordan so''rang.'
    );
  END IF;

  IF v_user.pin_hash <> crypt(v_clean_pin, v_user.pin_hash) THEN
    v_attempts := coalesce(v_user.failed_pin_attempts, 0) + 1;
    UPDATE public.users
    SET failed_pin_attempts = v_attempts,
        pin_locked_until = CASE WHEN v_attempts >= 5 THEN now() + interval '5 minutes' ELSE NULL END
    WHERE id = v_user.id;

    RETURN jsonb_build_object(
      'ok', false,
      'error', CASE
        WHEN v_attempts >= 5 THEN '5 marta xato PIN kiritildi. Hisob 5 daqiqaga vaqtincha bloklandi.'
        ELSE 'Telegram ID yoki PIN-parol noto''g''ri.'
      END
    );
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  v_token := public.issue_user_session(v_user.id, v_user.telegram_id, 'telegram_pin');

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'bot_token_configured', v_bot_configured,
    'session_token', v_token,
    'user', public.sanitize_user_json(v_user, v_user.role = 'admin'),
    'settings', to_jsonb(v_settings),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 5.5. 6-xonali bog'lash kodi orqali xodim profilini Telegram ID ga biriktirish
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
  v_code text := regexp_replace(coalesce(p_invite_code, ''), '\D', '', 'g');
  v_clean_pin text := trim(coalesce(p_pin, ''));
  v_clean_username text := nullif(ltrim(trim(coalesce(p_username, '')), '@'), '');
  v_verify jsonb;
  v_existing public.users%ROWTYPE;
  v_target public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_token text;
  v_bot_configured boolean;
BEGIN
  IF char_length(v_code) <> 6 THEN
    RETURN jsonb_build_object('ok', false, 'error', '6 xonali bog''lash kodini to''liq kiriting.');
  END IF;

  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID raqamingizni kiriting.');
  END IF;

  IF v_clean_pin <> '' AND char_length(v_clean_pin) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PIN-parol kamida 4 belgidan iborat bo''lishi kerak.');
  END IF;

  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  IF v_bot_configured AND trim(coalesce(p_init_data, '')) <> '' THEN
    v_verify := public.verify_telegram_init_data(p_init_data, NULL);
    IF NOT coalesce((v_verify->>'ok')::boolean, false) THEN
      RETURN v_verify;
    END IF;
    IF (v_verify->>'telegram_id')::bigint <> p_telegram_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID joriy Telegram hisobingizga mos kelmadi.');
    END IF;
  END IF;

  SELECT * INTO v_target
  FROM public.users
  WHERE invite_code = v_code
    AND invite_expires_at IS NOT NULL
    AND invite_expires_at > now()
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Bog''lash kodi noto''g''ri yoki muddati tugagan. Administratordan yangi kod oling.');
  END IF;

  SELECT * INTO v_existing
  FROM public.users
  WHERE telegram_id = p_telegram_id AND id <> v_target.id
  LIMIT 1;

  IF FOUND THEN
    IF v_existing.is_approved THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', format('Ushbu Telegram ID allaqachon "%s" profiliga biriktirilgan.', v_existing.full_name)
      );
    ELSE
      -- Oldin yuborilgan tasdiqlanmagan so'rov yozuvini o'chirib, haqiqiy xodim qatoriga ulaymiz
      DELETE FROM public.users WHERE id = v_existing.id;
    END IF;
  END IF;

  UPDATE public.users
  SET telegram_id = p_telegram_id,
      telegram_username = coalesce(v_clean_username, telegram_username),
      pin_hash = CASE
        WHEN v_clean_pin <> '' THEN crypt(v_clean_pin, gen_salt('bf', 8))
        ELSE pin_hash
      END,
      invite_code = NULL,
      invite_expires_at = NULL,
      is_active = true,
      is_approved = true
  WHERE id = v_target.id
  RETURNING * INTO v_target;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  v_token := public.issue_user_session(v_target.id, v_target.telegram_id, 'invite_code');

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'bot_token_configured', v_bot_configured,
    'session_token', v_token,
    'user', public.sanitize_user_json(v_target, v_target.role = 'admin'),
    'settings', to_jsonb(v_settings),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 5.6. Kod bo'lmaganda Administratorga qo'shilish so'rovini yuborish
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
  v_verify jsonb;
  v_existing public.users%ROWTYPE;
  v_bot_configured boolean;
BEGIN
  IF p_telegram_id IS NULL OR p_telegram_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID raqamingizni kiriting.');
  END IF;

  IF char_length(v_clean_name) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Ismingizni to''liq kiriting.');
  END IF;

  IF v_clean_pin <> '' AND char_length(v_clean_pin) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PIN-parol kamida 4 belgidan iborat bo''lishi kerak.');
  END IF;

  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  IF v_bot_configured AND trim(coalesce(p_init_data, '')) <> '' THEN
    v_verify := public.verify_telegram_init_data(p_init_data, NULL);
    IF NOT coalesce((v_verify->>'ok')::boolean, false) THEN
      RETURN v_verify;
    END IF;
    IF (v_verify->>'telegram_id')::bigint <> p_telegram_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Telegram ID joriy Telegram hisobingizga mos kelmadi.');
    END IF;
  END IF;

  SELECT * INTO v_existing FROM public.users WHERE telegram_id = p_telegram_id LIMIT 1;

  IF FOUND THEN
    IF v_existing.is_approved AND v_existing.is_active THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'Ushbu Telegram ID allaqachon tasdiqlangan. Tizimga kirish bo''limidan foydalaning.'
      );
    END IF;

    UPDATE public.users
    SET full_name = v_clean_name,
        telegram_username = coalesce(v_clean_username, telegram_username),
        pin_hash = CASE
          WHEN v_clean_pin <> '' THEN crypt(v_clean_pin, gen_salt('bf', 8))
          ELSE pin_hash
        END
    WHERE id = v_existing.id;
  ELSE
    INSERT INTO public.users (
      telegram_id, telegram_username, full_name, role, pin_hash, is_active, is_approved
    )
    VALUES (
      p_telegram_id,
      v_clean_username,
      v_clean_name,
      'employee',
      CASE WHEN v_clean_pin <> '' THEN crypt(v_clean_pin, gen_salt('bf', 8)) ELSE NULL END,
      true,
      false
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'pending_approval',
    'telegram_user', jsonb_build_object(
      'telegram_id', p_telegram_id,
      'full_name', v_clean_name,
      'username', coalesce(v_clean_username, '')
    ),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 5.7. Saqlangan sessiya tokenini tekshirish
CREATE OR REPLACE FUNCTION public.rpc_validate_session(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_settings public.settings%ROWTYPE;
  v_bot_configured boolean;
BEGIN
  BEGIN
    v_user := public.require_session_user(p_session_token, false);
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('ok', false, 'status', 'expired');
  END;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'authenticated',
    'bot_token_configured', v_bot_configured,
    'user', public.sanitize_user_json(v_user, v_user.role = 'admin'),
    'settings', to_jsonb(v_settings),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 5.8. Tizimdan chiqish (sessiyani bekor qilish)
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
    UPDATE public.app_sessions
    SET revoked_at = now()
    WHERE token_hash = v_hash AND revoked_at IS NULL;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 5.9. O'z PIN-parolini o'rnatish yoki almashtirish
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
  v_clean_new text := trim(coalesce(p_new_pin, ''));
  v_clean_cur text := trim(coalesce(p_current_pin, ''));
  v_hash text;
  v_auth_method text;
BEGIN
  v_user := public.require_session_user(p_session_token, false);

  IF char_length(v_clean_new) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Yangi PIN-parol kamida 4 belgidan iborat bo''lishi kerak.');
  END IF;

  v_hash := encode(digest(convert_to(trim(p_session_token), 'UTF8'), 'sha256'), 'hex');
  SELECT auth_method INTO v_auth_method FROM public.app_sessions WHERE token_hash = v_hash LIMIT 1;

  -- Agar foydalanuvchi veb-brauzerda PIN bilan kirgan bo'lsa va eski PIN mavjud bo'lsa, joriy PIN so'raladi
  IF coalesce(v_user.pin_hash, '') <> '' AND coalesce(v_auth_method, '') = 'telegram_pin' THEN
    IF v_clean_cur = '' OR v_user.pin_hash <> crypt(v_clean_cur, v_user.pin_hash) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Joriy PIN-parol noto''g''ri kiritildi.');
    END IF;
  END IF;

  UPDATE public.users
  SET pin_hash = crypt(v_clean_new, gen_salt('bf', 8)),
      failed_pin_attempts = 0,
      pin_locked_until = NULL
  WHERE id = v_user.id
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'ok', true,
    'user', public.sanitize_user_json(v_user, v_user.role = 'admin')
  );
END;
$$;

-- ============================================================================
-- 6. ISHCHI MA'LUMOTLAR, SELFI DAVOMAT VA ADMIN BOSHQARUV RPC FUNKSIYALARI
-- ============================================================================

-- 6.1. Foydalanuvchi roliga mos barcha ma'lumotlarni bitta so'rovda yuklash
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
  v_users jsonb;
  v_logs jsonb;
BEGIN
  v_me := public.require_session_user(p_session_token, false);
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  IF v_me.role = 'admin' THEN
    SELECT coalesce(
      jsonb_agg(public.sanitize_user_json(u, true) ORDER BY u.is_approved ASC, u.created_at ASC),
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
    WHERE (p_from_date IS NULL OR l.work_date >= p_from_date)
      AND (p_to_date IS NULL OR l.work_date <= p_to_date);
  ELSE
    v_users := jsonb_build_array(public.sanitize_user_json(v_me, false));

    SELECT coalesce(
      jsonb_agg(to_jsonb(l) ORDER BY l.work_date DESC, l.updated_at DESC),
      '[]'::jsonb
    )
    INTO v_logs
    FROM public.attendance_logs l
    WHERE l.user_id = v_me.id
      AND (p_from_date IS NULL OR l.work_date >= p_from_date)
      AND (p_to_date IS NULL OR l.work_date <= p_to_date);
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'server_now', public.get_server_now(),
    'bot_token_configured', v_bot_configured,
    'settings', to_jsonb(v_settings),
    'me', public.sanitize_user_json(v_me, v_me.role = 'admin'),
    'users', v_users,
    'logs', v_logs
  );
END;
$$;

-- 6.2. Xodimning "Keldim (Selfi)" va "Ketdim (Selfi)" yuborishi (Server vaqti + GPS)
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
  v_local timestamp;
  v_work_date date;
  v_local_time text;
  v_now_min integer;
  v_start_min integer;
  v_end_min integer;
  v_late_min integer := 0;
  v_early_arr_min integer := 0;
  v_early_min integer := 0;
  v_late_dep_min integer := 0;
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
  v_now_min := extract(hour FROM v_local)::integer * 60 + extract(minute FROM v_local)::integer;

  v_start_min := coalesce(public.parse_hhmm_minutes(v_settings.work_start, 525), 525);
  v_end_min := coalesce(public.parse_hhmm_minutes(v_settings.work_end, 1110), 1110);

  IF p_lat IS NOT NULL AND p_lng IS NOT NULL THEN
    v_distance := public.calculate_distance_meters(p_lat, p_lng, v_settings.office_lat, v_settings.office_lng);
  END IF;

  SELECT * INTO v_existing
  FROM public.attendance_logs
  WHERE user_id = v_user.id AND work_date = v_work_date
  LIMIT 1;

  IF p_action = 'check_in' THEN
    IF v_existing.id IS NOT NULL AND v_existing.check_in_at IS NOT NULL THEN
      RAISE EXCEPTION 'Bugun kelish allaqachon qayd etilgan (%).', v_existing.arrival_time;
    END IF;

    v_late_min := greatest(0, v_now_min - v_start_min);
    v_early_arr_min := greatest(0, v_start_min - v_now_min);

    v_merged_note := CASE
      WHEN v_clean_note = '' THEN coalesce(v_existing.note, '')
      WHEN coalesce(v_existing.note, '') = '' THEN v_clean_note
      ELSE v_existing.note || ' | Kelish: ' || v_clean_note
    END;

    INSERT INTO public.attendance_logs (
      user_id, work_date, status,
      check_in_at, arrival_time, arrival_status, late_minutes, early_arrival_minutes,
      check_in_selfie_url, lat, lng, distance_meters, check_in_note,
      verification_status, rejection_reason, note,
      scheduled_start, scheduled_end, updated_at
    )
    VALUES (
      v_user.id, v_work_date, 'Ishda',
      now(), v_local_time,
      CASE
        WHEN v_late_min > 0 THEN 'Kech qoldi'
        WHEN v_early_arr_min > 0 THEN 'Erta keldi'
        ELSE 'Vaqtida'
      END,
      v_late_min, v_early_arr_min,
      p_selfie_url, p_lat, p_lng, v_distance, v_clean_note,
      'pending', '', v_merged_note,
      v_settings.work_start, v_settings.work_end, now()
    )
    ON CONFLICT (user_id, work_date) DO UPDATE SET
      status = 'Ishda',
      check_in_at = now(),
      arrival_time = EXCLUDED.arrival_time,
      arrival_status = EXCLUDED.arrival_status,
      late_minutes = EXCLUDED.late_minutes,
      early_arrival_minutes = EXCLUDED.early_arrival_minutes,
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
      updated_at = now()
    RETURNING * INTO v_result;
  ELSE
    IF v_existing.id IS NULL OR (v_existing.check_in_at IS NULL AND coalesce(v_existing.arrival_time, '') = '') THEN
      RAISE EXCEPTION 'Avval "Keldim (Selfi)" tugmasi orqali kelishni qayd eting.';
    END IF;

    IF v_existing.check_out_at IS NOT NULL THEN
      RAISE EXCEPTION 'Bugun ketish allaqachon qayd etilgan (%).', v_existing.departure_time;
    END IF;

    v_end_min := coalesce(public.parse_hhmm_minutes(v_existing.scheduled_end, NULL), v_end_min);
    v_early_min := greatest(0, v_end_min - v_now_min);
    v_late_dep_min := greatest(0, v_now_min - v_end_min);

    v_merged_note := CASE
      WHEN v_clean_note = '' THEN coalesce(v_existing.note, '')
      WHEN coalesce(v_existing.note, '') = '' THEN 'Ketish: ' || v_clean_note
      ELSE v_existing.note || ' | Ketish: ' || v_clean_note
    END;

    UPDATE public.attendance_logs
    SET check_out_at = now(),
        departure_time = v_local_time,
        departure_status = CASE
          WHEN v_early_min > 0 THEN 'Erta ketdi'
          WHEN v_late_dep_min > 0 THEN 'Kech ketdi'
          ELSE 'Vaqtida'
        END,
        early_minutes = v_early_min,
        late_departure_minutes = v_late_dep_min,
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
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'log', to_jsonb(v_result),
    'server_now', public.get_server_now()
  );
END;
$$;

-- 6.3. Admin: Sozlamalar, ish vaqti, GPS va Telegram Bot Tokenni saqlash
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
  v_settings public.settings%ROWTYPE;
  v_new_token text;
  v_bot_configured boolean;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  IF p_patch ? 'telegram_bot_token' THEN
    v_new_token := trim(coalesce(p_patch->>'telegram_bot_token', ''));
    IF v_new_token <> '' AND v_new_token !~ '^\d+:[A-Za-z0-9_-]{20,}$' THEN
      RAISE EXCEPTION 'Bot Token formati noto''g''ri. @BotFather bergan 123456:ABC-DEF... ko''rinishidagi tokenni kiriting.';
    END IF;
    UPDATE public.app_secrets
    SET telegram_bot_token = v_new_token,
        updated_at = now()
    WHERE id = 1;
  END IF;

  UPDATE public.settings
  SET work_start = CASE
        WHEN p_patch ? 'work_start' AND public.parse_hhmm_minutes(p_patch->>'work_start') IS NOT NULL
        THEN trim(p_patch->>'work_start')
        ELSE work_start
      END,
      work_end = CASE
        WHEN p_patch ? 'work_end' AND public.parse_hhmm_minutes(p_patch->>'work_end') IS NOT NULL
        THEN trim(p_patch->>'work_end')
        ELSE work_end
      END,
      timezone = CASE
        WHEN p_patch ? 'timezone' AND trim(coalesce(p_patch->>'timezone', '')) <> ''
        THEN trim(p_patch->>'timezone')
        ELSE timezone
      END,
      office_name = CASE
        WHEN p_patch ? 'office_name' AND trim(coalesce(p_patch->>'office_name', '')) <> ''
        THEN trim(p_patch->>'office_name')
        ELSE office_name
      END,
      office_lat = CASE
        WHEN p_patch ? 'office_lat' AND (p_patch->>'office_lat') IS NOT NULL
        THEN (p_patch->>'office_lat')::double precision
        ELSE office_lat
      END,
      office_lng = CASE
        WHEN p_patch ? 'office_lng' AND (p_patch->>'office_lng') IS NOT NULL
        THEN (p_patch->>'office_lng')::double precision
        ELSE office_lng
      END,
      geofence_radius_m = CASE
        WHEN p_patch ? 'geofence_radius_m' AND (p_patch->>'geofence_radius_m') IS NOT NULL
        THEN greatest(10, least(50000, (p_patch->>'geofence_radius_m')::integer))
        ELSE geofence_radius_m
      END,
      require_gps = CASE
        WHEN p_patch ? 'require_gps' THEN coalesce((p_patch->>'require_gps')::boolean, false)
        ELSE require_gps
      END,
      auto_approve_users = CASE
        WHEN p_patch ? 'auto_approve_users' THEN coalesce((p_patch->>'auto_approve_users')::boolean, false)
        ELSE auto_approve_users
      END,
      updated_at = now()
  WHERE id = 1
  RETURNING * INTO v_settings;

  SELECT (trim(coalesce(telegram_bot_token, '')) <> '') INTO v_bot_configured
  FROM public.app_secrets WHERE id = 1;

  RETURN jsonb_build_object(
    'ok', true,
    'settings', to_jsonb(v_settings),
    'bot_token_configured', v_bot_configured,
    'server_now', public.get_server_now()
  );
END;
$$;

-- 6.4. Admin: Xodim qo'shish yoki tahrirlash (Telegram ID, rol, PIN)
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
  v_id uuid := NULL;
  v_name text := trim(coalesce(p_user->>'full_name', ''));
  v_tg_txt text := trim(coalesce(p_user->>'telegram_id', ''));
  v_tg_id bigint := NULL;
  v_username text := nullif(ltrim(trim(coalesce(p_user->>'telegram_username', '')), '@'), '');
  v_role text := coalesce(p_user->>'role', 'employee');
  v_is_active boolean := coalesce((p_user->>'is_active')::boolean, true);
  v_is_approved boolean := coalesce((p_user->>'is_approved')::boolean, true);
  v_new_pin text := trim(coalesce(p_user->>'new_pin', ''));
  v_clear_pin boolean := coalesce((p_user->>'clear_pin')::boolean, false);
  v_saved public.users%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  IF trim(coalesce(p_user->>'id', '')) <> '' THEN
    v_id := (p_user->>'id')::uuid;
  END IF;

  IF char_length(v_name) < 2 THEN
    RAISE EXCEPTION 'Xodim ismini to''liq kiriting.';
  END IF;

  IF v_role NOT IN ('admin', 'employee') THEN
    RAISE EXCEPTION 'Noto''g''ri rol: %', v_role;
  END IF;

  IF v_tg_txt <> '' THEN
    IF v_tg_txt !~ '^\d+$' THEN
      RAISE EXCEPTION 'Telegram ID faqat raqamlardan iborat bo''lishi kerak.';
    END IF;
    v_tg_id := v_tg_txt::bigint;
  END IF;

  IF v_new_pin <> '' AND char_length(v_new_pin) < 4 THEN
    RAISE EXCEPTION 'PIN-parol kamida 4 belgidan iborat bo''lishi kerak.';
  END IF;

  IF v_id IS NOT NULL AND v_id = v_admin.id THEN
    IF v_role <> 'admin' OR NOT v_is_active THEN
      RAISE EXCEPTION 'O''zingizning administrator huquqingizni olib tashlay olmaysiz.';
    END IF;
  END IF;

  IF v_tg_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.users
      WHERE telegram_id = v_tg_id AND (v_id IS NULL OR id <> v_id)
    ) THEN
      RAISE EXCEPTION 'Ushbu Telegram ID (%) boshqa foydalanuvchiga allaqachon biriktirilgan.', v_tg_id;
    END IF;
  END IF;

  IF v_id IS NOT NULL THEN
    UPDATE public.users
    SET full_name = v_name,
        telegram_id = v_tg_id,
        telegram_username = v_username,
        role = v_role,
        is_active = v_is_active,
        is_approved = v_is_approved,
        pin_hash = CASE
          WHEN v_new_pin <> '' THEN crypt(v_new_pin, gen_salt('bf', 8))
          WHEN v_clear_pin THEN NULL
          ELSE pin_hash
        END,
        failed_pin_attempts = CASE WHEN v_new_pin <> '' OR v_clear_pin THEN 0 ELSE failed_pin_attempts END,
        pin_locked_until = CASE WHEN v_new_pin <> '' OR v_clear_pin THEN NULL ELSE pin_locked_until END
    WHERE id = v_id
    RETURNING * INTO v_saved;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Tahrirlanayotgan xodim topilmadi.';
    END IF;

    IF NOT v_is_active OR NOT v_is_approved THEN
      UPDATE public.app_sessions SET revoked_at = now() WHERE user_id = v_saved.id AND revoked_at IS NULL;
    END IF;
  ELSE
    INSERT INTO public.users (
      full_name, telegram_id, telegram_username, role, pin_hash, is_active, is_approved
    )
    VALUES (
      v_name,
      v_tg_id,
      v_username,
      v_role,
      CASE WHEN v_new_pin <> '' THEN crypt(v_new_pin, gen_salt('bf', 8)) ELSE NULL END,
      v_is_active,
      v_is_approved
    )
    RETURNING * INTO v_saved;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'user', public.sanitize_user_json(v_saved, true)
  );
END;
$$;

-- 6.5. Admin: Xodimni o'chirish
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
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  IF p_user_id = v_admin.id THEN
    RAISE EXCEPTION 'O''z administrator profilingizni o''chira olmaysiz.';
  END IF;

  DELETE FROM public.users WHERE id = p_user_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 6.6. Admin: Xodim uchun 6 xonali bog'lash kodini yaratish (48 soat amal qiladi)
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
  v_admin public.users%ROWTYPE;
  v_code text;
  v_tries integer := 0;
  v_saved public.users%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  LOOP
    v_tries := v_tries + 1;
    v_code := lpad(((get_byte(gen_random_bytes(4), 0) * 16777216::bigint
                   + get_byte(gen_random_bytes(4), 0) * 65536::bigint
                   + get_byte(gen_random_bytes(4), 0) * 256::bigint
                   + get_byte(gen_random_bytes(4), 0)) % 900000 + 100000)::text, 6, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.users WHERE invite_code = v_code AND invite_expires_at > now()
    ) OR v_tries > 10;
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
    'invite_code', v_code,
    'invite_expires_at', v_saved.invite_expires_at,
    'user', public.sanitize_user_json(v_saved, true)
  );
END;
$$;

-- 6.7. Admin: Tasdiqlash kutayotgan Telegram so'rovni mavjud xodimga biriktirish yoki tasdiqlash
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
    SET is_approved = true,
        is_active = true
    WHERE id = v_pending.id
    RETURNING * INTO v_target;

    RETURN jsonb_build_object(
      'ok', true,
      'action', 'approved_new',
      'user', public.sanitize_user_json(v_target, true)
    );
  ELSIF p_action = 'merge' THEN
    IF p_target_employee_id IS NULL OR p_target_employee_id = v_pending.id THEN
      RAISE EXCEPTION 'Biriktiriladigan xodimni tanlang.';
    END IF;

    SELECT * INTO v_target FROM public.users WHERE id = p_target_employee_id LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Tanlangan xodim topilmadi.';
    END IF;

    IF v_target.telegram_id IS NOT NULL AND v_target.telegram_id <> v_pending.telegram_id THEN
      RAISE EXCEPTION '"%" profiliga boshqa Telegram ID allaqachon biriktirilgan.', v_target.full_name;
    END IF;

    -- Unique constraint to'qnashmasligi uchun avval vaqtinchalik yozuvni o'chiramiz
    DELETE FROM public.users WHERE id = v_pending.id;

    UPDATE public.users
    SET telegram_id = v_pending.telegram_id,
        telegram_username = coalesce(v_pending.telegram_username, telegram_username),
        telegram_photo_url = CASE
          WHEN coalesce(v_pending.telegram_photo_url, '') <> '' THEN v_pending.telegram_photo_url
          ELSE telegram_photo_url
        END,
        pin_hash = coalesce(pin_hash, v_pending.pin_hash),
        invite_code = NULL,
        invite_expires_at = NULL,
        is_active = true,
        is_approved = true
    WHERE id = v_target.id
    RETURNING * INTO v_target;

    RETURN jsonb_build_object(
      'ok', true,
      'action', 'merged',
      'user', public.sanitize_user_json(v_target, true)
    );
  ELSE
    RAISE EXCEPTION 'Noto''g''ri amal: %', p_action;
  END IF;
END;
$$;

-- 6.8. Admin: Bitta davomat va jarima/jazo yozuvini kiritish yoki tahrirlash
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
  v_user_id uuid;
  v_work_date date;
  v_status text;
  v_sched_start text;
  v_sched_end text;
  v_arr_time text;
  v_dep_time text;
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
  v_verify_status text;
  v_penalty_status text;
  v_punish_status text;
  v_saved public.attendance_logs%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);
  SELECT * INTO v_settings FROM public.settings WHERE id = 1;

  v_user_id := (p_log->>'user_id')::uuid;
  v_work_date := (p_log->>'work_date')::date;
  v_status := coalesce(nullif(p_log->>'status', ''), 'Ishda');

  IF v_status NOT IN ('Ishda', 'Ruxsatli', 'Dam olish', 'Sababsiz kelmadi') THEN
    RAISE EXCEPTION 'Noto''g''ri davomat holati: %', v_status;
  END IF;

  v_sched_start := coalesce(nullif(trim(coalesce(p_log->>'scheduled_start', '')), ''), v_settings.work_start, '08:45');
  v_sched_end := coalesce(nullif(trim(coalesce(p_log->>'scheduled_end', '')), ''), v_settings.work_end, '18:30');
  v_start_min := coalesce(public.parse_hhmm_minutes(v_sched_start, 525), 525);
  v_end_min := coalesce(public.parse_hhmm_minutes(v_sched_end, 1110), 1110);

  IF v_status = 'Ishda' THEN
    v_arr_time := trim(coalesce(p_log->>'arrival_time', ''));
    v_dep_time := trim(coalesce(p_log->>'departure_time', ''));
    v_arr_min := public.parse_hhmm_minutes(v_arr_time, NULL);
    v_dep_min := public.parse_hhmm_minutes(v_dep_time, NULL);

    IF v_arr_min IS NOT NULL THEN
      v_late_min := greatest(0, v_arr_min - v_start_min);
      v_early_arr_min := greatest(0, v_start_min - v_arr_min);
      v_arr_status := CASE
        WHEN v_late_min > 0 THEN 'Kech qoldi'
        WHEN v_early_arr_min > 0 THEN 'Erta keldi'
        ELSE 'Vaqtida'
      END;
    ELSE
      v_arr_time := '';
    END IF;

    IF v_dep_min IS NOT NULL THEN
      v_early_min := greatest(0, v_end_min - v_dep_min);
      v_late_dep_min := greatest(0, v_dep_min - v_end_min);
      v_dep_status := CASE
        WHEN v_early_min > 0 THEN 'Erta ketdi'
        WHEN v_late_dep_min > 0 THEN 'Kech ketdi'
        ELSE 'Vaqtida'
      END;
    ELSE
      v_dep_time := '';
    END IF;
  ELSE
    -- Ruxsatli / Dam olish / Sababsiz kelmadi uchun soat va kechikish 0 hisoblanadi
    v_arr_time := '';
    v_dep_time := '';
    v_arr_status := '';
    v_dep_status := '';
    v_late_min := 0;
    v_early_arr_min := 0;
    v_early_min := 0;
    v_late_dep_min := 0;
  END IF;

  v_verify_status := coalesce(nullif(p_log->>'verification_status', ''), 'admin_entry');
  IF v_verify_status NOT IN ('pending', 'approved', 'rejected', 'admin_entry') THEN
    v_verify_status := 'admin_entry';
  END IF;

  v_penalty_status := coalesce(nullif(p_log->>'penalty_status', ''), 'Yo''q');
  IF v_penalty_status NOT IN ('Yo''q', 'Jarimaga tushdi', 'Qarz') THEN
    v_penalty_status := 'Yo''q';
  END IF;

  v_punish_status := coalesce(nullif(p_log->>'punishment_status', ''), 'Talab etilmaydi');
  IF v_punish_status NOT IN ('Talab etilmaydi', 'O''tamagan', 'O''tadi') THEN
    v_punish_status := 'Talab etilmaydi';
  END IF;

  INSERT INTO public.attendance_logs (
    user_id, work_date, status,
    arrival_time, arrival_status, late_minutes, early_arrival_minutes,
    departure_time, departure_status, early_minutes, late_departure_minutes,
    verification_status, verified_by, verified_at, rejection_reason,
    note, penalty_status, penalty_reason, punishment_status, extra_note,
    scheduled_start, scheduled_end, updated_at
  )
  VALUES (
    v_user_id, v_work_date, v_status,
    v_arr_time, v_arr_status, v_late_min, v_early_arr_min,
    v_dep_time, v_dep_status, v_early_min, v_late_dep_min,
    v_verify_status,
    CASE WHEN v_verify_status IN ('approved', 'rejected') THEN v_admin.id ELSE NULL END,
    CASE WHEN v_verify_status IN ('approved', 'rejected') THEN now() ELSE NULL END,
    trim(coalesce(p_log->>'rejection_reason', '')),
    trim(coalesce(p_log->>'note', '')),
    v_penalty_status,
    trim(coalesce(p_log->>'penalty_reason', '')),
    v_punish_status,
    trim(coalesce(p_log->>'extra_note', '')),
    v_sched_start, v_sched_end, now()
  )
  ON CONFLICT (user_id, work_date) DO UPDATE SET
    status = EXCLUDED.status,
    arrival_time = EXCLUDED.arrival_time,
    arrival_status = EXCLUDED.arrival_status,
    late_minutes = EXCLUDED.late_minutes,
    early_arrival_minutes = EXCLUDED.early_arrival_minutes,
    departure_time = EXCLUDED.departure_time,
    departure_status = EXCLUDED.departure_status,
    early_minutes = EXCLUDED.early_minutes,
    late_departure_minutes = EXCLUDED.late_departure_minutes,
    verification_status = EXCLUDED.verification_status,
    verified_by = COALESCE(EXCLUDED.verified_by, public.attendance_logs.verified_by),
    verified_at = COALESCE(EXCLUDED.verified_at, public.attendance_logs.verified_at),
    rejection_reason = EXCLUDED.rejection_reason,
    note = EXCLUDED.note,
    penalty_status = EXCLUDED.penalty_status,
    penalty_reason = EXCLUDED.penalty_reason,
    punishment_status = EXCLUDED.punishment_status,
    extra_note = EXCLUDED.extra_note,
    scheduled_start = EXCLUDED.scheduled_start,
    scheduled_end = EXCLUDED.scheduled_end,
    updated_at = now()
  RETURNING * INTO v_saved;

  RETURN jsonb_build_object('ok', true, 'log', to_jsonb(v_saved));
END;
$$;

-- 6.9. Admin: Butun jamoani tez belgilash (Batch upsert)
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

-- 6.10. Admin: Xodim yuborgan selfini tasdiqlash yoki rad etish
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
  v_saved public.attendance_logs%ROWTYPE;
BEGIN
  v_admin := public.require_session_user(p_session_token, true);

  IF p_decision NOT IN ('approved', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'Noto''g''ri qaror: %', p_decision;
  END IF;

  UPDATE public.attendance_logs
  SET verification_status = p_decision,
      verified_by = v_admin.id,
      verified_at = now(),
      rejection_reason = CASE WHEN p_decision = 'rejected' THEN trim(coalesce(p_reason, '')) ELSE '' END,
      updated_at = now()
  WHERE id = p_log_id
  RETURNING * INTO v_saved;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Davomat yozuvi topilmadi.';
  END IF;

  RETURN jsonb_build_object('ok', true, 'log', to_jsonb(v_saved));
END;
$$;

-- 6.11. Admin: Davomat yozuvini o'chirish
CREATE OR REPLACE FUNCTION public.rpc_admin_delete_log(
  p_session_token text,
  p_log_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  PERFORM public.require_session_user(p_session_token, true);
  DELETE FROM public.attendance_logs WHERE id = p_log_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ============================================================================
-- 7. RUXSATLAR (Grants — faqat ruxsat etilgan RPC funksiyalar ochiq)
-- ============================================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.url_decode_utf8(text),
  public.parse_hhmm_minutes(text, integer),
  public.calculate_distance_meters(double precision, double precision, double precision, double precision),
  public.get_server_now(),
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
  public.rpc_admin_save_settings(text, jsonb),
  public.rpc_admin_save_user(text, jsonb),
  public.rpc_admin_delete_user(text, uuid),
  public.rpc_admin_generate_invite_code(text, uuid),
  public.rpc_admin_resolve_pending(text, uuid, text, uuid),
  public.rpc_admin_upsert_log(text, jsonb),
  public.rpc_admin_batch_upsert_logs(text, jsonb),
  public.rpc_admin_verify_selfie(text, uuid, text, text),
  public.rpc_admin_delete_log(text, uuid)
TO anon, authenticated;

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
