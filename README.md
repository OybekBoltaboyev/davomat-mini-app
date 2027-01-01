# Davomat Nazorati v4 — Ish Haqi (Payroll), HR Katalog, Audit va Realtime Mini App

Telegram Mini App va veb-brauzerda birdek ishlaydigan, **Supabase (Free)**, **GitHub (Free)** va **Vercel (Hobby)** ustiga qurilgan shaffof ish haqi hisob-kitobi, HR xodimlar katalogi, old kamera selfi + GPS davomat va jonli (Realtime) boshqaruv tizimi.

## v4 asosiy imkoniyatlari

1. **Shaffof ish haqi hisob-kitobi (Xodim va Admin ko'rinishida)**:
   - **Me'yoriy soat haqi**: Xodimning kunlik smena me'yori (masalan, `8s` yoki `9s`) doirasidagi sof soatlar `1.0x * hourly_rate_uzs` stavkada hisoblanadi.
   - **Qo'shimcha ish vaqti (Overtime)**: Kunlik me'yordan ortiq tasdiqlangan soatlar `overtime_multiplier * hourly_rate_uzs` (standart `1.0x`, admin tomonidan tahrirlanadi) stavkada hisoblanadi.
   - **Smena ichidagi ruxsatli chiqishlar (`shift_exits`)**: To'lanmaydigan chiqishlar (`is_paid = false`) smenani bo'lib yubormasdan umumiy davomiylikdan avtomatik chegiriladi; to'lanadigan chiqishlar (`is_paid = true`, tasdiqlangan) ishlangan soat tarkibida qoladi va smena jurnalida ko'rinadi.
   - **Qo'shimcha vazifa mukofotlari (`task_rewards`)**, **Bonuslar va Jarimalar (`payroll_adjustments`)**: Alohida qatorlarda ko'rsatiladi va yakuniy to'lanadigan sof maoshga (`UZS`) qo'shiladi / ayriladi.
2. **Xodimlar katalogi va HR profili**:
   - Lavozim, telefon, Telegram ID va username, ishga kirgan sana, soatlik stavka (`UZS`), kunlik me'yor, overtime koeffitsiyenti, karta/to'lov eslatmasi (xodimga `•••• 1234` ko'rinishida niqoblanadi), favqulodda aloqa va faoliyat holati (`active` / `inactive` arxivlash — tarixiy davomat va maosh yozuvlarini yo'qotmasdan).
3. **To'liq Admin CRUD, Xavfsizlik va Audit Jurnali (`audit_logs`)**:
   - Admin tomonidan kiritilgan har bir tahrir (vaqt, stavka, chiqish, mukofot, jarima yoki davr holati) eski/yangi qiymati va sababi bilan `audit_logs` jadvalida muhrlanadi.
   - Qat'iy **Supabase RLS** (`anon`/`authenticated` rollarga PII jadvallar yopiq) + kriptografik **Telegram `initData` (HMAC-SHA256)** + 256-bit sessiya tekshiruvi.
4. **Supabase Realtime (Qayta yuklashsiz jonli yangilanish)**:
   - WebSocket (`postgres_changes` -> `public.realtime_events`) orqali har qanday kelish/ketish, vaqtincha chiqish yoki admin tahriri ochiq turgan barcha ekranlarda darhol aks etadi.
   - Mobil Telegram WebView hayot sikli (`visibilitychange`, `activated`, `online`) hodisalarida kanal avtomatik qayta ulanadi.
5. **Free-Tier himoyalari va maosh kafolatlari**:
   - **Stavka snapshoti va Davr qulfi (`pay_periods`)**: Har bir smenaga o'sha kundagi stavka/me'yor/koeffitsiyent muhrlanadi; Admin oyni `LOCKED` yoki `PAID` deb qulflaganda o'tgan davr maoshlari o'zgarib ketmaydi.
   - **UTF-8 BOM (`\uFEFF`) Payroll CSV eksporti**: O'zbek lotin harflari (`Ş, Ç, Ö, Ğ`) Excel va Google Sheets'da buzilmasdan ochiladi.
   - **`Asia/Tashkent` (`UTC+5`)**, yopilmagan smenalarni yakuniy to'lovga qo'shmaslik, `>14` soatlik smenalarni bayroqlash va idempotent kirish/chiqish.
   - **`/api/health`** endpointi va [`.github/workflows/supabase-keepalive.yml`](.github/workflows/supabase-keepalive.yml) kunlik ping — Supabase Free loyihasi ta'til kunlari uyquga ketib qolmasligi uchun.

---

## Lokal tekshirish va Build (`npm run build`)

```bash
npm install
npm run build
```

`npm run build` quyidagilarni bajaradi:
1. TypeScript (`tsc --noEmit`, `checkJs: true`) orqali barcha frontend va serverless API fayllarni tekshiradi.
2. `index.html` ↔ `app.js` DOM ID bog'lanishlarini va `app.js` ↔ `supabase/schema.sql` RPC imzolarini solishtiradi.
3. `payroll.js` hisob-kitob va UTF-8 BOM CSV unit-testlarini ishga tushiradi.
4. Tayyor statik fayllarni `public/` papkasiga yig'adi (Vercel `outputDirectory: "public"` uchun).

---

## Sozlash va ulash qadamlari

1. **Supabase**: SQL Editor'da [`supabase/schema.sql`](supabase/schema.sql) skriptini ishga tushiring (`selfies` bucket, RLS, Realtime triggerlar va RPC funksiyalar avtomatik yaratiladi).
2. **Vercel**: Root Directory `./` (ildiz) bo'lsin. `SUPABASE_URL` va `SUPABASE_PUBLISHABLE_KEY` (yoki `SUPABASE_ANON_KEY`) muhit o'zgaruvchilarini ulang.
3. **Keepalive (ixtiyoriy)**: GitHub repozitoriyasining **Settings → Variables → Actions** bo'limiga `APP_HEALTH_URL` (`https://SIZNING-ILOVANGIZ.vercel.app/api/health`) qo'shsangiz, GitHub Actions har kuni Supabase bazasini uyg'oq tutadi.
