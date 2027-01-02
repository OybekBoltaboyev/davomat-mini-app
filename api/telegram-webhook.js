// Vercel Serverless Function: /api/telegram-webhook
// @Qrupni_davomat_bot ga xodim "/start" yoki "/holat" yuborganida
// X-Telegram-Bot-Api-Secret-Token sarlavhasini tekshirib, Supabase RPC orqali
// xodimga bugungi holati, kunlik eslatma vaqtlari va Mini App tugmasini yuboradi.
//
// XAVFSIZLIK:
// Bot Token faqat Supabase ichidagi himoyalangan app_secrets jadvalida saqlanadi;
// Vercel muhitida hech qanday maxfiy token saqlanmaydi va uzatilmaydi.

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
  if (/^sb_secret_/i.test(clean)) return false;
  if (/^postgres(ql)?:\/\//i.test(clean)) return false;
  return true;
}

function pickEnv(exactNames, suffixRe, validator) {
  for (const name of exactNames) {
    if (FORBIDDEN_KEY_RE.test(name)) continue;
    const val = String(process.env[name] || '').trim();
    if (val && validator(val)) return val;
  }
  for (const name of Object.keys(process.env || {})) {
    if (FORBIDDEN_KEY_RE.test(name)) continue;
    if (!suffixRe.test(name)) continue;
    const val = String(process.env[name] || '').trim();
    if (val && validator(val)) return val;
  }
  return '';
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method !== 'POST') {
    res.status(200).json({ ok: true, endpoint: 'telegram-webhook' });
    return;
  }

  const secretHeader = String(req.headers['x-telegram-bot-api-secret-token'] || '').trim();
  if (!secretHeader) {
    res.status(401).json({ ok: false, error: 'missing_secret_token' });
    return;
  }

  const supabaseUrl = normalizeSupabaseUrl(
    pickEnv(
      ['SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'VITE_SUPABASE_URL', 'PUBLIC_SUPABASE_URL'],
      /(^|_)SUPABASE_URL$/i,
      (v) => /^https?:\/\/.+/i.test(v)
    )
  );

  const supabaseKey = pickEnv(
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

  if (!supabaseUrl || !supabaseKey) {
    res.status(503).json({ ok: false, error: 'supabase_unconfigured' });
    return;
  }

  let updatePayload = req.body;
  if (typeof updatePayload === 'string') {
    try {
      updatePayload = JSON.parse(updatePayload);
    } catch (_) {
      updatePayload = null;
    }
  }

  if (!updatePayload || typeof updatePayload !== 'object') {
    res.status(200).json({ ok: true, ignored: true });
    return;
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/rpc_telegram_bot_webhook`, {
      method: 'POST',
      headers: {
        apikey: supabaseKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_secret_token: secretHeader,
        p_update: updatePayload,
      }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);

    if (!response.ok) {
      res.status(200).json({ ok: false, status: response.status });
      return;
    }

    const data = await response.json().catch(() => ({ ok: true }));
    res.status(200).json(data || { ok: true });
  } catch (_) {
    res.status(200).json({ ok: false, error: 'rpc_timeout' });
  }
};
