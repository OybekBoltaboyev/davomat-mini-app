# Davomat Nazorati v3 — Telegram ID Auth, Selfi va GPS (Mini App + Veb)

Telegram Mini App va oddiy veb-brauzerda birdek ishlaydigan kundalik davomat, old kamera selfi, server vaqti, GPS geofencing va jarima/jazo nazorati tizimi.

## Nimalar yangilandi (Noldan qayta qurilgan v3)
- **To'liq Telegram ID Avtorizatsiya tizimi**:
  - **Telegram Mini App ichida**: `initData` orqali avtomatik kirish + kriptografik **HMAC-SHA256** imzo tekshiruvi.
  - **Kompyuter / telefon brauzerida**: **Telegram ID + PIN/Parol** (bcrypt hash va 5 marta xatodan keyin vaqtinchalik bloklash himoyasi bilan) orqali kirish.
  - **Birinchi Administratorni sozlash oynasi (Bootstrap Wizard)**: SQL yozmasdan, sayt yoki bot ochildi deguncha birinchi admin o'z Telegram ID, PIN va Bot Tokenini ulab oladi.
  - **Xodimlarni Telegram ID ga bog'lashning 3 usuli**:
    1. Admin xodim uchun **6-xonali kod** yaratadi → xodim kodni kiritib 2 soniyada profiliga ulanadi.
    2. Xodim **"So'rov yuborish"** bosadi → Admin uni 1 tugma bilan mavjud xodimga (masalan, `Azizbek`) biriktiradi.
    3. Admin xodim kartasiga Telegram ID raqamini to'g'ridan-to'g'ri kiritadi.
- **CORS xatolarisiz xavfsiz Supabase RPC arxitekturasi**: Maxsus HTTP headerlar olib tashlandi; barcha jadvallar tashqi so'rovlardan yopilib, 256-bit sessiya tokeni orqali himoyalandi.
- **Eski kesh qolib ketmasligi**: `vercel.json` va `sw.js` (v3 Network-First) doim eng yangi versiyani yuklaydi.

---

## Veb-saytlarning o'zida ulash yo'riqnomasi (Terminalsiz)

### 1-qadam: Supabase veb-saytida bazani tayyorlash (`supabase.com`)
1. [supabase.com/dashboard](https://supabase.com/dashboard) saytiga kiring va loyihangizni oching.
2. Chap menyudan **SQL Editor** bo'limini bosing → **+ New query** tugmasini bosing.
3. Loyiha ichidagi `supabase/schema.sql` faylini ochib, ichidagi **barcha matnni** nusxalang va SQL Editor oynasiga joylashtiring.
4. Pastki o'ng burchakdagi yashil **Run** tugmasini bosing (`Success. No rows returned` chiqsa — baza va `selfies` xotirasi 100% tayyor).

### 2-qadam: GitHub veb-saytiga yangi fayllarni yuklash (`github.com`)
1. Kompyuteringizda `davomat-mini-app.zip` arxivini bo'sh papkaga oching (ichida `index.html`, `app.js`, `styles.css`, `vercel.json`, `api/`, `supabase/` ko'rinib turadi).
2. [github.com](https://github.com) dagi repozitoriyangizni oching.
   - **Muhim**: Agar repozitoriyada eski `davomat-mini-app/` ichma-ich papkasi bo'lsa, chalkashmaslik uchun yangi toza repozitoriya oching yoki fayllarni to'g'ridan-to'g'ri repozitoriya **ildiziga (root)** yuklang (`index.html` va `api` papkasi birinchi sahifada ko'rinib tursin).
3. **Add file → Upload files** tugmasini bosing, ochilgan ZIP ichidagi barcha fayl va papkalarni (`Ctrl + A`) tortib tashlang va **Commit changes** tugmasini bosing.

### 3-qadam: Vercel va Supabase'ni saytning o'zida ulash (`vercel.com`)
1. [vercel.com/dashboard](https://vercel.com/dashboard) saytida loyihangizni oching (yoki yangi repo bo'lsa **Add New... → Project → Import** qiling).
2. **Settings → General → Root Directory** bo'limi bo'sh (`./`) ekanligini tekshiring (`index.html` turgan joy).
3. Yuqori menyudan **Storage** (yoki **Integrations**) bo'limiga o'ting → **Connect Store / Browse Marketplace → Supabase** ni tanlang va Supabase loyihangizga **Connect** bosing.
   - Bu amal `SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_URL` va `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_ANON_KEY` o'zgaruvchilarini Vercel'ga avtomatik yozadi. Kod barcha nom variantlarini o'zi taniydi!
4. Yuqoridagi **Deployments** bo'limiga o'ting → eng oxirgi deploy yonidagi `•••` menyusidan **Redeploy** tugmasini bosing (yangi o'zgaruvchilar kuchga kirishi uchun).
5. Tekshirish: brauzerda `https://SIZNING-SAYTINGIZ.vercel.app/api/config` manzilini oching — `"configured": true` chiqadi.

### 4-qadam: Telegram botga ulash (`@BotFather`)
1. Telegram'da **@BotFather** ga kiring:
   - Agar botingiz bo'lmasa `/newbot` orqali yarating va berilgan **HTTP API Token** (`123456789:ABC...`) ni nusxalab oling.
2. `/mybots` → botingizni tanlang → **Bot Settings → Menu Button → Configure menu button**:
   - Vercel manzilingizni yuboring (`https://SIZNING-SAYTINGIZ.vercel.app`) va tugma nomini yozing (masalan: `Davomat`).
3. Xohlasangiz **Bot Settings → Configure Mini App → Enable Mini App** bo'limiga ham xuddi shu Vercel URL manzilini kiriting.

### 5-qadam: Ilovaning o'zida Birinchi Adminni faollashtirish
1. Endi ilovani **Telegram botingiz ichidan** (yoki brauzerda Vercel manzilingizdan) oching.
2. Ekranda avtomatik ravishda **"Birinchi Administratorni sozlash"** oynasi chiqadi:
   - Ro'yxatdan o'z ismingizni tanlang (masalan, `Otabek` yoki `Oybek`).
   - Telegram ichida ochgan bo'lsangiz, **Telegram ID** raqamingiz o'zi yozilgan bo'ladi (brauzerda ochsangiz `@userinfobot` bergan ID raqamni yozasiz).
   - O'zingizga **PIN-parol** (masalan, 4–6 xonali) o'rnating — bu kompyuter brauzeridan ham kira olishingiz uchun kerak.
   - `@BotFather` bergan **Bot Token**ni kiriting (shunda kriptografik HMAC-SHA256 himoyasi darhol yonadi).
   - **"Administrator sifatida faollashtirish"** tugmasini bosing — tayyor!
3. Qolgan 12 nafar jamoa a'zosini ulash uchun Admin panel → **Jamoa** bo'limiga kiring va har bir xodim yonidagi **"6-xonali kod"** tugmasini bosib, kodni xodimga yuboring (yoki ularning Telegram ID raqamini yozib qo'ying).
