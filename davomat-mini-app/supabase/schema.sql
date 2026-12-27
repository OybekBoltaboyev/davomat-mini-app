-- ============================================================================
-- Davomat Nazorati v2 — Supabase (PostgreSQL + Storage + RLS) SQL skript
-- Supabase Dashboard -> SQL Editor ga joylashtirib, "Run" tugmasini bosing.
-- Skript idempotent: qayta ishga tushirilsa ham mavjud ma'lumotlar buzilmaydi.
-- ============================================================================

-- 1. Kerakli kengaytma (HMAC-SHA256 Telegram initData tekshiruvi va UUID uchun)
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 2. Ichki sirlar jadvali (ixtiyoriy: Telegram Bot Token kiritilsa, initData
--    kriptografik HMAC-SHA256 orqali tekshiriladi).
--    RLS yoqilgan va tashqi (anon/authenticated) rollarga ruxsat YO'Q.
CREATE TABLE IF NOT EXISTS public.app_secrets (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  telegram_bot_token text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.app_secrets (id, telegram_bot_token)
VALUES (1, '')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.app_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_secrets FROM anon, authenticated;

-- 3. Sozlamalar jadvali (ish vaqti, vaqt zonasi, geofencing, admin ID'lar)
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

-- 4. Foydalanuvchilar (xodim va adminlar) jadvali
CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_id bigint UNIQUE,
  telegram_username text,
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'employee' CHECK (role IN ('admin', 'employee')),
  is_active boolean NOT NULL DEFAULT true,
  is_approved boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_users_telegram_id ON public.users (telegram_id);
CREATE INDEX IF NOT EXISTS idx_users_role_active ON public.users (role, is_active);

-- Boshlang'ich 13 xodimni qo'shish (jadval bo'sh bo'lgandagina)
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

-- 5. Kunlik davomat, selfi, GPS/geofencing va jarima/jazo jadvali
CREATE TABLE IF NOT EXISTS public.attendance_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  status text NOT NULL DEFAULT 'Ishda' CHECK (status IN ('Ishda', 'Ruxsatli', 'Dam olish', 'Sababsiz kelmadi')),

  -- Kelish (Check-in)
  check_in_at timestamptz,
  arrival_time text NOT NULL DEFAULT '',
  arrival_status text NOT NULL DEFAULT '',
  late_minutes integer NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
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

CREATE INDEX IF NOT EXISTS idx_attendance_work_date ON public.attendance_logs (work_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_user_date ON public.attendance_logs (user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_verification ON public.attendance_logs (verification_status);

-- ============================================================================
-- 6. Yordamchi funksiyalar (UTF-8 decode, Haversine, Telegram auth, Server time)
-- ============================================================================

-- URL query-string percent-encodingni UTF-8 matnga xatosiz aylantirish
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

-- Ikki GPS nuqta orasidagi masofani metrda hisoblash (Haversine formulasi)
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

-- Joriy so'rov yuborgan Telegram user.id ni aniqlash
-- app_secrets.telegram_bot_token kiritilgan bo'lsa: to'liq HMAC-SHA256 tekshiruvi!
-- Aks holda: x-telegram-id header'dan o'qiydi (Free Tier tezkor sozlash uchun).
CREATE OR REPLACE FUNCTION public.current_telegram_id()
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_headers json;
  v_bot_token text;
  v_init_data text;
  v_hash text;
  v_data_check text;
  v_secret_key bytea;
  v_calc_hash text;
  v_auth_date_txt text;
  v_auth_date bigint;
  v_user_raw text;
  v_user_json jsonb;
  v_tg_id_txt text;
BEGIN
  BEGIN
    v_headers := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  SELECT coalesce(telegram_bot_token, '') INTO v_bot_token
  FROM public.app_secrets
  WHERE id = 1;

  IF v_bot_token IS NOT NULL AND v_bot_token <> '' THEN
    v_init_data := coalesce(v_headers->>'x-telegram-init-data', '');
    IF v_init_data = '' THEN
      RETURN NULL;
    END IF;

    WITH pairs AS (
      SELECT
        public.url_decode_utf8(split_part(elem, '=', 1)) AS k,
        public.url_decode_utf8(substring(elem FROM strpos(elem, '=') + 1)) AS v
      FROM unnest(string_to_array(v_init_data, '&')) AS elem
      WHERE strpos(elem, '=') > 0
    )
    SELECT
      max(v) FILTER (WHERE k = 'hash'),
      max(v) FILTER (WHERE k = 'auth_date'),
      max(v) FILTER (WHERE k = 'user'),
      string_agg(k || '=' || v, E'\n' ORDER BY k ASC) FILTER (WHERE k <> 'hash')
    INTO v_hash, v_auth_date_txt, v_user_raw, v_data_check
    FROM pairs;

    IF coalesce(v_hash, '') = '' OR coalesce(v_data_check, '') = '' OR coalesce(v_user_raw, '') = '' THEN
      RETURN NULL;
    END IF;

    -- Telegram WebApp spetsifikatsiyasi:
    -- secret_key = HMAC_SHA256(key='WebAppData', data=bot_token)
    -- pgcrypto.hmac(data, key, algorithm) tartibi!
    v_secret_key := hmac(convert_to(v_bot_token, 'UTF8'), convert_to('WebAppData', 'UTF8'), 'sha256');
    v_calc_hash := encode(hmac(convert_to(v_data_check, 'UTF8'), v_secret_key, 'sha256'), 'hex');

    IF lower(v_calc_hash) <> lower(v_hash) THEN
      RETURN NULL;
    END IF;

    IF v_auth_date_txt ~ '^\d+$' THEN
      v_auth_date := v_auth_date_txt::bigint;
      IF abs(extract(epoch FROM now())::bigint - v_auth_date) > 86400 THEN
        RETURN NULL;
      END IF;
    ELSE
      RETURN NULL;
    END IF;

    BEGIN
      v_user_json := v_user_raw::jsonb;
      v_tg_id_txt := v_user_json->>'id';
      IF v_tg_id_txt ~ '^\d+$' THEN
        RETURN v_tg_id_txt::bigint;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RETURN NULL;
    END;

    RETURN NULL;
  END IF;

  -- Bot token kiritilmagan rejimda x-telegram-id header'dan o'qish
  v_tg_id_txt := coalesce(v_headers->>'x-telegram-id', '');
  IF v_tg_id_txt ~ '^\d+$' THEN
    RETURN v_tg_id_txt::bigint;
  END IF;

  RETURN NULL;
END;
$$;

-- Joriy foydalanuvchi admin ekanligini tekshirish
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT CASE
    WHEN public.current_telegram_id() IS NULL THEN false
    WHEN EXISTS (
      SELECT 1 FROM public.settings s
      WHERE s.id = 1 AND public.current_telegram_id() = ANY(s.admin_telegram_ids)
    ) THEN true
    WHEN EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.telegram_id = public.current_telegram_id()
        AND u.role = 'admin'
        AND u.is_active = true
        AND u.is_approved = true
    ) THEN true
    ELSE false
  END;
$$;

-- Server vaqtini qaytarish (telefon soatini o'zgartirib aldamaslik uchun)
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

-- Telegram foydalanuvchisini avtomatik sinxronlash / ro'yxatdan o'tkazish
CREATE OR REPLACE FUNCTION public.sync_telegram_user(
  p_first_name text DEFAULT '',
  p_last_name text DEFAULT '',
  p_username text DEFAULT '',
  p_bootstrap_admin boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tg_id bigint;
  v_settings public.settings%ROWTYPE;
  v_user public.users%ROWTYPE;
  v_full_name text;
  v_clean_username text;
  v_is_cfg_admin boolean := false;
  v_has_linked_admin boolean := false;
BEGIN
  v_tg_id := public.current_telegram_id();
  IF v_tg_id IS NULL THEN
    RAISE EXCEPTION 'Telegram ID aniqlanmadi. Ilovani Telegram bot ichidan oching.';
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  v_is_cfg_admin := (v_tg_id = ANY(coalesce(v_settings.admin_telegram_ids, '{}'::bigint[])));
  v_clean_username := nullif(ltrim(trim(coalesce(p_username, '')), '@'), '');
  v_full_name := trim(concat_ws(' ', nullif(trim(coalesce(p_first_name, '')), ''), nullif(trim(coalesce(p_last_name, '')), '')));
  IF v_full_name = '' THEN
    v_full_name := coalesce(v_clean_username, 'Xodim ' || v_tg_id::text);
  END IF;

  -- 1) Mavjud telegram_id bo'yicha qidirish
  SELECT * INTO v_user FROM public.users WHERE telegram_id = v_tg_id LIMIT 1;

  -- 2) Agar topilmasa va username bo'lsa, hali bog'lanmagan xodimni auto-bind qilish
  IF NOT FOUND AND v_clean_username IS NOT NULL THEN
    SELECT * INTO v_user
    FROM public.users
    WHERE telegram_id IS NULL
      AND lower(ltrim(coalesce(telegram_username, ''), '@')) = lower(v_clean_username)
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.users
      SET telegram_id = v_tg_id,
          telegram_username = v_clean_username,
          is_approved = true,
          last_login_at = now()
      WHERE id = v_user.id
      RETURNING * INTO v_user;
    END IF;
  END IF;

  -- 3) Hali ham topilmasa, yangi qator yaratish (tasdiqlash kutilmoqda yoki admin)
  IF v_user.id IS NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.users
      WHERE role = 'admin' AND telegram_id IS NOT NULL AND is_active = true
    ) INTO v_has_linked_admin;

    INSERT INTO public.users (
      telegram_id, telegram_username, full_name, role, is_active, is_approved, last_login_at
    )
    VALUES (
      v_tg_id,
      v_clean_username,
      v_full_name,
      CASE
        WHEN v_is_cfg_admin OR (p_bootstrap_admin AND NOT v_has_linked_admin) THEN 'admin'
        ELSE 'employee'
      END,
      true,
      CASE
        WHEN v_is_cfg_admin OR (p_bootstrap_admin AND NOT v_has_linked_admin) OR coalesce(v_settings.auto_approve_users, false) THEN true
        ELSE false
      END,
      now()
    )
    RETURNING * INTO v_user;
  ELSE
    UPDATE public.users
    SET telegram_username = coalesce(v_clean_username, telegram_username),
        role = CASE WHEN v_is_cfg_admin THEN 'admin' ELSE role END,
        is_approved = CASE WHEN v_is_cfg_admin THEN true ELSE is_approved END,
        last_login_at = now()
    WHERE id = v_user.id
    RETURNING * INTO v_user;
  END IF;

  RETURN to_jsonb(v_user);
END;
$$;

-- Xodimning "Keldim (Selfi)" va "Ketdim (Selfi)" yuborishi (SERVER VAQTI + GEOFENCING)
CREATE OR REPLACE FUNCTION public.employee_submit_check(
  p_action text,
  p_selfie_url text,
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL,
  p_note text DEFAULT ''
)
RETURNS public.attendance_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_tg_id bigint;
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
  v_early_min integer := 0;
  v_distance integer := NULL;
  v_clean_note text := trim(coalesce(p_note, ''));
  v_merged_note text;
BEGIN
  v_tg_id := public.current_telegram_id();
  IF v_tg_id IS NULL THEN
    RAISE EXCEPTION 'Avtorizatsiya xatosi: Telegram ID topilmadi.';
  END IF;

  SELECT * INTO v_user
  FROM public.users
  WHERE telegram_id = v_tg_id
    AND is_active = true
    AND is_approved = true
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hisobingiz hali administrator tomonidan tasdiqlanmagan.';
  END IF;

  IF p_action NOT IN ('check_in', 'check_out') THEN
    RAISE EXCEPTION 'Noto''g''ri amal turi: %', p_action;
  END IF;

  IF coalesce(trim(p_selfie_url), '') = '' THEN
    RAISE EXCEPTION 'Selfi rasmi yuklanishi shart.';
  END IF;

  SELECT * INTO v_settings FROM public.settings WHERE id = 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tizim sozlamalari topilmadi.';
  END IF;

  IF v_settings.require_gps AND (p_lat IS NULL OR p_lng IS NULL) THEN
    RAISE EXCEPTION 'GPS joylashuv majburiy. Telefoningizda geolokatsiyaga ruxsat bering.';
  END IF;

  -- Server vaqti (sozlamadagi timezone bo'yicha)
  v_local := now() AT TIME ZONE coalesce(nullif(v_settings.timezone, ''), 'Asia/Tashkent');
  v_work_date := v_local::date;
  v_local_time := to_char(v_local, 'HH24:MI');
  v_now_min := extract(hour FROM v_local)::integer * 60 + extract(minute FROM v_local)::integer;

  v_start_min := split_part(v_settings.work_start, ':', 1)::integer * 60 + split_part(v_settings.work_start, ':', 2)::integer;
  v_end_min := split_part(v_settings.work_end, ':', 1)::integer * 60 + split_part(v_settings.work_end, ':', 2)::integer;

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

    IF v_now_min > v_start_min THEN
      v_late_min := v_now_min - v_start_min;
    ELSE
      v_late_min := 0;
    END IF;

    v_merged_note := CASE
      WHEN v_clean_note = '' THEN coalesce(v_existing.note, '')
      WHEN coalesce(v_existing.note, '') = '' THEN v_clean_note
      ELSE v_existing.note || ' | Kelish: ' || v_clean_note
    END;

    INSERT INTO public.attendance_logs (
      user_id, work_date, status,
      check_in_at, arrival_time, arrival_status, late_minutes,
      check_in_selfie_url, lat, lng, distance_meters, check_in_note,
      verification_status, rejection_reason, note,
      scheduled_start, scheduled_end, updated_at
    )
    VALUES (
      v_user.id, v_work_date, 'Ishda',
      now(), v_local_time,
      CASE WHEN v_late_min > 0 THEN 'Kech qoldi' ELSE 'Vaqtida' END,
      v_late_min,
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
    -- check_out
    IF v_existing.id IS NULL OR (v_existing.check_in_at IS NULL AND coalesce(v_existing.arrival_time, '') = '') THEN
      RAISE EXCEPTION 'Avval "Keldim (Selfi)" tugmasi orqali kelishni qayd eting.';
    END IF;
    IF v_existing.check_out_at IS NOT NULL THEN
      RAISE EXCEPTION 'Bugun ketish allaqachon qayd etilgan (%).', v_existing.departure_time;
    END IF;

    IF v_now_min < v_end_min THEN
      v_early_min := v_end_min - v_now_min;
    ELSE
      v_early_min := 0;
    END IF;

    v_merged_note := CASE
      WHEN v_clean_note = '' THEN coalesce(v_existing.note, '')
      WHEN coalesce(v_existing.note, '') = '' THEN 'Ketish: ' || v_clean_note
      ELSE v_existing.note || ' | Ketish: ' || v_clean_note
    END;

    UPDATE public.attendance_logs
    SET check_out_at = now(),
        departure_time = v_local_time,
        departure_status = CASE WHEN v_early_min > 0 THEN 'Erta ketdi' ELSE 'Vaqtida' END,
        early_minutes = v_early_min,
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

  RETURN v_result;
END;
$$;

-- ============================================================================
-- 7. Row Level Security (RLS) siyosatlari
-- ============================================================================

ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_logs ENABLE ROW LEVEL SECURITY;

-- Settings policies
DROP POLICY IF EXISTS settings_select_policy ON public.settings;
CREATE POLICY settings_select_policy ON public.settings
  FOR SELECT TO anon, authenticated
  USING (public.current_telegram_id() IS NOT NULL);

DROP POLICY IF EXISTS settings_admin_update_policy ON public.settings;
CREATE POLICY settings_admin_update_policy ON public.settings
  FOR UPDATE TO anon, authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS settings_admin_insert_policy ON public.settings;
CREATE POLICY settings_admin_insert_policy ON public.settings
  FOR INSERT TO anon, authenticated
  WITH CHECK (public.is_admin());

-- Users policies (xodim faqat o'z profilini, admin hammasini ko'radi)
DROP POLICY IF EXISTS users_select_policy ON public.users;
CREATE POLICY users_select_policy ON public.users
  FOR SELECT TO anon, authenticated
  USING (public.is_admin() OR telegram_id = public.current_telegram_id());

DROP POLICY IF EXISTS users_admin_insert_policy ON public.users;
CREATE POLICY users_admin_insert_policy ON public.users
  FOR INSERT TO anon, authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS users_admin_update_policy ON public.users;
CREATE POLICY users_admin_update_policy ON public.users
  FOR UPDATE TO anon, authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS users_admin_delete_policy ON public.users;
CREATE POLICY users_admin_delete_policy ON public.users
  FOR DELETE TO anon, authenticated
  USING (public.is_admin());

-- Attendance logs policies (xodim faqat o'z tarixini, admin hammasini boshqaradi)
DROP POLICY IF EXISTS attendance_select_policy ON public.attendance_logs;
CREATE POLICY attendance_select_policy ON public.attendance_logs
  FOR SELECT TO anon, authenticated
  USING (
    public.is_admin()
    OR user_id IN (SELECT id FROM public.users WHERE telegram_id = public.current_telegram_id())
  );

DROP POLICY IF EXISTS attendance_admin_insert_policy ON public.attendance_logs;
CREATE POLICY attendance_admin_insert_policy ON public.attendance_logs
  FOR INSERT TO anon, authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS attendance_admin_update_policy ON public.attendance_logs;
CREATE POLICY attendance_admin_update_policy ON public.attendance_logs
  FOR UPDATE TO anon, authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS attendance_admin_delete_policy ON public.attendance_logs;
CREATE POLICY attendance_admin_delete_policy ON public.attendance_logs
  FOR DELETE TO anon, authenticated
  USING (public.is_admin());

-- Ruxsatlar (Grants)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.settings, public.users, public.attendance_logs TO anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.url_decode_utf8(text),
  public.calculate_distance_meters(double precision, double precision, double precision, double precision),
  public.current_telegram_id(),
  public.is_admin(),
  public.get_server_now(),
  public.sync_telegram_user(text, text, text, boolean),
  public.employee_submit_check(text, text, double precision, double precision, text)
TO anon, authenticated;

-- ============================================================================
-- 8. Storage bucket: "selfies" (siqilgan JPEG selfilar, max 512 KB)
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

-- Yangi selfi yuklashga ruxsat (upsert=false va UUID fayl nomlari bilan boshqalar faylini ustiga yozib bo'lmaydi)
DROP POLICY IF EXISTS selfies_upload_policy ON storage.objects;
CREATE POLICY selfies_upload_policy ON storage.objects
  FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id = 'selfies');

-- Admin yoki tozalash uchun o'chirish ruxsati
DROP POLICY IF EXISTS selfies_delete_policy ON storage.objects;
CREATE POLICY selfies_delete_policy ON storage.objects
  FOR DELETE TO anon, authenticated
  USING (bucket_id = 'selfies');

-- ============================================================================
-- IXTIYORIY XAVFSIZLIK SOZLAMALARI (quyidagi SQL larni o'zingizga moslab run qiling):
--
-- 1) Admin Telegram ID raqamlarini qo'shish (@userinfobot dan olingan son):
--    UPDATE public.settings
--    SET admin_telegram_ids = ARRAY[123456789]::bigint[]
--    WHERE id = 1;
--
-- 2) Kuchli HMAC-SHA256 Telegram initData tekshiruvini yoqish (tavsiya etiladi):
--    UPDATE public.app_secrets
--    SET telegram_bot_token = 'SIZNING_BOT_TOKENINGIZ'
--    WHERE id = 1;
-- ============================================================================
