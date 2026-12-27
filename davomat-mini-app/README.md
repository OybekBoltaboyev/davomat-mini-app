# Davomat Nazorati v2 — Telegram Mini App (Supabase + Selfi + GPS + RBAC)

10–15 nafar xodim va administratorlar uchun **Vercel Free Tier + Supabase Free Tier** da bepul ishlaydigan Telegram Mini App.

## Fayl tuzilmasi

```text
davomat-mini-app/
├── index.html          # Xodim (Selfi+GPS) va Admin (Nazorat/Hisobot/Jamoa) interfeysi
├── styles.css          # Yorug'/qorong'i rejim va Telegram tema stillari
├── app.js              # Supabase/Demo backend, Canvas selfi siqish, GPS Haversine, RBAC
├── config.js           # Statik deploy (vercel.com/drop) uchun Supabase konfiguratsiya
├── api/
│   └── config.js       # Vercel Environment Variables'dan konfiguratsiya beruvchi endpoint
├── supabase/
│   └── schema.sql      # Jadvallar, Storage bucket ("selfies"), RLS va server vaqti RPC
├── vercel.json         # Kesh, xavfsizlik va camera/geolocation Permissions-Policy
├── .env.example        # Environment o'zgaruvchilar namunasi
├── sw.js               # Service Worker (v2, /api/ keshlanmaydi)
├── manifest.json       # PWA metadata
├── icon.svg            # Ilova ikonkasi
└── README.md           # Ushbu yo'riqnoma
```

---

## 1. Supabase'ni sozlash (Bepul tarif)

1. [supabase.com](https://supabase.com) da ro'yxatdan o'ting va **New Project** yarating (region: eng yaqin Yevropa, masalan Frankfurt).
2. Chap menyudan **SQL Editor** → **New query** ni oching.
3. Loyihadagi `supabase/schema.sql` faylining to'liq matnini nusxalab joylashtiring va **Run** tugmasini bosing.
   - Bu skript `app_secrets`, `settings`, `users` (13 ta boshlang'ich xodim bilan), `attendance_logs` jadvallarini, **RLS siyosatlarini**, **server vaqti va Haversine GPS** funksiyalarini hamda **`selfies`** Storage bucket'ini avtomatik yaratadi.
4. **Admin Telegram ID** raqamingizni belgilang (`@userinfobot` botidan olinadi):
   ```sql
   UPDATE public.settings
   SET admin_telegram_ids = ARRAY[123456789]::bigint[]
   WHERE id = 1;
   ```
5. *(Tavsiya etiladi)* **Telegram `initData` HMAC-SHA256 tekshiruvini yoqish** — hech kim boshqa xodim ID'si bilan so'rov yubora olmasligi uchun:
   ```sql
   UPDATE public.app_secrets
   SET telegram_bot_token = 'SIZNING_BOT_TOKENINGIZ'
   WHERE id = 1;
   ```
6. **Settings → API** bo'limidan quyidagi 2 ta qiymatni nusxalab oling:
   - `Project URL` (`SUPABASE_URL`)
   - `anon` / `public` key (`SUPABASE_ANON_KEY`)
   > **DIQQAT:** `service_role` kalitini hech qachon frontend (`config.js` yoki Vercel public endpoint) ga yozmang!

---

## 2. Vercel'ga deploy qilish

### Usul A (Tavsiya etiladi): GitHub + Vercel Environment Variables
1. `davomat-mini-app` papkasini GitHub repozitoriyangizga yuklang.
2. [vercel.com](https://vercel.com) → **Add New → Project** → repozitoriyani tanlang.
3. **Environment Variables** bo'limiga qo'shing:
   - `SUPABASE_URL` = `https://xxxx.supabase.co`
   - `SUPABASE_ANON_KEY` = `eyJ...`
   - `ADMIN_TELEGRAM_IDS` = `123456789` *(bir nechta bo'lsa vergul bilan: `123456789,987654321`)*
4. **Deploy** bosing. `/api/config` endpoint avtomatik ravishda ushbu o'zgaruvchilarni ilovaga uzatadi.

### Usul B: `vercel.com/drop` (tezkor statik yuklash)
1. `config.js` faylini ochib, `SUPABASE_URL`, `SUPABASE_ANON_KEY` va `ADMIN_TELEGRAM_IDS` qiymatlarini to'ldiring.
2. `davomat-mini-app` papkasini [vercel.com/drop](https://vercel.com/drop) sahifasiga sudrab tashlang.

> **Demo rejim:** Agar `SUPABASE_URL` va `SUPABASE_ANON_KEY` bo'sh qoldirilsa, ilova avtomatik ravishda **Demo rejim**da ochiladi va siz bitta tugma bilan **Xodim (Azizbek)** hamda **Admin (Otabek)** ekranlarini sinab ko'rishingiz mumkin.

---

## 3. @BotFather orqali ulash

1. `@BotFather` → `/mybots` → botingiz → **Bot Settings** → **Menu Button** → **Configure menu button**.
2. Vercel bergan HTTPS havolani yuboring va tugma nomini `Davomat` deb kiriting.
3. **Main App** uchun: **Bot Settings** → **Configure Mini App** → **Enable Mini App** → xuddi shu HTTPS havolani yuboring.

---

## 4. Ishxona GPS koordinatalari va xodimlar

1. Admin sifatida ilovani ochib, **Jamoa → Geofencing (GPS) manzili** bo'limiga o'ting.
2. Ishxonada turgan holatda **Joylashuvimni olish** tugmasini bosing, radiusni (`100` m) belgilang va **GPS sozlamalarini saqlash** tugmasini bosing.
3. Xodimlar botdan birinchi marta kirganda, ularning Telegram ID raqami **Jamoa → Bog'lanish kutilmoqda** bo'limida chiqadi — bir bosishda mavjud xodimga bog'lang.
