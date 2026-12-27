// Vercel Serverless Function: /api/config
// Vercel Environment Variables'dan (SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_TELEGRAM_IDS)
// brauzerga xavfsiz ommaviy konfiguratsiyani uzatadi.
// DIQQAT: bu yerga hech qachon SUPABASE_SERVICE_ROLE_KEY yoki BOT_TOKEN qo'ymang!

module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  const adminIdsRaw = process.env.ADMIN_TELEGRAM_IDS || '';
  const adminTelegramIds = adminIdsRaw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s));

  res.status(200).json({
    supabaseUrl: (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    supabaseAnonKey: (process.env.SUPABASE_ANON_KEY || '').trim(),
    adminTelegramIds,
  });
};
