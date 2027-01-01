// Vercel Serverless Function: /api/config
// Vercel veb-saytida Supabase integratsiyasi ("Connect" / OAuth) ulanganida
// yoki Environment Variables qo'shilganida ommaviy URL va Publishable/Anon kalitni
// avtomatik aniqlab, frontendga xavfsiz uzatadi.
//
// XAVFSIZLIK KAFOLATI:
// SERVICE_ROLE, SECRET, sb_secret_, TOKEN yoki DATABASE parollari HECH QACHON o'qilmaydi va uzatilmaydi.

const FORBIDDEN_KEY_RE = /SERVICE_ROLE|SECRET|PRIVATE|PASSWORD|POSTGRES|DATABASE|BOT_TOKEN|JWT/i;

function normalizeSupabaseUrl(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

function isSafePublicKey(val) {
  const clean = String(val || '').trim();
  if (!clean) return false;
  // sb_secret_... yoki postgres:// satrlarini bloklash
  if (/^sb_secret_/i.test(clean)) return false;
  if (/^postgres(ql)?:\/\//i.test(clean)) return false;
  return true;
}

function pickEnv(exactNames, suffixRe, validator) {
  for (const name of exactNames) {
    if (FORBIDDEN_KEY_RE.test(name)) continue;
    const val = String(process.env[name] || '').trim();
    if (val && validator(val)) {
      return { key: name, val };
    }
  }

  // Maxsus prefiks bilan ulangan Vercel <-> Supabase integratsiyalari uchun (masalan: DAVOMAT_SUPABASE_URL)
  for (const name of Object.keys(process.env || {})) {
    if (FORBIDDEN_KEY_RE.test(name)) continue;
    if (!suffixRe.test(name)) continue;
    const val = String(process.env[name] || '').trim();
    if (val && validator(val)) {
      return { key: name, val };
    }
  }

  return { key: '', val: '' };
}

module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  const urlMatch = pickEnv(
    [
      'SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_URL',
      'VITE_SUPABASE_URL',
      'PUBLIC_SUPABASE_URL',
    ],
    /(^|_)SUPABASE_URL$/i,
    (v) => /^https?:\/\/.+/i.test(v)
  );

  const keyMatch = pickEnv(
    [
      'SUPABASE_PUBLISHABLE_KEY',
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      'SUPABASE_ANON_KEY',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'VITE_SUPABASE_PUBLISHABLE_KEY',
      'VITE_SUPABASE_ANON_KEY',
      'PUBLIC_SUPABASE_ANON_KEY',
    ],
    /(^|_)SUPABASE_(PUBLISHABLE_KEY|ANON_KEY|PUBLIC_KEY)$/i,
    isSafePublicKey
  );

  const supabaseUrl = normalizeSupabaseUrl(urlMatch.val);
  const supabaseAnonKey = keyMatch.val.trim();

  res.status(200).json({
    ok: true,
    version: '4.0.0',
    configured: Boolean(supabaseUrl && supabaseAnonKey),
    supabaseUrl,
    supabaseAnonKey,
    source: {
      urlEnv: urlMatch.key || null,
      keyEnv: keyMatch.key || null,
    },
  });
};
