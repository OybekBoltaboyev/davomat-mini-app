// Davomat Nazorati v2 — Mijoz (Client) konfiguratsiyasi
//
// 1) Agar Vercel Git / CLI orqali deploy qilsangiz, bu faylni o'zgartirish shart emas:
//    Vercel Environment Variables (SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_TELEGRAM_IDS)
//    /api/config endpoint orqali avtomatik yuklanadi.
//
// 2) Agar vercel.com/drop (statik papka) orqali deploy qilsangiz, /api/config ishlamasligi mumkin.
//    Bunday holda quyidagi maydonlarga Supabase Project Settings -> API dan olingan qiymatlarni yozing:
//
// DIQQAT: Faqat ANON (publishable) kalitni qo'ying! service_role kalitini HECH QACHON yozmang!

window.APP_CONFIG = window.APP_CONFIG || {
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
  ADMIN_TELEGRAM_IDS: [], // Masalan: ['123456789']
};
