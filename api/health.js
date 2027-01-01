// Vercel Serverless Function: /api/health
// Supabase Free Tier avto-pauza (inactivity pause) bo'lib qolmasligi uchun
// minimal baza so'rovini (rpc_health_ping) bajaradi.
// GitHub Actions kunlik cron yoki monitoring xizmatlari tomonidan chaqiriladi.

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
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  const startedAt = Date.now();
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
    res.status(503).json({
      ok: false,
      service: 'davomat-mini-app',
      version: '4.0.0',
      database: 'unconfigured',
      latency_ms: Date.now() - startedAt,
    });
    return;
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/rpc_health_ping`, {
      method: 'POST',
      headers: {
        apikey: supabaseKey,
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: ctrl.signal,
    });
    clearTimeout(timer);

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      res.status(503).json({
        ok: false,
        service: 'davomat-mini-app',
        version: '4.0.0',
        database: 'error',
        http_status: response.status,
        detail: errText.slice(0, 180),
        latency_ms: Date.now() - startedAt,
      });
      return;
    }

    const ping = await response.json();
    res.status(200).json({
      ok: true,
      service: 'davomat-mini-app',
      version: '4.0.0',
      database: 'connected',
      timezone: ping && ping.timezone ? ping.timezone : 'Asia/Tashkent',
      local_date: ping && ping.local_date ? ping.local_date : null,
      local_time: ping && ping.local_time ? ping.local_time : null,
      server_ts: ping && ping.server_ts ? ping.server_ts : new Date().toISOString(),
      latency_ms: Date.now() - startedAt,
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      service: 'davomat-mini-app',
      version: '4.0.0',
      database: 'unreachable',
      detail: err && err.message ? String(err.message) : 'Network timeout',
      latency_ms: Date.now() - startedAt,
    });
  }
};
