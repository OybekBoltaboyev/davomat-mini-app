/* =====================================================================
   Davomat Nazorati v2 — Telegram Mini App (RBAC + Supabase + Selfi + GPS)
   - Supabase PostgreSQL + Storage + RLS (with HMAC-SHA256 initData ready)
   - Automatic Demo Mode fallback when SUPABASE_URL/ANON_KEY are empty
   - Client-side Canvas selfie compression (<= 800px, JPEG ~0.62 -> ~50-100 KB)
   - Server-time check-in/out + Haversine GPS geofencing
   ===================================================================== */

(() => {
  'use strict';

  const THEME_STORAGE_KEY = 'davomat_v2_theme_pref';
  const DEMO_STORAGE_KEY = 'davomat_v2_demo_state';
  const DEFAULT_OFFICE_LAT = 41.311081;
  const DEFAULT_OFFICE_LNG = 69.240562;
  const DEFAULT_RADIUS_M = 100;
  const DEFAULT_WORK_START = '08:45';
  const DEFAULT_WORK_END = '18:30';
  const DEFAULT_TZ = 'Asia/Tashkent';

  const INITIAL_EMPLOYEES = [
    { full_name: 'Otabek', role: 'admin', username: 'otabek_admin', telegram_id: 100000001 },
    { full_name: 'Azizbek', role: 'employee', username: 'azizbek_uz', telegram_id: 100000002 },
    { full_name: 'Ahrorbek', role: 'employee', username: 'ahrorbek', telegram_id: 100000003 },
    { full_name: 'Ğofurjon', role: 'employee', username: 'gofurjon', telegram_id: null },
    { full_name: 'Oybek', role: 'employee', username: 'oybek', telegram_id: null },
    { full_name: 'Muzaffar', role: 'employee', username: 'muzaffar', telegram_id: null },
    { full_name: 'Jörabek', role: 'employee', username: 'jorabek', telegram_id: null },
    { full_name: 'Suhbatjon', role: 'employee', username: 'suhbatjon', telegram_id: null },
    { full_name: 'Sardor', role: 'employee', username: 'sardor', telegram_id: null },
    { full_name: 'Ixtiyor', role: 'employee', username: 'ixtiyor', telegram_id: null },
    { full_name: 'Ganjavoy', role: 'employee', username: 'ganjavoy', telegram_id: null },
    { full_name: 'Mirzobek', role: 'employee', username: 'mirzobek', telegram_id: null },
    { full_name: 'Oşpaz', role: 'employee', username: 'oshpaz', telegram_id: null },
  ];

  const MONTHS_UZ = ['yan', 'fev', 'mar', 'apr', 'may', 'iyn', 'iyl', 'avg', 'sen', 'okt', 'noy', 'dek'];
  const WEEKDAYS_UZ = ['Yak', 'Dush', 'Sesh', 'Chor', 'Pay', 'Jum', 'Shan'];

  const VERIFY_LABELS = {
    pending: 'Tekshirilmoqda',
    approved: 'Tasdiqlangan',
    rejected: 'Rad etilgan',
    admin_entry: 'Admin kiritgan',
  };

  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

  const app = {
    mode: 'loading', // 'supabase' | 'demo'
    config: { supabaseUrl: '', supabaseAnonKey: '', adminTelegramIds: [] },
    backend: null,
    tgUser: null,
    tgInitData: '',
    currentUser: null,
    settings: {
      id: 1,
      work_start: DEFAULT_WORK_START,
      work_end: DEFAULT_WORK_END,
      timezone: DEFAULT_TZ,
      office_name: 'Asosiy ishxona',
      office_lat: DEFAULT_OFFICE_LAT,
      office_lng: DEFAULT_OFFICE_LNG,
      geofence_radius_m: DEFAULT_RADIUS_M,
      require_gps: false,
      auto_approve_users: false,
      admin_telegram_ids: [],
    },
    serverClock: {
      offsetMs: 0,
      timezone: DEFAULT_TZ,
      localDate: '',
      localTime: '',
    },
    users: [],
    logs: [],
    themePref: loadThemePref(),
    ui: {
      adminSelfCheckMode: false,
      empTab: 'empPanelToday',
      empHistoryRange: 'month',
      adminTab: 'panelDaily',
      dailyDate: '',
      dailyFilter: 'all',
      reportView: 'card',
      reportRange: 'month',
      admFormStatus: 'Ishda',
      admFormPenalty: "Yo'q",
      admFormPunishment: 'Talab etilmaydi',
      pendingLinkUserId: null,
      reviewLogId: null,
      selfieDraft: null, // { action, blob, previewUrl, sizeKB, width, height, lat, lng, distanceMeters, serverTime, serverDate, lateMin, earlyMin }
    },
  };

  let toastTimer = null;
  let clockInterval = null;

  // =====================================================================
  // Helpers: Date, Time, Security, Haversine, UI Feedback
  // =====================================================================

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatTzParts(dateObj, timeZone) {
    try {
      const dtf = new Intl.DateTimeFormat('en-CA', {
        timeZone: timeZone || DEFAULT_TZ,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      const parts = {};
      dtf.formatToParts(dateObj).forEach((p) => {
        if (p.type !== 'literal') parts[p.type] = p.value;
      });
      const hh = parts.hour === '24' ? '00' : parts.hour;
      return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        time: `${hh}:${parts.minute}`,
      };
    } catch (_) {
      return {
        date: `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`,
        time: `${pad2(dateObj.getHours())}:${pad2(dateObj.getMinutes())}`,
      };
    }
  }

  function getServerNowLocal() {
    const adjusted = new Date(Date.now() + (app.serverClock.offsetMs || 0));
    return formatTzParts(adjusted, app.settings.timezone || DEFAULT_TZ);
  }

  function shiftDateISO(isoDate, deltaDays) {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  function getMonthStartISO(isoDate) {
    const [y, m] = isoDate.split('-');
    return `${y}-${m}-01`;
  }

  function formatDateHuman(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
    const today = getServerNowLocal().date;
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const base = `${d}-${MONTHS_UZ[m - 1]}, ${WEEKDAYS_UZ[dt.getUTCDay()]}`;
    if (isoDate === today) return `Bugun • ${base}`;
    if (isoDate === shiftDateISO(today, -1)) return `Kecha • ${base}`;
    if (isoDate === shiftDateISO(today, 1)) return `Ertaga • ${base}`;
    return `${base} ${y}`;
  }

  function formatDateShort(isoDate) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '';
    const [y, m, d] = isoDate.split('-').map(Number);
    return `${pad2(d)}.${pad2(m)}.${y}`;
  }

  function parseTimeToMinutes(str) {
    if (!str || typeof str !== 'string') return null;
    const m = str.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  function normalizeTimeStr(str) {
    const mins = parseTimeToMinutes(str);
    if (mins === null) return '';
    return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
  }

  function computeMetrics(status, arrivalTime, departureTime, workStart, workEnd) {
    if (status !== 'Ishda') {
      return { arrival_status: '', late_minutes: 0, departure_status: '', early_minutes: 0 };
    }
    const startMin = parseTimeToMinutes(workStart) ?? parseTimeToMinutes(DEFAULT_WORK_START);
    const endMin = parseTimeToMinutes(workEnd) ?? parseTimeToMinutes(DEFAULT_WORK_END);
    const arrMin = parseTimeToMinutes(arrivalTime);
    const depMin = parseTimeToMinutes(departureTime);

    let arrival_status = '';
    let late_minutes = 0;
    if (arrMin !== null) {
      if (arrMin > startMin) {
        arrival_status = 'Kech qoldi';
        late_minutes = arrMin - startMin;
      } else {
        arrival_status = 'Vaqtida';
      }
    }

    let departure_status = '';
    let early_minutes = 0;
    if (depMin !== null) {
      if (depMin < endMin) {
        departure_status = 'Erta ketdi';
        early_minutes = endMin - depMin;
      } else {
        departure_status = 'Vaqtida';
      }
    }

    return { arrival_status, late_minutes, departure_status, early_minutes };
  }

  function calculateDistanceMeters(lat1, lng1, lat2, lng2) {
    if ([lat1, lng1, lat2, lng2].some((v) => typeof v !== 'number' || Number.isNaN(v))) {
      return null;
    }
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.asin(Math.min(1, Math.sqrt(a)));
    return Math.round(R * c);
  }

  function buildMapsUrl(lat, lng) {
    if (typeof lat !== 'number' || typeof lng !== 'number' || Number.isNaN(lat) || Number.isNaN(lng)) return '';
    return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
  }

  function offsetCoordsByMeters(baseLat, baseLng, northMeters, eastMeters = 0) {
    const latOffset = northMeters / 111320;
    const lngOffset = eastMeters / (111320 * Math.cos((baseLat * Math.PI) / 180));
    return {
      lat: Number((baseLat + latOffset).toFixed(6)),
      lng: Number((baseLng + lngOffset).toFixed(6)),
    };
  }

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getInitials(name) {
    const parts = String(name || '?').trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return String(name || '?').slice(0, 2).toUpperCase();
  }

  function genUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
      const r = (Math.random() * 16) | 0;
      const v = ch === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function isTgVersionAtLeast(ver) {
    try {
      return Boolean(tg && typeof tg.isVersionAtLeast === 'function' && tg.isVersionAtLeast(ver));
    } catch (_) {
      return false;
    }
  }

  function haptic(type = 'light') {
    if (!tg || !tg.HapticFeedback) return;
    try {
      if (['success', 'warning', 'error'].includes(type)) tg.HapticFeedback.notificationOccurred(type);
      else if (type === 'select') tg.HapticFeedback.selectionChanged();
      else tg.HapticFeedback.impactOccurred(type);
    } catch (_) {}
  }

  function showToast(message, isError = false) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('is-error', isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 3000);
  }

  async function copyText(text, successMsg = 'Nusxalandi!') {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        haptic('success');
        showToast(successMsg);
        return true;
      }
    } catch (_) {}

    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) {
        haptic('success');
        showToast(successMsg);
        return true;
      }
    } catch (_) {}

    showToast("Avtomatik nusxalab bo'lmadi", true);
    return false;
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    haptic('success');
    showToast(`${filename} yuklab olindi`);
  }

  function confirmAction(message) {
    return new Promise((resolve) => {
      if (tg && typeof tg.showConfirm === 'function' && isTgVersionAtLeast('6.2')) {
        try {
          tg.showConfirm(message, (ok) => resolve(Boolean(ok)));
          return;
        } catch (_) {}
      }
      resolve(window.confirm(message));
    });
  }

  function isOutsideRadius(distanceMeters) {
    const r = Number(app.settings.geofence_radius_m || DEFAULT_RADIUS_M);
    return typeof distanceMeters === 'number' && !Number.isNaN(distanceMeters) && distanceMeters > r;
  }

  // =====================================================================
  // Theme & Telegram Initialization
  // =====================================================================

  function loadThemePref() {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (['auto', 'light', 'dark'].includes(saved)) return saved;
    } catch (_) {}
    return 'auto';
  }

  function saveThemePref(pref) {
    app.themePref = pref;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch (_) {}
    applyTheme();
  }

  function applyTheme() {
    const pref = app.themePref || 'auto';
    let effective = 'light';
    if (pref === 'dark') effective = 'dark';
    else if (pref === 'light') effective = 'light';
    else if (tg && (tg.colorScheme === 'dark' || tg.colorScheme === 'light')) effective = tg.colorScheme;
    else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) effective = 'dark';

    const root = document.documentElement;
    root.setAttribute('data-theme', effective);
    ['--tg-bg', '--tg-surface', '--tg-surface-muted', '--tg-text', '--tg-hint', '--tg-button', '--tg-button-text'].forEach(
      (k) => root.style.removeProperty(k)
    );

    if (pref === 'auto' && tg && tg.themeParams && Object.keys(tg.themeParams).length > 0) {
      const p = tg.themeParams;
      if (p.secondary_bg_color) root.style.setProperty('--tg-bg', p.secondary_bg_color);
      if (p.section_bg_color || p.bg_color) root.style.setProperty('--tg-surface', p.section_bg_color || p.bg_color);
      if (p.text_color) root.style.setProperty('--tg-text', p.text_color);
      if (p.hint_color) root.style.setProperty('--tg-hint', p.hint_color);
      if (p.button_color) root.style.setProperty('--tg-button', p.button_color);
      if (p.button_text_color) root.style.setProperty('--tg-button-text', p.button_text_color);
    }

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', effective === 'dark' ? '#17202B' : '#FFFFFF');

    if (tg && isTgVersionAtLeast('6.1')) {
      try {
        tg.setHeaderColor(effective === 'dark' ? '#17202B' : '#FFFFFF');
        tg.setBackgroundColor(effective === 'dark' ? '#0E141B' : '#F3F5F8');
      } catch (_) {}
    }

    const iconEl = document.getElementById('themeIcon');
    if (iconEl) {
      iconEl.innerHTML =
        effective === 'dark'
          ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'
          : '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>';
    }

    document.querySelectorAll('#themeSelectGroup .seg-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.themePref === pref);
    });
  }

  function initTelegramContext() {
    if (tg) {
      try {
        tg.ready();
        tg.expand();
        if (typeof tg.onEvent === 'function') tg.onEvent('themeChanged', applyTheme);
      } catch (_) {}
      if (tg.initData) app.tgInitData = String(tg.initData);
      if (tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.id) {
        app.tgUser = tg.initDataUnsafe.user;
      }
    }
  }

  // =====================================================================
  // Selfie Canvas Compression & GPS Acquisition
  // =====================================================================

  function canvasToBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Rasmni siqishda xatolik yuz berdi'));
        },
        'image/jpeg',
        quality
      );
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("Rasmni o'qishda xatolik"));
      reader.readAsDataURL(blob);
    });
  }

  async function compressSelfieFile(file, maxSize = 800, initialQuality = 0.62) {
    const imgUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Rasm formati qo'llab-quvvatlanmadi"));
        el.src = imgUrl;
      });

      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const width = Math.max(1, Math.round(img.width * scale));
      const height = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      let quality = initialQuality;
      let blob = await canvasToBlob(canvas, quality);

      // Agar 110 KB dan katta bo'lsa, ~50-100 KB oralig'iga keltirish uchun yana siqish
      if (blob.size > 110 * 1024) {
        quality = 0.48;
        blob = await canvasToBlob(canvas, quality);
      }
      if (blob.size > 180 * 1024) {
        quality = 0.36;
        blob = await canvasToBlob(canvas, quality);
      }

      const previewUrl = await blobToDataUrl(blob);
      return {
        blob,
        previewUrl,
        width,
        height,
        quality,
        sizeKB: Math.max(1, Math.round(blob.size / 1024)),
      };
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  }

  function getGpsCoordinates(timeoutMs = 8000) {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve({ lat: null, lng: null, accuracy: null, error: 'Brauzerda GPS mavjud emas' });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracy: Math.round(pos.coords.accuracy || 0),
            error: null,
          });
        },
        (err) => {
          resolve({
            lat: null,
            lng: null,
            accuracy: null,
            error: err && err.code === 1 ? 'GPS ruxsati berilmagan' : 'GPS signal topilmadi',
          });
        },
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 15000 }
      );
    });
  }

  function makeSampleSelfieDataUrl(label, bgHex, accentHex) {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 600;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 480, 600);
    grad.addColorStop(0, bgHex);
    grad.addColorStop(1, '#0F172A');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 480, 600);

    // Subtle silhouette avatar
    ctx.fillStyle = accentHex;
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.arc(240, 225, 86, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(240, 460, 145, 130, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(240, 220, 58, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(240, 440, 108, Math.PI, 0);
    ctx.fill();

    // Watermark card
    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
    ctx.fillRect(24, 502, 432, 74);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 24px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, 240, 535);
    ctx.fillStyle = '#CBD5E1';
    ctx.font = '16px Inter, sans-serif';
    ctx.fillText('Namuna selfi (Demo)', 240, 560);

    return canvas.toDataURL('image/jpeg', 0.65);
  }

  // =====================================================================
  // Runtime Config Loader (/api/config -> window.APP_CONFIG)
  // =====================================================================

  async function loadRuntimeConfig() {
    const fallback = window.APP_CONFIG || {};
    let remote = {};

    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1800);
        const res = await fetch('./api/config', { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
          remote = await res.json();
        }
      } catch (_) {
        // Static server or vercel.com/drop without serverless /api/config
      }
    }

    const supabaseUrl = String(remote.supabaseUrl || fallback.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const supabaseAnonKey = String(remote.supabaseAnonKey || fallback.SUPABASE_ANON_KEY || '').trim();
    const rawAdmins = Array.isArray(remote.adminTelegramIds)
      ? remote.adminTelegramIds
      : Array.isArray(fallback.ADMIN_TELEGRAM_IDS)
      ? fallback.ADMIN_TELEGRAM_IDS
      : [];

    app.config = {
      supabaseUrl,
      supabaseAnonKey,
      adminTelegramIds: rawAdmins.map((x) => String(x).trim()).filter((x) => /^\d+$/.test(x)),
    };
  }

  // =====================================================================
  // Backend 1: Supabase (PostgreSQL + Storage + RLS)
  // =====================================================================

  function createSupabaseBackend() {
    const headers = {};
    if (app.tgUser && app.tgUser.id) headers['x-telegram-id'] = String(app.tgUser.id);
    if (app.tgInitData) headers['x-telegram-init-data'] = app.tgInitData;

    const client = window.supabase.createClient(app.config.supabaseUrl, app.config.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers },
    });

    async function getServerNow() {
      const { data, error } = await client.rpc('get_server_now');
      if (error) throw error;
      return data;
    }

    async function syncUser(tgUser) {
      const bootstrapAdmin = Boolean(
        tgUser && app.config.adminTelegramIds.includes(String(tgUser.id))
      );
      const { data, error } = await client.rpc('sync_telegram_user', {
        p_first_name: tgUser.first_name || '',
        p_last_name: tgUser.last_name || '',
        p_username: tgUser.username || '',
        p_bootstrap_admin: bootstrapAdmin,
      });
      if (error) throw error;
      return data;
    }

    async function fetchSettings() {
      const { data, error } = await client.from('settings').select('*').eq('id', 1).maybeSingle();
      if (error) throw error;
      return data || app.settings;
    }

    async function updateSettings(patch) {
      const { data, error } = await client
        .from('settings')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', 1)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    }

    async function fetchUsers() {
      const { data, error } = await client.from('users').select('*').order('created_at', { ascending: true });
      if (error) throw error;
      return data || [];
    }

    async function saveUser(userObj) {
      if (userObj.id) {
        const { id, ...rest } = userObj;
        const { data, error } = await client.from('users').update(rest).eq('id', id).select('*').single();
        if (error) throw error;
        return data;
      } else {
        const { data, error } = await client.from('users').insert(userObj).select('*').single();
        if (error) throw error;
        return data;
      }
    }

    async function deleteUser(userId) {
      const { error } = await client.from('users').delete().eq('id', userId);
      if (error) throw error;
    }

    async function fetchLogs({ userId = null, fromDate = null, toDate = null } = {}) {
      let query = client.from('attendance_logs').select('*').order('work_date', { ascending: false });
      if (userId) query = query.eq('user_id', userId);
      if (fromDate) query = query.gte('work_date', fromDate);
      if (toDate) query = query.lte('work_date', toDate);
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    }

    async function uploadSelfie(blob, workDate, userId, action) {
      const path = `${workDate}/${userId}_${action}_${genUuid()}.jpg`;
      const { error } = await client.storage.from('selfies').upload(path, blob, {
        contentType: 'image/jpeg',
        upsert: false,
      });
      if (error) throw error;
      const { data } = client.storage.from('selfies').getPublicUrl(path);
      return data.publicUrl;
    }

    async function submitCheck({ action, selfieUrl, lat, lng, note }) {
      const { data, error } = await client.rpc('employee_submit_check', {
        p_action: action,
        p_selfie_url: selfieUrl,
        p_lat: lat,
        p_lng: lng,
        p_note: note || '',
      });
      if (error) throw error;
      return data;
    }

    async function upsertLogAdmin(payload) {
      const { data, error } = await client
        .from('attendance_logs')
        .upsert({ ...payload, updated_at: new Date().toISOString() }, { onConflict: 'user_id,work_date' })
        .select('*')
        .single();
      if (error) throw error;
      return data;
    }

    async function updateLogById(logId, patch) {
      const { data, error } = await client
        .from('attendance_logs')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', logId)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    }

    async function deleteLog(logId) {
      const { error } = await client.from('attendance_logs').delete().eq('id', logId);
      if (error) throw error;
    }

    return {
      getServerNow,
      syncUser,
      fetchSettings,
      updateSettings,
      fetchUsers,
      saveUser,
      deleteUser,
      fetchLogs,
      uploadSelfie,
      submitCheck,
      upsertLogAdmin,
      updateLogById,
      deleteLog,
    };
  }

  // =====================================================================
  // Backend 2: Demo Mode (localStorage fallback for preview & testing)
  // =====================================================================

  function makeInitialDemoData() {
    const nowParts = formatTzParts(new Date(), DEFAULT_TZ);
    const today = nowParts.date;
    const yesterday = shiftDateISO(today, -1);

    const settings = {
      id: 1,
      work_start: DEFAULT_WORK_START,
      work_end: DEFAULT_WORK_END,
      timezone: DEFAULT_TZ,
      office_name: 'Asosiy ishxona (Toshkent)',
      office_lat: DEFAULT_OFFICE_LAT,
      office_lng: DEFAULT_OFFICE_LNG,
      geofence_radius_m: DEFAULT_RADIUS_M,
      require_gps: false,
      auto_approve_users: false,
      admin_telegram_ids: [100000001],
    };

    const users = INITIAL_EMPLOYEES.map((e, i) => ({
      id: `demo-user-${i + 1}`,
      telegram_id: e.telegram_id,
      telegram_username: e.username,
      full_name: e.full_name,
      role: e.role,
      is_active: true,
      is_approved: true,
      created_at: new Date().toISOString(),
      last_login_at: e.telegram_id ? new Date().toISOString() : null,
    }));

    // 1 pending unregistered Telegram login so admin can test linking
    users.push({
      id: 'demo-pending-1',
      telegram_id: 777888999,
      telegram_username: 'yangi_xodim',
      full_name: 'Javohir (yangi TG)',
      role: 'employee',
      is_active: true,
      is_approved: false,
      created_at: new Date().toISOString(),
      last_login_at: new Date().toISOString(),
    });

    const near = offsetCoordsByMeters(settings.office_lat, settings.office_lng, 32, 10);
    const far = offsetCoordsByMeters(settings.office_lat, settings.office_lng, 350, 0);
    const farDist = calculateDistanceMeters(far.lat, far.lng, settings.office_lat, settings.office_lng);
    const nearDist = calculateDistanceMeters(near.lat, near.lng, settings.office_lat, settings.office_lng);

    const ahrorSelfie = makeSampleSelfieDataUrl('Ahrorbek • 09:08', '#B4232E', '#FDECEE');
    const otabekSelfie = makeSampleSelfieDataUrl('Otabek • 08:40', '#0E7A4D', '#E6F6EE');

    const logs = [
      {
        id: 'demo-log-1',
        user_id: 'demo-user-1', // Otabek (on time, inside geofence, approved)
        work_date: today,
        status: 'Ishda',
        check_in_at: new Date().toISOString(),
        arrival_time: '08:40',
        arrival_status: 'Vaqtida',
        late_minutes: 0,
        check_in_selfie_url: otabekSelfie,
        lat: near.lat,
        lng: near.lng,
        distance_meters: nearDist,
        check_in_note: '',
        check_out_at: null,
        departure_time: '',
        departure_status: '',
        early_minutes: 0,
        check_out_selfie_url: '',
        check_out_lat: null,
        check_out_lng: null,
        check_out_distance_meters: null,
        check_out_note: '',
        verification_status: 'approved',
        verified_by: 'demo-user-1',
        verified_at: new Date().toISOString(),
        rejection_reason: '',
        note: '',
        penalty_status: "Yo'q",
        penalty_reason: '',
        punishment_status: 'Talab etilmaydi',
        extra_note: '',
        scheduled_start: DEFAULT_WORK_START,
        scheduled_end: DEFAULT_WORK_END,
      },
      {
        id: 'demo-log-2',
        user_id: 'demo-user-3', // Ahrorbek (late + 350m outside + pending selfie!)
        work_date: today,
        status: 'Ishda',
        check_in_at: new Date().toISOString(),
        arrival_time: '09:08',
        arrival_status: 'Kech qoldi',
        late_minutes: 23,
        check_in_selfie_url: ahrorSelfie,
        lat: far.lat,
        lng: far.lng,
        distance_meters: farDist,
        check_in_note: "Yo'lda tirbandlik bo'ldi",
        check_out_at: null,
        departure_time: '',
        departure_status: '',
        early_minutes: 0,
        check_out_selfie_url: '',
        check_out_lat: null,
        check_out_lng: null,
        check_out_distance_meters: null,
        check_out_note: '',
        verification_status: 'pending',
        verified_by: null,
        verified_at: null,
        rejection_reason: '',
        note: "Yo'lda tirbandlik bo'ldi",
        penalty_status: 'Jarimaga tushdi',
        penalty_reason: '23 daq kechikish',
        punishment_status: "O'tamagan",
        extra_note: '',
        scheduled_start: DEFAULT_WORK_START,
        scheduled_end: DEFAULT_WORK_END,
      },
      {
        id: 'demo-log-3',
        user_id: 'demo-user-2', // Azizbek yesterday (history visible for employee!)
        work_date: yesterday,
        status: 'Ishda',
        check_in_at: new Date(Date.now() - 86400000).toISOString(),
        arrival_time: '08:42',
        arrival_status: 'Vaqtida',
        late_minutes: 0,
        check_in_selfie_url: makeSampleSelfieDataUrl('Azizbek • 08:42', '#1B5EB5', '#EBF3FE'),
        lat: near.lat,
        lng: near.lng,
        distance_meters: nearDist,
        check_in_note: '',
        check_out_at: new Date(Date.now() - 50000000).toISOString(),
        departure_time: '18:35',
        departure_status: 'Vaqtida',
        early_minutes: 0,
        check_out_selfie_url: '',
        check_out_lat: null,
        check_out_lng: null,
        check_out_distance_meters: null,
        check_out_note: '',
        verification_status: 'approved',
        verified_by: 'demo-user-1',
        verified_at: new Date().toISOString(),
        rejection_reason: '',
        note: '',
        penalty_status: "Yo'q",
        penalty_reason: '',
        punishment_status: 'Talab etilmaydi',
        extra_note: '',
        scheduled_start: DEFAULT_WORK_START,
        scheduled_end: DEFAULT_WORK_END,
      },
      {
        id: 'demo-log-4',
        user_id: 'demo-user-9', // Sardor yesterday (excused)
        work_date: yesterday,
        status: 'Ruxsatli',
        check_in_at: null,
        arrival_time: '',
        arrival_status: '',
        late_minutes: 0,
        check_in_selfie_url: '',
        lat: null,
        lng: null,
        distance_meters: null,
        check_in_note: '',
        check_out_at: null,
        departure_time: '',
        departure_status: '',
        early_minutes: 0,
        check_out_selfie_url: '',
        check_out_lat: null,
        check_out_lng: null,
        check_out_distance_meters: null,
        check_out_note: '',
        verification_status: 'admin_entry',
        verified_by: 'demo-user-1',
        verified_at: new Date().toISOString(),
        rejection_reason: '',
        note: 'Shifokorga oldindan ruxsat so‘radi',
        penalty_status: "Yo'q",
        penalty_reason: '',
        punishment_status: 'Talab etilmaydi',
        extra_note: '',
        scheduled_start: DEFAULT_WORK_START,
        scheduled_end: DEFAULT_WORK_END,
      },
    ];

    return { activeRole: 'employee', settings, users, logs };
  }

  function loadDemoStore() {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.logs)) {
          return parsed;
        }
      }
    } catch (_) {}
    const fresh = makeInitialDemoData();
    saveDemoStore(fresh);
    return fresh;
  }

  function saveDemoStore(store) {
    try {
      localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(store));
    } catch (_) {
      showToast("Demo xotira to'ldi", true);
    }
  }

  function createDemoBackend() {
    let store = loadDemoStore();

    return {
      isDemo: true,
      getActiveDemoRole: () => store.activeRole || 'employee',
      setActiveDemoRole: (role) => {
        store.activeRole = role;
        saveDemoStore(store);
      },
      resetDemo: () => {
        store = makeInitialDemoData();
        saveDemoStore(store);
      },
      async getServerNow() {
        const now = new Date();
        const parts = formatTzParts(now, store.settings.timezone || DEFAULT_TZ);
        return {
          server_ts: now.toISOString(),
          local_date: parts.date,
          local_time: parts.time,
          timezone: store.settings.timezone || DEFAULT_TZ,
          work_start: store.settings.work_start,
          work_end: store.settings.work_end,
          geofence_radius_m: store.settings.geofence_radius_m,
        };
      },
      async syncUser() {
        if (store.activeRole === 'admin') {
          return store.users.find((u) => u.id === 'demo-user-1') || store.users.find((u) => u.role === 'admin');
        }
        return store.users.find((u) => u.id === 'demo-user-2') || store.users.find((u) => u.role === 'employee');
      },
      async fetchSettings() {
        return { ...store.settings };
      },
      async updateSettings(patch) {
        store.settings = { ...store.settings, ...patch, updated_at: new Date().toISOString() };
        saveDemoStore(store);
        return { ...store.settings };
      },
      async fetchUsers() {
        return store.users.map((u) => ({ ...u }));
      },
      async saveUser(userObj) {
        if (userObj.id) {
          const idx = store.users.findIndex((u) => u.id === userObj.id);
          if (idx >= 0) {
            store.users[idx] = { ...store.users[idx], ...userObj };
            saveDemoStore(store);
            return { ...store.users[idx] };
          }
        }
        const created = {
          id: genUuid(),
          telegram_id: userObj.telegram_id ?? null,
          telegram_username: userObj.telegram_username || null,
          full_name: userObj.full_name,
          role: userObj.role || 'employee',
          is_active: userObj.is_active !== false,
          is_approved: userObj.is_approved !== false,
          created_at: new Date().toISOString(),
          last_login_at: null,
        };
        store.users.push(created);
        saveDemoStore(store);
        return { ...created };
      },
      async deleteUser(userId) {
        store.users = store.users.filter((u) => u.id !== userId);
        store.logs = store.logs.filter((l) => l.user_id !== userId);
        saveDemoStore(store);
      },
      async fetchLogs({ userId = null, fromDate = null, toDate = null } = {}) {
        return store.logs
          .filter((l) => {
            if (userId && l.user_id !== userId) return false;
            if (fromDate && l.work_date < fromDate) return false;
            if (toDate && l.work_date > toDate) return false;
            return true;
          })
          .sort((a, b) => b.work_date.localeCompare(a.work_date))
          .map((l) => ({ ...l }));
      },
      async uploadSelfie(blob) {
        return blobToDataUrl(blob);
      },
      async submitCheck({ action, selfieUrl, lat, lng, note }) {
        const now = new Date();
        const parts = formatTzParts(now, store.settings.timezone || DEFAULT_TZ);
        const workDate = parts.date;
        const userId = app.currentUser.id;
        const distance =
          typeof lat === 'number' && typeof lng === 'number'
            ? calculateDistanceMeters(lat, lng, store.settings.office_lat, store.settings.office_lng)
            : null;

        let rec = store.logs.find((l) => l.user_id === userId && l.work_date === workDate);
        const cleanNote = String(note || '').trim();

        if (action === 'check_in') {
          if (rec && rec.check_in_at) {
            throw new Error(`Bugun kelish allaqachon qayd etilgan (${rec.arrival_time}).`);
          }
          const metrics = computeMetrics('Ishda', parts.time, '', store.settings.work_start, store.settings.work_end);
          if (!rec) {
            rec = {
              id: genUuid(),
              user_id: userId,
              work_date: workDate,
              status: 'Ishda',
              check_out_at: null,
              departure_time: '',
              departure_status: '',
              early_minutes: 0,
              check_out_selfie_url: '',
              check_out_lat: null,
              check_out_lng: null,
              check_out_distance_meters: null,
              check_out_note: '',
              penalty_status: "Yo'q",
              penalty_reason: '',
              punishment_status: 'Talab etilmaydi',
              extra_note: '',
              note: '',
              scheduled_start: store.settings.work_start,
              scheduled_end: store.settings.work_end,
            };
            store.logs.push(rec);
          }
          Object.assign(rec, {
            status: 'Ishda',
            check_in_at: now.toISOString(),
            arrival_time: parts.time,
            arrival_status: metrics.arrival_status,
            late_minutes: metrics.late_minutes,
            check_in_selfie_url: selfieUrl,
            lat,
            lng,
            distance_meters: distance,
            check_in_note: cleanNote,
            verification_status: 'pending',
            rejection_reason: '',
            note: cleanNote || rec.note,
            scheduled_start: store.settings.work_start,
            scheduled_end: store.settings.work_end,
            updated_at: now.toISOString(),
          });
        } else {
          if (!rec || (!rec.check_in_at && !rec.arrival_time)) {
            throw new Error('Avval "Keldim (Selfi)" tugmasi orqali kelishni qayd eting.');
          }
          if (rec.check_out_at) {
            throw new Error(`Bugun ketish allaqachon qayd etilgan (${rec.departure_time}).`);
          }
          const metrics = computeMetrics(
            'Ishda',
            rec.arrival_time,
            parts.time,
            store.settings.work_start,
            store.settings.work_end
          );
          Object.assign(rec, {
            check_out_at: now.toISOString(),
            departure_time: parts.time,
            departure_status: metrics.departure_status,
            early_minutes: metrics.early_minutes,
            check_out_selfie_url: selfieUrl,
            check_out_lat: lat,
            check_out_lng: lng,
            check_out_distance_meters: distance,
            check_out_note: cleanNote,
            verification_status: 'pending',
            note: cleanNote ? (rec.note ? `${rec.note} | Ketish: ${cleanNote}` : `Ketish: ${cleanNote}`) : rec.note,
            updated_at: now.toISOString(),
          });
        }

        saveDemoStore(store);
        return { ...rec };
      },
      async upsertLogAdmin(payload) {
        let rec = store.logs.find((l) => l.user_id === payload.user_id && l.work_date === payload.work_date);
        if (rec) {
          Object.assign(rec, payload, { updated_at: new Date().toISOString() });
        } else {
          rec = {
            id: genUuid(),
            check_in_at: null,
            check_in_selfie_url: '',
            lat: null,
            lng: null,
            distance_meters: null,
            check_in_note: '',
            check_out_at: null,
            check_out_selfie_url: '',
            check_out_lat: null,
            check_out_lng: null,
            check_out_distance_meters: null,
            check_out_note: '',
            verified_by: app.currentUser?.id || null,
            verified_at: new Date().toISOString(),
            rejection_reason: '',
            ...payload,
            updated_at: new Date().toISOString(),
          };
          store.logs.push(rec);
        }
        saveDemoStore(store);
        return { ...rec };
      },
      async updateLogById(logId, patch) {
        const rec = store.logs.find((l) => l.id === logId);
        if (!rec) throw new Error('Yozuv topilmadi');
        Object.assign(rec, patch, { updated_at: new Date().toISOString() });
        saveDemoStore(store);
        return { ...rec };
      },
      async deleteLog(logId) {
        store.logs = store.logs.filter((l) => l.id !== logId);
        saveDemoStore(store);
      },
    };
  }

  // =====================================================================
  // Data Refresh & Auth Flow
  // =====================================================================

  function showAuthCard(cardId) {
    document.getElementById('authGateSection').hidden = false;
    document.getElementById('employeeWorkspace').hidden = true;
    document.getElementById('adminWorkspace').hidden = true;
    document.getElementById('employeeBottomNav').hidden = true;
    document.getElementById('adminBottomNav').hidden = true;
    document.getElementById('adminScheduleBar').hidden = true;
    document.getElementById('adminSelfCheckBtn').hidden = true;
    document.getElementById('quickCopyBtn').hidden = true;

    ['authLoadingCard', 'authOpenTgCard', 'authPendingCard', 'authErrorCard'].forEach((id) => {
      document.getElementById(id).hidden = id !== cardId;
    });
  }

  async function syncServerClock() {
    const server = await app.backend.getServerNow();
    if (server && server.server_ts) {
      app.serverClock.offsetMs = new Date(server.server_ts).getTime() - Date.now();
    }
    if (server && server.timezone) {
      app.serverClock.timezone = server.timezone;
    }
    const local = getServerNowLocal();
    app.serverClock.localDate = local.date;
    app.serverClock.localTime = local.time;
    if (!app.ui.dailyDate) app.ui.dailyDate = local.date;
    updateClockDisplays();

    clearInterval(clockInterval);
    clockInterval = setInterval(updateClockDisplays, 15000);
  }

  function updateClockDisplays() {
    const local = getServerNowLocal();
    app.serverClock.localDate = local.date;
    app.serverClock.localTime = local.time;
    const pill = document.getElementById('serverClockPill');
    if (pill) pill.textContent = local.time;
    const empTime = document.getElementById('empServerTimeLabel');
    if (empTime) empTime.textContent = local.time;
    if (app.currentUser && app.currentUser.is_approved) {
      const sub = document.getElementById('headerSubtitle');
      if (sub) {
        sub.textContent = `${app.currentUser.full_name} • ${local.time} • ${app.mode === 'supabase' ? 'Supabase' : 'Demo'}`;
      }
    }
  }

  async function refreshAllData() {
    await syncServerClock();
    app.settings = await app.backend.fetchSettings();
    const isAdmin = app.currentUser && app.currentUser.role === 'admin';

    if (isAdmin) {
      app.users = await app.backend.fetchUsers();
      app.logs = await app.backend.fetchLogs({});
    } else if (app.currentUser) {
      app.users = [app.currentUser];
      app.logs = await app.backend.fetchLogs({ userId: app.currentUser.id });
    }

    renderWorkspace();
  }

  async function bootAuth() {
    showAuthCard('authLoadingCard');

    try {
      await loadRuntimeConfig();
      const hasSupabase = Boolean(app.config.supabaseUrl && app.config.supabaseAnonKey && window.supabase);

      if (hasSupabase) {
        app.mode = 'supabase';
        app.backend = createSupabaseBackend();
        document.getElementById('demoBanner').hidden = true;
        document.getElementById('resetDemoBtn').hidden = true;

        if (!app.tgUser || !app.tgUser.id) {
          showAuthCard('authOpenTgCard');
          document.getElementById('headerSubtitle').textContent = 'Telegram talab qilinadi';
          return;
        }
      } else {
        app.mode = 'demo';
        app.backend = createDemoBackend();
        document.getElementById('demoBanner').hidden = false;
        document.getElementById('resetDemoBtn').hidden = false;
        app.tgUser = { id: 100000002, first_name: 'Azizbek', username: 'azizbek_uz' };
      }

      const syncedUser = await app.backend.syncUser(app.tgUser);
      app.currentUser = syncedUser;

      if (!syncedUser || !syncedUser.is_active) {
        showAuthCard('authErrorCard');
        document.getElementById('authErrorText').textContent = 'Profilingiz administrator tomonidan arxivlangan.';
        return;
      }

      if (!syncedUser.is_approved) {
        showAuthCard('authPendingCard');
        document.getElementById('pendingTgIdText').textContent = String(syncedUser.telegram_id || app.tgUser?.id || '—');
        document.getElementById('pendingUsernameText').textContent = syncedUser.telegram_username
          ? `@${syncedUser.telegram_username}`
          : '';
        document.getElementById('headerSubtitle').textContent = 'Tasdiqlash kutilmoqda';
        return;
      }

      await refreshAllData();

      // Default report range: current month
      const today = getServerNowLocal().date;
      document.getElementById('reportFromInput').value = getMonthStartISO(today);
      document.getElementById('reportToInput').value = today;
      renderWorkspace();
    } catch (err) {
      showAuthCard('authErrorCard');
      document.getElementById('authErrorText').textContent = err?.message || 'Server bilan bog‘lanishda xatolik.';
      document.getElementById('headerSubtitle').textContent = 'Xatolik';
    }
  }

  function getUserById(id) {
    return app.users.find((u) => u.id === id) || null;
  }

  function getActiveUsers() {
    return app.users.filter((u) => u.is_active !== false && u.is_approved !== false);
  }

  function getPendingUsers() {
    return app.users.filter((u) => u.is_approved === false && u.is_active !== false);
  }

  // =====================================================================
  // Workspace Switch & Header Rendering
  // =====================================================================

  function renderWorkspace() {
    if (!app.currentUser) return;
    document.getElementById('authGateSection').hidden = true;

    const isAdmin = app.currentUser.role === 'admin';
    const showEmployeeView = !isAdmin || app.ui.adminSelfCheckMode;

    // Update Demo switcher highlight
    if (app.mode === 'demo') {
      document.getElementById('demoRoleEmployeeBtn').classList.toggle('is-active', !isAdmin);
      document.getElementById('demoRoleAdminBtn').classList.toggle('is-active', isAdmin);
    }

    // Header badges & subtitle
    const roleBadge = document.getElementById('headerRoleBadge');
    roleBadge.textContent = isAdmin ? 'Admin' : 'Xodim';
    roleBadge.className = `badge badge-xs ${isAdmin ? 'badge-blue' : 'badge-green'}`;
    const nowTime = app.serverClock.localTime || getServerNowLocal().time;
    document.getElementById('headerSubtitle').textContent =
      `${app.currentUser.full_name} • ${nowTime} • ${app.mode === 'supabase' ? 'Supabase' : 'Demo'}`;

    document.getElementById('adminSelfCheckBtn').hidden = !isAdmin;
    document.getElementById('quickCopyBtn').hidden = showEmployeeView;
    document.getElementById('adminScheduleBar').hidden = showEmployeeView;

    if (showEmployeeView) {
      document.getElementById('adminWorkspace').hidden = true;
      document.getElementById('adminBottomNav').hidden = true;
      document.getElementById('employeeWorkspace').hidden = false;
      document.getElementById('employeeBottomNav').hidden = false;
      document.getElementById('empBackBanner').hidden = !isAdmin;
      switchEmployeeTab(app.ui.empTab, true);
    } else {
      document.getElementById('employeeWorkspace').hidden = true;
      document.getElementById('employeeBottomNav').hidden = true;
      document.getElementById('adminWorkspace').hidden = false;
      document.getElementById('adminBottomNav').hidden = false;

      document.getElementById('workStartInput').value = app.settings.work_start || DEFAULT_WORK_START;
      document.getElementById('workEndInput').value = app.settings.work_end || DEFAULT_WORK_END;
      switchAdminTab(app.ui.adminTab, true);
    }
  }

  function switchEmployeeTab(tabId, skipHaptic = false) {
    app.ui.empTab = tabId;
    document.querySelectorAll('#employeeWorkspace .tab-panel').forEach((p) => {
      p.classList.toggle('is-active', p.id === tabId);
    });
    document.querySelectorAll('#employeeBottomNav .nav-item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.empTab === tabId);
    });
    if (!skipHaptic) haptic('select');
    if (tabId === 'empPanelToday') renderEmployeeToday();
    if (tabId === 'empPanelHistory') renderEmployeeHistory();
  }

  function switchAdminTab(tabId, skipHaptic = false) {
    app.ui.adminTab = tabId;
    document.querySelectorAll('#adminWorkspace .tab-panel').forEach((p) => {
      p.classList.toggle('is-active', p.id === tabId);
    });
    document.querySelectorAll('#adminBottomNav .nav-item').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tabId);
    });
    if (!skipHaptic) haptic('select');
    if (tabId === 'panelDaily') renderAdminDaily();
    if (tabId === 'panelReport') renderReportScreen();
    if (tabId === 'panelLog') renderLogScreen();
    if (tabId === 'panelTeam') renderTeamScreen();
  }

  // =====================================================================
  // Shared UI Builders (Geofence badge, Verify badge, Selfie thumbnails)
  // =====================================================================

  function getStatusBadgeClass(status) {
    if (status === 'Ishda') return 'badge-green';
    if (status === 'Ruxsatli') return 'badge-blue';
    if (status === 'Dam olish') return 'badge-neutral';
    if (status === 'Sababsiz kelmadi') return 'badge-red';
    return 'badge-neutral';
  }

  function getVerifyBadge(status) {
    const label = VERIFY_LABELS[status] || status;
    if (status === 'approved') return `<span class="badge badge-green">✓ ${escapeHtml(label)}</span>`;
    if (status === 'rejected') return `<span class="badge badge-red">× ${escapeHtml(label)}</span>`;
    if (status === 'pending') return `<span class="badge badge-amber">⏳ ${escapeHtml(label)}</span>`;
    return `<span class="badge badge-neutral">${escapeHtml(label)}</span>`;
  }

  function renderGeoRowHtml(lat, lng, distanceMeters, prefixLabel = '') {
    if (typeof lat !== 'number' || typeof lng !== 'number') {
      return '';
    }
    const url = buildMapsUrl(lat, lng);
    const outside = isOutsideRadius(distanceMeters);
    const label = prefixLabel ? `${prefixLabel}: ` : '';
    const text = outside
      ? `⚠️ ${label}Ishxonadan ${distanceMeters} m uzoqda`
      : `✅ ${label}Ishxona hududida (${distanceMeters ?? 0} m)`;

    return `
      <div class="geo-row ${outside ? 'is-outside' : 'is-inside'}">
        <span>${escapeHtml(text)}</span>
        <a class="map-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">📍 Xaritada ko'rish</a>
      </div>
    `;
  }

  function renderSelfieThumbsHtml(log) {
    const items = [];
    if (log.check_in_selfie_url) {
      items.push(`
        <button type="button" class="selfie-thumb-btn" data-review-log="${escapeHtml(log.id)}">
          <img class="selfie-thumb-img" src="${escapeHtml(log.check_in_selfie_url)}" alt="Kelish selfisi">
          <span>Kelish selfi</span>
        </button>
      `);
    }
    if (log.check_out_selfie_url) {
      items.push(`
        <button type="button" class="selfie-thumb-btn" data-review-log="${escapeHtml(log.id)}">
          <img class="selfie-thumb-img" src="${escapeHtml(log.check_out_selfie_url)}" alt="Ketish selfisi">
          <span>Ketish selfi</span>
        </button>
      `);
    }
    return items.length ? `<div class="thumb-row">${items.join('')}</div>` : '';
  }

  // =====================================================================
  // Employee Screen Rendering
  // =====================================================================

  function renderEmployeeToday() {
    const u = app.currentUser;
    const local = getServerNowLocal();
    const todayLog = app.logs.find((l) => l.user_id === u.id && l.work_date === local.date) || null;

    document.getElementById('empAvatarInitials').textContent = getInitials(u.full_name);
    document.getElementById('empProfileName').textContent = u.full_name;
    document.getElementById('empProfileHandle').textContent = u.telegram_username
      ? `@${u.telegram_username} • ID: ${u.telegram_id || '—'}`
      : `Telegram ID: ${u.telegram_id || '—'}`;
    document.getElementById('empRoleChip').textContent = u.role === 'admin' ? 'Admin' : 'Xodim';
    document.getElementById('empTodayDateLabel').textContent = formatDateShort(local.date);
    document.getElementById('empServerTimeLabel').textContent = local.time;
    document.getElementById('empScheduleLabel').textContent = `${app.settings.work_start}–${app.settings.work_end}`;
    document.getElementById('empRadiusLabel').textContent = `${app.settings.geofence_radius_m} m`;

    const checkInBtn = document.getElementById('empCheckInBtn');
    const checkOutBtn = document.getElementById('empCheckOutBtn');
    const checkInSub = document.getElementById('empCheckInSub');
    const checkOutSub = document.getElementById('empCheckOutSub');

    const hasCheckedIn = Boolean(todayLog && (todayLog.check_in_at || todayLog.arrival_time));
    const hasCheckedOut = Boolean(todayLog && (todayLog.check_out_at || todayLog.departure_time));
    const isNonWork = Boolean(todayLog && todayLog.status !== 'Ishda');

    if (isNonWork) {
      checkInBtn.classList.add('is-disabled');
      checkOutBtn.classList.add('is-disabled');
      checkInSub.textContent = todayLog.status;
      checkOutSub.textContent = todayLog.status;
    } else {
      checkInBtn.classList.toggle('is-disabled', hasCheckedIn);
      checkInSub.textContent = hasCheckedIn ? `Qayd etilgan: ${todayLog.arrival_time}` : 'Ishga kelishni belgilash';

      checkOutBtn.classList.toggle('is-disabled', !hasCheckedIn || hasCheckedOut);
      checkOutSub.textContent = hasCheckedOut
        ? `Qayd etilgan: ${todayLog.departure_time}`
        : hasCheckedIn
        ? 'Ishdan ketishni belgilash'
        : 'Avval kelishni belgilang';
    }

    const card = document.getElementById('empTodayStatusCard');
    if (!todayLog) {
      card.innerHTML = `
        <div class="empty-state" style="padding: 16px 8px;">
          <p class="empty-state-title">Bugun hali qayd kiritilmagan</p>
          <p class="empty-state-desc">Yuqoridagi <strong>Keldim (Selfi)</strong> tugmasini bosib ish kunini boshlang.</p>
        </div>
      `;
      return;
    }

    card.innerHTML = `
      <div class="section-head">
        <h2 class="section-title">Bugungi qayd</h2>
        <div class="badge-row">
          <span class="badge ${getStatusBadgeClass(todayLog.status)}">${escapeHtml(todayLog.status)}</span>
          ${getVerifyBadge(todayLog.verification_status)}
        </div>
      </div>
      ${
        todayLog.status === 'Ishda'
          ? `
        <div class="log-times">
          <span>Keldi: <strong>${escapeHtml(todayLog.arrival_time || '—')}</strong> ${
            todayLog.late_minutes > 0 ? `<span class="badge badge-amber badge-xs">Kech ${todayLog.late_minutes} daq</span>` : todayLog.arrival_time ? '<span class="badge badge-green badge-xs">Vaqtida</span>' : ''
          }</span>
          <span>Ketdi: <strong>${escapeHtml(todayLog.departure_time || '—')}</strong> ${
            todayLog.early_minutes > 0 ? `<span class="badge badge-amber badge-xs">Erta ${todayLog.early_minutes} daq</span>` : todayLog.departure_time ? '<span class="badge badge-green badge-xs">Vaqtida</span>' : ''
          }</span>
        </div>`
          : ''
      }
      ${renderGeoRowHtml(todayLog.lat, todayLog.lng, todayLog.distance_meters, 'Kelish')}
      ${renderGeoRowHtml(todayLog.check_out_lat, todayLog.check_out_lng, todayLog.check_out_distance_meters, 'Ketish')}
      ${renderSelfieThumbsHtml(todayLog)}
      ${todayLog.note ? `<div class="log-note"><strong>Izoh:</strong> ${escapeHtml(todayLog.note)}</div>` : ''}
      ${
        todayLog.verification_status === 'rejected' && todayLog.rejection_reason
          ? `<div class="log-penalty-box is-unpaid"><strong>Rad etish sababi:</strong> ${escapeHtml(todayLog.rejection_reason)}</div>`
          : ''
      }
      ${
        todayLog.penalty_status !== "Yo'q"
          ? `<div class="log-penalty-box ${todayLog.punishment_status === "O'tamagan" ? 'is-unpaid' : 'is-paid'}">
              <strong>Jarima:</strong> ${escapeHtml(todayLog.penalty_status)}${todayLog.penalty_reason ? ` • ${escapeHtml(todayLog.penalty_reason)}` : ''}<br>
              <strong>Jazo:</strong> ${escapeHtml(todayLog.punishment_status)}
            </div>`
          : ''
      }
    `;
  }

  function renderEmployeeHistory() {
    const today = getServerNowLocal().date;
    const range = app.ui.empHistoryRange;
    let fromDate = '';
    if (range === 'month') fromDate = getMonthStartISO(today);
    else if (range === 'week') fromDate = shiftDateISO(today, -6);

    const records = app.logs
      .filter((l) => l.user_id === app.currentUser.id && (!fromDate || l.work_date >= fromDate))
      .sort((a, b) => b.work_date.localeCompare(a.work_date));

    let presentDays = 0;
    let lateMin = 0;
    let offDays = 0;
    let penalties = 0;

    records.forEach((r) => {
      if (r.status === 'Ishda') presentDays++;
      else if (r.status === 'Ruxsatli' || r.status === 'Dam olish') offDays++;
      lateMin += Number(r.late_minutes || 0);
      if (r.penalty_status !== "Yo'q") penalties++;
    });

    document.getElementById('empHistoryKpiGrid').innerHTML = `
      <div class="kpi-card is-green"><div class="kpi-label">Ishda</div><div class="kpi-value">${presentDays}</div><div class="kpi-sub">kun</div></div>
      <div class="kpi-card is-amber"><div class="kpi-label">Kechikish</div><div class="kpi-value">${lateMin}</div><div class="kpi-sub">daqiqa</div></div>
      <div class="kpi-card is-blue"><div class="kpi-label">Ruxsat/Dam</div><div class="kpi-value">${offDays}</div><div class="kpi-sub">kun</div></div>
      <div class="kpi-card is-red"><div class="kpi-label">Jarima/Qarz</div><div class="kpi-value">${penalties}</div><div class="kpi-sub">marta</div></div>
    `;

    const listEl = document.getElementById('empHistoryList');
    if (records.length === 0) {
      listEl.innerHTML = `
        <div class="card empty-state">
          <p class="empty-state-title">Tarix bo'sh</p>
          <p class="empty-state-desc">Tanlangan davrda yozuvlar topilmadi.</p>
        </div>`;
      return;
    }

    listEl.innerHTML = records
      .map(
        (r) => `
      <article class="log-card">
        <div class="log-card-head">
          <div class="log-emp-name">${escapeHtml(formatDateHuman(r.work_date))}</div>
          <div class="badge-row">
            <span class="badge ${getStatusBadgeClass(r.status)}">${escapeHtml(r.status)}</span>
            ${getVerifyBadge(r.verification_status)}
          </div>
        </div>
        ${
          r.status === 'Ishda'
            ? `<div class="log-times">
                <span>Keldi: <strong>${escapeHtml(r.arrival_time || '—')}</strong>${r.late_minutes > 0 ? ` (+${r.late_minutes} daq)` : ''}</span>
                <span>Ketdi: <strong>${escapeHtml(r.departure_time || '—')}</strong>${r.early_minutes > 0 ? ` (-${r.early_minutes} daq)` : ''}</span>
              </div>`
            : ''
        }
        ${renderGeoRowHtml(r.lat, r.lng, r.distance_meters, 'Kelish')}
        ${renderSelfieThumbsHtml(r)}
        ${r.note ? `<div class="log-note">${escapeHtml(r.note)}</div>` : ''}
        ${
          r.penalty_status !== "Yo'q"
            ? `<div class="log-penalty-box ${r.punishment_status === "O'tamagan" ? 'is-unpaid' : 'is-paid'}">
                <strong>${escapeHtml(r.penalty_status)}</strong>${r.penalty_reason ? ` • ${escapeHtml(r.penalty_reason)}` : ''} • ${escapeHtml(r.punishment_status)}
              </div>`
            : ''
        }
      </article>`
      )
      .join('');
  }

  // =====================================================================
  // Selfie Check-In / Check-Out Flow (Employee)
  // =====================================================================

  async function handleSelfieFileSelected(action, file) {
    if (!file) return;
    showToast('Rasm siqilmoqda va GPS olinmoqda...');

    try {
      const [compressed, gps, serverNow] = await Promise.all([
        compressSelfieFile(file, 800, 0.62),
        getGpsCoordinates(8000),
        app.backend.getServerNow(),
      ]);

      const serverTime = serverNow.local_time;
      const serverDate = serverNow.local_date;
      const workStart = serverNow.work_start || app.settings.work_start;
      const workEnd = serverNow.work_end || app.settings.work_end;
      const metrics = computeMetrics(
        'Ishda',
        action === 'check_in' ? serverTime : '',
        action === 'check_out' ? serverTime : '',
        workStart,
        workEnd
      );

      let distanceMeters = null;
      if (gps.lat !== null && gps.lng !== null) {
        distanceMeters = calculateDistanceMeters(
          gps.lat,
          gps.lng,
          Number(app.settings.office_lat),
          Number(app.settings.office_lng)
        );
      }

      app.ui.selfieDraft = {
        action,
        blob: compressed.blob,
        previewUrl: compressed.previewUrl,
        sizeKB: compressed.sizeKB,
        width: compressed.width,
        height: compressed.height,
        lat: gps.lat,
        lng: gps.lng,
        gpsError: gps.error,
        distanceMeters,
        serverTime,
        serverDate,
        lateMin: metrics.late_minutes,
        earlyMin: metrics.early_minutes,
      };

      openSelfieSubmitModal();
    } catch (err) {
      showToast(err?.message || "Selfini qayta ishlashda xatolik", true);
    }
  }

  function refreshSelfieGpsUi() {
    const d = app.ui.selfieDraft;
    if (!d) return;
    const badge = document.getElementById('selfieGpsBadge');
    const mapLink = document.getElementById('selfieGpsMapLink');

    if (typeof d.lat === 'number' && typeof d.lng === 'number') {
      const outside = isOutsideRadius(d.distanceMeters);
      badge.textContent = outside
        ? `⚠️ Ishxonadan ${d.distanceMeters} m uzoqda`
        : `✅ Hududda (${d.distanceMeters} m)`;
      badge.className = `badge ${outside ? 'badge-red' : 'badge-green'}`;
      mapLink.href = buildMapsUrl(d.lat, d.lng);
      mapLink.hidden = false;
    } else {
      badge.textContent = d.gpsError || 'GPS aniqlanmadi';
      badge.className = app.settings.require_gps ? 'badge badge-red' : 'badge badge-amber';
      mapLink.hidden = true;
    }
  }

  function openSelfieSubmitModal() {
    const d = app.ui.selfieDraft;
    if (!d) return;

    document.getElementById('selfieSubmitTitle').textContent =
      d.action === 'check_in' ? 'Keldim (Selfi) — Tasdiqlash' : 'Ketdim (Selfi) — Tasdiqlash';
    document.getElementById('selfiePreviewImg').src = d.previewUrl;
    document.getElementById('selfieMetaBadge').textContent = `${d.width}×${d.height} • ~${d.sizeKB} KB JPEG`;
    document.getElementById('selfieServerTimeText').textContent = `${d.serverTime} (${formatDateShort(d.serverDate)})`;

    const statusBadge = document.getElementById('selfieTimeStatusBadge');
    const noteLabel = document.getElementById('selfieNoteLabel');
    const noteInput = document.getElementById('selfieNoteInput');
    noteInput.value = '';

    const needsReason = (d.action === 'check_in' && d.lateMin > 0) || (d.action === 'check_out' && d.earlyMin > 0);
    if (d.action === 'check_in') {
      if (d.lateMin > 0) {
        statusBadge.textContent = `Kech qoldi: ${d.lateMin} daq`;
        statusBadge.className = 'badge badge-amber';
        noteLabel.textContent = `Kechikish sababi (${d.lateMin} daq) — majburiy *`;
      } else {
        statusBadge.textContent = 'Vaqtida';
        statusBadge.className = 'badge badge-green';
        noteLabel.textContent = 'Izoh (ixtiyoriy)';
      }
    } else {
      if (d.earlyMin > 0) {
        statusBadge.textContent = `Erta ketish: ${d.earlyMin} daq`;
        statusBadge.className = 'badge badge-amber';
        noteLabel.textContent = `Erta ketish sababi (${d.earlyMin} daq) — majburiy *`;
      } else {
        statusBadge.textContent = 'Vaqtida';
        statusBadge.className = 'badge badge-green';
        noteLabel.textContent = 'Izoh (ixtiyoriy)';
      }
    }
    noteInput.classList.toggle('is-required-warn', needsReason);

    // Show quick GPS simulator buttons only in Demo Mode
    document.getElementById('selfieDemoGpsBar').hidden = app.mode !== 'demo';

    refreshSelfieGpsUi();
    document.getElementById('selfieSubmitModal').hidden = false;
  }

  async function confirmSelfieSubmit() {
    const d = app.ui.selfieDraft;
    if (!d) return;

    const note = document.getElementById('selfieNoteInput').value.trim();
    const needsReason = (d.action === 'check_in' && d.lateMin > 0) || (d.action === 'check_out' && d.earlyMin > 0);

    if (needsReason && !note) {
      document.getElementById('selfieNoteInput').focus();
      showToast('Kechikish yoki erta ketish sababini yozing!', true);
      return;
    }

    if (app.settings.require_gps && (d.lat === null || d.lng === null)) {
      showToast('GPS joylashuv majburiy! Ruxsat bering.', true);
      return;
    }

    const btn = document.getElementById('confirmSelfieSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Yuklanmoqda...';

    try {
      const selfieUrl = await app.backend.uploadSelfie(d.blob, d.serverDate, app.currentUser.id, d.action);
      await app.backend.submitCheck({
        action: d.action,
        selfieUrl,
        lat: d.lat,
        lng: d.lng,
        note,
      });

      document.getElementById('selfieSubmitModal').hidden = true;
      app.ui.selfieDraft = null;
      await refreshAllData();
      haptic('success');
      showToast(d.action === 'check_in' ? 'Kelish selfisi yuborildi!' : 'Ketish selfisi yuborildi!');
    } catch (err) {
      showToast(err?.message || 'Yuborishda xatolik yuz berdi', true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Yuborish';
    }
  }

  // =====================================================================
  // Admin Daily Dashboard
  // =====================================================================

  function renderAdminDaily() {
    const date = app.ui.dailyDate || getServerNowLocal().date;
    app.ui.dailyDate = date;
    document.getElementById('dailyDateInput').value = date;
    document.getElementById('dailyDateLabel').textContent = formatDateHuman(date);

    const actives = getActiveUsers();
    const dayMap = new Map();
    app.logs.filter((l) => l.work_date === date).forEach((l) => dayMap.set(l.user_id, l));

    let present = 0;
    let late = 0;
    let absent = 0;
    let pendingVerify = 0;
    let outsideCount = 0;

    const rows = actives.map((user) => {
      const log = dayMap.get(user.id) || null;
      const hasOutside =
        log && (isOutsideRadius(log.distance_meters) || isOutsideRadius(log.check_out_distance_meters));

      if (log) {
        if (log.status === 'Ishda') present++;
        if (log.late_minutes > 0) late++;
        if (log.status === 'Sababsiz kelmadi') absent++;
        if (log.verification_status === 'pending' && (log.check_in_selfie_url || log.check_out_selfie_url)) {
          pendingVerify++;
        }
        if (hasOutside) outsideCount++;
      } else {
        absent++;
      }
      return { user, log, hasOutside };
    });

    document.getElementById('dailyOverviewGrid').innerHTML = `
      <div class="kpi-card is-green"><div class="kpi-label">Keldi</div><div class="kpi-value">${present}</div><div class="kpi-sub">Jami ${actives.length} xodim</div></div>
      <div class="kpi-card is-amber"><div class="kpi-label">Kech qoldi</div><div class="kpi-value">${late}</div><div class="kpi-sub">Bugun</div></div>
      <div class="kpi-card is-red"><div class="kpi-label">Kelmadi</div><div class="kpi-value">${absent}</div><div class="kpi-sub">Sababsiz / belgil.</div></div>
      <div class="kpi-card is-blue"><div class="kpi-label">Tasdiq kutilmoqda</div><div class="kpi-value">${pendingVerify}</div><div class="kpi-sub">Tashqarida: ${outsideCount}</div></div>
    `;

    document.querySelectorAll('#dailyFilterChips .chip-action').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.dailyFilter === app.ui.dailyFilter);
    });

    const filtered = rows.filter(({ log, hasOutside }) => {
      const f = app.ui.dailyFilter;
      if (f === 'all') return true;
      if (f === 'present') return log && log.status === 'Ishda';
      if (f === 'late') return log && log.late_minutes > 0;
      if (f === 'absent') return !log || log.status === 'Sababsiz kelmadi';
      if (f === 'pending') return log && log.verification_status === 'pending' && (log.check_in_selfie_url || log.check_out_selfie_url);
      if (f === 'outside') return hasOutside;
      return true;
    });

    const listEl = document.getElementById('adminDailyList');
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="card empty-state"><p class="empty-state-title">Xodim topilmadi</p><p class="empty-state-desc">Tanlangan filtr bo'yicha yozuv yo'q.</p></div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map(({ user, log, hasOutside }) => {
        const tgInfo = user.telegram_id
          ? `TG: ${user.telegram_id}${user.telegram_username ? ` (@${user.telegram_username})` : ''}`
          : 'TG bog‘lanmagan';
        const statusBadge = log
          ? `<span class="badge ${getStatusBadgeClass(log.status)}">${escapeHtml(log.status)}</span>`
          : `<span class="badge badge-neutral">Belgilanmagan</span>`;
        const verifyBadge =
          log && (log.check_in_selfie_url || log.check_out_selfie_url)
            ? getVerifyBadge(log.verification_status)
            : '';

        return `
        <article class="emp-daily-card ${hasOutside ? 'is-alert' : ''}">
          <div class="emp-daily-head">
            <div>
              <div class="emp-daily-name">
                ${escapeHtml(user.full_name)}
                ${user.role === 'admin' ? '<span class="badge badge-blue badge-xs">Admin</span>' : ''}
              </div>
              <div class="emp-daily-sub">${escapeHtml(tgInfo)}</div>
            </div>
            <div class="badge-row" style="justify-content:flex-end;">
              ${statusBadge}
              ${verifyBadge}
            </div>
          </div>

          ${
            log && log.status === 'Ishda'
              ? `<div class="emp-daily-times">
                  <span>Keldi: <strong>${escapeHtml(log.arrival_time || '—')}</strong> ${
                    log.late_minutes > 0 ? `<span class="badge badge-amber badge-xs">+${log.late_minutes} daq</span>` : ''
                  }</span>
                  <span>Ketdi: <strong>${escapeHtml(log.departure_time || '—')}</strong> ${
                    log.early_minutes > 0 ? `<span class="badge badge-amber badge-xs">-${log.early_minutes} daq</span>` : ''
                  }</span>
                </div>`
              : ''
          }

          ${log ? renderGeoRowHtml(log.lat, log.lng, log.distance_meters, 'Kelish') : ''}
          ${log ? renderGeoRowHtml(log.check_out_lat, log.check_out_lng, log.check_out_distance_meters, 'Ketish') : ''}
          ${log ? renderSelfieThumbsHtml(log) : ''}
          ${log && log.note ? `<div class="log-note">${escapeHtml(log.note)}</div>` : ''}
          ${
            log && log.penalty_status !== "Yo'q"
              ? `<div class="log-penalty-box ${log.punishment_status === "O'tamagan" ? 'is-unpaid' : 'is-paid'}">
                  <strong>Jarima:</strong> ${escapeHtml(log.penalty_status)}${log.penalty_reason ? ` • ${escapeHtml(log.penalty_reason)}` : ''} • ${escapeHtml(log.punishment_status)}
                </div>`
              : ''
          }

          <div class="emp-daily-actions">
            ${
              log && log.verification_status === 'pending' && (log.check_in_selfie_url || log.check_out_selfie_url)
                ? `<button type="button" class="btn btn-success" data-quick-approve="${escapeHtml(log.id)}">✓ Tasdiqlash</button>
                   <button type="button" class="btn btn-danger-ghost" data-review-log="${escapeHtml(log.id)}">✕ Rad etish</button>`
                : ''
            }
            <button type="button" class="btn btn-soft" data-edit-admin-rec="${escapeHtml(user.id)}" data-rec-date="${escapeHtml(date)}">
              ${log ? 'Tahrirlash / Jarima' : 'Kiritish'}
            </button>
          </div>
        </article>`;
      })
      .join('');
  }

  // =====================================================================
  // Admin Selfie Review Modal
  // =====================================================================

  function openSelfieReviewModal(logId) {
    const log = app.logs.find((l) => l.id === logId);
    if (!log) return;
    const user = getUserById(log.user_id);
    app.ui.reviewLogId = log.id;

    document.getElementById('reviewModalTitle').textContent = `${user?.full_name || 'Xodim'} — Selfi`;
    document.getElementById('reviewEmpMeta').textContent = `${formatDateHuman(log.work_date)} • Reja: ${log.scheduled_start}–${log.scheduled_end}`;

    document.getElementById('reviewStatusBadges').innerHTML = `
      <span class="badge ${getStatusBadgeClass(log.status)}">${escapeHtml(log.status)}</span>
      ${getVerifyBadge(log.verification_status)}
      ${log.late_minutes > 0 ? `<span class="badge badge-amber">Kech ${log.late_minutes} daq</span>` : ''}
      ${log.early_minutes > 0 ? `<span class="badge badge-amber">Erta ${log.early_minutes} daq</span>` : ''}
    `;

    const photos = [];
    if (log.check_in_selfie_url) {
      photos.push(`
        <div class="review-photo-card">
          <img src="${escapeHtml(log.check_in_selfie_url)}" alt="Kelish selfisi">
          <div class="review-photo-meta">
            <strong>Kelish: ${escapeHtml(log.arrival_time || '—')}</strong>
            ${
              typeof log.lat === 'number'
                ? `<span style="color:${isOutsideRadius(log.distance_meters) ? 'var(--red)' : 'var(--green)'}; font-weight:600;">
                    ${isOutsideRadius(log.distance_meters) ? `⚠️ Ishxonadan ${log.distance_meters} m uzoqda` : `✅ Hududda (${log.distance_meters} m)`}
                   </span>
                   <a class="map-link" href="${escapeHtml(buildMapsUrl(log.lat, log.lng))}" target="_blank" rel="noopener noreferrer">📍 Xaritada ko'rish</a>`
                : '<span class="field-hint">GPS yuborilmagan</span>'
            }
          </div>
        </div>
      `);
    }
    if (log.check_out_selfie_url) {
      photos.push(`
        <div class="review-photo-card">
          <img src="${escapeHtml(log.check_out_selfie_url)}" alt="Ketish selfisi">
          <div class="review-photo-meta">
            <strong>Ketish: ${escapeHtml(log.departure_time || '—')}</strong>
            ${
              typeof log.check_out_lat === 'number'
                ? `<span style="color:${isOutsideRadius(log.check_out_distance_meters) ? 'var(--red)' : 'var(--green)'}; font-weight:600;">
                    ${isOutsideRadius(log.check_out_distance_meters) ? `⚠️ Ishxonadan ${log.check_out_distance_meters} m uzoqda` : `✅ Hududda (${log.check_out_distance_meters} m)`}
                   </span>
                   <a class="map-link" href="${escapeHtml(buildMapsUrl(log.check_out_lat, log.check_out_lng))}" target="_blank" rel="noopener noreferrer">📍 Xaritada ko'rish</a>`
                : '<span class="field-hint">GPS yuborilmagan</span>'
            }
          </div>
        </div>
      `);
    }

    document.getElementById('reviewPhotosContainer').innerHTML =
      photos.length > 0 ? photos.join('') : '<p class="field-hint">Selfi rasmlari biriktirilmagan.</p>';

    const noteBox = document.getElementById('reviewNoteBox');
    if (log.note) {
      noteBox.innerHTML = `<strong>Xodim izohi:</strong> ${escapeHtml(log.note)}`;
      noteBox.hidden = false;
    } else {
      noteBox.hidden = true;
    }

    document.getElementById('reviewRejectionInput').value = log.rejection_reason || '';

    const isAdmin = app.currentUser && app.currentUser.role === 'admin' && !app.ui.adminSelfCheckMode;
    document.getElementById('reviewApproveBtn').hidden = !isAdmin;
    document.getElementById('reviewRejectBtn').hidden = !isAdmin;
    document.getElementById('reviewEditRecordBtn').hidden = !isAdmin;
    document.getElementById('reviewRejectionInput').closest('.field-block').hidden = !isAdmin;

    document.getElementById('selfieReviewModal').hidden = false;
  }

  async function verifyLog(logId, status, rejectionReason = '') {
    try {
      await app.backend.updateLogById(logId, {
        verification_status: status,
        rejection_reason: status === 'rejected' ? rejectionReason : '',
        verified_by: app.currentUser.id,
        verified_at: new Date().toISOString(),
      });
      await refreshAllData();
      haptic(status === 'approved' ? 'success' : 'warning');
      showToast(status === 'approved' ? 'Selfi tasdiqlandi' : 'Selfi rad etildi');
      document.getElementById('selfieReviewModal').hidden = true;
    } catch (err) {
      showToast(err?.message || 'Amalni bajarishda xatolik', true);
    }
  }

  // =====================================================================
  // Admin Manual Record / Penalty Modal
  // =====================================================================

  function openAdminRecordModal(userId, date) {
    const user = getUserById(userId);
    const existing = app.logs.find((l) => l.user_id === userId && l.work_date === date) || null;

    document.getElementById('adminRecordTitle').textContent = `${user?.full_name || 'Xodim'} (${formatDateShort(date)})`;
    document.getElementById('admRecUserId').value = userId;
    document.getElementById('admRecDate').value = date;

    if (existing) {
      app.ui.admFormStatus = existing.status;
      app.ui.admFormPenalty = existing.penalty_status || "Yo'q";
      app.ui.admFormPunishment = existing.punishment_status || 'Talab etilmaydi';
      document.getElementById('admArrivalInput').value = existing.arrival_time || '';
      document.getElementById('admDepartureInput').value = existing.departure_time || '';
      document.getElementById('admNoteInput').value = existing.note || '';
      document.getElementById('admPenaltyReasonInput').value = existing.penalty_reason || '';
      document.getElementById('admExtraNoteInput').value = existing.extra_note || '';
      document.getElementById('admDeleteRecordBtn').hidden = false;
    } else {
      app.ui.admFormStatus = 'Ishda';
      app.ui.admFormPenalty = "Yo'q";
      app.ui.admFormPunishment = 'Talab etilmaydi';
      document.getElementById('admArrivalInput').value = app.settings.work_start;
      document.getElementById('admDepartureInput').value = '';
      document.getElementById('admNoteInput').value = '';
      document.getElementById('admPenaltyReasonInput').value = '';
      document.getElementById('admExtraNoteInput').value = '';
      document.getElementById('admDeleteRecordBtn').hidden = true;
    }

    syncAdminModalVisuals();
    document.getElementById('adminRecordModal').hidden = false;
  }

  function syncAdminModalVisuals() {
    document.querySelectorAll('#admStatusGrid .status-choice').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.admStatus === app.ui.admFormStatus);
    });
    const isWorking = app.ui.admFormStatus === 'Ishda';
    document.getElementById('admTimeFields').hidden = !isWorking;
    document.getElementById('admNonWorkNote').hidden = isWorking;

    const arr = document.getElementById('admArrivalInput').value;
    const dep = document.getElementById('admDepartureInput').value;
    const m = computeMetrics(app.ui.admFormStatus, arr, dep, app.settings.work_start, app.settings.work_end);

    const ab = document.getElementById('admArrivalBadge');
    ab.textContent = !arr ? '—' : m.late_minutes > 0 ? `+${m.late_minutes} daq` : 'Vaqtida';
    ab.className = `badge badge-xs ${!arr ? 'badge-neutral' : m.late_minutes > 0 ? 'badge-amber' : 'badge-green'}`;

    const db = document.getElementById('admDepartureBadge');
    db.textContent = !dep ? '—' : m.early_minutes > 0 ? `-${m.early_minutes} daq` : 'Vaqtida';
    db.className = `badge badge-xs ${!dep ? 'badge-neutral' : m.early_minutes > 0 ? 'badge-amber' : 'badge-green'}`;

    document.querySelectorAll('#admPenaltyGroup .seg-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.admPenalty === app.ui.admFormPenalty);
    });
    document.querySelectorAll('#admPunishmentGroup .seg-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.admPunishment === app.ui.admFormPunishment);
    });
  }

  // =====================================================================
  // Admin Report Screen
  // =====================================================================

  function populateEmployeeSelect(el, keepVal = 'all') {
    const val = keepVal || el.value || 'all';
    const opts = ['<option value="all">Barcha xodimlar</option>'];
    app.users
      .filter((u) => u.is_approved !== false)
      .forEach((u) => {
        opts.push(`<option value="${escapeHtml(u.id)}">${escapeHtml(u.full_name)}${u.is_active === false ? ' (arxiv)' : ''}</option>`);
      });
    el.innerHTML = opts.join('');
    el.value = app.users.some((u) => u.id === val) ? val : 'all';
  }

  function applyReportPreset(range) {
    app.ui.reportRange = range;
    const today = getServerNowLocal().date;
    const fromEl = document.getElementById('reportFromInput');
    const toEl = document.getElementById('reportToInput');
    if (range === 'today') {
      fromEl.value = today;
      toEl.value = today;
    } else if (range === 'week') {
      fromEl.value = shiftDateISO(today, -6);
      toEl.value = today;
    } else if (range === 'month') {
      fromEl.value = getMonthStartISO(today);
      toEl.value = today;
    } else {
      fromEl.value = '';
      toEl.value = '';
    }
    document.querySelectorAll('#reportRangePresets .chip-action').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.range === range);
    });
    renderReportScreen();
  }

  function computeReportRows() {
    const fromDate = document.getElementById('reportFromInput').value;
    const toDate = document.getElementById('reportToInput').value;
    const empFilter = document.getElementById('reportEmployeeFilter').value || 'all';
    const unpaidOnly = document.getElementById('reportUnpaidOnly').checked;

    const filteredLogs = app.logs.filter((l) => {
      if (fromDate && l.work_date < fromDate) return false;
      if (toDate && l.work_date > toDate) return false;
      if (empFilter !== 'all' && l.user_id !== empFilter) return false;
      return true;
    });

    const map = new Map();
    app.users
      .filter((u) => u.is_approved !== false)
      .forEach((u) => {
        if (empFilter !== 'all' && u.id !== empFilter) return;
        if (u.is_active === false && !filteredLogs.some((l) => l.user_id === u.id)) return;
        map.set(u.id, {
          id: u.id,
          name: u.full_name,
          totalRecords: 0,
          onTimeArrivals: 0,
          lateDays: 0,
          totalLateMinutes: 0,
          onTimeDepartures: 0,
          earlyDays: 0,
          totalEarlyMinutes: 0,
          excusedDays: 0,
          offDays: 0,
          absentDays: 0,
          outsideCount: 0,
          penaltyCount: 0,
          punishmentDone: 0,
          punishmentPending: 0,
        });
      });

    filteredLogs.forEach((l) => {
      const r = map.get(l.user_id);
      if (!r) return;
      r.totalRecords++;
      if (l.status === 'Ishda') {
        if (l.arrival_time) {
          if (l.late_minutes > 0) {
            r.lateDays++;
            r.totalLateMinutes += Number(l.late_minutes || 0);
          } else r.onTimeArrivals++;
        }
        if (l.departure_time) {
          if (l.early_minutes > 0) {
            r.earlyDays++;
            r.totalEarlyMinutes += Number(l.early_minutes || 0);
          } else r.onTimeDepartures++;
        }
      } else if (l.status === 'Ruxsatli') r.excusedDays++;
      else if (l.status === 'Dam olish') r.offDays++;
      else if (l.status === 'Sababsiz kelmadi') r.absentDays++;

      if (isOutsideRadius(l.distance_meters) || isOutsideRadius(l.check_out_distance_meters)) {
        r.outsideCount++;
      }
      if (l.penalty_status === 'Jarimaga tushdi' || l.penalty_status === 'Qarz') r.penaltyCount++;
      if (l.punishment_status === "O'tadi") r.punishmentDone++;
      if (l.punishment_status === "O'tamagan") r.punishmentPending++;
    });

    let rows = Array.from(map.values());
    if (unpaidOnly) rows = rows.filter((r) => r.punishmentPending > 0);
    return { rows, fromDate, toDate };
  }

  function renderReportScreen() {
    populateEmployeeSelect(
      document.getElementById('reportEmployeeFilter'),
      document.getElementById('reportEmployeeFilter').value || 'all'
    );
    const { rows } = computeReportRows();

    const totals = rows.reduce(
      (acc, r) => {
        acc.recs += r.totalRecords;
        acc.lateMin += r.totalLateMinutes;
        acc.outside += r.outsideCount;
        acc.pending += r.punishmentPending;
        return acc;
      },
      { recs: 0, lateMin: 0, outside: 0, pending: 0 }
    );

    document.getElementById('reportKpiGrid').innerHTML = `
      <div class="kpi-card is-green"><div class="kpi-label">Jami qaydlar</div><div class="kpi-value">${totals.recs}</div><div class="kpi-sub">${rows.length} xodim</div></div>
      <div class="kpi-card is-amber"><div class="kpi-label">Kechikish</div><div class="kpi-value">${totals.lateMin} daq</div><div class="kpi-sub">Jami</div></div>
      <div class="kpi-card is-red"><div class="kpi-label">Tashqarida</div><div class="kpi-value">${totals.outside}</div><div class="kpi-sub">GPS ogohl.</div></div>
      <div class="kpi-card is-red"><div class="kpi-label">O‘talmagan</div><div class="kpi-value">${totals.pending}</div><div class="kpi-sub">Jazo/qarz</div></div>
    `;

    const isCard = app.ui.reportView === 'card';
    document.getElementById('reportCardViewBtn').classList.toggle('is-active', isCard);
    document.getElementById('reportTableViewBtn').classList.toggle('is-active', !isCard);
    document.getElementById('reportCardsContainer').hidden = !isCard;
    document.getElementById('reportTableContainer').hidden = isCard;

    if (rows.length === 0) {
      document.getElementById('reportCardsContainer').innerHTML =
        '<div class="card empty-state"><p class="empty-state-title">Ma\'lumot topilmadi</p></div>';
      document.getElementById('reportTableBody').innerHTML = '';
      return;
    }

    document.getElementById('reportCardsContainer').innerHTML = rows
      .map(
        (r) => `
      <div class="report-emp-card">
        <div class="report-emp-head">
          <div class="report-emp-name">${escapeHtml(r.name)}</div>
          <span class="badge ${r.punishmentPending > 0 ? 'badge-red' : 'badge-neutral'}">
            ${r.punishmentPending > 0 ? `O'talmagan: ${r.punishmentPending}` : `${r.totalRecords} qayd`}
          </span>
        </div>
        <div class="stat-grid">
          <div class="stat-cell tone-green"><div class="stat-k">Vaqtida keldi</div><div class="stat-v">${r.onTimeArrivals}</div></div>
          <div class="stat-cell ${r.lateDays > 0 ? 'tone-amber' : ''}"><div class="stat-k">Kech (kun)</div><div class="stat-v">${r.lateDays}</div></div>
          <div class="stat-cell ${r.totalLateMinutes > 0 ? 'tone-amber' : ''}"><div class="stat-k">Kech (daq)</div><div class="stat-v">${r.totalLateMinutes}</div></div>
          <div class="stat-cell tone-green"><div class="stat-k">Vaqtida ketdi</div><div class="stat-v">${r.onTimeDepartures}</div></div>
          <div class="stat-cell ${r.earlyDays > 0 ? 'tone-amber' : ''}"><div class="stat-k">Erta (kun)</div><div class="stat-v">${r.earlyDays}</div></div>
          <div class="stat-cell ${r.totalEarlyMinutes > 0 ? 'tone-amber' : ''}"><div class="stat-k">Erta (daq)</div><div class="stat-v">${r.totalEarlyMinutes}</div></div>
          <div class="stat-cell tone-blue"><div class="stat-k">Ruxsatli</div><div class="stat-v">${r.excusedDays}</div></div>
          <div class="stat-cell"><div class="stat-k">Dam olish</div><div class="stat-v">${r.offDays}</div></div>
          <div class="stat-cell ${r.absentDays > 0 ? 'tone-red' : ''}"><div class="stat-k">Sababsiz</div><div class="stat-v">${r.absentDays}</div></div>
          <div class="stat-cell ${r.outsideCount > 0 ? 'tone-red' : ''}"><div class="stat-k">Tashqarida</div><div class="stat-v">${r.outsideCount}</div></div>
          <div class="stat-cell ${r.penaltyCount > 0 ? 'tone-amber' : ''}"><div class="stat-k">Jarima/Qarz</div><div class="stat-v">${r.penaltyCount}</div></div>
          <div class="stat-cell ${r.punishmentPending > 0 ? 'tone-red' : 'tone-green'}"><div class="stat-k">O'talgan/Yo'q</div><div class="stat-v">${r.punishmentDone}/${r.punishmentPending}</div></div>
        </div>
      </div>`
      )
      .join('');

    document.getElementById('reportTableBody').innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td>${escapeHtml(r.name)}</td>
        <td>${r.onTimeArrivals}</td><td>${r.lateDays}</td><td>${r.totalLateMinutes}</td>
        <td>${r.onTimeDepartures}</td><td>${r.earlyDays}</td><td>${r.totalEarlyMinutes}</td>
        <td>${r.excusedDays}</td><td>${r.offDays}</td><td>${r.absentDays}</td>
        <td style="${r.outsideCount > 0 ? 'color:var(--red);font-weight:700;' : ''}">${r.outsideCount}</td>
        <td>${r.penaltyCount}</td><td>${r.punishmentDone}</td>
        <td style="${r.punishmentPending > 0 ? 'color:var(--red);font-weight:700;' : ''}">${r.punishmentPending}</td>
      </tr>`
      )
      .join('');
  }

  // =====================================================================
  // Admin Log / History Screen
  // =====================================================================

  function getFilteredLogs() {
    const fromDate = document.getElementById('logFromInput').value;
    const toDate = document.getElementById('logToInput').value;
    const empId = document.getElementById('logEmployeeFilter').value || 'all';
    const status = document.getElementById('logStatusFilter').value || 'all';
    const verify = document.getElementById('logVerifyFilter').value || 'all';
    const unpaidOnly = document.getElementById('logUnpaidOnly').checked;
    const outsideOnly = document.getElementById('logOutsideOnly').checked;
    const q = document.getElementById('logSearchInput').value.trim().toLowerCase();

    return app.logs
      .filter((l) => {
        if (fromDate && l.work_date < fromDate) return false;
        if (toDate && l.work_date > toDate) return false;
        if (empId !== 'all' && l.user_id !== empId) return false;
        if (status !== 'all' && l.status !== status) return false;
        if (verify !== 'all' && l.verification_status !== verify) return false;
        if (unpaidOnly && l.punishment_status !== "O'tamagan") return false;
        if (outsideOnly && !isOutsideRadius(l.distance_meters) && !isOutsideRadius(l.check_out_distance_meters)) {
          return false;
        }
        if (q) {
          const uName = getUserById(l.user_id)?.full_name || '';
          const hay = [uName, l.note, l.penalty_reason, l.extra_note, l.rejection_reason].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (a.work_date === b.work_date ? (getUserById(a.user_id)?.full_name || '').localeCompare(getUserById(b.user_id)?.full_name || '') : b.work_date.localeCompare(a.work_date)));
  }

  function renderLogScreen() {
    populateEmployeeSelect(
      document.getElementById('logEmployeeFilter'),
      document.getElementById('logEmployeeFilter').value || 'all'
    );
    const logs = getFilteredLogs();
    document.getElementById('logCountLabel').textContent = `${logs.length} ta yozuv`;
    const container = document.getElementById('logListContainer');

    if (logs.length === 0) {
      container.innerHTML = `<div class="card empty-state"><p class="empty-state-title">Jurnal bo'sh</p><p class="empty-state-desc">Filtrga mos yozuv topilmadi.</p></div>`;
      return;
    }

    const groups = new Map();
    logs.forEach((l) => {
      if (!groups.has(l.work_date)) groups.set(l.work_date, []);
      groups.get(l.work_date).push(l);
    });

    container.innerHTML = Array.from(groups.entries())
      .map(
        ([date, list]) => `
      <div class="log-date-group">
        <div class="log-date-heading">${escapeHtml(formatDateHuman(date))} (${list.length})</div>
        ${list
          .map((l) => {
            const uName = getUserById(l.user_id)?.full_name || "Noma'lum";
            return `
            <article class="log-card">
              <div class="log-card-head">
                <div class="log-emp-name">${escapeHtml(uName)}</div>
                <div class="badge-row" style="justify-content:flex-end;">
                  <span class="badge ${getStatusBadgeClass(l.status)}">${escapeHtml(l.status)}</span>
                  ${getVerifyBadge(l.verification_status)}
                </div>
              </div>
              ${
                l.status === 'Ishda'
                  ? `<div class="log-times">
                      <span>Keldi: <strong>${escapeHtml(l.arrival_time || '—')}</strong>${l.late_minutes > 0 ? ` (+${l.late_minutes} daq)` : ''}</span>
                      <span>Ketdi: <strong>${escapeHtml(l.departure_time || '—')}</strong>${l.early_minutes > 0 ? ` (-${l.early_minutes} daq)` : ''}</span>
                    </div>`
                  : ''
              }
              ${renderGeoRowHtml(l.lat, l.lng, l.distance_meters, 'Kelish')}
              ${renderGeoRowHtml(l.check_out_lat, l.check_out_lng, l.check_out_distance_meters, 'Ketish')}
              ${renderSelfieThumbsHtml(l)}
              ${l.note ? `<div class="log-note">${escapeHtml(l.note)}</div>` : ''}
              ${
                l.penalty_status !== "Yo'q"
                  ? `<div class="log-penalty-box ${l.punishment_status === "O'tamagan" ? 'is-unpaid' : 'is-paid'}">
                      <strong>Jarima:</strong> ${escapeHtml(l.penalty_status)}${l.penalty_reason ? ` • ${escapeHtml(l.penalty_reason)}` : ''}<br>
                      <strong>Jazo:</strong> ${escapeHtml(l.punishment_status)}${l.extra_note ? ` • ${escapeHtml(l.extra_note)}` : ''}
                    </div>`
                  : ''
              }
              <div class="log-actions">
                ${
                  l.verification_status === 'pending' && (l.check_in_selfie_url || l.check_out_selfie_url)
                    ? `<button type="button" class="btn btn-success" data-quick-approve="${escapeHtml(l.id)}">✓ Tasdiqlash</button>`
                    : ''
                }
                ${
                  l.punishment_status === "O'tamagan"
                    ? `<button type="button" class="btn btn-secondary" data-mark-done="${escapeHtml(l.id)}">Jazo: O'tadi</button>`
                    : ''
                }
                <button type="button" class="btn btn-soft" data-edit-admin-rec="${escapeHtml(l.user_id)}" data-rec-date="${escapeHtml(l.work_date)}">Tahrirlash</button>
                <button type="button" class="btn btn-danger-ghost" data-delete-log="${escapeHtml(l.id)}">O'chirish</button>
              </div>
            </article>`;
          })
          .join('')}
      </div>`
      )
      .join('');
  }

  // =====================================================================
  // Admin Team, RBAC & Geofence Settings Screen
  // =====================================================================

  function renderTeamScreen() {
    const pendings = getPendingUsers();
    const pendingCard = document.getElementById('pendingUsersCard');
    pendingCard.hidden = pendings.length === 0;
    document.getElementById('pendingUsersCount').textContent = String(pendings.length);
    document.getElementById('pendingUsersList').innerHTML = pendings
      .map(
        (u) => `
      <div class="team-item">
        <div class="team-item-info">
          <div class="team-item-name">${escapeHtml(u.full_name)}</div>
          <div class="team-item-meta">ID: ${escapeHtml(u.telegram_id || '—')}${u.telegram_username ? ` • @${escapeHtml(u.telegram_username)}` : ''}</div>
        </div>
        <div class="team-item-actions">
          <button type="button" class="btn btn-primary btn-sm" data-link-pending="${escapeHtml(u.id)}">Bog'lash</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-delete-user="${escapeHtml(u.id)}">×</button>
        </div>
      </div>`
      )
      .join('');

    const team = app.users.filter((u) => u.is_approved !== false);
    document.getElementById('teamCountBadge').textContent = `${team.filter((u) => u.is_active !== false).length} ta`;
    document.getElementById('teamListContainer').innerHTML = team
      .map(
        (u) => `
      <div class="team-item">
        <div class="team-item-info">
          <div class="team-item-name">
            ${escapeHtml(u.full_name)}
            <span class="badge badge-xs ${u.role === 'admin' ? 'badge-blue' : 'badge-neutral'}">${u.role === 'admin' ? 'Admin' : 'Xodim'}</span>
            ${u.is_active === false ? '<span class="badge badge-xs badge-amber">Arxiv</span>' : ''}
          </div>
          <div class="team-item-meta">
            ${u.telegram_id ? `TG ID: ${escapeHtml(u.telegram_id)}` : 'TG ID bog‘lanmagan'}${u.telegram_username ? ` • @${escapeHtml(u.telegram_username)}` : ''}
          </div>
        </div>
        <div class="team-item-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-edit-emp="${escapeHtml(u.id)}">Tahrirlash</button>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-delete-user="${escapeHtml(u.id)}">O'chirish</button>
        </div>
      </div>`
      )
      .join('');

    // Populate Geofence settings form
    document.getElementById('officeNameInput').value = app.settings.office_name || 'Asosiy ishxona';
    document.getElementById('officeLatInput').value = app.settings.office_lat ?? DEFAULT_OFFICE_LAT;
    document.getElementById('officeLngInput').value = app.settings.office_lng ?? DEFAULT_OFFICE_LNG;
    document.getElementById('geofenceRadiusInput').value = app.settings.geofence_radius_m ?? DEFAULT_RADIUS_M;
    document.getElementById('requireGpsToggle').checked = Boolean(app.settings.require_gps);
    document.getElementById('previewOfficeMapLink').href = buildMapsUrl(
      Number(app.settings.office_lat),
      Number(app.settings.office_lng)
    );
    document.getElementById('storageStatsText').textContent =
      `Baza: ${app.mode === 'supabase' ? 'Supabase PostgreSQL' : 'Demo (brauzer)'} • ${app.logs.length} ta qayd • ${app.users.length} ta profil.`;
  }

  function openEditEmpModal(userId = null) {
    const u = userId ? getUserById(userId) : null;
    document.getElementById('editEmpModalTitle').textContent = u ? 'Xodimni tahrirlash' : "Yangi xodim qo'shish";
    document.getElementById('editEmpIdInput').value = u ? u.id : '';
    document.getElementById('editEmpNameInput').value = u ? u.full_name : '';
    document.getElementById('editEmpTgIdInput').value = u && u.telegram_id ? u.telegram_id : '';
    document.getElementById('editEmpUsernameInput').value = u && u.telegram_username ? u.telegram_username : '';
    document.getElementById('editEmpRoleSelect').value = u ? u.role : 'employee';
    document.getElementById('editEmpApprovedToggle').checked = u ? u.is_approved !== false : true;
    document.getElementById('editEmpActiveToggle').checked = u ? u.is_active !== false : true;
    document.getElementById('editEmpModal').hidden = false;
  }

  function openLinkPendingModal(pendingUserId) {
    const p = getUserById(pendingUserId);
    if (!p) return;
    app.ui.pendingLinkUserId = p.id;
    document.getElementById('linkPendingText').textContent =
      `${p.full_name} (ID: ${p.telegram_id}${p.telegram_username ? `, @${p.telegram_username}` : ''}) ni qaysi xodimga bog'laymiz?`;

    const candidates = app.users.filter((u) => u.id !== p.id && !u.telegram_id && u.is_approved !== false);
    const select = document.getElementById('linkPendingSelect');
    if (candidates.length > 0) {
      select.innerHTML = candidates
        .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.full_name)} (${c.role})</option>`)
        .join('');
      document.getElementById('linkPendingConfirmBtn').disabled = false;
    } else {
      select.innerHTML = '<option value="">Bo\'sh xodim qolmagan</option>';
      document.getElementById('linkPendingConfirmBtn').disabled = true;
    }
    document.getElementById('linkPendingModal').hidden = false;
  }

  // =====================================================================
  // Summary Texts & CSV Exports
  // =====================================================================

  function buildDaySummaryText(date) {
    const actives = getActiveUsers();
    const present = [];
    const late = [];
    const outside = [];
    const excused = [];
    const absent = [];
    const penalties = [];

    actives.forEach((u) => {
      const l = app.logs.find((x) => x.user_id === u.id && x.work_date === date);
      if (!l) {
        absent.push(u.full_name);
        return;
      }
      if (l.status === 'Ishda') {
        present.push(u.full_name);
        if (l.late_minutes > 0 || l.early_minutes > 0) {
          late.push(`• ${u.full_name}: keldi ${l.arrival_time || '—'}${l.late_minutes > 0 ? ` (+${l.late_minutes} daq)` : ''}${l.early_minutes > 0 ? `, erta -${l.early_minutes} daq` : ''}`);
        }
      } else if (l.status === 'Ruxsatli' || l.status === 'Dam olish') {
        excused.push(`• ${u.full_name}: ${l.status}${l.note ? ` — ${l.note}` : ''}`);
      } else {
        absent.push(u.full_name);
      }
      if (isOutsideRadius(l.distance_meters)) {
        outside.push(`• ${u.full_name}: ishxonadan ${l.distance_meters} m uzoqda`);
      }
      if (l.penalty_status !== "Yo'q") {
        penalties.push(`• ${u.full_name}: ${l.penalty_status}${l.penalty_reason ? ` (${l.penalty_reason})` : ''} — ${l.punishment_status}`);
      }
    });

    const lines = [
      `📋 Kunlik davomat xulosasi — ${formatDateShort(date)}`,
      `🕒 Ish vaqti: ${app.settings.work_start}–${app.settings.work_end} | Radius: ${app.settings.geofence_radius_m} m`,
      `👥 Ishda: ${present.length} | Kelmadi: ${absent.length}`,
      '',
    ];
    if (late.length) lines.push('⏱ Kechikish / Erta ketish:', ...late, '');
    if (outside.length) lines.push('⚠️ GPS radiusdan tashqarida:', ...outside, '');
    if (excused.length) lines.push('🟦 Ruxsatli / Dam olish:', ...excused, '');
    if (absent.length) lines.push(`🔴 Kelmadi / belgilanmagan: ${absent.join(', ')}`, '');
    if (penalties.length) lines.push('💰 Jarima / Jazo:', ...penalties, '');
    return lines.join('\n').trim();
  }

  function csvCell(val) {
    const s = String(val ?? '');
    return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportLogsCsv(logs, filename) {
    const headers = [
      'Sana', 'Xodim', 'Holat', 'Kelgan vaqt', 'Kechikish (daq)', 'Ketgan vaqt', 'Erta ketish (daq)',
      'GPS Lat', 'GPS Lng', 'Masofa (m)', 'Ketish Lat', 'Ketish Lng', 'Ketish masofa (m)',
      'Tasdiq holati', 'Rad sababi', 'Izoh', 'Jarima holati', 'Jarima sababi', 'Jazo holati',
      "Qo'shimcha qayd", 'Kelish selfi URL', 'Ketish selfi URL',
    ];
    const lines = [headers.map(csvCell).join(',')];
    logs.forEach((l) => {
      const name = getUserById(l.user_id)?.full_name || "Noma'lum";
      lines.push(
        [
          l.work_date, name, l.status, l.arrival_time, l.late_minutes, l.departure_time, l.early_minutes,
          l.lat ?? '', l.lng ?? '', l.distance_meters ?? '',
          l.check_out_lat ?? '', l.check_out_lng ?? '', l.check_out_distance_meters ?? '',
          VERIFY_LABELS[l.verification_status] || l.verification_status, l.rejection_reason,
          l.note, l.penalty_status, l.penalty_reason, l.punishment_status, l.extra_note,
          l.check_in_selfie_url && !l.check_in_selfie_url.startsWith('data:') ? l.check_in_selfie_url : '',
          l.check_out_selfie_url && !l.check_out_selfie_url.startsWith('data:') ? l.check_out_selfie_url : '',
        ].map(csvCell).join(',')
      );
    });
    downloadFile(filename, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  }

  function exportReportCsv(rows) {
    const headers = [
      'Xodim', 'Vaqtida keldi', 'Kech qoldi (kun)', 'Jami kechikish (daq)', 'Vaqtida ketdi',
      'Erta ketdi (kun)', 'Jami erta (daq)', 'Ruxsatli', 'Dam olish', 'Sababsiz',
      'Radiusdan tashqari', 'Jarima/Qarz', "O'talgan", "O'talmagan",
    ];
    const lines = [headers.map(csvCell).join(',')];
    rows.forEach((r) => {
      lines.push(
        [
          r.name, r.onTimeArrivals, r.lateDays, r.totalLateMinutes, r.onTimeDepartures,
          r.earlyDays, r.totalEarlyMinutes, r.excusedDays, r.offDays, r.absentDays,
          r.outsideCount, r.penaltyCount, r.punishmentDone, r.punishmentPending,
        ].map(csvCell).join(',')
      );
    });
    downloadFile(`davomat-hisobot-${getServerNowLocal().date}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  }

  function openSummaryModal(title, text) {
    document.getElementById('summaryModalTitle').textContent = title;
    document.getElementById('summaryModalText').value = text;
    document.getElementById('summaryModal').hidden = false;
  }

  // =====================================================================
  // Event Binding
  // =====================================================================

  function bindEvents() {
    // Theme toggle
    document.getElementById('themeToggleBtn').addEventListener('click', () => {
      const order = ['auto', 'light', 'dark'];
      const next = order[(order.indexOf(app.themePref) + 1) % order.length];
      saveThemePref(next);
      haptic('select');
      showToast(`Tema: ${next === 'auto' ? 'Avto (TG)' : next === 'light' ? "Yorug'" : "Qorong'i"}`);
    });

    document.querySelectorAll('#themeSelectGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => saveThemePref(btn.dataset.themePref));
    });

    // Demo mode switchers
    document.getElementById('demoRoleEmployeeBtn').addEventListener('click', async () => {
      if (app.mode !== 'demo') return;
      app.backend.setActiveDemoRole('employee');
      app.ui.adminSelfCheckMode = false;
      app.currentUser = await app.backend.syncUser();
      await refreshAllData();
      showToast('Xodim (Azizbek) rejimiga o‘tildi');
    });
    document.getElementById('demoRoleAdminBtn').addEventListener('click', async () => {
      if (app.mode !== 'demo') return;
      app.backend.setActiveDemoRole('admin');
      app.ui.adminSelfCheckMode = false;
      app.currentUser = await app.backend.syncUser();
      await refreshAllData();
      showToast('Admin (Otabek) rejimiga o‘tildi');
    });

    ['demoSetupInfoBtn', 'supabaseSetupBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => {
        document.getElementById('setupInfoModal').hidden = false;
      });
    });
    ['closeSetupInfoBtn', 'closeSetupInfoFooterBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => {
        document.getElementById('setupInfoModal').hidden = true;
      });
    });

    // Admin self-check toggle
    document.getElementById('adminSelfCheckBtn').addEventListener('click', () => {
      app.ui.adminSelfCheckMode = !app.ui.adminSelfCheckMode;
      renderWorkspace();
    });
    document.getElementById('empBackToAdminBtn').addEventListener('click', () => {
      app.ui.adminSelfCheckMode = false;
      renderWorkspace();
    });

    // Auth gate actions
    document.getElementById('copyPendingTgIdBtn').addEventListener('click', () => {
      copyText(document.getElementById('pendingTgIdText').textContent, 'Telegram ID nusxalandi');
    });
    document.getElementById('refreshAuthBtn').addEventListener('click', bootAuth);
    document.getElementById('retryAuthBtn').addEventListener('click', bootAuth);

    // Quick copy summary in header
    document.getElementById('quickCopyBtn').addEventListener('click', () => {
      const txt = buildDaySummaryText(app.ui.dailyDate || getServerNowLocal().date);
      copyText(txt, 'Kunlik xulosa nusxalandi');
      openSummaryModal('Kunlik xulosa', txt);
    });

    // Schedule save
    document.getElementById('saveScheduleBtn').addEventListener('click', async () => {
      const start = normalizeTimeStr(document.getElementById('workStartInput').value);
      const end = normalizeTimeStr(document.getElementById('workEndInput').value);
      if (!start || !end) {
        showToast("Vaqt formatini to'g'ri kiriting", true);
        return;
      }
      try {
        app.settings = await app.backend.updateSettings({ work_start: start, work_end: end });
        haptic('success');
        showToast(`Ish vaqti saqlandi: ${start}–${end}`);
      } catch (err) {
        showToast(err?.message || 'Saqlashda xatolik', true);
      }
    });

    // Bottom navs
    document.querySelectorAll('#employeeBottomNav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchEmployeeTab(btn.dataset.empTab));
    });
    document.querySelectorAll('#adminBottomNav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchAdminTab(btn.dataset.tab));
    });

    // Employee Selfie file inputs (triggered synchronously via <label>)
    document.getElementById('empCheckInInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) handleSelfieFileSelected('check_in', file);
    });
    document.getElementById('empCheckOutInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) handleSelfieFileSelected('check_out', file);
    });

    // Selfie Submit Modal
    document.getElementById('demoGpsInsideBtn').addEventListener('click', () => {
      if (!app.ui.selfieDraft) return;
      const c = offsetCoordsByMeters(Number(app.settings.office_lat), Number(app.settings.office_lng), 35, 0);
      app.ui.selfieDraft.lat = c.lat;
      app.ui.selfieDraft.lng = c.lng;
      app.ui.selfieDraft.gpsError = null;
      app.ui.selfieDraft.distanceMeters = calculateDistanceMeters(
        c.lat, c.lng, Number(app.settings.office_lat), Number(app.settings.office_lng)
      );
      refreshSelfieGpsUi();
    });
    document.getElementById('demoGpsOutsideBtn').addEventListener('click', () => {
      if (!app.ui.selfieDraft) return;
      const c = offsetCoordsByMeters(Number(app.settings.office_lat), Number(app.settings.office_lng), 350, 0);
      app.ui.selfieDraft.lat = c.lat;
      app.ui.selfieDraft.lng = c.lng;
      app.ui.selfieDraft.gpsError = null;
      app.ui.selfieDraft.distanceMeters = calculateDistanceMeters(
        c.lat, c.lng, Number(app.settings.office_lat), Number(app.settings.office_lng)
      );
      refreshSelfieGpsUi();
    });
    document.getElementById('selfieQuickNotes').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-selfie-note]');
      if (!btn) return;
      const ta = document.getElementById('selfieNoteInput');
      ta.value = btn.dataset.selfieNote;
    });
    document.getElementById('confirmSelfieSubmitBtn').addEventListener('click', confirmSelfieSubmit);
    ['closeSelfieSubmitBtn', 'cancelSelfieSubmitBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => {
        document.getElementById('selfieSubmitModal').hidden = true;
        app.ui.selfieDraft = null;
      });
    });

    // Employee History filters
    document.getElementById('empHistoryPresets').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-emp-range]');
      if (!btn) return;
      app.ui.empHistoryRange = btn.dataset.empRange;
      document.querySelectorAll('#empHistoryPresets .chip-action').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      renderEmployeeHistory();
    });
    document.getElementById('empRefreshHistoryBtn').addEventListener('click', refreshAllData);

    // Admin Daily controls
    document.getElementById('prevDateBtn').addEventListener('click', () => {
      app.ui.dailyDate = shiftDateISO(app.ui.dailyDate, -1);
      renderAdminDaily();
    });
    document.getElementById('nextDateBtn').addEventListener('click', () => {
      app.ui.dailyDate = shiftDateISO(app.ui.dailyDate, 1);
      renderAdminDaily();
    });
    document.getElementById('todayBtn').addEventListener('click', () => {
      app.ui.dailyDate = getServerNowLocal().date;
      renderAdminDaily();
    });
    document.getElementById('dailyDateInput').addEventListener('change', (e) => {
      if (e.target.value) {
        app.ui.dailyDate = e.target.value;
        renderAdminDaily();
      }
    });
    document.getElementById('refreshAdminBtn').addEventListener('click', async () => {
      await refreshAllData();
      showToast("Ma'lumotlar yangilandi");
    });
    document.getElementById('dailyCopySummaryBtn').addEventListener('click', () => {
      const txt = buildDaySummaryText(app.ui.dailyDate);
      copyText(txt, 'Kunlik xulosa nusxalandi');
      openSummaryModal(`Kunlik xulosa (${formatDateShort(app.ui.dailyDate)})`, txt);
    });
    document.getElementById('dailyMarkAbsentBtn').addEventListener('click', async () => {
      const date = app.ui.dailyDate;
      const unmarked = getActiveUsers().filter(
        (u) => !app.logs.some((l) => l.user_id === u.id && l.work_date === date)
      );
      if (unmarked.length === 0) {
        showToast("Belgilanmagan xodim yo'q");
        return;
      }
      const ok = await confirmAction(
        `${formatDateShort(date)} sanasida belgilanmagan ${unmarked.length} ta xodimni "Sababsiz kelmadi" deb belgilaysizmi?`
      );
      if (!ok) return;
      try {
        await Promise.all(
          unmarked.map((u) =>
            app.backend.upsertLogAdmin({
              user_id: u.id,
              work_date: date,
              status: 'Sababsiz kelmadi',
              arrival_time: '',
              arrival_status: '',
              late_minutes: 0,
              departure_time: '',
              departure_status: '',
              early_minutes: 0,
              verification_status: 'admin_entry',
              scheduled_start: app.settings.work_start,
              scheduled_end: app.settings.work_end,
            })
          )
        );
        await refreshAllData();
        showToast(`${unmarked.length} ta xodim belgilandi`);
      } catch (err) {
        showToast(err?.message || 'Xatolik', true);
      }
    });

    document.getElementById('dailyFilterChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-daily-filter]');
      if (!btn) return;
      app.ui.dailyFilter = btn.dataset.dailyFilter;
      renderAdminDaily();
    });

    // Global delegated clicks for review / approve / edit / delete
    document.body.addEventListener('click', async (e) => {
      const revBtn = e.target.closest('[data-review-log]');
      if (revBtn) {
        openSelfieReviewModal(revBtn.dataset.reviewLog);
        return;
      }

      const approveBtn = e.target.closest('[data-quick-approve]');
      if (approveBtn) {
        await verifyLog(approveBtn.dataset.quickApprove, 'approved');
        return;
      }

      const editRecBtn = e.target.closest('[data-edit-admin-rec]');
      if (editRecBtn) {
        openAdminRecordModal(editRecBtn.dataset.editAdminRec, editRecBtn.dataset.recDate);
        return;
      }

      const doneBtn = e.target.closest('[data-mark-done]');
      if (doneBtn) {
        await app.backend.updateLogById(doneBtn.dataset.markDone, {
          punishment_status: "O'tadi",
          extra_note: 'Bajardi',
        });
        await refreshAllData();
        haptic('success');
        showToast("Jazo \"O'tadi\" deb belgilandi");
        return;
      }

      const delLogBtn = e.target.closest('[data-delete-log]');
      if (delLogBtn) {
        const ok = await confirmAction("Ushbu yozuvni o'chirasizmi?");
        if (!ok) return;
        await app.backend.deleteLog(delLogBtn.dataset.deleteLog);
        await refreshAllData();
        showToast("Yozuv o'chirildi");
        return;
      }

      const editEmpBtn = e.target.closest('[data-edit-emp]');
      if (editEmpBtn) {
        openEditEmpModal(editEmpBtn.dataset.editEmp);
        return;
      }

      const linkPendingBtn = e.target.closest('[data-link-pending]');
      if (linkPendingBtn) {
        openLinkPendingModal(linkPendingBtn.dataset.linkPending);
        return;
      }

      const delUserBtn = e.target.closest('[data-delete-user]');
      if (delUserBtn) {
        const u = getUserById(delUserBtn.dataset.deleteUser);
        if (!u) return;
        const ok = await confirmAction(`${u.full_name} ni va uning qaydlari ro'yxatidan o'chirasizmi?`);
        if (!ok) return;
        await app.backend.deleteUser(u.id);
        await refreshAllData();
        showToast(`${u.full_name} o'chirildi`);
      }
    });

    // Selfie Review modal buttons
    document.getElementById('closeSelfieReviewBtn').addEventListener('click', () => {
      document.getElementById('selfieReviewModal').hidden = true;
    });
    document.getElementById('reviewApproveBtn').addEventListener('click', () => {
      if (app.ui.reviewLogId) verifyLog(app.ui.reviewLogId, 'approved');
    });
    document.getElementById('reviewRejectBtn').addEventListener('click', () => {
      if (!app.ui.reviewLogId) return;
      const reason = document.getElementById('reviewRejectionInput').value.trim();
      if (!reason) {
        document.getElementById('reviewRejectionInput').focus();
        showToast('Rad etish sababini kiriting', true);
        return;
      }
      verifyLog(app.ui.reviewLogId, 'rejected', reason);
    });
    document.getElementById('reviewEditRecordBtn').addEventListener('click', () => {
      const log = app.logs.find((l) => l.id === app.ui.reviewLogId);
      if (!log) return;
      document.getElementById('selfieReviewModal').hidden = true;
      openAdminRecordModal(log.user_id, log.work_date);
    });

    // Admin Record modal form
    document.querySelectorAll('#admStatusGrid .status-choice').forEach((btn) => {
      btn.addEventListener('click', () => {
        app.ui.admFormStatus = btn.dataset.admStatus;
        syncAdminModalVisuals();
      });
    });
    ['admArrivalInput', 'admDepartureInput'].forEach((id) => {
      document.getElementById(id).addEventListener('input', syncAdminModalVisuals);
    });
    document.querySelectorAll('#admPenaltyGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        app.ui.admFormPenalty = btn.dataset.admPenalty;
        if (app.ui.admFormPenalty !== "Yo'q" && app.ui.admFormPunishment === 'Talab etilmaydi') {
          app.ui.admFormPunishment = "O'tamagan";
        }
        syncAdminModalVisuals();
      });
    });
    document.querySelectorAll('#admPunishmentGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        app.ui.admFormPunishment = btn.dataset.admPunishment;
        syncAdminModalVisuals();
      });
    });
    document.getElementById('adminRecordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const userId = document.getElementById('admRecUserId').value;
      const date = document.getElementById('admRecDate').value;
      const status = app.ui.admFormStatus;
      const arr = status === 'Ishda' ? normalizeTimeStr(document.getElementById('admArrivalInput').value) : '';
      const dep = status === 'Ishda' ? normalizeTimeStr(document.getElementById('admDepartureInput').value) : '';
      const m = computeMetrics(status, arr, dep, app.settings.work_start, app.settings.work_end);
      const existing = app.logs.find((l) => l.user_id === userId && l.work_date === date);

      try {
        await app.backend.upsertLogAdmin({
          user_id: userId,
          work_date: date,
          status,
          arrival_time: arr,
          departure_time: dep,
          arrival_status: m.arrival_status,
          late_minutes: m.late_minutes,
          departure_status: m.departure_status,
          early_minutes: m.early_minutes,
          note: document.getElementById('admNoteInput').value.trim(),
          penalty_status: app.ui.admFormPenalty,
          penalty_reason: document.getElementById('admPenaltyReasonInput').value.trim(),
          punishment_status: app.ui.admFormPunishment,
          extra_note: document.getElementById('admExtraNoteInput').value.trim(),
          verification_status: existing ? existing.verification_status : 'admin_entry',
          scheduled_start: app.settings.work_start,
          scheduled_end: app.settings.work_end,
        });
        document.getElementById('adminRecordModal').hidden = true;
        await refreshAllData();
        haptic('success');
        showToast('Qayd saqlandi');
      } catch (err) {
        showToast(err?.message || 'Saqlashda xatolik', true);
      }
    });
    document.getElementById('admDeleteRecordBtn').addEventListener('click', async () => {
      const userId = document.getElementById('admRecUserId').value;
      const date = document.getElementById('admRecDate').value;
      const existing = app.logs.find((l) => l.user_id === userId && l.work_date === date);
      if (!existing) return;
      const ok = await confirmAction("Ushbu qayd o'chirilsinmi?");
      if (!ok) return;
      await app.backend.deleteLog(existing.id);
      document.getElementById('adminRecordModal').hidden = true;
      await refreshAllData();
      showToast("Yozuv o'chirildi");
    });
    ['closeAdminRecordBtn', 'cancelAdminRecordBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => {
        document.getElementById('adminRecordModal').hidden = true;
      });
    });

    // Report controls
    document.querySelectorAll('#reportRangePresets .chip-action').forEach((btn) => {
      btn.addEventListener('click', () => applyReportPreset(btn.dataset.range));
    });
    ['reportFromInput', 'reportToInput', 'reportEmployeeFilter', 'reportUnpaidOnly'].forEach((id) => {
      document.getElementById(id).addEventListener('change', renderReportScreen);
    });
    document.getElementById('reportCardViewBtn').addEventListener('click', () => {
      app.ui.reportView = 'card';
      renderReportScreen();
    });
    document.getElementById('reportTableViewBtn').addEventListener('click', () => {
      app.ui.reportView = 'table';
      renderReportScreen();
    });
    document.getElementById('copyReportSummaryBtn').addEventListener('click', () => {
      const { rows, fromDate, toDate } = computeReportRows();
      const lines = [`📊 Umumiy hisobot (${fromDate || '...'} – ${toDate || '...'})`, ''];
      rows.forEach((r) => {
        lines.push(
          `• ${r.name}: Vaqtida ${r.onTimeArrivals}, Kech ${r.lateDays} kun (${r.totalLateMinutes} daq), ` +
            `Tashqarida ${r.outsideCount}, Jarima/Qarz ${r.penaltyCount}, O'talmagan ${r.punishmentPending}`
        );
      });
      const txt = lines.join('\n');
      copyText(txt, 'Hisobot nusxalandi');
      openSummaryModal('Hisobot xulosasi', txt);
    });
    document.getElementById('exportReportCsvBtn').addEventListener('click', () => {
      exportReportCsv(computeReportRows().rows);
    });

    // Log controls
    ['logFromInput', 'logToInput', 'logEmployeeFilter', 'logStatusFilter', 'logVerifyFilter', 'logUnpaidOnly', 'logOutsideOnly'].forEach(
      (id) => document.getElementById(id).addEventListener('change', renderLogScreen)
    );
    document.getElementById('logSearchInput').addEventListener('input', renderLogScreen);
    document.getElementById('clearLogFiltersBtn').addEventListener('click', () => {
      ['logFromInput', 'logToInput', 'logSearchInput'].forEach((id) => (document.getElementById(id).value = ''));
      document.getElementById('logEmployeeFilter').value = 'all';
      document.getElementById('logStatusFilter').value = 'all';
      document.getElementById('logVerifyFilter').value = 'all';
      document.getElementById('logUnpaidOnly').checked = false;
      document.getElementById('logOutsideOnly').checked = false;
      renderLogScreen();
    });
    document.getElementById('exportLogCsvBtn').addEventListener('click', () => {
      exportLogsCsv(getFilteredLogs(), `davomat-jurnal-${getServerNowLocal().date}.csv`);
    });

    // Team & Employee CRUD
    document.getElementById('addEmployeeBtn').addEventListener('click', () => openEditEmpModal(null));
    document.getElementById('editEmpForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('editEmpIdInput').value || null;
      const tgRaw = document.getElementById('editEmpTgIdInput').value.trim();
      const uname = document.getElementById('editEmpUsernameInput').value.trim().replace(/^@/, '');
      const payload = {
        ...(id ? { id } : {}),
        full_name: document.getElementById('editEmpNameInput').value.trim(),
        telegram_id: tgRaw && /^\d+$/.test(tgRaw) ? Number(tgRaw) : null,
        telegram_username: uname || null,
        role: document.getElementById('editEmpRoleSelect').value,
        is_approved: document.getElementById('editEmpApprovedToggle').checked,
        is_active: document.getElementById('editEmpActiveToggle').checked,
      };
      if (!payload.full_name) return;
      try {
        await app.backend.saveUser(payload);
        document.getElementById('editEmpModal').hidden = true;
        await refreshAllData();
        haptic('success');
        showToast(id ? 'Xodim yangilandi' : "Yangi xodim qo'shildi");
      } catch (err) {
        showToast(err?.message || 'Saqlashda xatolik (Telegram ID takrorlangan bo‘lishi mumkin)', true);
      }
    });
    ['closeEditEmpModalBtn', 'cancelEditEmpBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => {
        document.getElementById('editEmpModal').hidden = true;
      });
    });

    // Link pending TG account
    document.getElementById('linkPendingConfirmBtn').addEventListener('click', async () => {
      const pending = getUserById(app.ui.pendingLinkUserId);
      const targetId = document.getElementById('linkPendingSelect').value;
      const target = getUserById(targetId);
      if (!pending || !target) return;
      try {
        const tgId = pending.telegram_id;
        const uname = pending.telegram_username;
        await app.backend.deleteUser(pending.id);
        await app.backend.saveUser({
          id: target.id,
          telegram_id: tgId,
          telegram_username: uname || target.telegram_username,
          is_approved: true,
        });
        document.getElementById('linkPendingModal').hidden = true;
        await refreshAllData();
        showToast(`${target.full_name} ga bog'landi`);
      } catch (err) {
        showToast(err?.message || "Bog'lashda xatolik", true);
      }
    });
    document.getElementById('linkPendingApproveNewBtn').addEventListener('click', async () => {
      const pending = getUserById(app.ui.pendingLinkUserId);
      if (!pending) return;
      await app.backend.saveUser({ id: pending.id, is_approved: true, is_active: true });
      document.getElementById('linkPendingModal').hidden = true;
      await refreshAllData();
      showToast(`${pending.full_name} yangi xodim sifatida tasdiqlandi`);
    });
    ['closeLinkPendingBtn', 'cancelLinkPendingBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => {
        document.getElementById('linkPendingModal').hidden = true;
      });
    });

    // Geofence Settings Form
    ['officeLatInput', 'officeLngInput'].forEach((id) => {
      document.getElementById(id).addEventListener('input', () => {
        const lat = Number(document.getElementById('officeLatInput').value);
        const lng = Number(document.getElementById('officeLngInput').value);
        if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
          document.getElementById('previewOfficeMapLink').href = buildMapsUrl(lat, lng);
        }
      });
    });
    document.getElementById('getMyLocationBtn').addEventListener('click', async () => {
      showToast('Joylashuv aniqlanmoqda...');
      const gps = await getGpsCoordinates(9000);
      if (gps.lat === null || gps.lng === null) {
        showToast(gps.error || 'GPS aniqlanmadi', true);
        return;
      }
      document.getElementById('officeLatInput').value = gps.lat;
      document.getElementById('officeLngInput').value = gps.lng;
      document.getElementById('previewOfficeMapLink').href = buildMapsUrl(gps.lat, gps.lng);
      showToast(`Aniqlik: ±${gps.accuracy || 0} m`);
    });
    document.getElementById('geofenceForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const lat = Number(document.getElementById('officeLatInput').value);
      const lng = Number(document.getElementById('officeLngInput').value);
      const radius = Number(document.getElementById('geofenceRadiusInput').value);
      if (Number.isNaN(lat) || Number.isNaN(lng) || Number.isNaN(radius) || radius < 10) {
        showToast("Koordinatalar yoki radius noto'g'ri", true);
        return;
      }
      try {
        app.settings = await app.backend.updateSettings({
          office_name: document.getElementById('officeNameInput').value.trim() || 'Asosiy ishxona',
          office_lat: lat,
          office_lng: lng,
          geofence_radius_m: Math.round(radius),
          require_gps: document.getElementById('requireGpsToggle').checked,
        });
        haptic('success');
        showToast(`GPS sozlamalari saqlandi (Radius: ${Math.round(radius)} m)`);
        renderTeamScreen();
      } catch (err) {
        showToast(err?.message || 'Saqlashda xatolik', true);
      }
    });

    // Exports & Demo reset
    document.getElementById('exportAllCsvBtn').addEventListener('click', () => {
      exportLogsCsv(app.logs, `davomat-barchasi-${getServerNowLocal().date}.csv`);
    });
    document.getElementById('exportJsonBtn').addEventListener('click', () => {
      const payload = { version: 2, settings: app.settings, users: app.users, attendance_logs: app.logs };
      downloadFile(
        `davomat-v2-backup-${getServerNowLocal().date}.json`,
        JSON.stringify(payload, null, 2),
        'application/json;charset=utf-8'
      );
    });
    document.getElementById('resetDemoBtn').addEventListener('click', async () => {
      if (app.mode !== 'demo') return;
      const ok = await confirmAction("Demo ma'lumotlarni boshlang'ich holatga qaytarasizmi?");
      if (!ok) return;
      app.backend.resetDemo();
      app.currentUser = await app.backend.syncUser();
      await refreshAllData();
      showToast('Demo tiklandi');
    });

    // Summary modal
    document.getElementById('copyModalTextBtn').addEventListener('click', () => {
      copyText(document.getElementById('summaryModalText').value, 'Matn nusxalandi');
    });
    ['closeSummaryModalBtn', 'closeSummaryModalFooterBtn'].forEach((id) => {
      document.getElementById(id).addEventListener('click', () => {
        document.getElementById('summaryModal').hidden = true;
      });
    });

    // Backdrop close
    ['selfieSubmitModal', 'selfieReviewModal', 'adminRecordModal', 'editEmpModal', 'linkPendingModal', 'setupInfoModal', 'summaryModal'].forEach(
      (id) => {
        document.getElementById(id).addEventListener('click', (e) => {
          if (e.target.id === id) e.target.hidden = true;
        });
      }
    );
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  // Expose pure calculation helper for Node sanity checks if needed (no side effects)
  window.__DAVOMAT_UTILS__ = { calculateDistanceMeters, computeMetrics };

  function init() {
    initTelegramContext();
    applyTheme();
    bindEvents();
    registerServiceWorker();
    bootAuth();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
