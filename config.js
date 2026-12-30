// Davomat Nazorati — Zaxira konfiguratsiya fayli
//
// 1) Tavsiya etilgan usul (Vercel + GitHub + Supabase Connect):
//    Ushbu faylni tahrirlash SHART EMAS! Vercel'da Supabase integratsiyasini
//    ulaganingizda /api/config barcha o'zgaruvchilarni avtomatik oladi.
//    Yoki ilova ochildi deguncha ekranning o'zida URL va Publishable Key'ni ulashingiz mumkin.
//
// 2) Faqat statik server (vercel.com/drop) ishlatsangizgina quyiga yozishingiz mumkin.
//    DIQQAT: Hech qachon service_role yoki sb_secret_ kalitini bu yerga yozmang!

window.APP_CONFIG = window.APP_CONFIG || {
  SUPABASE_URL: '',
  SUPABASE_ANON_KEY: '',
};
