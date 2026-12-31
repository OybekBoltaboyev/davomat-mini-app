/* ============================================================================
   Davomat Nazorati v3 — Asosiy Ilova Mantig'i (Vanilla JS)
   - Telegram ID Avtorizatsiya tizimi:
     1) Telegram Mini App initData (kriptografik HMAC-SHA256 + 256-bit sessiya)
     2) Veb-brauzer uchun Telegram ID + bcrypt PIN/Parol
     3) Birinchi Administratorni sozlash ustasi (Bootstrap Wizard)
     4) 6-xonali bog'lash kodi va Qo'shilish so'rovi (mavjud xodimga biriktirish)
   - CORS xatolarisiz standart Supabase RPC + Storage arxitekturasi
   - Old kamera Selfi (<800px, ~50-90 KB JPEG) + Server vaqti + GPS Geofencing
   - Admin kunlik nazorat, jamoaviy tez belgilash, jarima/jazo, hisobot va CSV/JSON
   ============================================================================ */

(function () {
  'use strict';

  // Boshlang'ich 13 nafar jamoa a'zosi
  const INITIAL_TEAM = [
    { full_name: 'Otabek', role: 'admin' },
    { full_name: 'Azizbek', role: 'employee' },
    { full_name: 'Ahrorbek', role: 'employee' },
    { full_name: 'Ğofurjon', role: 'employee' },
    { full_name: 'Oybek', role: 'employee' },
    { full_name: 'Muzaffar', role: 'employee' },
    { full_name: 'Jörabek', role: 'employee' },
    { full_name: 'Suhbatjon', role: 'employee' },
    { full_name: 'Sardor', role: 'employee' },
    { full_name: 'Ixtiyor', role: 'employee' },
    { full_name: 'Ganjavoy', role: 'employee' },
    { full_name: 'Mirzobek', role: 'employee' },
    { full_name: 'Oşpaz', role: 'employee' },
  ];

  const STORAGE_KEYS = {
    SESSION_TOKEN: 'davomat_v3_session_token',
    CUSTOM_SUPABASE: 'davomat_v3_custom_supabase',
    THEME: 'davomat_v3_theme',
    DEMO_DB: 'davomat_v3_demo_db',
  };

  const DEFAULT_SETTINGS = {
    id: 1,
    work_start: '08:45',
    work_end: '18:30',
    timezone: 'Asia/Tashkent',
    office_name: 'Asosiy ishxona',
    office_lat: 41.311081,
    office_lng: 69.240562,
    geofence_radius_m: 100,
    require_gps: false,
    auto_approve_users: false,
  };

  const state = {
    mode: 'loading', // 'loading' | 'setup' | 'supabase' | 'demo'
    configSource: 'none', // 'vercel_api' | 'config_js' | 'browser_saved' | 'none'
    supabaseUrl: '',
    supabaseAnonKey: '',
    adapter: null,

    sessionToken: '',
    authMethod: '',
    botTokenConfigured: false,
    hmacVerified: false,

    tgWebApp: null,
    tgInitData: '',
    tgUser: null,

    me: null,
    users: [],
    logs: [],
    settings: { ...DEFAULT_SETTINGS },

    serverBaseTs: Date.now(),
    clientBaseTs: Date.now(),
    serverDate: '',
    serverTime: '',

    viewAsEmployee: false,
    demoRole: 'admin',

    // Filtrlar va UI holati
    dailyDate: '',
    dailyFilter: 'all',
    empRange: 'month',
    reportRange: 'month',
    reportView: 'card',

    // Modal kontekstlari
    cameraStream: null,
    cameraAction: null,
    cameraGpsPromise: null,
    lastGps: null,
    tgLocationReady: false,
    pendingSelfie: null, // { action, blob, dataUrl, sizeKb, lat, lng, distanceMeters, gpsError }
    inspectingLogId: null,
    inspectKind: 'in',
    editingLogId: null,
    editingUserId: null,
    inviteModalData: null,
    pendingContextTgId: '',
  };

  // DOM qisqartma
  const $ = (id) => document.getElementById(id);

  // ==========================================================================
  // 1. YORDAMCHI FUNKSIYALAR (Vaqt, Masofa, Formatlash, Rasm Siqish, CSV)
  // ==========================================================================

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function genUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function normalizeSupabaseUrl(raw) {
    return String(raw || '')
      .trim()
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/+$/, '');
  }

  function formatTzParts(dateObj, tz) {
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz || 'Asia/Tashkent',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      const parts = {};
      for (const p of fmt.formatToParts(dateObj)) {
        parts[p.type] = p.value;
      }
      const hh = parts.hour === '24' ? '00' : parts.hour;
      return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        time: `${hh}:${parts.minute}`,
      };
    } catch (_) {
      const iso = dateObj.toISOString();
      return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
    }
  }

  function syncServerClock(serverNow) {
    if (serverNow && serverNow.server_ts) {
      const parsed = Date.parse(serverNow.server_ts);
      if (!Number.isNaN(parsed)) {
        state.serverBaseTs = parsed;
        state.clientBaseTs = Date.now();
      }
    }
    tickServerClock();
  }

  function getLiveServerDateObj() {
    const elapsed = Date.now() - state.clientBaseTs;
    return new Date(state.serverBaseTs + elapsed);
  }

  function tickServerClock() {
    const parts = formatTzParts(getLiveServerDateObj(), state.settings.timezone || 'Asia/Tashkent');
    state.serverDate = parts.date;
    state.serverTime = parts.time;
    if (!state.dailyDate) state.dailyDate = parts.date;

    const empTimeEl = $('empTimeMetric');
    if (empTimeEl) empTimeEl.textContent = parts.time;
    const empDateEl = $('empDateMetric');
    if (empDateEl) empDateEl.textContent = formatDateShortUz(parts.date);

    updateHeaderBar();
  }

  function shiftDateISO(isoDate, deltaDays) {
    const [y, m, d] = String(isoDate).split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
    return dt.toISOString().slice(0, 10);
  }

  function startOfMonthISO(isoDate) {
    return `${String(isoDate).slice(0, 7)}-01`;
  }

  function formatDateShortUz(isoDate) {
    if (!isoDate) return '—';
    const [y, m, d] = String(isoDate).split('-');
    if (!d) return isoDate;
    return `${d}.${m}.${y}`;
  }

  function formatDateHumanUz(isoDate) {
    if (!isoDate) return '';
    if (isoDate === state.serverDate) return 'Bugun';
    if (isoDate === shiftDateISO(state.serverDate, -1)) return 'Kecha';
    if (isoDate === shiftDateISO(state.serverDate, 1)) return 'Ertaga';
    const months = [
      'yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun',
      'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr',
    ];
    const [y, m, d] = isoDate.split('-').map(Number);
    return `${d}-${months[(m || 1) - 1] || ''}, ${y}`;
  }

  function parseMinutes(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  function computeAttendanceMetrics(status, arrivalTime, departureTime, workStart, workEnd) {
    if (status !== 'Ishda') {
      return {
        arrival_time: '',
        arrival_status: '',
        late_minutes: 0,
        early_arrival_minutes: 0,
        departure_time: '',
        departure_status: '',
        early_minutes: 0,
        late_departure_minutes: 0,
      };
    }
    const startMin = parseMinutes(workStart) ?? 525;
    const endMin = parseMinutes(workEnd) ?? 1110;
    const arrMin = parseMinutes(arrivalTime);
    const depMin = parseMinutes(departureTime);

    let lateMinutes = 0;
    let earlyArrivalMinutes = 0;
    let arrivalStatus = '';
    if (arrMin !== null) {
      lateMinutes = Math.max(0, arrMin - startMin);
      earlyArrivalMinutes = Math.max(0, startMin - arrMin);
      arrivalStatus =
        lateMinutes > 0
          ? 'Kech qoldi'
          : earlyArrivalMinutes > 0
          ? 'Erta keldi'
          : 'Vaqtida';
    }

    let earlyMinutes = 0;
    let lateDepartureMinutes = 0;
    let departureStatus = '';
    if (depMin !== null) {
      earlyMinutes = Math.max(0, endMin - depMin);
      lateDepartureMinutes = Math.max(0, depMin - endMin);
      departureStatus =
        earlyMinutes > 0
          ? 'Erta ketdi'
          : lateDepartureMinutes > 0
          ? 'Kech ketdi'
          : 'Vaqtida';
    }

    return {
      arrival_time: arrMin !== null ? arrivalTime : '',
      arrival_status: arrivalStatus,
      late_minutes: lateMinutes,
      early_arrival_minutes: earlyArrivalMinutes,
      departure_time: depMin !== null ? departureTime : '',
      departure_status: departureStatus,
      early_minutes: earlyMinutes,
      late_departure_minutes: lateDepartureMinutes,
    };
  }

  function getLogEarlyArrivalMinutes(log) {
    if (!log || log.status !== 'Ishda') return 0;
    if (log.early_arrival_minutes !== undefined && log.early_arrival_minutes !== null) {
      return Math.max(0, Number(log.early_arrival_minutes) || 0);
    }
    const arrMin = parseMinutes(log.arrival_time);
    const startMin = parseMinutes(log.scheduled_start || state.settings.work_start);
    if (arrMin === null || startMin === null) return 0;
    return Math.max(0, startMin - arrMin);
  }

  function getLogLateDepartureMinutes(log) {
    if (!log || log.status !== 'Ishda') return 0;
    if (log.late_departure_minutes !== undefined && log.late_departure_minutes !== null) {
      return Math.max(0, Number(log.late_departure_minutes) || 0);
    }
    const depMin = parseMinutes(log.departure_time);
    const endMin = parseMinutes(log.scheduled_end || state.settings.work_end);
    if (depMin === null || endMin === null) return 0;
    return Math.max(0, depMin - endMin);
  }

  function renderArrivalTimingBadge(log, showOnTime = true) {
    if (!log || log.status !== 'Ishda' || !log.arrival_time) return '';
    const late = Number(log.late_minutes || 0);
    const earlyIn = getLogEarlyArrivalMinutes(log);
    if (late > 0) return `<span class="badge badge-amber tabular">Kech qoldi: +${late} daq</span>`;
    if (earlyIn > 0) return `<span class="badge badge-blue tabular">Erta keldi: ${earlyIn} daq</span>`;
    return showOnTime ? '<span class="badge badge-green">Vaqtida keldi</span>' : '';
  }

  function renderDepartureTimingBadge(log, showOnTime = true) {
    if (!log || log.status !== 'Ishda' || !log.departure_time) return '';
    const earlyOut = Number(log.early_minutes || 0);
    const lateOut = getLogLateDepartureMinutes(log);
    if (earlyOut > 0) return `<span class="badge badge-amber tabular">Erta ketdi: -${earlyOut} daq</span>`;
    if (lateOut > 0) return `<span class="badge badge-blue tabular">Kech ketdi: +${lateOut} daq</span>`;
    return showOnTime ? '<span class="badge badge-green">Vaqtida ketdi</span>' : '';
  }

  function calculateDistanceMeters(lat1, lng1, lat2, lng2) {
    if ([lat1, lng1, lat2, lng2].some((v) => v === null || v === undefined || Number.isNaN(Number(v)))) {
      return null;
    }
    const toRad = (deg) => (Number(deg) * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(Number(lat2) - Number(lat1));
    const dLng = toRad(Number(lng2) - Number(lng1));
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
  }

  function googleMapsUrl(lat, lng) {
    return `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`;
  }

  function getInitials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  function showToast(message, kind = 'info') {
    const wrap = $('toastContainer');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = `toast ${kind === 'error' ? 'is-error' : kind === 'success' ? 'is-success' : ''}`;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  async function copyToClipboard(text, successMsg = 'Nusxalandi!') {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(successMsg, 'success');
    } catch (_) {
      showToast('Nusxalab bo\'lmadi', 'error');
    }
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function toCsvCell(val) {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  // Jonli kamera kadrini max 800px, ~50-100 KB JPEG qilib siqish
  function compressVideoFrame(videoEl) {
    return new Promise((resolve, reject) => {
      if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) {
        reject(new Error('Kamera kadri tayyor emas. Qayta urinib ko\'ring.'));
        return;
      }

      const maxDim = 800;
      let w = videoEl.videoWidth;
      let h = videoEl.videoHeight;
      if (w > maxDim || h > maxDim) {
        const ratio = Math.min(maxDim / w, maxDim / h);
        w = Math.round(w * ratio);
        h = Math.round(h * ratio);
      }

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      // Old kamera ko'rinishini tabiiy (oyna effektisiz) saqlash
      ctx.drawImage(videoEl, 0, 0, w, h);

      const encodeAt = (quality, cb) => {
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Rasmni siqishda xatolik yuz berdi.'));
              return;
            }
            cb(blob, dataUrl);
          },
          'image/jpeg',
          quality
        );
      };

      encodeAt(0.62, (blob, dataUrl) => {
        if (blob.size > 115 * 1024) {
          encodeAt(0.48, (smallerBlob, smallerUrl) => {
            resolve({
              blob: smallerBlob,
              dataUrl: smallerUrl,
              sizeKb: Math.max(1, Math.round(smallerBlob.size / 1024)),
            });
          });
        } else {
          resolve({
            blob,
            dataUrl,
            sizeKb: Math.max(1, Math.round(blob.size / 1024)),
          });
        }
      });
    });
  }

  function requestTelegramLocationManager(timeoutMs = 7000) {
    return new Promise((resolve) => {
      const lm = state.tgWebApp && state.tgWebApp.LocationManager ? state.tgWebApp.LocationManager : null;
      if (!lm || typeof lm.getLocation !== 'function') {
        resolve(null);
        return;
      }

      let finished = false;
      const done = (val) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => done(null), timeoutMs);

      const fetchLoc = () => {
        try {
          if (lm.isLocationAvailable === false) {
            done(null);
            return;
          }
          lm.getLocation((loc) => {
            if (loc && typeof loc.latitude === 'number' && typeof loc.longitude === 'number') {
              done({
                lat: Number(loc.latitude.toFixed(6)),
                lng: Number(loc.longitude.toFixed(6)),
                accuracy: Math.round(loc.horizontal_accuracy || 0),
                error: '',
              });
            } else {
              done(null);
            }
          });
        } catch (_) {
          done(null);
        }
      };

      if (lm.isInited || state.tgLocationReady) {
        fetchLoc();
      } else if (typeof lm.init === 'function') {
        try {
          lm.init(() => {
            state.tgLocationReady = true;
            fetchLoc();
          });
        } catch (_) {
          done(null);
        }
      } else {
        done(null);
      }
    });
  }

  async function requestCurrentGps(timeoutMs = 8000, forceFresh = false) {
    // 45 soniya ichida olingan GPS bo'lsa qayta so'ramaslik (ruxsat oynasini takrorlamaslik)
    if (!forceFresh && state.lastGps && Date.now() - state.lastGps.ts < 45000) {
      return {
        lat: state.lastGps.lat,
        lng: state.lastGps.lng,
        accuracy: state.lastGps.accuracy,
        error: '',
      };
    }

    // 1) Telegram Mini App ichida bo'lsa — Telegram'ning doimiy saqlanuvchi LocationManager API'si
    const tgLoc = await requestTelegramLocationManager(Math.min(timeoutMs, 6500));
    if (tgLoc && tgLoc.lat !== null && tgLoc.lng !== null) {
      state.lastGps = { ...tgLoc, ts: Date.now() };
      return tgLoc;
    }

    // 2) Brauzer / eski Telegram versiyalari uchun standart geolocation API
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve({ lat: null, lng: null, error: 'Qurilmada GPS qo\'llab-quvvatlanmaydi.' });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const result = {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracy: Math.round(pos.coords.accuracy || 0),
            error: '',
          };
          state.lastGps = { ...result, ts: Date.now() };
          resolve(result);
        },
        (err) => {
          let msg = 'GPS joylashuv olinmadi.';
          if (err && err.code === 1) msg = 'Geolokatsiyaga ruxsat berilmadi.';
          else if (err && err.code === 3) msg = 'GPS javob vaqti tugadi.';
          resolve({ lat: null, lng: null, error: msg });
        },
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 }
      );
    });
  }

  // ==========================================================================
  // 2. TELEGRAM MINI APP & MAVZU (LIGHT / DARK) INTEGRATSIYASI
  // ==========================================================================

  function initTelegramWebApp() {
    const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
    state.tgWebApp = tg;
    if (!tg) return;

    try {
      tg.ready();
      tg.expand();
      if (tg.LocationManager && typeof tg.LocationManager.init === 'function' && !tg.LocationManager.isInited) {
        tg.LocationManager.init(() => {
          state.tgLocationReady = true;
        });
      }
    } catch (_) {}

    state.tgInitData = String(tg.initData || '').trim();
    if (tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.id) {
      const u = tg.initDataUnsafe.user;
      state.tgUser = {
        id: Number(u.id),
        first_name: u.first_name || '',
        last_name: u.last_name || '',
        username: (u.username || '').replace(/^@/, ''),
        photo_url: u.photo_url || '',
      };
    }

    if (typeof tg.onEvent === 'function') {
      tg.onEvent('themeChanged', () => {
        if ((localStorage.getItem(STORAGE_KEYS.THEME) || 'light') === 'auto') {
          applyTheme('auto');
        }
      });
    }
  }

  function applyTheme(pref) {
    let effective = pref;
    if (pref === 'auto') {
      if (state.tgWebApp && state.tgWebApp.colorScheme === 'dark') {
        effective = 'dark';
      } else {
        effective = 'light';
      }
    }
    document.documentElement.setAttribute('data-theme', effective === 'dark' ? 'dark' : 'light');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', effective === 'dark' ? '#1A1E28' : '#FFFFFF');
    }
    const icon = $('themeIcon');
    if (icon) {
      if (effective === 'dark') {
        icon.innerHTML = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>';
      } else {
        icon.innerHTML =
          '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>';
      }
    }
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    localStorage.setItem(STORAGE_KEYS.THEME, next);
    applyTheme(next);
  }

  // ==========================================================================
  // 3. SUPABASE BACKEND ADAPTER (CORS-XAVFSIZ: 0 TA MAXSUS HEADER!)
  // ==========================================================================

  function createSupabaseAdapter(supabaseUrl, supabaseAnonKey) {
    const client = window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    async function callRpc(fnName, args = {}) {
      const { data, error } = await client.rpc(fnName, args);
      if (error) {
        const err = new Error(error.message || 'Server xatosi');
        err.code = error.code || '';
        err.details = error.details || '';
        throw err;
      }
      return data;
    }

    return {
      kind: 'supabase',
      authStatus: () => callRpc('rpc_auth_status'),
      bootstrapAdmin: (p) =>
        callRpc('rpc_bootstrap_admin', {
          p_user_id: p.userId || null,
          p_full_name: p.fullName || '',
          p_telegram_id: Number(p.telegramId),
          p_username: p.username || '',
          p_pin: p.pin || '',
          p_bot_token: p.botToken || '',
          p_init_data: p.initData || '',
        }),
      authTelegramWebApp: (initData) =>
        callRpc('rpc_auth_telegram_webapp', { p_init_data: initData }),
      authTelegramPin: (telegramId, pin) =>
        callRpc('rpc_auth_telegram_pin', {
          p_telegram_id: Number(telegramId),
          p_pin: String(pin),
        }),
      claimInviteCode: (p) =>
        callRpc('rpc_claim_invite_code', {
          p_invite_code: String(p.inviteCode),
          p_telegram_id: Number(p.telegramId),
          p_username: p.username || '',
          p_pin: p.pin || '',
          p_init_data: p.initData || '',
        }),
      requestAccess: (p) =>
        callRpc('rpc_request_access', {
          p_telegram_id: Number(p.telegramId),
          p_full_name: p.fullName || '',
          p_username: p.username || '',
          p_pin: p.pin || '',
          p_init_data: p.initData || '',
        }),
      validateSession: (token) =>
        callRpc('rpc_validate_session', { p_session_token: token }),
      logout: (token) =>
        callRpc('rpc_logout', { p_session_token: token }),
      setOwnPin: (token, newPin, currentPin = '') =>
        callRpc('rpc_set_own_pin', {
          p_session_token: token,
          p_new_pin: newPin,
          p_current_pin: currentPin,
        }),
      getWorkspaceData: (token, fromDate = null, toDate = null) =>
        callRpc('rpc_get_workspace_data', {
          p_session_token: token,
          p_from_date: fromDate,
          p_to_date: toDate,
        }),
      uploadSelfie: async (blob, workDate) => {
        const path = `${workDate}/${genUuid()}.jpg`;
        const { error } = await client.storage.from('selfies').upload(path, blob, {
          contentType: 'image/jpeg',
          upsert: false,
        });
        if (error) throw new Error(error.message || 'Selfi yuklashda xatolik');
        const { data } = client.storage.from('selfies').getPublicUrl(path);
        return data.publicUrl;
      },
      submitCheck: (token, p) =>
        callRpc('rpc_employee_submit_check', {
          p_session_token: token,
          p_action: p.action,
          p_selfie_url: p.selfieUrl,
          p_lat: p.lat,
          p_lng: p.lng,
          p_note: p.note || '',
        }),
      saveSettings: (token, patch) =>
        callRpc('rpc_admin_save_settings', {
          p_session_token: token,
          p_patch: patch,
        }),
      saveUser: (token, userPayload) =>
        callRpc('rpc_admin_save_user', {
          p_session_token: token,
          p_user: userPayload,
        }),
      deleteUser: (token, userId) =>
        callRpc('rpc_admin_delete_user', {
          p_session_token: token,
          p_user_id: userId,
        }),
      generateInviteCode: (token, userId) =>
        callRpc('rpc_admin_generate_invite_code', {
          p_session_token: token,
          p_user_id: userId,
        }),
      resolvePending: (token, pendingUserId, action, targetEmployeeId = null) =>
        callRpc('rpc_admin_resolve_pending', {
          p_session_token: token,
          p_pending_user_id: pendingUserId,
          p_action: action,
          p_target_employee_id: targetEmployeeId,
        }),
      upsertLog: (token, logPayload) =>
        callRpc('rpc_admin_upsert_log', {
          p_session_token: token,
          p_log: logPayload,
        }),
      batchUpsertLogs: (token, entries) =>
        callRpc('rpc_admin_batch_upsert_logs', {
          p_session_token: token,
          p_entries: entries,
        }),
      verifySelfie: (token, logId, decision, reason = '') =>
        callRpc('rpc_admin_verify_selfie', {
          p_session_token: token,
          p_log_id: logId,
          p_decision: decision,
          p_reason: reason,
        }),
      deleteLog: (token, logId) =>
        callRpc('rpc_admin_delete_log', {
          p_session_token: token,
          p_log_id: logId,
        }),
    };
  }

  // ==========================================================================
  // 4. DEMO REJIM ADAPTERI (Oflayn sinov uchun to'liq funksional emulyatsiya)
  // ==========================================================================

  function makeDemoSelfieSvgUrl(name, label) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480">
      <rect width="480" height="480" fill="#E2E8F0"/>
      <circle cx="240" cy="185" r="76" fill="#94A3B8"/>
      <path d="M108 420c14-78 68-122 132-122s118 44 132 122" fill="#94A3B8"/>
      <rect x="24" y="392" width="432" height="64" rx="14" fill="#0F172A" fill-opacity="0.78"/>
      <text x="240" y="421" text-anchor="middle" fill="#FFFFFF" font-family="sans-serif" font-size="19" font-weight="bold">${escapeHtml(name)} — ${escapeHtml(label)}</text>
      <text x="240" y="444" text-anchor="middle" fill="#CBD5E1" font-family="sans-serif" font-size="13">Demo selfi namunasi</text>
    </svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }

  function loadOrInitDemoDb() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.DEMO_DB);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.users) && parsed.users.length) {
          return parsed;
        }
      }
    } catch (_) {}

    const now = formatTzParts(new Date(), DEFAULT_SETTINGS.timezone);
    const users = INITIAL_TEAM.map((item, idx) => ({
      id: `demo-u-${idx + 1}`,
      telegram_id: idx === 0 ? 100000001 : idx === 1 ? 100000002 : null,
      telegram_username: idx === 0 ? 'otabek_admin' : idx === 1 ? 'azizbek_dev' : '',
      telegram_photo_url: '',
      full_name: item.full_name,
      role: item.role,
      pin_plain: idx === 0 || idx === 1 ? '1234' : '',
      has_pin: idx === 0 || idx === 1,
      is_active: true,
      is_approved: true,
      invite_code: null,
      invite_expires_at: null,
      created_at: new Date().toISOString(),
      last_login_at: idx < 2 ? new Date().toISOString() : null,
    }));

    // Bitta tasdiqlash kutilayotgan namuna so'rov
    users.push({
      id: 'demo-u-pending-1',
      telegram_id: 778899112,
      telegram_username: 'ahrortg',
      telegram_photo_url: '',
      full_name: 'Ahrorbek (Telegram)',
      role: 'employee',
      pin_plain: '1234',
      has_pin: true,
      is_active: true,
      is_approved: false,
      invite_code: null,
      invite_expires_at: null,
      created_at: new Date().toISOString(),
      last_login_at: null,
    });

    const logs = [
      {
        id: 'demo-log-1',
        user_id: 'demo-u-2', // Azizbek
        work_date: now.date,
        status: 'Ishda',
        check_in_at: new Date().toISOString(),
        arrival_time: '08:41',
        arrival_status: 'Vaqtida',
        late_minutes: 0,
        check_in_selfie_url: makeDemoSelfieSvgUrl('Azizbek', '08:41 Keldi'),
        lat: 41.31125,
        lng: 69.24071,
        distance_meters: 23,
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
        verification_status: 'pending',
        verified_by: null,
        verified_at: null,
        rejection_reason: '',
        note: '',
        penalty_status: "Yo'q",
        penalty_reason: '',
        punishment_status: 'Talab etilmaydi',
        extra_note: '',
        scheduled_start: '08:45',
        scheduled_end: '18:30',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: 'demo-log-2',
        user_id: 'demo-u-5', // Oybek
        work_date: now.date,
        status: 'Ishda',
        check_in_at: new Date().toISOString(),
        arrival_time: '09:05',
        arrival_status: 'Kech qoldi',
        late_minutes: 20,
        check_in_selfie_url: makeDemoSelfieSvgUrl('Oybek', '09:05 Kech'),
        lat: 41.31420,
        lng: 69.24120,
        distance_meters: 351,
        check_in_note: 'Tirbandlik sababli',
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
        note: 'Tirbandlik sababli',
        penalty_status: 'Jarimaga tushdi',
        penalty_reason: '25 000 so\'m',
        punishment_status: "O'tamagan",
        extra_note: '',
        scheduled_start: '08:45',
        scheduled_end: '18:30',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    const db = {
      settings: { ...DEFAULT_SETTINGS },
      botTokenConfigured: true,
      users,
      logs,
    };
    saveDemoDb(db);
    return db;
  }

  function saveDemoDb(db) {
    try {
      localStorage.setItem(STORAGE_KEYS.DEMO_DB, JSON.stringify(db));
    } catch (_) {}
  }

  function createDemoAdapter() {
    function getServerNowObj(db) {
      const p = formatTzParts(new Date(), db.settings.timezone);
      return {
        server_ts: new Date().toISOString(),
        local_date: p.date,
        local_time: p.time,
        timezone: db.settings.timezone,
        work_start: db.settings.work_start,
        work_end: db.settings.work_end,
        geofence_radius_m: db.settings.geofence_radius_m,
      };
    }

    function currentMe(db) {
      const id = state.demoRole === 'employee' ? 'demo-u-2' : 'demo-u-1';
      return db.users.find((u) => u.id === id) || db.users[0];
    }

    return {
      kind: 'demo',
      getWorkspaceData: async () => {
        const db = loadOrInitDemoDb();
        const me = currentMe(db);
        return {
          ok: true,
          server_now: getServerNowObj(db),
          bot_token_configured: db.botTokenConfigured,
          settings: db.settings,
          me,
          users: me.role === 'admin' ? db.users : [me],
          logs: me.role === 'admin' ? db.logs : db.logs.filter((l) => l.user_id === me.id),
        };
      },
      uploadSelfie: async (_blob, _workDate, dataUrlFallback) => dataUrlFallback,
      submitCheck: async (_token, p) => {
        const db = loadOrInitDemoDb();
        const me = currentMe(db);
        const now = getServerNowObj(db);
        const dist =
          p.lat !== null && p.lng !== null
            ? calculateDistanceMeters(p.lat, p.lng, db.settings.office_lat, db.settings.office_lng)
            : null;
        if (db.settings.require_gps && (p.lat === null || p.lng === null)) {
          throw new Error('GPS joylashuv majburiy.');
        }

        let existing = db.logs.find((l) => l.user_id === me.id && l.work_date === now.local_date);
        if (p.action === 'check_in') {
          if (existing && existing.check_in_at) {
            throw new Error(`Bugun kelish allaqachon qayd etilgan (${existing.arrival_time}).`);
          }
          const m = computeAttendanceMetrics('Ishda', now.local_time, '', db.settings.work_start, db.settings.work_end);
          const row = {
            id: existing ? existing.id : genUuid(),
            user_id: me.id,
            work_date: now.local_date,
            status: 'Ishda',
            check_in_at: new Date().toISOString(),
            arrival_time: m.arrival_time,
            arrival_status: m.arrival_status,
            late_minutes: m.late_minutes,
            early_arrival_minutes: m.early_arrival_minutes,
            check_in_selfie_url: p.selfieUrl,
            lat: p.lat,
            lng: p.lng,
            distance_meters: dist,
            check_in_note: p.note || '',
            check_out_at: null,
            departure_time: '',
            departure_status: '',
            early_minutes: 0,
            late_departure_minutes: 0,
            check_out_selfie_url: '',
            check_out_lat: null,
            check_out_lng: null,
            check_out_distance_meters: null,
            check_out_note: '',
            verification_status: 'pending',
            verified_by: null,
            verified_at: null,
            rejection_reason: '',
            note: p.note || '',
            penalty_status: existing ? existing.penalty_status : "Yo'q",
            penalty_reason: existing ? existing.penalty_reason : '',
            punishment_status: existing ? existing.punishment_status : 'Talab etilmaydi',
            extra_note: existing ? existing.extra_note : '',
            scheduled_start: db.settings.work_start,
            scheduled_end: db.settings.work_end,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          if (existing) Object.assign(existing, row);
          else db.logs.unshift(row);
          saveDemoDb(db);
          return { ok: true, log: row, server_now: now };
        } else {
          if (!existing || !existing.arrival_time) {
            throw new Error('Avval "Keldim (Selfi)" tugmasi orqali kelishni qayd eting.');
          }
          if (existing.check_out_at) {
            throw new Error(`Bugun ketish allaqachon qayd etilgan (${existing.departure_time}).`);
          }
          const m = computeAttendanceMetrics(
            'Ishda',
            existing.arrival_time,
            now.local_time,
            existing.scheduled_start || db.settings.work_start,
            existing.scheduled_end || db.settings.work_end
          );
          existing.check_out_at = new Date().toISOString();
          existing.departure_time = m.departure_time;
          existing.departure_status = m.departure_status;
          existing.early_minutes = m.early_minutes;
          existing.late_departure_minutes = m.late_departure_minutes;
          existing.check_out_selfie_url = p.selfieUrl;
          existing.check_out_lat = p.lat;
          existing.check_out_lng = p.lng;
          existing.check_out_distance_meters = dist;
          existing.check_out_note = p.note || '';
          existing.verification_status = 'pending';
          if (p.note) {
            existing.note = existing.note ? `${existing.note} | Ketish: ${p.note}` : `Ketish: ${p.note}`;
          }
          existing.updated_at = new Date().toISOString();
          saveDemoDb(db);
          return { ok: true, log: existing, server_now: now };
        }
      },
      saveSettings: async (_token, patch) => {
        const db = loadOrInitDemoDb();
        if ('telegram_bot_token' in patch) {
          db.botTokenConfigured = Boolean(String(patch.telegram_bot_token || '').trim());
        }
        const copy = { ...patch };
        delete copy.telegram_bot_token;
        Object.assign(db.settings, copy);
        saveDemoDb(db);
        return {
          ok: true,
          settings: db.settings,
          bot_token_configured: db.botTokenConfigured,
          server_now: getServerNowObj(db),
        };
      },
      saveUser: async (_token, payload) => {
        const db = loadOrInitDemoDb();
        const tgId = payload.telegram_id ? Number(payload.telegram_id) : null;
        if (tgId && db.users.some((u) => u.telegram_id === tgId && u.id !== payload.id)) {
          throw new Error(`Telegram ID (${tgId}) boshqa foydalanuvchiga biriktirilgan.`);
        }
        let target;
        if (payload.id) {
          target = db.users.find((u) => u.id === payload.id);
          if (!target) throw new Error('Xodim topilmadi.');
          target.full_name = payload.full_name;
          target.telegram_id = tgId;
          target.telegram_username = (payload.telegram_username || '').replace(/^@/, '');
          target.role = payload.role || 'employee';
          target.is_active = payload.is_active !== false;
          target.is_approved = payload.is_approved !== false;
          if (payload.new_pin) {
            target.pin_plain = payload.new_pin;
            target.has_pin = true;
          }
        } else {
          target = {
            id: genUuid(),
            full_name: payload.full_name,
            telegram_id: tgId,
            telegram_username: (payload.telegram_username || '').replace(/^@/, ''),
            telegram_photo_url: '',
            role: payload.role || 'employee',
            pin_plain: payload.new_pin || '',
            has_pin: Boolean(payload.new_pin),
            is_active: payload.is_active !== false,
            is_approved: true,
            invite_code: null,
            invite_expires_at: null,
            created_at: new Date().toISOString(),
            last_login_at: null,
          };
          db.users.push(target);
        }
        saveDemoDb(db);
        return { ok: true, user: target };
      },
      deleteUser: async (_token, userId) => {
        const db = loadOrInitDemoDb();
        db.users = db.users.filter((u) => u.id !== userId);
        db.logs = db.logs.filter((l) => l.user_id !== userId);
        saveDemoDb(db);
        return { ok: true };
      },
      generateInviteCode: async (_token, userId) => {
        const db = loadOrInitDemoDb();
        const u = db.users.find((x) => x.id === userId);
        if (!u) throw new Error('Xodim topilmadi.');
        const code = String(Math.floor(100000 + Math.random() * 900000));
        u.invite_code = code;
        u.invite_expires_at = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
        saveDemoDb(db);
        return { ok: true, invite_code: code, invite_expires_at: u.invite_expires_at, user: u };
      },
      resolvePending: async (_token, pendingId, action, targetEmployeeId) => {
        const db = loadOrInitDemoDb();
        const pending = db.users.find((u) => u.id === pendingId);
        if (!pending) throw new Error('So\'rov topilmadi.');
        if (action === 'reject') {
          db.users = db.users.filter((u) => u.id !== pendingId);
        } else if (action === 'approve_new') {
          pending.is_approved = true;
          pending.is_active = true;
        } else if (action === 'merge') {
          const target = db.users.find((u) => u.id === targetEmployeeId);
          if (!target) throw new Error('Tanlangan xodim topilmadi.');
          target.telegram_id = pending.telegram_id;
          target.telegram_username = pending.telegram_username || target.telegram_username;
          target.has_pin = target.has_pin || pending.has_pin;
          target.is_approved = true;
          target.is_active = true;
          db.users = db.users.filter((u) => u.id !== pendingId);
        }
        saveDemoDb(db);
        return { ok: true };
      },
      upsertLog: async (_token, logPayload) => {
        const db = loadOrInitDemoDb();
        const schedStart = logPayload.scheduled_start || db.settings.work_start;
        const schedEnd = logPayload.scheduled_end || db.settings.work_end;
        const m = computeAttendanceMetrics(
          logPayload.status || 'Ishda',
          logPayload.arrival_time || '',
          logPayload.departure_time || '',
          schedStart,
          schedEnd
        );
        let row = db.logs.find(
          (l) => l.user_id === logPayload.user_id && l.work_date === logPayload.work_date
        );
        const patch = {
          user_id: logPayload.user_id,
          work_date: logPayload.work_date,
          status: logPayload.status || 'Ishda',
          arrival_time: m.arrival_time,
          arrival_status: m.arrival_status,
          late_minutes: m.late_minutes,
          early_arrival_minutes: m.early_arrival_minutes,
          departure_time: m.departure_time,
          departure_status: m.departure_status,
          early_minutes: m.early_minutes,
          late_departure_minutes: m.late_departure_minutes,
          verification_status: logPayload.verification_status || (row ? row.verification_status : 'admin_entry'),
          rejection_reason: logPayload.rejection_reason || '',
          note: logPayload.note || '',
          penalty_status: logPayload.penalty_status || "Yo'q",
          penalty_reason: logPayload.penalty_reason || '',
          punishment_status: logPayload.punishment_status || 'Talab etilmaydi',
          extra_note: logPayload.extra_note || '',
          scheduled_start: schedStart,
          scheduled_end: schedEnd,
          updated_at: new Date().toISOString(),
        };
        if (row) {
          Object.assign(row, patch);
        } else {
          row = {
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
            verified_by: null,
            verified_at: null,
            created_at: new Date().toISOString(),
            ...patch,
          };
          db.logs.unshift(row);
        }
        saveDemoDb(db);
        return { ok: true, log: row };
      },
      batchUpsertLogs: async (_token, entries) => {
        for (const item of entries) {
          await state.adapter.upsertLog(_token, item);
        }
        return { ok: true, saved_count: entries.length };
      },
      verifySelfie: async (_token, logId, decision, reason = '') => {
        const db = loadOrInitDemoDb();
        const row = db.logs.find((l) => l.id === logId);
        if (!row) throw new Error('Yozuv topilmadi.');
        row.verification_status = decision;
        row.rejection_reason = decision === 'rejected' ? reason : '';
        row.verified_at = new Date().toISOString();
        saveDemoDb(db);
        return { ok: true, log: row };
      },
      deleteLog: async (_token, logId) => {
        const db = loadOrInitDemoDb();
        db.logs = db.logs.filter((l) => l.id !== logId);
        saveDemoDb(db);
        return { ok: true };
      },
      setOwnPin: async (_token, newPin) => {
        const db = loadOrInitDemoDb();
        const me = currentMe(db);
        me.pin_plain = newPin;
        me.has_pin = true;
        saveDemoDb(db);
        return { ok: true, user: me };
      },
      logout: async () => ({ ok: true }),
    };
  }

  // ==========================================================================
  // 5. KONFIGURATSIYA ANIQLASH VA AVTORIZATSIYA OQIMI
  // ==========================================================================

  async function discoverSupabaseConfig() {
    // 1) Vercel /api/config (Supabase Connect / Env Vars)
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 2200);
        const res = await fetch('./api/config', { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
          const data = await res.json();
          const url = normalizeSupabaseUrl(data.supabaseUrl);
          const key = String(data.supabaseAnonKey || '').trim();
          if (url && key && !/^sb_secret_/i.test(key)) {
            state.supabaseUrl = url;
            state.supabaseAnonKey = key;
            state.configSource = 'vercel_api';
            return true;
          }
        }
      } catch (_) {}
    }

    // 2) config.js (window.APP_CONFIG)
    const fallback = window.APP_CONFIG || {};
    const cfgUrl = normalizeSupabaseUrl(fallback.SUPABASE_URL);
    const cfgKey = String(fallback.SUPABASE_ANON_KEY || '').trim();
    if (cfgUrl && cfgKey && !/^sb_secret_/i.test(cfgKey)) {
      state.supabaseUrl = cfgUrl;
      state.supabaseAnonKey = cfgKey;
      state.configSource = 'config_js';
      return true;
    }

    // 3) Brauzerning o'zida kiritilgan Supabase ulanishi
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.CUSTOM_SUPABASE) || 'null');
      if (saved && saved.url && saved.key && !/^sb_secret_/i.test(saved.key)) {
        state.supabaseUrl = normalizeSupabaseUrl(saved.url);
        state.supabaseAnonKey = String(saved.key).trim();
        state.configSource = 'browser_saved';
        return true;
      }
    } catch (_) {}

    state.supabaseUrl = '';
    state.supabaseAnonKey = '';
    state.configSource = 'none';
    return false;
  }

  function showOnlyAuthCard(cardId) {
    $('authSection').hidden = false;
    $('employeeWorkspace').hidden = true;
    $('adminWorkspace').hidden = true;
    $('employeeBottomNav').hidden = true;
    $('adminBottomNav').hidden = true;
    $('adminScheduleBar').hidden = true;
    $('adminSelfCheckBtn').hidden = true;
    $('quickCopyBtn').hidden = true;
    $('profileSecurityBtn').hidden = true;
    $('demoBanner').hidden = true;

    const cards = [
      'authLoadingCard',
      'setupConnectCard',
      'authSchemaErrorCard',
      'authBootstrapCard',
      'authLoginCard',
      'authPendingCard',
    ];
    for (const id of cards) {
      const el = $(id);
      if (el) el.hidden = id !== cardId;
    }
  }

  function switchAuthTab(tabName) {
    const buttons = document.querySelectorAll('#authModeTabs .seg-btn');
    buttons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.authTab === tabName);
    });
    $('authPinForm').hidden = tabName !== 'pin';
    $('authCodeForm').hidden = tabName !== 'code';
    $('authRequestForm').hidden = tabName !== 'request';
    $('authLoginErrorBox').hidden = true;
  }

  function prefillTelegramFieldsInAuthForms(tgInfo) {
    const tg = tgInfo || (state.tgUser
      ? {
          telegram_id: state.tgUser.id,
          full_name: `${state.tgUser.first_name || ''} ${state.tgUser.last_name || ''}`.trim(),
          username: state.tgUser.username || '',
        }
      : null);

    if (!tg || !tg.telegram_id) {
      $('loginDetectedTgBanner').hidden = true;
      $('retryTgWebAppAuthBtn').hidden = true;
      return;
    }

    const handleTxt = tg.username ? ` (@${tg.username.replace(/^@/, '')})` : '';
    const banner = $('loginDetectedTgBanner');
    banner.innerHTML = `Telegram aniqlandi: <strong>${escapeHtml(tg.full_name || 'Foydalanuvchi')}</strong>${escapeHtml(handleTxt)} — ID: <strong class="tabular">${escapeHtml(tg.telegram_id)}</strong>`;
    banner.hidden = false;
    $('retryTgWebAppAuthBtn').hidden = !state.tgInitData;

    $('loginTgIdInput').value = String(tg.telegram_id);
    $('claimTgIdInput').value = String(tg.telegram_id);
    $('reqTgIdInput').value = String(tg.telegram_id);

    if (state.tgInitData) {
      $('claimTgIdInput').readOnly = true;
      $('reqTgIdInput').readOnly = true;
    }
    if (tg.full_name && !$('reqFullNameInput').value) {
      $('reqFullNameInput').value = tg.full_name;
    }
    if (tg.username && !$('reqUsernameInput').value) {
      $('reqUsernameInput').value = tg.username;
    }
  }

  function openBootstrapWizard(candidates, tgUserObj = null) {
    showOnlyAuthCard('authBootstrapCard');
    $('headerRoleBadge').textContent = 'Sozlash';
    $('headerRoleBadge').className = 'badge badge-amber badge-xs';
    $('headerSubtitle').textContent = 'Birinchi administratorni faollashtirish';

    const sel = $('bootstrapUserSelect');
    sel.innerHTML = '';
    const list = Array.isArray(candidates) ? candidates : [];
    for (const c of list) {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = `${c.full_name}${c.role === 'admin' ? ' (Admin)' : ''}`;
      sel.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = '__new__';
    customOpt.textContent = '+ Yangi administrator profili yaratish';
    sel.appendChild(customOpt);

    $('bootstrapCustomNameGroup').hidden = sel.value !== '__new__';

    const detected = tgUserObj || (state.tgUser
      ? {
          telegram_id: state.tgUser.id,
          full_name: `${state.tgUser.first_name || ''} ${state.tgUser.last_name || ''}`.trim(),
          username: state.tgUser.username || '',
        }
      : null);

    if (detected && detected.telegram_id) {
      const box = $('bootstrapTgDetectedBox');
      box.innerHTML = `Telegram profilingiz avtomatik aniqlandi: <strong>${escapeHtml(detected.full_name)}</strong> (ID: <strong class="tabular">${escapeHtml(detected.telegram_id)}</strong>)`;
      box.hidden = false;
      $('bootstrapTgIdInput').value = String(detected.telegram_id);
      if (state.tgInitData) {
        $('bootstrapTgIdInput').readOnly = true;
      }
      // Agar ismi mavjud nomzodga mos kelsa avtomatik tanlash
      const matched = list.find(
        (c) => c.full_name.toLowerCase() === String(detected.full_name || '').trim().toLowerCase()
      );
      if (matched) sel.value = matched.id;
    } else {
      $('bootstrapTgDetectedBox').hidden = true;
      $('bootstrapTgIdInput').readOnly = false;
    }
  }

  function openPendingApprovalScreen(tgInfo) {
    showOnlyAuthCard('authPendingCard');
    $('headerRoleBadge').textContent = 'Kutilmoqda';
    $('headerRoleBadge').className = 'badge badge-amber badge-xs';
    $('headerSubtitle').textContent = 'Admin tasdiqlashi kutilmoqda';

    const tgId = tgInfo && tgInfo.telegram_id ? String(tgInfo.telegram_id) : state.pendingContextTgId;
    state.pendingContextTgId = tgId;
    $('pendingTgIdValue').textContent = tgId || '—';

    const metaParts = [];
    if (tgInfo && tgInfo.full_name) metaParts.push(tgInfo.full_name);
    if (tgInfo && tgInfo.username) metaParts.push(`@${String(tgInfo.username).replace(/^@/, '')}`);
    $('pendingUserMeta').textContent = metaParts.join(' • ');
  }

  async function bootApplication() {
    showOnlyAuthCard('authLoadingCard');
    $('headerRoleBadge').textContent = 'Ulanmoqda';
    $('headerRoleBadge').className = 'badge badge-neutral badge-xs';

    const hasConfig = await discoverSupabaseConfig();
    if (!hasConfig || !window.supabase) {
      state.mode = 'setup';
      showOnlyAuthCard('setupConnectCard');
      $('headerRoleBadge').textContent = 'Ulash';
      $('headerRoleBadge').className = 'badge badge-amber badge-xs';
      $('headerSubtitle').textContent = 'Supabase ulanmagan';
      return;
    }

    state.mode = 'supabase';
    state.adapter = createSupabaseAdapter(state.supabaseUrl, state.supabaseAnonKey);

    try {
      const status = await state.adapter.authStatus();
      state.botTokenConfigured = Boolean(status.bot_token_configured);
      if (status.server_now) syncServerClock(status.server_now);

      // 1) Telegram Mini App ichida ochilgan bo'lsa — initData orqali avtomatik avtorizatsiya
      if (state.tgInitData) {
        const tgRes = await state.adapter.authTelegramWebApp(state.tgInitData);
        if (!tgRes.ok) {
          showOnlyAuthCard('authLoginCard');
          prefillTelegramFieldsInAuthForms();
          showAuthLoginError(tgRes.error || 'Telegram avtorizatsiyasida xatolik.');
          return;
        }

        if (tgRes.status === 'authenticated') {
          await finalizeAuthenticatedSession(tgRes, 'telegram_webapp');
          return;
        }
        if (tgRes.status === 'needs_bootstrap') {
          openBootstrapWizard(tgRes.bootstrap_candidates, tgRes.telegram_user);
          return;
        }
        if (tgRes.status === 'pending_approval') {
          openPendingApprovalScreen(tgRes.telegram_user);
          return;
        }
        if (tgRes.status === 'unregistered') {
          showOnlyAuthCard('authLoginCard');
          $('headerRoleBadge').textContent = 'Bog\'lash';
          $('headerRoleBadge').className = 'badge badge-blue badge-xs';
          prefillTelegramFieldsInAuthForms(tgRes.telegram_user);
          switchAuthTab('code');
          return;
        }
      }

      // 2) Veb-brauzerda ochilganda: agar bazada hali birorta ham admin yo'q bo'lsa — Bootstrap oynasi
      if (!status.has_linked_admin) {
        openBootstrapWizard(status.bootstrap_candidates, null);
        return;
      }

      // 3) Saqlangan sessiya tokenini tekshirish
      const savedToken = localStorage.getItem(STORAGE_KEYS.SESSION_TOKEN) || '';
      if (savedToken) {
        const sessRes = await state.adapter.validateSession(savedToken);
        if (sessRes && sessRes.ok && sessRes.status === 'authenticated') {
          state.sessionToken = savedToken;
          await finalizeAuthenticatedSession({ ...sessRes, session_token: savedToken }, 'session');
          return;
        }
        localStorage.removeItem(STORAGE_KEYS.SESSION_TOKEN);
      }

      // 4) Oddiy kirish ekrani (Telegram ID + PIN / 6-xonali kod / So'rov)
      showOnlyAuthCard('authLoginCard');
      $('headerRoleBadge').textContent = 'Kirish';
      $('headerRoleBadge').className = 'badge badge-neutral badge-xs';
      $('headerSubtitle').textContent = `${status.office_name || 'Davomat'} • ${state.serverTime}`;
      prefillTelegramFieldsInAuthForms();
      switchAuthTab('pin');
    } catch (err) {
      handleConnectionOrSchemaError(err);
    }
  }

  function handleConnectionOrSchemaError(err) {
    showOnlyAuthCard('authSchemaErrorCard');
    $('headerRoleBadge').textContent = 'Xatolik';
    $('headerRoleBadge').className = 'badge badge-red badge-xs';
    $('resetBrowserConfigBtn').hidden = state.configSource !== 'browser_saved';

    const msg = String((err && err.message) || err || '');
    const code = String((err && err.code) || '');

    if (
      code === 'PGRST202' ||
      /rpc_auth_status|Could not find the function|schema cache|relation .* does not exist/i.test(msg)
    ) {
      $('schemaErrorTitle').textContent = 'SQL jadvallar hali o\'rnatilmagan';
      $('schemaErrorDesc').textContent =
        'Supabase muvaffaqiyatli ulandi! Endi faqat ma\'lumotlar bazasi sxemasini ishga tushirish qoldi.';
      $('schemaErrorDetail').innerHTML =
        'Supabase Dashboard → chap menyudan <strong>SQL Editor</strong> → <strong>+ New query</strong> ni bosing, <code>supabase/schema.sql</code> fayli ichidagi kodni joylashtirib <strong>Run</strong> bosing.';
    } else {
      $('schemaErrorTitle').textContent = 'Supabase bilan ulanishda xatolik';
      $('schemaErrorDesc').textContent =
        'Project URL yoki Publishable/Anon kalit to\'g\'ri kiritilganini va internet aloqasini tekshiring.';
      $('schemaErrorDetail').textContent = `Texnik tafsilot: ${msg || 'Noma\'lum tarmoq xatosi'}`;
    }
  }

  function showAuthLoginError(message) {
    const box = $('authLoginErrorBox');
    box.textContent = message;
    box.hidden = false;
  }

  async function finalizeAuthenticatedSession(authPayload, method) {
    if (authPayload.session_token) {
      state.sessionToken = authPayload.session_token;
      localStorage.setItem(STORAGE_KEYS.SESSION_TOKEN, authPayload.session_token);
    }
    state.authMethod = method;
    state.hmacVerified = Boolean(authPayload.hmac_verified);
    state.botTokenConfigured = Boolean(authPayload.bot_token_configured);
    if (authPayload.settings) {
      state.settings = { ...DEFAULT_SETTINGS, ...authPayload.settings };
    }
    if (authPayload.server_now) {
      syncServerClock(authPayload.server_now);
    }
    state.me = authPayload.user;
    state.viewAsEmployee = false;

    await refreshWorkspaceData();
  }

  async function enterDemoMode() {
    state.mode = 'demo';
    state.adapter = createDemoAdapter();
    state.sessionToken = 'demo-session';
    state.viewAsEmployee = false;
    await refreshWorkspaceData();
    showToast('Demo rejim ochildi', 'info');
  }

  // ==========================================================================
  // 6. MA'LUMOTLARNI YUKLASH VA ASOSIY EKRANNI CHIZISH
  // ==========================================================================

  async function refreshWorkspaceData() {
    const res = await state.adapter.getWorkspaceData(state.sessionToken, null, null);
    if (!res || !res.ok) {
      throw new Error('Ma\'lumotlarni yuklab bo\'lmadi.');
    }

    state.me = res.me;
    state.users = Array.isArray(res.users) ? res.users : [];
    state.logs = Array.isArray(res.logs) ? res.logs : [];
    state.settings = { ...DEFAULT_SETTINGS, ...(res.settings || {}) };
    state.botTokenConfigured = Boolean(res.bot_token_configured);
    syncServerClock(res.server_now);

    if (!state.dailyDate) state.dailyDate = state.serverDate;
    initDateFilterInputsIfNeeded();
    renderActiveWorkspace();
  }

  function initDateFilterInputsIfNeeded() {
    const today = state.serverDate;
    const monthStart = startOfMonthISO(today);
    if (!$('dailyDateInput').value) $('dailyDateInput').value = state.dailyDate || today;
    if (!$('reportFromInput').value) $('reportFromInput').value = monthStart;
    if (!$('reportToInput').value) $('reportToInput').value = today;
    if (!$('logFromInput').value) $('logFromInput').value = monthStart;
    if (!$('logToInput').value) $('logToInput').value = today;
  }

  function updateHeaderBar() {
    const badge = $('headerRoleBadge');
    const sub = $('headerSubtitle');
    if (!state.me) return;

    const isAdmin = state.me.role === 'admin';
    if (isAdmin) {
      badge.textContent = 'Admin';
      badge.className = 'badge badge-blue badge-xs';
    } else {
      badge.textContent = 'Xodim';
      badge.className = 'badge badge-green badge-xs';
    }

    const activeApprovedCount = state.users.filter((u) => u.is_active && u.is_approved).length;
    if (isAdmin && !state.viewAsEmployee) {
      sub.textContent = `${state.serverTime} • ${activeApprovedCount} xodim • ${state.settings.office_name}`;
    } else {
      sub.textContent = `${state.serverTime} • ${state.me.full_name}`;
    }
  }

  function renderActiveWorkspace() {
    $('authSection').hidden = true;
    $('profileSecurityBtn').hidden = false;

    // Demo banner
    const isDemo = state.mode === 'demo';
    $('demoBanner').hidden = !isDemo;
    if (isDemo) {
      $('demoRoleEmployeeBtn').classList.toggle('is-active', state.demoRole === 'employee');
      $('demoRoleAdminBtn').classList.toggle('is-active', state.demoRole === 'admin');
    }

    const isAdmin = state.me && state.me.role === 'admin';
    const showEmployeeScreen = !isAdmin || state.viewAsEmployee;

    $('adminSelfCheckBtn').hidden = !isAdmin;
    $('empBackBanner').hidden = !(isAdmin && state.viewAsEmployee);
    $('quickCopyBtn').hidden = showEmployeeScreen;
    $('adminScheduleBar').hidden = showEmployeeScreen;

    $('workStartInput').value = state.settings.work_start || '08:45';
    $('workEndInput').value = state.settings.work_end || '18:30';

    if (showEmployeeScreen) {
      $('adminWorkspace').hidden = true;
      $('adminBottomNav').hidden = true;
      $('employeeWorkspace').hidden = false;
      $('employeeBottomNav').hidden = false;
      renderEmployeeWorkspace();
    } else {
      $('employeeWorkspace').hidden = true;
      $('employeeBottomNav').hidden = true;
      $('adminWorkspace').hidden = false;
      $('adminBottomNav').hidden = false;
      populateEmployeeSelects();
      renderAdminDaily();
      renderAdminReport();
      renderAdminJournal();
      renderAdminTeamAndSettings();
      updateAdminNavBadges();
    }

    updateHeaderBar();
  }

  // ==========================================================================
  // 7. XODIM (EMPLOYEE) WORKSPACE RENDER & SELFI + GPS YUBORISH
  // ==========================================================================

  function renderEmployeeWorkspace() {
    const me = state.me;
    if (!me) return;

    $('empAvatar').textContent = getInitials(me.full_name);
    $('empName').textContent = me.full_name;
    const handle = me.telegram_username ? ` • @${me.telegram_username.replace(/^@/, '')}` : '';
    $('empMeta').textContent = `Telegram ID: ${me.telegram_id || '—'}${handle}`;
    $('empRoleBadge').textContent = me.role === 'admin' ? 'Admin' : 'Xodim';

    $('empDateMetric').textContent = formatDateShortUz(state.serverDate);
    $('empTimeMetric').textContent = state.serverTime;
    $('empScheduleMetric').textContent = `${state.settings.work_start}–${state.settings.work_end}`;
    $('empRadiusMetric').textContent = `${state.settings.geofence_radius_m} m`;

    const todayLog = state.logs.find(
      (l) => l.user_id === me.id && l.work_date === state.serverDate
    );

    const hasIn = Boolean(todayLog && (todayLog.check_in_at || todayLog.arrival_time));
    const hasOut = Boolean(todayLog && (todayLog.check_out_at || todayLog.departure_time));

    $('empCheckInCard').classList.toggle('is-disabled', hasIn);
    $('empCheckInCard').disabled = hasIn;
    $('empCheckInSub').textContent = hasIn
      ? `Kelish yozilgan (${todayLog.arrival_time})`
      : 'Ishga kelishni belgilash';

    $('empCheckOutCard').classList.toggle('is-disabled', !hasIn || hasOut);
    $('empCheckOutCard').disabled = !hasIn || hasOut;
    $('empCheckOutSub').textContent = !hasIn
      ? 'Avval kelishni belgilang'
      : hasOut
      ? `Ketish yozilgan (${todayLog.departure_time})`
      : 'Ishdan ketishni belgilash';

    renderEmployeeTodayCard(todayLog);
    renderEmployeeHistory();
  }

  function renderVerificationBadgeHtml(vStatus) {
    if (vStatus === 'approved') return '<span class="badge badge-green">Selfi tasdiqlangan</span>';
    if (vStatus === 'rejected') return '<span class="badge badge-red">Selfi rad etilgan</span>';
    if (vStatus === 'pending') return '<span class="badge badge-amber">Selfi tekshirilmoqda</span>';
    return '<span class="badge badge-neutral">Admin kiritgan</span>';
  }

  function renderDistanceBadgeHtml(distMeters, lat, lng, labelPrefix = '') {
    if (distMeters === null || distMeters === undefined) return '';
    const radius = Number(state.settings.geofence_radius_m) || 100;
    const outside = Number(distMeters) > radius;
    const cls = outside ? 'badge-red' : 'badge-green';
    const txt = outside
      ? `${labelPrefix}Ishxonadan ${distMeters} m uzoqda`
      : `${labelPrefix}Ishxonada (${distMeters} m)`;
    const mapLink =
      lat !== null && lat !== undefined && lng !== null && lng !== undefined
        ? ` <a href="${googleMapsUrl(lat, lng)}" target="_blank" rel="noopener noreferrer" class="badge badge-blue">Xaritada ko'rish</a>`
        : '';
    return `<span class="badge ${cls} tabular">${escapeHtml(txt)}</span>${mapLink}`;
  }

  function renderStatusBadgeHtml(status) {
    if (status === 'Ishda') return '<span class="badge badge-green">Ishda</span>';
    if (status === 'Ruxsatli') return '<span class="badge badge-blue">Ruxsatli</span>';
    if (status === 'Dam olish') return '<span class="badge badge-neutral">Dam olish</span>';
    if (status === 'Sababsiz kelmadi') return '<span class="badge badge-red">Sababsiz kelmadi</span>';
    return '<span class="badge badge-neutral">Belgilanmagan</span>';
  }

  function renderEmployeeTodayCard(log) {
    const card = $('empTodayResultCard');
    if (!log) {
      card.innerHTML = `
        <h3 class="section-title mb-xs">Bugungi holat</h3>
        <p class="section-desc mb-0">Bugun hali davomat qayd etilmagan. Ishga kelgach <strong>"Keldim (Selfi)"</strong> tugmasini bosing.</p>
      `;
      return;
    }

    const lateBadge = renderArrivalTimingBadge(log, true);
    const earlyBadge = renderDepartureTimingBadge(log, true);

    const penaltyHtml =
      log.penalty_status && log.penalty_status !== "Yo'q"
        ? `<span class="badge badge-red">${escapeHtml(log.penalty_status)}${log.penalty_reason ? ': ' + escapeHtml(log.penalty_reason) : ''} (${escapeHtml(log.punishment_status)})</span>`
        : '';

    const rejectHtml =
      log.verification_status === 'rejected' && log.rejection_reason
        ? `<div class="alert-box alert-error mt-sm mb-0">Rad etish sababi: ${escapeHtml(log.rejection_reason)}</div>`
        : '';

    card.innerHTML = `
      <div class="flex-between">
        <h3 class="section-title">Bugungi qayd</h3>
        ${renderStatusBadgeHtml(log.status)}
      </div>
      <div class="badge-row">
        ${lateBadge}
        ${earlyBadge}
        ${renderVerificationBadgeHtml(log.verification_status)}
        ${renderDistanceBadgeHtml(log.distance_meters, log.lat, log.lng)}
        ${penaltyHtml}
      </div>
      <div class="time-strip">
        <div>
          <div class="time-cell-label">Kelgan vaqt</div>
          <div class="time-cell-val">${escapeHtml(log.arrival_time || '—:—')}</div>
        </div>
        <div>
          <div class="time-cell-label">Ketgan vaqt</div>
          <div class="time-cell-val">${escapeHtml(log.departure_time || '—:—')}</div>
        </div>
      </div>
      <div class="media-row">
        ${
          log.check_in_selfie_url
            ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="in">
                <img src="${escapeHtml(log.check_in_selfie_url)}" alt="" class="selfie-thumb-img">
                <span>Kelish selfisi</span>
              </button>`
            : ''
        }
        ${
          log.check_out_selfie_url
            ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="out">
                <img src="${escapeHtml(log.check_out_selfie_url)}" alt="" class="selfie-thumb-img">
                <span>Ketish selfisi</span>
              </button>`
            : ''
        }
      </div>
      ${log.note ? `<div class="item-note">${escapeHtml(log.note)}</div>` : ''}
      ${rejectHtml}
    `;
  }

  function renderEmployeeHistory() {
    const me = state.me;
    if (!me) return;

    const today = state.serverDate;
    let fromDate = null;
    if (state.empRange === 'month') fromDate = startOfMonthISO(today);
    else if (state.empRange === 'week') fromDate = shiftDateISO(today, -6);

    const myLogs = state.logs
      .filter((l) => l.user_id === me.id && (!fromDate || l.work_date >= fromDate))
      .sort((a, b) => (a.work_date < b.work_date ? 1 : -1));

    let presentDays = 0;
    let onTimeDays = 0;
    let totalLate = 0;
    let totalEarlyIn = 0;
    let totalLateOut = 0;
    let unpaidCount = 0;

    for (const l of myLogs) {
      if (l.status === 'Ishda') {
        presentDays++;
        if (l.late_minutes === 0 && l.arrival_time) onTimeDays++;
        totalLate += Number(l.late_minutes || 0);
        totalEarlyIn += getLogEarlyArrivalMinutes(l);
        totalLateOut += getLogLateDepartureMinutes(l);
      }
      if (l.punishment_status === "O'tamagan") unpaidCount++;
    }

    const totalExtra = totalEarlyIn + totalLateOut;

    $('empKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-val">${presentDays}</div><div class="kpi-label">Ishda (kun)</div></div>
      <div class="kpi-card"><div class="kpi-val">${onTimeDays}</div><div class="kpi-label">Vaqtida keldi</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalLate} daq</div><div class="kpi-label">Jami kechikish</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalEarlyIn} daq</div><div class="kpi-label">Erta kelish</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalLateOut} daq</div><div class="kpi-label">Kech ketish</div></div>
      <div class="kpi-card"><div class="kpi-val">+${totalExtra} daq</div><div class="kpi-label">Qo'shimcha vaqt</div></div>
    `;

    const listEl = $('empHistoryList');
    if (!myLogs.length) {
      listEl.innerHTML = '<div class="card empty-box">Tanlangan davrda yozuvlar topilmadi.</div>';
      return;
    }

    listEl.innerHTML = myLogs
      .map((l) => {
        const arrBadge = renderArrivalTimingBadge(l, false);
        const depBadge = renderDepartureTimingBadge(l, false);
        const penTxt =
          l.penalty_status && l.penalty_status !== "Yo'q"
            ? `<span class="badge badge-red">${escapeHtml(l.penalty_status)}${l.penalty_reason ? ': ' + escapeHtml(l.penalty_reason) : ''} (${escapeHtml(l.punishment_status)})</span>`
            : '';

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title tabular">${escapeHtml(formatDateShortUz(l.work_date))}</div>
                <div class="item-sub">${escapeHtml(formatDateHumanUz(l.work_date))}</div>
              </div>
              ${renderStatusBadgeHtml(l.status)}
            </div>
            <div class="badge-row">
              ${arrBadge}
              ${depBadge}
              ${renderVerificationBadgeHtml(l.verification_status)}
              ${renderDistanceBadgeHtml(l.distance_meters, l.lat, l.lng)}
              ${penTxt}
            </div>
            ${
              l.status === 'Ishda'
                ? `<div class="time-strip">
                    <div><div class="time-cell-label">Keldi</div><div class="time-cell-val">${escapeHtml(l.arrival_time || '—:—')}</div></div>
                    <div><div class="time-cell-label">Ketdi</div><div class="time-cell-val">${escapeHtml(l.departure_time || '—:—')}</div></div>
                  </div>`
                : ''
            }
            <div class="media-row">
              ${
                l.check_in_selfie_url
                  ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(l.id)}" data-selfie-kind="in">
                      <img src="${escapeHtml(l.check_in_selfie_url)}" alt="" class="selfie-thumb-img">
                      <span>Kelish</span>
                    </button>`
                  : ''
              }
              ${
                l.check_out_selfie_url
                  ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(l.id)}" data-selfie-kind="out">
                      <img src="${escapeHtml(l.check_out_selfie_url)}" alt="" class="selfie-thumb-img">
                      <span>Ketish</span>
                    </button>`
                  : ''
              }
            </div>
            ${l.note ? `<div class="item-note">${escapeHtml(l.note)}</div>` : ''}
          </article>
        `;
      })
      .join('');
  }

  function stopCameraStream() {
    if (state.cameraStream) {
      try {
        state.cameraStream.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      state.cameraStream = null;
    }
    const video = $('cameraVideo');
    if (video) {
      try {
        video.pause();
      } catch (_) {}
      video.srcObject = null;
    }
    const livePill = $('cameraLivePill');
    if (livePill) livePill.hidden = true;
    const captureBtn = $('cameraCaptureBtn');
    if (captureBtn) {
      captureBtn.disabled = true;
      captureBtn.textContent = 'Suratga olish';
    }
  }

  function withTimeout(promise, ms, timeoutMessage) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(timeoutMessage));
      }, ms);
      promise.then(
        (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  function hasActiveCameraStream() {
    return Boolean(
      state.cameraStream &&
        state.cameraStream.getVideoTracks &&
        state.cameraStream.getVideoTracks().some((t) => t.readyState === 'live')
    );
  }

  async function openLiveCameraModal(action) {
    state.cameraAction = action;
    state.cameraGpsPromise = null;

    $('cameraCaptureTitle').textContent =
      action === 'check_in' ? 'Keldim — Jonli old kamera' : 'Ketdim — Jonli old kamera';
    $('cameraErrorBox').hidden = true;
    $('cameraErrorBox').textContent = '';
    $('cameraRetryBtn').hidden = true;
    $('cameraCaptureBtn').textContent = 'Suratga olish';

    // Agar kamera oqimi allaqachon faol bo'lsa (masalan "Qayta olish" bosilganda),
    // ruxsatni qayta so'ramasdan mavjud oqimni darhol davom ettirish
    if (hasActiveCameraStream()) {
      const video = $('cameraVideo');
      $('cameraOverlayState').hidden = true;
      $('cameraLivePill').hidden = false;
      $('cameraCaptureBtn').disabled = false;
      openModal('cameraCaptureModal');
      try {
        if (video.srcObject !== state.cameraStream) {
          video.srcObject = state.cameraStream;
        }
        await video.play();
      } catch (_) {}
      state.cameraGpsPromise = requestCurrentGps(7000);
      return;
    }

    stopCameraStream();
    $('cameraOverlayState').hidden = false;
    $('cameraStatusText').textContent = 'Old kamera ishga tushirilmoqda...';
    $('cameraLivePill').hidden = true;
    $('cameraCaptureBtn').disabled = true;

    openModal('cameraCaptureModal');

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      $('cameraOverlayState').hidden = true;
      $('cameraErrorBox').textContent =
        'Ushbu qurilma yoki brauzerda jonli kamera API mavjud emas. Ilovani Telegram ilovasi yoki zamonaviy HTTPS brauzerda oching.';
      $('cameraErrorBox').hidden = false;
      $('cameraRetryBtn').hidden = false;
      return;
    }

    try {
      // Android Telegram WebView'da tez ochilishi uchun yengil parametrlar;
      // GPS so'rovi kamera ochilgandan KEYIN boshlanadi (ruxsat oynalari to'qnashmasligi uchun).
      let stream = null;
      const attempts = [
        { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
        { video: { facingMode: 'user' }, audio: false },
        { video: true, audio: false },
      ];
      let lastErr = null;
      for (const constraints of attempts) {
        try {
          stream = await withTimeout(
            navigator.mediaDevices.getUserMedia(constraints),
            10000,
            'Kamera javob bermadi (vaqt tugadi). Telefon sozlamalarida Telegram ilovasiga Kamera ruxsati berilganini tekshiring va "Qayta urinish" ni bosing.'
          );
          break;
        } catch (err) {
          lastErr = err;
          if (
            err &&
            (err.name === 'NotAllowedError' ||
              err.name === 'PermissionDeniedError' ||
              (err.message && err.message.includes('vaqt tugadi')))
          ) {
            throw err;
          }
        }
      }
      if (!stream) throw lastErr || new Error('Kamerani ochib bo\'lmadi.');

      // Modal foydalanuvchi tomonidan yopilgan bo'lsa, oqimni darhol to'xtatish
      if ($('cameraCaptureModal').hidden) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      state.cameraStream = stream;
      const video = $('cameraVideo');
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('autoplay', '');
      video.setAttribute('muted', '');
      video.srcObject = stream;

      try {
        await withTimeout(video.play(), 4000, 'Video oqimini boshlab bo\'lmadi.');
      } catch (_) {
        // Ba'zi WebView'larda autoplay allaqachon boshlangan bo'ladi
      }

      // Kadr o'lchami tayyor bo'lishini tez kutish
      if (!video.videoWidth || !video.videoHeight) {
        await new Promise((resolve) => {
          const done = () => resolve();
          video.addEventListener('loadedmetadata', done, { once: true });
          video.addEventListener('canplay', done, { once: true });
          setTimeout(done, 1500);
        });
      }

      if ($('cameraCaptureModal').hidden) {
        stopCameraStream();
        return;
      }

      $('cameraOverlayState').hidden = true;
      $('cameraLivePill').hidden = false;
      $('cameraCaptureBtn').disabled = false;

      // Kamera muvaffaqiyatli ochilgandan keyingina GPS'ni fonda boshlash
      state.cameraGpsPromise = requestCurrentGps(7000);
    } catch (err) {
      stopCameraStream();
      $('cameraOverlayState').hidden = true;
      let msg = 'Kamerani ochib bo\'lmadi. Qayta urinib ko\'ring.';
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        msg = 'Kameraga ruxsat berilmadi. Telegram yoki telefon sozlamalaridan kameraga ruxsat bering va "Qayta urinish" tugmasini bosing.';
      } else if (err && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
        msg = 'Qurilmada kamera topilmadi. Davomat uchun jonli kamera talab etiladi.';
      } else if (err && (err.name === 'NotReadableError' || err.name === 'TrackStartError')) {
        msg = 'Kamera boshqa ilova tomonidan band qilingan. Boshqa ilovani yopib qayta urinib ko\'ring.';
      } else if (err && err.message) {
        msg = err.message;
      }
      $('cameraErrorBox').textContent = msg;
      $('cameraErrorBox').hidden = false;
      $('cameraRetryBtn').hidden = false;
    }
  }

  async function captureLiveCameraPhoto() {
    const video = $('cameraVideo');
    const action = state.cameraAction;
    if (!action || !state.cameraStream || !video || !video.videoWidth) {
      showToast('Kamera hali tayyor emas.', 'error');
      return;
    }

    const captureBtn = $('cameraCaptureBtn');
    captureBtn.disabled = true;
    captureBtn.textContent = 'Tayyorlanmoqda...';

    try {
      const compressed = await compressVideoFrame(video);
      try {
        video.pause();
      } catch (_) {}

      const gps = await (state.cameraGpsPromise || requestCurrentGps(6000));
      state.cameraGpsPromise = null;

      const dist =
        gps.lat !== null && gps.lng !== null
          ? calculateDistanceMeters(
              gps.lat,
              gps.lng,
              state.settings.office_lat,
              state.settings.office_lng
            )
          : null;

      state.pendingSelfie = {
        action,
        blob: compressed.blob,
        dataUrl: compressed.dataUrl,
        sizeKb: compressed.sizeKb,
        lat: gps.lat,
        lng: gps.lng,
        distanceMeters: dist,
        gpsError: gps.error || '',
      };

      // "Qayta olish" bosilsa ruxsat qayta so'ralmasligi uchun oqimni saqlab, oynani yashiramiz
      $('cameraCaptureModal').hidden = true;
      openSelfieSubmitModal();
    } catch (err) {
      captureBtn.disabled = false;
      captureBtn.textContent = 'Suratga olish';
      showToast(err.message || 'Suratga olishda xatolik yuz berdi', 'error');
    }
  }

  function openSelfieSubmitModal() {
    const p = state.pendingSelfie;
    if (!p) return;

    $('selfieSubmitTitle').textContent =
      p.action === 'check_in' ? 'Keldim (Selfi) — Tasdiqlash' : 'Ketdim (Selfi) — Tasdiqlash';
    $('selfiePreviewImg').src = p.dataUrl;
    $('selfieNoteInput').value = '';

    const nowMin = parseMinutes(state.serverTime) ?? 0;
    const startMin = parseMinutes(state.settings.work_start) ?? 525;
    const endMin = parseMinutes(state.settings.work_end) ?? 1110;

    let timeBadge = '';
    let isLateOrEarly = false;
    if (p.action === 'check_in') {
      const late = Math.max(0, nowMin - startMin);
      const earlyIn = Math.max(0, startMin - nowMin);
      isLateOrEarly = late > 0;
      timeBadge =
        late > 0
          ? `<span class="badge badge-amber tabular">Server: ${escapeHtml(state.serverTime)} (+${late} daq kech)</span>`
          : earlyIn > 0
          ? `<span class="badge badge-blue tabular">Server: ${escapeHtml(state.serverTime)} (${earlyIn} daq erta)</span>`
          : `<span class="badge badge-green tabular">Server: ${escapeHtml(state.serverTime)} (Vaqtida)</span>`;
    } else {
      const early = Math.max(0, endMin - nowMin);
      const lateOut = Math.max(0, nowMin - endMin);
      isLateOrEarly = early > 0;
      timeBadge =
        early > 0
          ? `<span class="badge badge-amber tabular">Server: ${escapeHtml(state.serverTime)} (-${early} daq erta)</span>`
          : lateOut > 0
          ? `<span class="badge badge-blue tabular">Server: ${escapeHtml(state.serverTime)} (+${lateOut} daq kech ketdi)</span>`
          : `<span class="badge badge-green tabular">Server: ${escapeHtml(state.serverTime)} (Vaqtida)</span>`;
    }

    const sizeBadge = `<span class="badge badge-neutral tabular">Siqildi: ${p.sizeKb} KB</span>`;
    let gpsBadge = '';
    if (p.distanceMeters !== null) {
      const outside = p.distanceMeters > (Number(state.settings.geofence_radius_m) || 100);
      gpsBadge = outside
        ? `<span class="badge badge-red tabular">Ishxonadan ${p.distanceMeters} m uzoqda</span>`
        : `<span class="badge badge-green tabular">GPS: ${p.distanceMeters} m (Radius ichida)</span>`;
    } else {
      gpsBadge = `<span class="badge ${state.settings.require_gps ? 'badge-red' : 'badge-amber'}">${escapeHtml(p.gpsError || 'GPS olinmadi')}</span>`;
    }

    $('selfieSubmitBadges').innerHTML = `${timeBadge}${gpsBadge}${sizeBadge}`;
    $('selfieNoteLabel').textContent = isLateOrEarly
      ? 'Kech qolish yoki erta ketish sababi (izoh qoldiring)'
      : 'Izoh (ixtiyoriy)';

    openModal('selfieSubmitModal');
    if (isLateOrEarly) {
      setTimeout(() => $('selfieNoteInput').focus(), 80);
    }
  }

  async function confirmSelfieSubmission() {
    const p = state.pendingSelfie;
    if (!p) return;

    if (state.settings.require_gps && (p.lat === null || p.lng === null)) {
      showToast('GPS joylashuv majburiy! Geolokatsiyaga ruxsat bering.', 'error');
      return;
    }

    const btn = $('confirmSelfieSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Yuklanmoqda...';

    try {
      const selfieUrl = await state.adapter.uploadSelfie(p.blob, state.serverDate, p.dataUrl);
      await state.adapter.submitCheck(state.sessionToken, {
        action: p.action,
        selfieUrl,
        lat: p.lat,
        lng: p.lng,
        note: $('selfieNoteInput').value.trim(),
      });

      state.pendingSelfie = null;
      closeModal('selfieSubmitModal');
      await refreshWorkspaceData();
      showToast(
        p.action === 'check_in' ? 'Kelish muvaffaqiyatli qayd etildi!' : 'Ketish muvaffaqiyatli qayd etildi!',
        'success'
      );
    } catch (err) {
      showToast(err.message || 'Yuborishda xatolik yuz berdi', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tasdiqlash va yuborish';
    }
  }

  // ==========================================================================
  // 8. ADMIN: KUNLIK NAZORAT, SELFI TEKSHIRISH, JAMOAVIY BELGILASH
  // ==========================================================================

  function getActiveApprovedTeam() {
    return state.users.filter((u) => u.is_active && u.is_approved);
  }

  function populateEmployeeSelects() {
    const team = getActiveApprovedTeam();
    const filterSelectors = ['reportUserSelect', 'logUserSelect'];
    for (const id of filterSelectors) {
      const sel = $(id);
      const prev = sel.value || 'all';
      sel.innerHTML =
        '<option value="all">Barcha xodimlar</option>' +
        team.map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.full_name)}</option>`).join('');
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
    }

    const editSel = $('editLogUserSelect');
    const prevEdit = editSel.value;
    editSel.innerHTML = team
      .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.full_name)}</option>`)
      .join('');
    if (prevEdit && [...editSel.options].some((o) => o.value === prevEdit)) {
      editSel.value = prevEdit;
    }
  }

  function updateAdminNavBadges() {
    const pendingSelfies = state.logs.filter((l) => l.verification_status === 'pending').length;
    const pendingUsers = state.users.filter((u) => !u.is_approved).length;

    const dBadge = $('navDailyPendingBadge');
    dBadge.hidden = pendingSelfies === 0;
    dBadge.textContent = String(pendingSelfies);

    const tBadge = $('navTeamPendingBadge');
    tBadge.hidden = pendingUsers === 0;
    tBadge.textContent = String(pendingUsers);
  }

  function isLogOutsideRadius(log) {
    const radius = Number(state.settings.geofence_radius_m) || 100;
    const d1 = log.distance_meters !== null && log.distance_meters !== undefined && Number(log.distance_meters) > radius;
    const d2 =
      log.check_out_distance_meters !== null &&
      log.check_out_distance_meters !== undefined &&
      Number(log.check_out_distance_meters) > radius;
    return d1 || d2;
  }

  function renderAdminDaily() {
    const date = state.dailyDate || state.serverDate;
    $('dailyDateInput').value = date;
    $('dailyDateHuman').textContent = formatDateHumanUz(date);

    const team = getActiveApprovedTeam();
    const dayLogsMap = new Map();
    for (const l of state.logs) {
      if (l.work_date === date) dayLogsMap.set(l.user_id, l);
    }

    let presentCount = 0;
    let earlyInCount = 0;
    let lateCount = 0;
    let lateOutCount = 0;
    let dailyExtraMin = 0;
    let leaveOrOffCount = 0;
    let absentOrUnmarked = 0;
    let pendingSelfieCount = 0;
    let outsideCount = 0;

    const rows = team.map((user) => {
      const log = dayLogsMap.get(user.id) || null;
      if (!log) {
        absentOrUnmarked++;
      } else {
        if (log.status === 'Ishda') {
          presentCount++;
          const earlyIn = getLogEarlyArrivalMinutes(log);
          const lateOut = getLogLateDepartureMinutes(log);
          if (earlyIn > 0) earlyInCount++;
          if (log.late_minutes > 0) lateCount++;
          if (lateOut > 0) lateOutCount++;
          dailyExtraMin += earlyIn + lateOut;
        } else if (log.status === 'Ruxsatli' || log.status === 'Dam olish') {
          leaveOrOffCount++;
        } else {
          absentOrUnmarked++;
        }
        if (log.verification_status === 'pending') pendingSelfieCount++;
        if (isLogOutsideRadius(log)) outsideCount++;
      }
      return { user, log };
    });

    $('dailyKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-val">${presentCount}/${team.length}</div><div class="kpi-label">Ishda</div></div>
      <div class="kpi-card"><div class="kpi-val">${earlyInCount}</div><div class="kpi-label">Erta keldi</div></div>
      <div class="kpi-card"><div class="kpi-val">${lateCount}</div><div class="kpi-label">Kech qoldi</div></div>
      <div class="kpi-card"><div class="kpi-val">${lateOutCount}</div><div class="kpi-label">Kech ketdi</div></div>
      <div class="kpi-card"><div class="kpi-val">+${dailyExtraMin} daq</div><div class="kpi-label">Qo'shimcha vaqt</div></div>
      <div class="kpi-card"><div class="kpi-val">${leaveOrOffCount}</div><div class="kpi-label">Ruxsat / Dam</div></div>
      <div class="kpi-card"><div class="kpi-val">${absentOrUnmarked}</div><div class="kpi-label">Kelmadi / Yo'q</div></div>
      <div class="kpi-card"><div class="kpi-val">${pendingSelfieCount}</div><div class="kpi-label">Selfi kutmoqda</div></div>
      <div class="kpi-card"><div class="kpi-val">${outsideCount}</div><div class="kpi-label">Radius tashqari</div></div>
    `;

    const filtered = rows.filter(({ log }) => {
      const f = state.dailyFilter;
      if (f === 'all') return true;
      if (f === 'present') return log && log.status === 'Ishda';
      if (f === 'early_in') return log && log.status === 'Ishda' && getLogEarlyArrivalMinutes(log) > 0;
      if (f === 'late') return log && log.status === 'Ishda' && log.late_minutes > 0;
      if (f === 'late_out') return log && log.status === 'Ishda' && getLogLateDepartureMinutes(log) > 0;
      if (f === 'absent') return !log || log.status === 'Sababsiz kelmadi';
      if (f === 'pending') return log && log.verification_status === 'pending';
      if (f === 'outside') return log && isLogOutsideRadius(log);
      if (f === 'unpaid') return log && log.punishment_status === "O'tamagan";
      return true;
    });

    const listEl = $('adminDailyList');
    if (!filtered.length) {
      listEl.innerHTML = '<div class="card empty-box">Tanlangan filtr bo\'yicha xodimlar yo\'q.</div>';
      return;
    }

    listEl.innerHTML = filtered
      .map(({ user, log }) => {
        if (!log) {
          return `
            <article class="item-card">
              <div class="item-head">
                <div>
                  <div class="item-title">${escapeHtml(user.full_name)}</div>
                  <div class="item-sub">${user.telegram_id ? 'TG ID: ' + escapeHtml(user.telegram_id) : 'Telegram ID bog\'lanmagan'}</div>
                </div>
                <span class="badge badge-neutral">Belgilanmagan</span>
              </div>
              <div class="item-actions">
                <button type="button" class="btn btn-soft btn-xs" data-quick-status="Ruxsatli" data-user-id="${escapeHtml(user.id)}">Ruxsatli</button>
                <button type="button" class="btn btn-secondary btn-xs" data-quick-status="Dam olish" data-user-id="${escapeHtml(user.id)}">Dam olish</button>
                <button type="button" class="btn btn-primary btn-xs" data-edit-daily-user="${escapeHtml(user.id)}">Kiritish</button>
              </div>
            </article>
          `;
        }

        const lateBadge = renderArrivalTimingBadge(log, true);
        const earlyBadge = renderDepartureTimingBadge(log, true);

        const penBadge =
          log.penalty_status && log.penalty_status !== "Yo'q"
            ? `<span class="badge badge-red">${escapeHtml(log.penalty_status)}${log.penalty_reason ? ': ' + escapeHtml(log.penalty_reason) : ''} (${escapeHtml(log.punishment_status)})</span>`
            : '';

        const hasAnySelfie = Boolean(log.check_in_selfie_url || log.check_out_selfie_url);

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(user.full_name)}</div>
                <div class="item-sub">${user.telegram_id ? 'TG ID: ' + escapeHtml(user.telegram_id) : 'TG bog\'lanmagan'}</div>
              </div>
              ${renderStatusBadgeHtml(log.status)}
            </div>

            <div class="badge-row">
              ${lateBadge}
              ${earlyBadge}
              ${hasAnySelfie || log.verification_status !== 'admin_entry' ? renderVerificationBadgeHtml(log.verification_status) : ''}
              ${renderDistanceBadgeHtml(log.distance_meters, log.lat, log.lng)}
              ${
                log.check_out_distance_meters !== null && log.check_out_distance_meters !== undefined
                  ? renderDistanceBadgeHtml(log.check_out_distance_meters, log.check_out_lat, log.check_out_lng, 'Ketish: ')
                  : ''
              }
              ${penBadge}
            </div>

            ${
              log.status === 'Ishda'
                ? `<div class="time-strip">
                    <div><div class="time-cell-label">Keldi</div><div class="time-cell-val">${escapeHtml(log.arrival_time || '—:—')}</div></div>
                    <div><div class="time-cell-label">Ketdi</div><div class="time-cell-val">${escapeHtml(log.departure_time || '—:—')}</div></div>
                  </div>`
                : ''
            }

            ${
              hasAnySelfie
                ? `<div class="media-row">
                    ${
                      log.check_in_selfie_url
                        ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="in">
                            <img src="${escapeHtml(log.check_in_selfie_url)}" alt="" class="selfie-thumb-img">
                            <span>Kelish selfisi</span>
                          </button>`
                        : ''
                    }
                    ${
                      log.check_out_selfie_url
                        ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="out">
                            <img src="${escapeHtml(log.check_out_selfie_url)}" alt="" class="selfie-thumb-img">
                            <span>Ketish selfisi</span>
                          </button>`
                        : ''
                    }
                  </div>`
                : ''
            }

            ${log.note ? `<div class="item-note">${escapeHtml(log.note)}</div>` : ''}
            ${log.extra_note ? `<div class="item-note">Qayd: ${escapeHtml(log.extra_note)}</div>` : ''}

            <div class="item-actions">
              ${
                log.verification_status === 'pending' && hasAnySelfie
                  ? `<button type="button" class="btn btn-success btn-xs" data-quick-verify="approved" data-log-id="${escapeHtml(log.id)}">Tasdiqlash</button>
                     <button type="button" class="btn btn-danger-soft btn-xs" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="in">Rad etish</button>`
                  : ''
              }
              <button type="button" class="btn btn-secondary btn-xs" data-edit-log="${escapeHtml(log.id)}">Tahrirlash / Jarima</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // Kunlik matnli xulosa (Yopiq Telegram guruh video qaydi uchun)
  function buildDailySummaryText(date) {
    const team = getActiveApprovedTeam();
    const map = new Map();
    for (const l of state.logs) {
      if (l.work_date === date) map.set(l.user_id, l);
    }

    const earlyIn = [];
    const onTime = [];
    const late = [];
    const lateOut = [];
    const earlyOut = [];
    const leave = [];
    const dayOff = [];
    const absent = [];
    const penalties = [];

    for (const u of team) {
      const l = map.get(u.id);
      if (!l) {
        absent.push(`${u.full_name} (belgilanmagan)`);
        continue;
      }
      if (l.status === 'Ishda') {
        const earlyInMin = getLogEarlyArrivalMinutes(l);
        const lateOutMin = getLogLateDepartureMinutes(l);

        if (l.late_minutes > 0) {
          late.push(
            `${u.full_name} (${l.arrival_time}, +${l.late_minutes} daq${l.note ? ' — ' + l.note : ''})`
          );
        } else if (earlyInMin > 0) {
          earlyIn.push(`${u.full_name} (${l.arrival_time}, ${earlyInMin} daq erta)`);
        } else {
          onTime.push(`${u.full_name}${l.arrival_time ? ' (' + l.arrival_time + ')' : ''}`);
        }

        if (lateOutMin > 0) {
          lateOut.push(`${u.full_name} (${l.departure_time}, +${lateOutMin} daq)`);
        } else if (l.early_minutes > 0) {
          earlyOut.push(`${u.full_name} (${l.departure_time}, -${l.early_minutes} daq)`);
        }
      } else if (l.status === 'Ruxsatli') {
        leave.push(`${u.full_name}${l.note ? ' (' + l.note + ')' : ''}`);
      } else if (l.status === 'Dam olish') {
        dayOff.push(u.full_name);
      } else {
        absent.push(`${u.full_name}${l.note ? ' (' + l.note + ')' : ''}`);
      }

      if (l.penalty_status && l.penalty_status !== "Yo'q") {
        penalties.push(
          `${u.full_name}: ${l.penalty_status}${l.penalty_reason ? ' (' + l.penalty_reason + ')' : ''} — ${l.punishment_status}`
        );
      }
    }

    const lines = [
      `📅 Davomat hisoboti — ${formatDateShortUz(date)}`,
      `⏰ Ish tartibi: ${state.settings.work_start} – ${state.settings.work_end}`,
      `👥 Jami jamoa: ${team.length} nafar`,
      '',
      `🌅 Erta keldi (${earlyIn.length}): ${earlyIn.length ? earlyIn.join(', ') : '—'}`,
      `✅ Vaqtida keldi (${onTime.length}): ${onTime.length ? onTime.join(', ') : '—'}`,
      `⚠️ Kech qoldi (${late.length}): ${late.length ? late.join('; ') : '—'}`,
      `🌙 Kech ketdi (${lateOut.length}): ${lateOut.length ? lateOut.join(', ') : '—'}`,
    ];

    if (earlyOut.length) {
      lines.push(`⏳ Erta ketdi (${earlyOut.length}): ${earlyOut.join(', ')}`);
    }

    lines.push(
      `🟦 Ruxsatli (${leave.length}): ${leave.length ? leave.join(', ') : '—'}`,
      `🏖 Dam olish (${dayOff.length}): ${dayOff.length ? dayOff.join(', ') : '—'}`,
      `❌ Kelmadi (${absent.length}): ${absent.length ? absent.join(', ') : '—'}`
    );

    if (penalties.length) {
      lines.push('', `⚖️ Jarima va jazo (${penalties.length}):`, ...penalties.map((p) => `• ${p}`));
    }
    return lines.join('\n');
  }

  // ==========================================================================
  // 9. ADMIN: UMUMIY HISOBOT VA TARIX / JURNAL + CSV / JSON EKSPORT
  // ==========================================================================

  function computeReportStats() {
    const fromDate = $('reportFromInput').value || null;
    const toDate = $('reportToInput').value || null;
    const userFilter = $('reportUserSelect').value || 'all';
    const unpaidOnly = $('reportUnpaidToggle').checked;

    const team = getActiveApprovedTeam().filter((u) => userFilter === 'all' || u.id === userFilter);
    const statsByUser = new Map();

    for (const u of team) {
      statsByUser.set(u.id, {
        user: u,
        earlyInDays: 0,
        earlyInMinTotal: 0,
        onTimeIn: 0,
        lateDays: 0,
        lateMinTotal: 0,
        lateOutDays: 0,
        lateOutMinTotal: 0,
        onTimeOut: 0,
        earlyDays: 0,
        earlyMinTotal: 0,
        extraMinTotal: 0,
        leaveDays: 0,
        offDays: 0,
        absentDays: 0,
        outsideDays: 0,
        penaltyCount: 0,
        paidCount: 0,
        unpaidCount: 0,
      });
    }

    for (const l of state.logs) {
      if (fromDate && l.work_date < fromDate) continue;
      if (toDate && l.work_date > toDate) continue;
      const st = statsByUser.get(l.user_id);
      if (!st) continue;

      if (l.status === 'Ishda') {
        const earlyInMin = getLogEarlyArrivalMinutes(l);
        const lateOutMin = getLogLateDepartureMinutes(l);

        if (l.late_minutes > 0) {
          st.lateDays++;
          st.lateMinTotal += Number(l.late_minutes || 0);
        } else if (l.arrival_time) {
          st.onTimeIn++;
          if (earlyInMin > 0) {
            st.earlyInDays++;
            st.earlyInMinTotal += earlyInMin;
          }
        }

        if (l.early_minutes > 0) {
          st.earlyDays++;
          st.earlyMinTotal += Number(l.early_minutes || 0);
        } else if (l.departure_time) {
          st.onTimeOut++;
          if (lateOutMin > 0) {
            st.lateOutDays++;
            st.lateOutMinTotal += lateOutMin;
          }
        }

        st.extraMinTotal = st.earlyInMinTotal + st.lateOutMinTotal;
      } else if (l.status === 'Ruxsatli') {
        st.leaveDays++;
      } else if (l.status === 'Dam olish') {
        st.offDays++;
      } else if (l.status === 'Sababsiz kelmadi') {
        st.absentDays++;
      }

      if (isLogOutsideRadius(l)) st.outsideDays++;
      if (l.penalty_status && l.penalty_status !== "Yo'q") st.penaltyCount++;
      if (l.punishment_status === "O'tadi") st.paidCount++;
      if (l.punishment_status === "O'tamagan") st.unpaidCount++;
    }

    let rows = [...statsByUser.values()];
    if (unpaidOnly) rows = rows.filter((r) => r.unpaidCount > 0);
    return rows;
  }

  function renderAdminReport() {
    const rows = computeReportStats();

    let totalEarlyInMin = 0;
    let totalLateOutMin = 0;
    let totalExtraMin = 0;
    let totalLateMin = 0;
    let totalEarlyMin = 0;
    let totalAbsent = 0;
    let totalPenalties = 0;
    let totalUnpaid = 0;
    let totalOutside = 0;

    for (const r of rows) {
      totalEarlyInMin += r.earlyInMinTotal;
      totalLateOutMin += r.lateOutMinTotal;
      totalExtraMin += r.extraMinTotal;
      totalLateMin += r.lateMinTotal;
      totalEarlyMin += r.earlyMinTotal;
      totalAbsent += r.absentDays;
      totalPenalties += r.penaltyCount;
      totalUnpaid += r.unpaidCount;
      totalOutside += r.outsideDays;
    }

    $('reportKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-val">${totalEarlyInMin} daq</div><div class="kpi-label">Jami erta kelish</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalLateOutMin} daq</div><div class="kpi-label">Jami kech ketish</div></div>
      <div class="kpi-card"><div class="kpi-val">+${totalExtraMin} daq</div><div class="kpi-label">Qo'shimcha vaqt</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalLateMin} daq</div><div class="kpi-label">Jami kechikish</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalEarlyMin} daq</div><div class="kpi-label">Jami erta ketish</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalAbsent}</div><div class="kpi-label">Sababsiz kun</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalOutside}</div><div class="kpi-label">Radius tashqari</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalPenalties}</div><div class="kpi-label">Jarima / Qarz</div></div>
      <div class="kpi-card"><div class="kpi-val">${totalUnpaid}</div><div class="kpi-label">O'talmagan jazo</div></div>
    `;

    const isCard = state.reportView === 'card';
    $('reportCardsWrap').hidden = !isCard;
    $('reportTableWrap').hidden = isCard;

    if (!rows.length) {
      $('reportCardsWrap').innerHTML = '<div class="card empty-box">Hisobot uchun ma\'lumot topilmadi.</div>';
      $('reportTableBody').innerHTML = '<tr><td colspan="19">Ma\'lumot topilmadi</td></tr>';
      return;
    }

    $('reportCardsWrap').innerHTML = rows
      .map(
        (r) => `
        <article class="item-card">
          <div class="item-head">
            <div class="item-title">${escapeHtml(r.user.full_name)}</div>
            ${
              r.unpaidCount > 0
                ? `<span class="badge badge-red">O'talmagan: ${r.unpaidCount}</span>`
                : '<span class="badge badge-green">Qarzdorlik yo\'q</span>'
            }
          </div>
          <div class="stat-mini-grid">
            <div class="stat-mini"><span class="stat-mini-lbl">Erta keldi</span><span class="stat-mini-val">${r.earlyInDays} (${r.earlyInMinTotal} daq)</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Vaqtida keldi</span><span class="stat-mini-val">${r.onTimeIn}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Kech qoldi</span><span class="stat-mini-val">${r.lateDays} (${r.lateMinTotal} daq)</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Kech ketdi</span><span class="stat-mini-val">${r.lateOutDays} (${r.lateOutMinTotal} daq)</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Vaqtida ketdi</span><span class="stat-mini-val">${r.onTimeOut}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Erta ketdi</span><span class="stat-mini-val">${r.earlyDays} (${r.earlyMinTotal} daq)</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Qo'shimcha vaqt</span><span class="stat-mini-val">+${r.extraMinTotal} daq</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Ruxsat / Dam</span><span class="stat-mini-val">${r.leaveDays} / ${r.offDays}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Sababsiz</span><span class="stat-mini-val">${r.absentDays}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Radius tashqari</span><span class="stat-mini-val">${r.outsideDays}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Jarima/Qarz</span><span class="stat-mini-val">${r.penaltyCount}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">O'taldi / Qoldi</span><span class="stat-mini-val">${r.paidCount} / ${r.unpaidCount}</span></div>
          </div>
        </article>
      `
      )
      .join('');

    $('reportTableBody').innerHTML = rows
      .map(
        (r) => `
        <tr>
          <td><strong>${escapeHtml(r.user.full_name)}</strong></td>
          <td>${r.earlyInDays}</td>
          <td>${r.earlyInMinTotal}</td>
          <td>${r.onTimeIn}</td>
          <td>${r.lateDays}</td>
          <td>${r.lateMinTotal}</td>
          <td>${r.lateOutDays}</td>
          <td>${r.lateOutMinTotal}</td>
          <td>${r.onTimeOut}</td>
          <td>${r.earlyDays}</td>
          <td>${r.earlyMinTotal}</td>
          <td>${r.extraMinTotal}</td>
          <td>${r.leaveDays}</td>
          <td>${r.offDays}</td>
          <td>${r.absentDays}</td>
          <td>${r.outsideDays}</td>
          <td>${r.penaltyCount}</td>
          <td>${r.paidCount}</td>
          <td>${r.unpaidCount}</td>
        </tr>
      `
      )
      .join('');
  }

  function exportReportCsv() {
    const rows = computeReportStats();
    const headers = [
      'Xodim',
      'Telegram ID',
      'Erta keldi (kun)',
      'Jami erta kelish (daq)',
      'Vaqtida keldi (kun)',
      'Kech qoldi (kun)',
      'Jami kechikish (daq)',
      'Kech ketdi (kun)',
      'Jami kech ketish (daq)',
      'Vaqtida ketdi (kun)',
      'Erta ketdi (kun)',
      'Jami erta ketish (daq)',
      "Qo'shimcha vaqt (daq)",
      'Ruxsatli (kun)',
      'Dam olish (kun)',
      'Sababsiz kelmadi (kun)',
      'Radiusdan tashqari (kun)',
      'Jarima/Qarz soni',
      "Jazoni o'tagan",
      "Jazoni o'tamagan",
    ];
    const lines = [headers.map(toCsvCell).join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.user.full_name,
          r.user.telegram_id || '',
          r.earlyInDays,
          r.earlyInMinTotal,
          r.onTimeIn,
          r.lateDays,
          r.lateMinTotal,
          r.lateOutDays,
          r.lateOutMinTotal,
          r.onTimeOut,
          r.earlyDays,
          r.earlyMinTotal,
          r.extraMinTotal,
          r.leaveDays,
          r.offDays,
          r.absentDays,
          r.outsideDays,
          r.penaltyCount,
          r.paidCount,
          r.unpaidCount,
        ]
          .map(toCsvCell)
          .join(',')
      );
    }
    const from = $('reportFromInput').value || 'boshi';
    const to = $('reportToInput').value || state.serverDate;
    downloadFile(`davomat-hisobot_${from}_${to}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast('Hisobot CSV yuklab olindi', 'success');
  }

  function getFilteredJournalLogs() {
    const fromDate = $('logFromInput').value || null;
    const toDate = $('logToInput').value || null;
    const userFilter = $('logUserSelect').value || 'all';
    const statusFilter = $('logStatusSelect').value || 'all';
    const verifyFilter = $('logVerifySelect').value || 'all';
    const query = $('logSearchInput').value.trim().toLowerCase();
    const unpaidOnly = $('logUnpaidToggle').checked;
    const outsideOnly = $('logOutsideToggle').checked;

    const userMap = new Map(state.users.map((u) => [u.id, u]));

    return state.logs
      .filter((l) => {
        if (fromDate && l.work_date < fromDate) return false;
        if (toDate && l.work_date > toDate) return false;
        if (userFilter !== 'all' && l.user_id !== userFilter) return false;
        if (statusFilter !== 'all' && l.status !== statusFilter) return false;
        if (verifyFilter !== 'all' && l.verification_status !== verifyFilter) return false;
        if (unpaidOnly && l.punishment_status !== "O'tamagan") return false;
        if (outsideOnly && !isLogOutsideRadius(l)) return false;
        if (query) {
          const u = userMap.get(l.user_id);
          const hay = `${u ? u.full_name : ''} ${l.note || ''} ${l.penalty_reason || ''} ${l.extra_note || ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => (a.work_date < b.work_date ? 1 : a.work_date > b.work_date ? -1 : 0));
  }

  function renderAdminJournal() {
    const logs = getFilteredJournalLogs();
    const userMap = new Map(state.users.map((u) => [u.id, u]));
    $('logCountText').textContent = `${logs.length} ta yozuv`;

    const wrap = $('logListWrap');
    if (!logs.length) {
      wrap.innerHTML = '<div class="card empty-box">Yozuvlar topilmadi.</div>';
      return;
    }

    wrap.innerHTML = logs
      .map((l) => {
        const u = userMap.get(l.user_id);
        const name = u ? u.full_name : 'Noma\'lum xodim';
        const hasAnySelfie = Boolean(l.check_in_selfie_url || l.check_out_selfie_url);

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(name)}</div>
                <div class="item-sub tabular">${escapeHtml(formatDateShortUz(l.work_date))} • ${escapeHtml(formatDateHumanUz(l.work_date))}</div>
              </div>
              ${renderStatusBadgeHtml(l.status)}
            </div>
            <div class="badge-row">
              ${renderArrivalTimingBadge(l, false)}
              ${renderDepartureTimingBadge(l, false)}
              ${renderVerificationBadgeHtml(l.verification_status)}
              ${renderDistanceBadgeHtml(l.distance_meters, l.lat, l.lng)}
              ${
                l.penalty_status && l.penalty_status !== "Yo'q"
                  ? `<span class="badge badge-red">${escapeHtml(l.penalty_status)}${l.penalty_reason ? ': ' + escapeHtml(l.penalty_reason) : ''} (${escapeHtml(l.punishment_status)})</span>`
                  : ''
              }
            </div>
            ${
              l.status === 'Ishda'
                ? `<div class="time-strip">
                    <div><div class="time-cell-label">Keldi</div><div class="time-cell-val">${escapeHtml(l.arrival_time || '—:—')}</div></div>
                    <div><div class="time-cell-label">Ketdi</div><div class="time-cell-val">${escapeHtml(l.departure_time || '—:—')}</div></div>
                  </div>`
                : ''
            }
            ${
              hasAnySelfie
                ? `<div class="media-row">
                    ${
                      l.check_in_selfie_url
                        ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(l.id)}" data-selfie-kind="in">
                            <img src="${escapeHtml(l.check_in_selfie_url)}" alt="" class="selfie-thumb-img">
                            <span>Kelish</span>
                          </button>`
                        : ''
                    }
                    ${
                      l.check_out_selfie_url
                        ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(l.id)}" data-selfie-kind="out">
                            <img src="${escapeHtml(l.check_out_selfie_url)}" alt="" class="selfie-thumb-img">
                            <span>Ketish</span>
                          </button>`
                        : ''
                    }
                  </div>`
                : ''
            }
            ${l.note ? `<div class="item-note">${escapeHtml(l.note)}</div>` : ''}
            ${l.extra_note ? `<div class="item-note">Qayd: ${escapeHtml(l.extra_note)}</div>` : ''}
            <div class="item-actions">
              <button type="button" class="btn btn-secondary btn-xs" data-edit-log="${escapeHtml(l.id)}">Tahrirlash</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function exportJournalCsv() {
    const logs = getFilteredJournalLogs();
    const userMap = new Map(state.users.map((u) => [u.id, u]));
    const headers = [
      'Sana',
      'Xodim',
      'Telegram ID',
      'Holat',
      'Keldi',
      'Kelish holati',
      'Erta kelish (daq)',
      'Kechikish (daq)',
      'Ketdi',
      'Ketish holati',
      'Erta ketish (daq)',
      'Kech ketish (daq)',
      "Qo'shimcha vaqt (daq)",
      'GPS masofa (m)',
      'Latitude',
      'Longitude',
      'Selfi holati',
      'Izoh',
      'Jarima holati',
      'Jarima sababi/miqdori',
      "Jazoni o'tagani",
      "Qo'shimcha qayd",
    ];
    const lines = [headers.map(toCsvCell).join(',')];
    for (const l of logs) {
      const u = userMap.get(l.user_id);
      const earlyInMin = getLogEarlyArrivalMinutes(l);
      const lateOutMin = getLogLateDepartureMinutes(l);
      lines.push(
        [
          l.work_date,
          u ? u.full_name : '',
          u && u.telegram_id ? u.telegram_id : '',
          l.status,
          l.arrival_time,
          l.arrival_status,
          earlyInMin,
          l.late_minutes,
          l.departure_time,
          l.departure_status,
          l.early_minutes,
          lateOutMin,
          earlyInMin + lateOutMin,
          l.distance_meters ?? '',
          l.lat ?? '',
          l.lng ?? '',
          l.verification_status,
          l.note,
          l.penalty_status,
          l.penalty_reason,
          l.punishment_status,
          l.extra_note,
        ]
          .map(toCsvCell)
          .join(',')
      );
    }
    downloadFile(`davomat-jurnal_${state.serverDate}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast('Jurnal CSV yuklab olindi', 'success');
  }

  // ==========================================================================
  // 10. ADMIN: JAMOA, TELEGRAM ID BOG'LASH, 6-XONALI KOD VA SOZLAMALAR
  // ==========================================================================

  function renderAdminTeamAndSettings() {
    const pending = state.users.filter((u) => !u.is_approved);
    const approved = state.users.filter((u) => u.is_approved);
    const unboundEmployees = approved.filter((u) => !u.telegram_id && u.is_active);

    // 1) Tasdiqlash kutayotgan Telegram ID so'rovlari
    $('pendingRequestsCard').hidden = pending.length === 0;
    $('pendingRequestsBadge').textContent = String(pending.length);

    if (pending.length) {
      $('pendingRequestsList').innerHTML = pending
        .map((p) => {
          const selectOpts = unboundEmployees
            .map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.full_name)} ga biriktirish</option>`)
            .join('');
          return `
            <article class="item-card">
              <div class="item-head">
                <div>
                  <div class="item-title">${escapeHtml(p.full_name)}</div>
                  <div class="item-sub tabular">Telegram ID: <strong>${escapeHtml(p.telegram_id || '—')}</strong>${p.telegram_username ? ' • @' + escapeHtml(p.telegram_username) : ''}</div>
                </div>
                <span class="badge badge-amber">Kutilmoqda</span>
              </div>
              ${
                unboundEmployees.length
                  ? `<div class="input-with-btn mt-sm">
                      <select class="form-select" id="mergeSelect_${escapeHtml(p.id)}">
                        ${selectOpts}
                      </select>
                      <button type="button" class="btn btn-primary btn-sm" data-merge-pending="${escapeHtml(p.id)}">Biriktirish</button>
                    </div>`
                  : ''
              }
              <div class="item-actions">
                <button type="button" class="btn btn-danger-soft btn-xs" data-reject-pending="${escapeHtml(p.id)}">Rad etish</button>
                <button type="button" class="btn btn-soft btn-xs" data-approve-new-pending="${escapeHtml(p.id)}">Yangi xodim qilish</button>
              </div>
            </article>
          `;
        })
        .join('');
    }

    // 2) Jamoa ro'yxati
    $('teamCountBadge').textContent = `${approved.length} nafar`;
    $('teamListWrap').innerHTML = approved
      .map((u) => {
        const tgBadge = u.telegram_id
          ? `<span class="badge badge-green tabular">TG ID: ${escapeHtml(u.telegram_id)}</span>`
          : '<span class="badge badge-amber">TG ID bog\'lanmagan</span>';
        const roleBadge =
          u.role === 'admin'
            ? '<span class="badge badge-blue">Admin</span>'
            : '<span class="badge badge-neutral">Xodim</span>';
        const pinBadge = u.has_pin ? '<span class="badge badge-neutral">PIN bor</span>' : '';
        const activeBadge = !u.is_active ? '<span class="badge badge-red">Nofaol</span>' : '';
        const inviteBadge = u.invite_code
          ? `<span class="badge badge-blue tabular">Kod: ${escapeHtml(u.invite_code)}</span>`
          : '';

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(u.full_name)}</div>
                <div class="item-sub">${u.telegram_username ? '@' + escapeHtml(u.telegram_username.replace(/^@/, '')) : 'Username kiritilmagan'}</div>
              </div>
              ${roleBadge}
            </div>
            <div class="badge-row">
              ${tgBadge}
              ${pinBadge}
              ${inviteBadge}
              ${activeBadge}
            </div>
            <div class="item-actions">
              <button type="button" class="btn btn-soft btn-xs" data-gen-invite="${escapeHtml(u.id)}">6-xonali kod</button>
              <button type="button" class="btn btn-secondary btn-xs" data-edit-user="${escapeHtml(u.id)}">Tahrirlash</button>
            </div>
          </article>
        `;
      })
      .join('');

    // 3) Telegram Auth Security Form
    const hmacBadge = $('hmacStatusBadge');
    if (state.botTokenConfigured) {
      hmacBadge.textContent = 'HMAC-SHA256 Faol';
      hmacBadge.className = 'badge badge-green';
      $('botTokenInput').placeholder = 'Token saqlangan (yangilash uchun yangisini yozing)';
      $('clearBotTokenBtn').hidden = false;
    } else {
      hmacBadge.textContent = 'Bot Token yo\'q';
      hmacBadge.className = 'badge badge-amber';
      $('botTokenInput').placeholder = '@BotFather tokeni: 123456:ABC...';
      $('clearBotTokenBtn').hidden = true;
    }
    $('autoApproveToggle').checked = Boolean(state.settings.auto_approve_users);

    // 4) Geofencing Form
    $('officeNameInput').value = state.settings.office_name || 'Asosiy ishxona';
    $('officeLatInput').value = state.settings.office_lat;
    $('officeLngInput').value = state.settings.office_lng;
    $('officeRadiusInput').value = state.settings.geofence_radius_m || 100;
    $('requireGpsToggle').checked = Boolean(state.settings.require_gps);
    $('previewOfficeMapLink').href = googleMapsUrl(state.settings.office_lat, state.settings.office_lng);
  }

  // ==========================================================================
  // 11. MODALLAR (Selfi tekshiruvi, Log tahrirlash, Batch, Xodim, Kod, Profil)
  // ==========================================================================

  function openModal(id) {
    const el = $(id);
    if (el) el.hidden = false;
  }

  function closeModal(id) {
    if (id === 'cameraCaptureModal' || id === 'selfieSubmitModal') {
      stopCameraStream();
    }
    const el = $(id);
    if (el) el.hidden = true;
  }

  function openSelfieInspectModal(logId, preferredKind = 'in') {
    const log = state.logs.find((l) => l.id === logId);
    if (!log) return;

    state.inspectingLogId = logId;
    const hasIn = Boolean(log.check_in_selfie_url);
    const hasOut = Boolean(log.check_out_selfie_url);
    state.inspectKind = preferredKind === 'out' && hasOut ? 'out' : hasIn ? 'in' : 'out';

    $('inspectKindTabs').hidden = !(hasIn && hasOut);
    renderSelfieInspectContent();

    const isAdmin = state.me && state.me.role === 'admin' && !state.viewAsEmployee;
    $('inspectAdminControls').hidden = !isAdmin;
    $('inspectModalFooter').hidden = !isAdmin;
    $('rejectReasonInput').value = log.rejection_reason || '';

    openModal('selfieInspectModal');
  }

  function renderSelfieInspectContent() {
    const log = state.logs.find((l) => l.id === state.inspectingLogId);
    if (!log) return;
    const u = state.users.find((x) => x.id === log.user_id) || state.me;
    const isOut = state.inspectKind === 'out';

    document.querySelectorAll('#inspectKindTabs .seg-btn').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.inspectKind === state.inspectKind);
    });

    $('selfieInspectTitle').textContent = `${u ? u.full_name : 'Xodim'} — ${formatDateShortUz(log.work_date)}`;
    $('inspectSelfieImg').src = isOut
      ? log.check_out_selfie_url || log.check_in_selfie_url
      : log.check_in_selfie_url || log.check_out_selfie_url;

    const dist = isOut ? log.check_out_distance_meters : log.distance_meters;
    const lat = isOut ? log.check_out_lat : log.lat;
    const lng = isOut ? log.check_out_lng : log.lng;
    const timeVal = isOut ? log.departure_time : log.arrival_time;

    $('inspectMetaContent').innerHTML = `
      <div class="badge-row">
        <span class="badge badge-neutral tabular">${isOut ? 'Ketish' : 'Kelish'}: ${escapeHtml(timeVal || '—:—')}</span>
        ${renderVerificationBadgeHtml(log.verification_status)}
        ${renderDistanceBadgeHtml(dist, lat, lng)}
      </div>
      ${log.note ? `<div class="item-note mt-xs">${escapeHtml(log.note)}</div>` : ''}
    `;
  }

  function openLogEditModal( { logId = null, userId = null, workDate = null } = {} ) {
    populateEmployeeSelects();
    const existing =
      (logId && state.logs.find((l) => l.id === logId)) ||
      (userId && workDate && state.logs.find((l) => l.user_id === userId && l.work_date === workDate)) ||
      null;

    state.editingLogId = existing ? existing.id : null;
    $('logEditTitle').textContent = existing ? 'Davomat qaydini tahrirlash' : 'Davomat qaydini kiritish';
    $('deleteLogBtn').hidden = !existing;

    $('editLogUserSelect').value = existing ? existing.user_id : userId || (getActiveApprovedTeam()[0]?.id || '');
    $('editLogDateInput').value = existing ? existing.work_date : workDate || state.dailyDate || state.serverDate;
    $('editLogStatusSelect').value = existing ? existing.status : 'Ishda';
    $('editArrivalInput').value = existing ? existing.arrival_time || '' : state.settings.work_start;
    $('editDepartureInput').value = existing ? existing.departure_time || '' : '';
    $('editLogNoteInput').value = existing ? existing.note || '' : '';
    $('editPenaltyStatusSelect').value = existing ? existing.penalty_status || "Yo'q" : "Yo'q";
    $('editPunishStatusSelect').value = existing ? existing.punishment_status || 'Talab etilmaydi' : 'Talab etilmaydi';
    $('editPenaltyReasonInput').value = existing ? existing.penalty_reason || '' : '';
    $('editExtraNoteInput').value = existing ? existing.extra_note || '' : '';

    updateLogEditCalcHints();
    openModal('logEditModal');
  }

  function updateLogEditCalcHints() {
    const status = $('editLogStatusSelect').value;
    const isWork = status === 'Ishda';
    $('editLogTimesSection').hidden = !isWork;
    if (!isWork) return;

    const m = computeAttendanceMetrics(
      'Ishda',
      $('editArrivalInput').value,
      $('editDepartureInput').value,
      state.settings.work_start,
      state.settings.work_end
    );
    $('editArrivalCalcHint').textContent = m.arrival_time
      ? m.late_minutes > 0
        ? `Kech qoldi: +${m.late_minutes} daqiqa`
        : m.early_arrival_minutes > 0
        ? `Erta keldi: ${m.early_arrival_minutes} daqiqa`
        : 'Vaqtida keldi (0 daq)'
      : `Reja: ${state.settings.work_start}`;

    $('editDepartureCalcHint').textContent = m.departure_time
      ? m.early_minutes > 0
        ? `Erta ketdi: -${m.early_minutes} daqiqa`
        : m.late_departure_minutes > 0
        ? `Kech ketdi: +${m.late_departure_minutes} daqiqa`
        : 'Vaqtida ketdi (0 daq)'
      : `Reja: ${state.settings.work_end}`;
  }

  function openBatchModal() {
    const date = state.dailyDate || state.serverDate;
    $('batchDateBadge').textContent = `${formatDateShortUz(date)} (${formatDateHumanUz(date)})`;

    const team = getActiveApprovedTeam();
    const map = new Map();
    for (const l of state.logs) {
      if (l.work_date === date) map.set(l.user_id, l);
    }

    $('batchRowsContainer').innerHTML = team
      .map((u) => {
        const l = map.get(u.id);
        const st = l ? l.status : 'Ishda';
        const arr = l ? l.arrival_time : state.settings.work_start;
        const dep = l ? l.departure_time : state.settings.work_end;
        return `
          <div class="batch-row" data-batch-user="${escapeHtml(u.id)}">
            <div class="batch-row-top">
              <span class="batch-row-name">${escapeHtml(u.full_name)}</span>
              <select class="form-select" data-batch-status style="width: 155px; min-height: 34px; padding: 4px 8px;">
                <option value="Ishda" ${st === 'Ishda' ? 'selected' : ''}>Ishda</option>
                <option value="Ruxsatli" ${st === 'Ruxsatli' ? 'selected' : ''}>Ruxsatli</option>
                <option value="Dam olish" ${st === 'Dam olish' ? 'selected' : ''}>Dam olish</option>
                <option value="Sababsiz kelmadi" ${st === 'Sababsiz kelmadi' ? 'selected' : ''}>Sababsiz kelmadi</option>
              </select>
            </div>
            <div class="batch-times" ${st !== 'Ishda' ? 'hidden' : ''}>
              <input type="time" class="form-input tabular" data-batch-arr value="${escapeHtml(arr)}" style="min-height: 35px; padding: 5px 8px;">
              <input type="time" class="form-input tabular" data-batch-dep value="${escapeHtml(dep)}" style="min-height: 35px; padding: 5px 8px;">
            </div>
          </div>
        `;
      })
      .join('');

    openModal('batchModal');
  }

  function openUserEditModal(userId = null) {
    const u = userId ? state.users.find((x) => x.id === userId) : null;
    state.editingUserId = u ? u.id : null;

    $('userEditTitle').textContent = u ? `${u.full_name} — Tahrirlash` : 'Yangi xodim qo\'shish';
    $('userFullNameInput').value = u ? u.full_name : '';
    $('userTelegramIdInput').value = u && u.telegram_id ? String(u.telegram_id) : '';
    $('userUsernameInput').value = u && u.telegram_username ? u.telegram_username : '';
    $('userRoleSelect').value = u ? u.role : 'employee';
    $('userNewPinInput').value = '';
    $('userPinStatusHint').textContent =
      u && u.has_pin
        ? 'Hozirda PIN o\'rnatilgan. O\'zgartirish uchun yangi PIN yozing.'
        : 'Hozircha PIN o\'rnatilmagan.';
    $('userActiveToggle').checked = u ? Boolean(u.is_active) : true;
    $('deleteUserBtn').hidden = !u || (state.me && u.id === state.me.id);

    openModal('userEditModal');
  }

  function openProfileModal() {
    if (!state.me) return;
    $('myProfileTgId').textContent = state.me.telegram_id ? String(state.me.telegram_id) : 'Bog\'lanmagan';
    $('myProfileNameRole').textContent = `${state.me.full_name} • ${state.me.role === 'admin' ? 'Administrator' : 'Xodim'}`;

    const needCurrentPin = Boolean(state.me.has_pin && state.authMethod === 'telegram_pin');
    $('currentPinGroup').hidden = !needCurrentPin;
    $('ownCurrentPinInput').value = '';
    $('ownNewPinInput').value = '';
    $('ownPinStatusText').textContent = state.me.has_pin
      ? 'Profilingizda veb-kirish PIN-paroli faol. Istalgan vaqt yangilashingiz mumkin.'
      : 'PIN o\'rnatsangiz, kompyuter yoki telefon brauzeridan Telegram ID + PIN bilan ham kira olasiz.';

    openModal('profileModal');
  }

  // ==========================================================================
  // 12. EVENT LISTENERLARNI ULASH
  // ==========================================================================

  function bindEventListeners() {
    $('themeToggleBtn').addEventListener('click', toggleTheme);

    // Modal yopish tugmalari va fon bosilishi
    document.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.dataset.closeModal);
        return;
      }
      if (e.target.classList.contains('modal-backdrop')) {
        e.target.hidden = true;
      }
    });

    // Header actions
    $('adminSelfCheckBtn').addEventListener('click', () => {
      state.viewAsEmployee = !state.viewAsEmployee;
      renderActiveWorkspace();
    });
    $('empBackToAdminBtn').addEventListener('click', () => {
      state.viewAsEmployee = false;
      renderActiveWorkspace();
    });
    $('quickCopyBtn').addEventListener('click', () => {
      copyToClipboard(buildDailySummaryText(state.dailyDate || state.serverDate), 'Kunlik hisobot nusxalandi!');
    });
    $('profileSecurityBtn').addEventListener('click', openProfileModal);

    // Demo banner
    $('exitDemoBtn').addEventListener('click', () => {
      bootApplication();
    });
    $('demoRoleEmployeeBtn').addEventListener('click', async () => {
      state.demoRole = 'employee';
      await refreshWorkspaceData();
    });
    $('demoRoleAdminBtn').addEventListener('click', async () => {
      state.demoRole = 'admin';
      await refreshWorkspaceData();
    });

    // Supabase browser connect form
    $('browserSupabaseForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('setupConnectError');
      errBox.hidden = true;

      const url = normalizeSupabaseUrl($('setupSupabaseUrlInput').value);
      const key = $('setupSupabaseKeyInput').value.trim();

      if (!/^https:\/\/.+\.supabase\.co$/i.test(url) && !/^https?:\/\/.+/i.test(url)) {
        errBox.textContent = 'Supabase Project URL manzilini to\'g\'ri kiriting (masalan: https://xxxx.supabase.co).';
        errBox.hidden = false;
        return;
      }
      if (/^sb_secret_/i.test(key)) {
        errBox.textContent = 'DIQQAT: sb_secret_ (maxfiy) kalitni brauzerga kiritmang! Publishable (sb_publishable_...) yoki Anon Public (eyJ...) kalitdan foydalaning.';
        errBox.hidden = false;
        return;
      }

      localStorage.setItem(STORAGE_KEYS.CUSTOM_SUPABASE, JSON.stringify({ url, key }));
      await bootApplication();
    });

    $('enterDemoModeBtn').addEventListener('click', enterDemoMode);
    $('openDemoFromErrorBtn').addEventListener('click', enterDemoMode);
    $('retryConnectionBtn').addEventListener('click', bootApplication);
    $('resetBrowserConfigBtn').addEventListener('click', () => {
      localStorage.removeItem(STORAGE_KEYS.CUSTOM_SUPABASE);
      bootApplication();
    });

    // Bootstrap First Admin Wizard
    $('bootstrapUserSelect').addEventListener('change', (e) => {
      $('bootstrapCustomNameGroup').hidden = e.target.value !== '__new__';
    });

    $('bootstrapAdminForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('bootstrapErrorBox');
      errBox.hidden = true;
      const btn = $('bootstrapSubmitBtn');

      const selVal = $('bootstrapUserSelect').value;
      const userId = selVal && selVal !== '__new__' ? selVal : null;
      const fullName = selVal === '__new__' ? $('bootstrapFullNameInput').value.trim() : '';
      const tgId = $('bootstrapTgIdInput').value.trim();
      const pin = $('bootstrapPinInput').value.trim();
      const botToken = $('bootstrapBotTokenInput').value.trim();

      if (!/^\d+$/.test(tgId)) {
        errBox.textContent = 'Telegram ID faqat raqamlardan iborat bo\'lishi kerak.';
        errBox.hidden = false;
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Faollashtirilmoqda...';
      try {
        const res = await state.adapter.bootstrapAdmin({
          userId,
          fullName,
          telegramId: tgId,
          username: state.tgUser ? state.tgUser.username : '',
          pin,
          botToken,
          initData: state.tgInitData,
        });
        if (!res.ok) {
          errBox.textContent = res.error || 'Sozlashda xatolik.';
          errBox.hidden = false;
          return;
        }
        await finalizeAuthenticatedSession(res, 'bootstrap');
        showToast('Administrator muvaffaqiyatli faollashtirildi!', 'success');
      } catch (err) {
        errBox.textContent = err.message || 'Server xatosi';
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Administrator sifatida faollashtirish';
      }
    });

    // Auth Hub Tabs & Forms
    $('authModeTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-auth-tab]');
      if (btn) switchAuthTab(btn.dataset.authTab);
    });

    $('togglePinVisBtn').addEventListener('click', () => {
      const inp = $('loginPinInput');
      const isPwd = inp.type === 'password';
      inp.type = isPwd ? 'text' : 'password';
      $('togglePinVisBtn').textContent = isPwd ? 'Yashirish' : 'Ko\'rish';
    });

    $('retryTgWebAppAuthBtn').addEventListener('click', bootApplication);

    $('authPinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('authLoginErrorBox').hidden = true;
      const tgId = $('loginTgIdInput').value.trim();
      const pin = $('loginPinInput').value.trim();
      if (!/^\d+$/.test(tgId)) {
        showAuthLoginError('Telegram ID faqat raqamlardan iborat bo\'lishi kerak.');
        return;
      }
      const btn = $('loginPinSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Tekshirilmoqda...';
      try {
        const res = await state.adapter.authTelegramPin(tgId, pin);
        if (!res.ok) {
          if (res.status === 'pending_approval') {
            openPendingApprovalScreen({ telegram_id: tgId });
            return;
          }
          showAuthLoginError(res.error || 'Kirishda xatolik.');
          return;
        }
        await finalizeAuthenticatedSession(res, 'telegram_pin');
        showToast(`Xush kelibsiz, ${state.me.full_name}!`, 'success');
      } catch (err) {
        showAuthLoginError(err.message || 'Server bilan bog\'lanib bo\'lmadi.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Tizimga kirish';
      }
    });

    $('authCodeForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('authLoginErrorBox').hidden = true;
      const inviteCode = $('claimCodeInput').value.replace(/\D/g, '');
      const tgId = $('claimTgIdInput').value.trim();
      const pin = $('claimPinInput').value.trim();
      if (inviteCode.length !== 6) {
        showAuthLoginError('6 xonali bog\'lash kodini to\'liq kiriting.');
        return;
      }
      if (!/^\d+$/.test(tgId)) {
        showAuthLoginError('Telegram ID raqamingizni to\'g\'ri kiriting.');
        return;
      }
      const btn = $('claimCodeSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Bog\'lanmoqda...';
      try {
        const res = await state.adapter.claimInviteCode({
          inviteCode,
          telegramId: tgId,
          username: state.tgUser ? state.tgUser.username : '',
          pin,
          initData: state.tgInitData,
        });
        if (!res.ok) {
          showAuthLoginError(res.error || 'Kodni tekshirishda xatolik.');
          return;
        }
        await finalizeAuthenticatedSession(res, 'invite_code');
        showToast('Profilingiz muvaffaqiyatli bog\'landi!', 'success');
      } catch (err) {
        showAuthLoginError(err.message || 'Server xatosi.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Profilni bog\'lash va kirish';
      }
    });

    $('authRequestForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('authLoginErrorBox').hidden = true;
      const tgId = $('reqTgIdInput').value.trim();
      const fullName = $('reqFullNameInput').value.trim();
      const username = $('reqUsernameInput').value.trim();
      const pin = $('reqPinInput').value.trim();

      if (!/^\d+$/.test(tgId)) {
        showAuthLoginError('Telegram ID faqat raqamlardan iborat bo\'lishi kerak.');
        return;
      }
      const btn = $('reqAccessSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Yuborilmoqda...';
      try {
        const res = await state.adapter.requestAccess({
          telegramId: tgId,
          fullName,
          username,
          pin,
          initData: state.tgInitData,
        });
        if (!res.ok) {
          showAuthLoginError(res.error || 'So\'rov yuborishda xatolik.');
          return;
        }
        openPendingApprovalScreen(res.telegram_user);
        showToast('So\'rov administratorga yuborildi!', 'success');
      } catch (err) {
        showAuthLoginError(err.message || 'Server xatosi.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Tasdiqlashga so\'rov yuborish';
      }
    });

    // Pending screen buttons
    $('copyPendingIdBtn').addEventListener('click', () => {
      copyToClipboard($('pendingTgIdValue').textContent, 'Telegram ID nusxalandi!');
    });
    $('pendingRefreshBtn').addEventListener('click', bootApplication);
    $('pendingEnterCodeBtn').addEventListener('click', () => {
      showOnlyAuthCard('authLoginCard');
      if (state.pendingContextTgId) $('claimTgIdInput').value = state.pendingContextTgId;
      switchAuthTab('code');
    });
    $('pendingBackLoginBtn').addEventListener('click', () => {
      showOnlyAuthCard('authLoginCard');
      switchAuthTab('pin');
    });

    // Employee Bottom Nav & Selfie
    $('employeeBottomNav').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-emp-tab]');
      if (!tab) return;
      const targetId = tab.dataset.empTab;
      document.querySelectorAll('#employeeBottomNav .nav-tab').forEach((b) => {
        b.classList.toggle('is-active', b === tab);
      });
      document.querySelectorAll('#employeeWorkspace .tab-panel').forEach((p) => {
        p.classList.toggle('is-active', p.id === targetId);
      });
    });

    $('empCheckInCard').addEventListener('click', () => {
      if ($('empCheckInCard').disabled) return;
      openLiveCameraModal('check_in');
    });
    $('empCheckOutCard').addEventListener('click', () => {
      if ($('empCheckOutCard').disabled) return;
      openLiveCameraModal('check_out');
    });
    $('cameraCaptureBtn').addEventListener('click', captureLiveCameraPhoto);
    $('cameraRetryBtn').addEventListener('click', () => {
      if (state.cameraAction) openLiveCameraModal(state.cameraAction);
    });
    $('retakeSelfieBtn').addEventListener('click', () => {
      const act = state.pendingSelfie && state.pendingSelfie.action;
      $('selfieSubmitModal').hidden = true;
      if (act) openLiveCameraModal(act);
    });
    $('confirmSelfieSubmitBtn').addEventListener('click', confirmSelfieSubmission);
    window.addEventListener('pagehide', stopCameraStream);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && (!$('cameraCaptureModal').hidden || !$('selfieSubmitModal').hidden)) {
        stopCameraStream();
      }
    });

    $('empRangeChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-emp-range]');
      if (!btn) return;
      state.empRange = btn.dataset.empRange;
      document.querySelectorAll('#empRangeChips .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderEmployeeHistory();
    });
    $('empRefreshBtn').addEventListener('click', async () => {
      await refreshWorkspaceData();
      showToast('Yangilandi', 'success');
    });

    // Admin Bottom Nav
    $('adminBottomNav').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-admin-tab]');
      if (!tab) return;
      const targetId = tab.dataset.adminTab;
      document.querySelectorAll('#adminBottomNav .nav-tab').forEach((b) => {
        b.classList.toggle('is-active', b === tab);
      });
      document.querySelectorAll('#adminWorkspace .tab-panel').forEach((p) => {
        p.classList.toggle('is-active', p.id === targetId);
      });
    });

    // Admin Schedule Quick Save
    $('saveScheduleBtn').addEventListener('click', async () => {
      const work_start = $('workStartInput').value;
      const work_end = $('workEndInput').value;
      try {
        await state.adapter.saveSettings(state.sessionToken, { work_start, work_end });
        await refreshWorkspaceData();
        showToast('Ish vaqti saqlandi', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      }
    });

    // Admin Daily Controls
    $('prevDateBtn').addEventListener('click', () => {
      state.dailyDate = shiftDateISO(state.dailyDate || state.serverDate, -1);
      renderAdminDaily();
    });
    $('nextDateBtn').addEventListener('click', () => {
      state.dailyDate = shiftDateISO(state.dailyDate || state.serverDate, 1);
      renderAdminDaily();
    });
    $('todayDateBtn').addEventListener('click', () => {
      state.dailyDate = state.serverDate;
      renderAdminDaily();
    });
    $('dailyDateInput').addEventListener('change', (e) => {
      if (e.target.value) {
        state.dailyDate = e.target.value;
        renderAdminDaily();
      }
    });
    $('dailyFilterChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-daily-filter]');
      if (!btn) return;
      state.dailyFilter = btn.dataset.dailyFilter;
      document.querySelectorAll('#dailyFilterChips .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderAdminDaily();
    });

    $('dailyCopySummaryBtn').addEventListener('click', () => {
      copyToClipboard(buildDailySummaryText(state.dailyDate || state.serverDate), 'Video hisobot matni nusxalandi!');
    });

    $('refreshAdminDataBtn').addEventListener('click', async () => {
      await refreshWorkspaceData();
      showToast('Ma\'lumotlar yangilandi', 'success');
    });

    $('dailyMarkAbsentBtn').addEventListener('click', async () => {
      const date = state.dailyDate || state.serverDate;
      const markedIds = new Set(state.logs.filter((l) => l.work_date === date).map((l) => l.user_id));
      const unmarked = getActiveApprovedTeam().filter((u) => !markedIds.has(u.id));
      if (!unmarked.length) {
        showToast('Barcha xodimlar allaqachon belgilangan', 'info');
        return;
      }
      const entries = unmarked.map((u) => ({
        user_id: u.id,
        work_date: date,
        status: 'Sababsiz kelmadi',
        verification_status: 'admin_entry',
      }));
      try {
        await state.adapter.batchUpsertLogs(state.sessionToken, entries);
        await refreshWorkspaceData();
        showToast(`${entries.length} nafar xodim "Sababsiz kelmadi" deb belgilandi`, 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Batch Modal
    $('openBatchModalBtn').addEventListener('click', openBatchModal);
    $('batchRowsContainer').addEventListener('change', (e) => {
      if (e.target.matches('[data-batch-status]')) {
        const row = e.target.closest('.batch-row');
        const times = row.querySelector('.batch-times');
        if (times) times.hidden = e.target.value !== 'Ishda';
      }
    });
    $('batchFillAllOnTimeBtn').addEventListener('click', () => {
      document.querySelectorAll('#batchRowsContainer .batch-row').forEach((row) => {
        row.querySelector('[data-batch-status]').value = 'Ishda';
        row.querySelector('.batch-times').hidden = false;
        row.querySelector('[data-batch-arr]').value = state.settings.work_start;
        row.querySelector('[data-batch-dep]').value = state.settings.work_end;
      });
    });
    $('saveBatchBtn').addEventListener('click', async () => {
      const date = state.dailyDate || state.serverDate;
      const entries = [];
      document.querySelectorAll('#batchRowsContainer .batch-row').forEach((row) => {
        const userId = row.dataset.batchUser;
        const status = row.querySelector('[data-batch-status]').value;
        const arr = row.querySelector('[data-batch-arr]').value;
        const dep = row.querySelector('[data-batch-dep]').value;
        const existing = state.logs.find((l) => l.user_id === userId && l.work_date === date);
        entries.push({
          user_id: userId,
          work_date: date,
          status,
          arrival_time: status === 'Ishda' ? arr : '',
          departure_time: status === 'Ishda' ? dep : '',
          verification_status: existing ? existing.verification_status : 'admin_entry',
          note: existing ? existing.note : '',
          penalty_status: existing ? existing.penalty_status : "Yo'q",
          penalty_reason: existing ? existing.penalty_reason : '',
          punishment_status: existing ? existing.punishment_status : 'Talab etilmaydi',
          extra_note: existing ? existing.extra_note : '',
        });
      });

      const btn = $('saveBatchBtn');
      btn.disabled = true;
      btn.textContent = 'Saqlanmoqda...';
      try {
        await state.adapter.batchUpsertLogs(state.sessionToken, entries);
        closeModal('batchModal');
        await refreshWorkspaceData();
        showToast('Jamoaviy davomat saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Barchasini saqlash';
      }
    });

    // Delegated clicks across cards (Selfie inspect, Quick verify, Quick status, Edit log, Team actions)
    document.addEventListener('click', async (e) => {
      const selfieBtn = e.target.closest('[data-open-selfie]');
      if (selfieBtn) {
        openSelfieInspectModal(selfieBtn.dataset.openSelfie, selfieBtn.dataset.selfieKind || 'in');
        return;
      }

      const quickVerifyBtn = e.target.closest('[data-quick-verify]');
      if (quickVerifyBtn) {
        try {
          await state.adapter.verifySelfie(
            state.sessionToken,
            quickVerifyBtn.dataset.logId,
            quickVerifyBtn.dataset.quickVerify,
            ''
          );
          await refreshWorkspaceData();
          showToast('Selfi tasdiqlandi!', 'success');
        } catch (err) {
          showToast(err.message || 'Xatolik', 'error');
        }
        return;
      }

      const quickStatusBtn = e.target.closest('[data-quick-status]');
      if (quickStatusBtn) {
        try {
          await state.adapter.upsertLog(state.sessionToken, {
            user_id: quickStatusBtn.dataset.userId,
            work_date: state.dailyDate || state.serverDate,
            status: quickStatusBtn.dataset.quickStatus,
            verification_status: 'admin_entry',
          });
          await refreshWorkspaceData();
          showToast('Holat saqlandi', 'success');
        } catch (err) {
          showToast(err.message || 'Xatolik', 'error');
        }
        return;
      }

      const editDailyUserBtn = e.target.closest('[data-edit-daily-user]');
      if (editDailyUserBtn) {
        openLogEditModal({
          userId: editDailyUserBtn.dataset.editDailyUser,
          workDate: state.dailyDate || state.serverDate,
        });
        return;
      }

      const editLogBtn = e.target.closest('[data-edit-log]');
      if (editLogBtn) {
        openLogEditModal({ logId: editLogBtn.dataset.editLog });
        return;
      }

      const editUserBtn = e.target.closest('[data-edit-user]');
      if (editUserBtn) {
        openUserEditModal(editUserBtn.dataset.editUser);
        return;
      }

      const genInviteBtn = e.target.closest('[data-gen-invite]');
      if (genInviteBtn) {
        try {
          const res = await state.adapter.generateInviteCode(state.sessionToken, genInviteBtn.dataset.genInvite);
          const u = res.user;
          state.inviteModalData = { fullName: u.full_name, code: res.invite_code };
          $('inviteCodeEmployeeLabel').textContent = `${u.full_name} uchun 6-xonali bog'lash kodi (48 soat amal qiladi):`;
          $('inviteCodeDisplay').textContent = `${res.invite_code.slice(0, 3)} ${res.invite_code.slice(3)}`;
          openModal('inviteCodeModal');
          await refreshWorkspaceData();
        } catch (err) {
          showToast(err.message || 'Kod yaratishda xatolik', 'error');
        }
        return;
      }

      const mergeBtn = e.target.closest('[data-merge-pending]');
      if (mergeBtn) {
        const pendingId = mergeBtn.dataset.mergePending;
        const sel = $(`mergeSelect_${pendingId}`);
        if (!sel || !sel.value) return;
        try {
          await state.adapter.resolvePending(state.sessionToken, pendingId, 'merge', sel.value);
          await refreshWorkspaceData();
          showToast('Telegram ID xodim profiliga biriktirildi!', 'success');
        } catch (err) {
          showToast(err.message || 'Biriktirishda xatolik', 'error');
        }
        return;
      }

      const approveNewBtn = e.target.closest('[data-approve-new-pending]');
      if (approveNewBtn) {
        try {
          await state.adapter.resolvePending(state.sessionToken, approveNewBtn.dataset.approveNewPending, 'approve_new');
          await refreshWorkspaceData();
          showToast('Yangi xodim tasdiqlandi!', 'success');
        } catch (err) {
          showToast(err.message || 'Xatolik', 'error');
        }
        return;
      }

      const rejectPendingBtn = e.target.closest('[data-reject-pending]');
      if (rejectPendingBtn) {
        try {
          await state.adapter.resolvePending(state.sessionToken, rejectPendingBtn.dataset.rejectPending, 'reject');
          await refreshWorkspaceData();
          showToast('So\'rov rad etildi', 'info');
        } catch (err) {
          showToast(err.message || 'Xatolik', 'error');
        }
      }
    });

    // Selfie Inspect Modal
    $('inspectKindTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-inspect-kind]');
      if (!btn) return;
      state.inspectKind = btn.dataset.inspectKind;
      renderSelfieInspectContent();
    });
    $('approveSelfieBtn').addEventListener('click', async () => {
      if (!state.inspectingLogId) return;
      try {
        await state.adapter.verifySelfie(state.sessionToken, state.inspectingLogId, 'approved', '');
        closeModal('selfieInspectModal');
        await refreshWorkspaceData();
        showToast('Selfi tasdiqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });
    $('rejectSelfieBtn').addEventListener('click', async () => {
      if (!state.inspectingLogId) return;
      const reason = $('rejectReasonInput').value.trim();
      try {
        await state.adapter.verifySelfie(state.sessionToken, state.inspectingLogId, 'rejected', reason);
        closeModal('selfieInspectModal');
        await refreshWorkspaceData();
        showToast('Selfi rad etildi', 'info');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Log Edit Modal
    ['editLogStatusSelect', 'editArrivalInput', 'editDepartureInput'].forEach((id) => {
      $(id).addEventListener('input', updateLogEditCalcHints);
      $(id).addEventListener('change', updateLogEditCalcHints);
    });

    $('logEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const existing = state.editingLogId ? state.logs.find((l) => l.id === state.editingLogId) : null;
      const payload = {
        user_id: $('editLogUserSelect').value,
        work_date: $('editLogDateInput').value,
        status: $('editLogStatusSelect').value,
        arrival_time: $('editArrivalInput').value,
        departure_time: $('editDepartureInput').value,
        verification_status: existing ? existing.verification_status : 'admin_entry',
        rejection_reason: existing ? existing.rejection_reason : '',
        note: $('editLogNoteInput').value.trim(),
        penalty_status: $('editPenaltyStatusSelect').value,
        punishment_status: $('editPunishStatusSelect').value,
        penalty_reason: $('editPenaltyReasonInput').value.trim(),
        extra_note: $('editExtraNoteInput').value.trim(),
      };
      try {
        await state.adapter.upsertLog(state.sessionToken, payload);
        closeModal('logEditModal');
        await refreshWorkspaceData();
        showToast('Davomat qaydi saqlandi', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      }
    });

    $('deleteLogBtn').addEventListener('click', async () => {
      if (!state.editingLogId) return;
      if (!window.confirm('Ushbu davomat yozuvini o\'chirishni tasdiqlaysizmi?')) return;
      try {
        await state.adapter.deleteLog(state.sessionToken, state.editingLogId);
        closeModal('logEditModal');
        await refreshWorkspaceData();
        showToast('Yozuv o\'chirildi', 'info');
      } catch (err) {
        showToast(err.message || 'O\'chirishda xatolik', 'error');
      }
    });

    // Report Controls
    $('reportViewCardBtn').addEventListener('click', () => {
      state.reportView = 'card';
      $('reportViewCardBtn').classList.add('is-active');
      $('reportViewTableBtn').classList.remove('is-active');
      renderAdminReport();
    });
    $('reportViewTableBtn').addEventListener('click', () => {
      state.reportView = 'table';
      $('reportViewTableBtn').classList.add('is-active');
      $('reportViewCardBtn').classList.remove('is-active');
      renderAdminReport();
    });
    $('reportRangeChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-report-range]');
      if (!btn) return;
      const r = btn.dataset.reportRange;
      document.querySelectorAll('#reportRangeChips .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      const today = state.serverDate;
      if (r === 'today') {
        $('reportFromInput').value = today;
        $('reportToInput').value = today;
      } else if (r === 'week') {
        $('reportFromInput').value = shiftDateISO(today, -6);
        $('reportToInput').value = today;
      } else if (r === 'month') {
        $('reportFromInput').value = startOfMonthISO(today);
        $('reportToInput').value = today;
      } else {
        $('reportFromInput').value = '';
        $('reportToInput').value = '';
      }
      renderAdminReport();
    });
    ['reportFromInput', 'reportToInput', 'reportUserSelect', 'reportUnpaidToggle'].forEach((id) => {
      $(id).addEventListener('change', renderAdminReport);
    });
    $('exportReportCsvBtn').addEventListener('click', exportReportCsv);
    $('copyReportBtn').addEventListener('click', () => {
      const rows = computeReportStats();
      const from = $('reportFromInput').value || 'Boshi';
      const to = $('reportToInput').value || state.serverDate;
      const lines = [
        `📊 Umumiy davomat hisoboti (${from} — ${to})`,
        ...rows.map(
          (r) =>
            `• ${r.user.full_name}: Erta keldi ${r.earlyInDays} (${r.earlyInMinTotal} daq), Vaqtida ${r.onTimeIn}, Kech qoldi ${r.lateDays} (${r.lateMinTotal} daq), Kech ketdi ${r.lateOutDays} (${r.lateOutMinTotal} daq), Erta ketdi ${r.earlyDays} (${r.earlyMinTotal} daq), Qo'shimcha +${r.extraMinTotal} daq, Sababsiz ${r.absentDays}, Jarima ${r.penaltyCount}, O'talmagan ${r.unpaidCount}`
        ),
      ];
      copyToClipboard(lines.join('\n'), 'Hisobot xulosasi nusxalandi!');
    });

    // Journal Controls
    [
      'logFromInput',
      'logToInput',
      'logUserSelect',
      'logStatusSelect',
      'logVerifySelect',
      'logUnpaidToggle',
      'logOutsideToggle',
    ].forEach((id) => $(id).addEventListener('change', renderAdminJournal));
    $('logSearchInput').addEventListener('input', renderAdminJournal);
    $('clearLogFiltersBtn').addEventListener('click', () => {
      $('logFromInput').value = '';
      $('logToInput').value = '';
      $('logUserSelect').value = 'all';
      $('logStatusSelect').value = 'all';
      $('logVerifySelect').value = 'all';
      $('logSearchInput').value = '';
      $('logUnpaidToggle').checked = false;
      $('logOutsideToggle').checked = false;
      renderAdminJournal();
    });
    $('exportLogCsvBtn').addEventListener('click', exportJournalCsv);

    // Team & User Modal
    $('addUserBtn').addEventListener('click', () => openUserEditModal(null));
    $('userEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        id: state.editingUserId || '',
        full_name: $('userFullNameInput').value.trim(),
        telegram_id: $('userTelegramIdInput').value.trim(),
        telegram_username: $('userUsernameInput').value.trim(),
        role: $('userRoleSelect').value,
        new_pin: $('userNewPinInput').value.trim(),
        is_active: $('userActiveToggle').checked,
        is_approved: true,
      };
      try {
        await state.adapter.saveUser(state.sessionToken, payload);
        closeModal('userEditModal');
        await refreshWorkspaceData();
        showToast('Xodim ma\'lumotlari saqlandi', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      }
    });
    $('deleteUserBtn').addEventListener('click', async () => {
      if (!state.editingUserId) return;
      if (!window.confirm('Xodimni va uning barcha yozuvlarini o\'chirishni tasdiqlaysizmi?')) return;
      try {
        await state.adapter.deleteUser(state.sessionToken, state.editingUserId);
        closeModal('userEditModal');
        await refreshWorkspaceData();
        showToast('Xodim o\'chirildi', 'info');
      } catch (err) {
        showToast(err.message || 'O\'chirishda xatolik', 'error');
      }
    });

    $('copyInviteMsgBtn').addEventListener('click', () => {
      if (!state.inviteModalData) return;
      const msg = `Salom, ${state.inviteModalData.fullName}! Davomat tizimiga kirish uchun Telegram botni oching va "6-xonali kod" bo'limiga ushbu kodni kiriting: ${state.inviteModalData.code}`;
      copyToClipboard(msg, 'Xabar matni nusxalandi!');
    });

    // Security & Bot Token Form
    $('authSecurityForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const patch = {
        auto_approve_users: $('autoApproveToggle').checked,
      };
      const rawToken = $('botTokenInput').value.trim();
      if (rawToken) {
        patch.telegram_bot_token = rawToken;
      }
      try {
        await state.adapter.saveSettings(state.sessionToken, patch);
        $('botTokenInput').value = '';
        await refreshWorkspaceData();
        showToast('Xavfsizlik sozlamalari saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('clearBotTokenBtn').addEventListener('click', async () => {
      if (!window.confirm('Saqlangan Bot Tokenni o\'chirishni xohlaysizmi?')) return;
      try {
        await state.adapter.saveSettings(state.sessionToken, { telegram_bot_token: '' });
        await refreshWorkspaceData();
        showToast('Bot Token o\'chirildi', 'info');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Geofencing Form
    $('useMyGpsBtn').addEventListener('click', async () => {
      showToast('Joriy GPS koordinatangiz olinmoqda...', 'info');
      const gps = await requestCurrentGps(9000);
      if (gps.lat === null || gps.lng === null) {
        showToast(gps.error || 'GPS olinmadi', 'error');
        return;
      }
      $('officeLatInput').value = gps.lat;
      $('officeLngInput').value = gps.lng;
      $('previewOfficeMapLink').href = googleMapsUrl(gps.lat, gps.lng);
      showToast('GPS koordinata maydonlarga qo\'yildi!', 'success');
    });

    $('geofenceForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const patch = {
        office_name: $('officeNameInput').value.trim(),
        office_lat: Number($('officeLatInput').value),
        office_lng: Number($('officeLngInput').value),
        geofence_radius_m: Number($('officeRadiusInput').value) || 100,
        require_gps: $('requireGpsToggle').checked,
      };
      try {
        await state.adapter.saveSettings(state.sessionToken, patch);
        await refreshWorkspaceData();
        showToast('GPS va radius sozlamalari saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      }
    });

    // JSON Backup Export & Import
    $('exportJsonBtn').addEventListener('click', () => {
      const dump = {
        exported_at: new Date().toISOString(),
        version: '3.0.0',
        settings: state.settings,
        users: state.users,
        logs: state.logs,
      };
      downloadFile(
        `davomat-backup_${state.serverDate}.json`,
        JSON.stringify(dump, null, 2),
        'application/json;charset=utf-8'
      );
      showToast('JSON zaxira yuklab olindi', 'success');
    });

    $('importJsonInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const txt = await file.text();
        const parsed = JSON.parse(txt);
        const rawLogs = Array.isArray(parsed.logs)
          ? parsed.logs
          : Array.isArray(parsed.records)
          ? parsed.records
          : [];
        if (!rawLogs.length) {
          showToast('Faylda davomat yozuvlari topilmadi', 'error');
          return;
        }

        const nameToId = new Map(
          state.users.map((u) => [u.full_name.trim().toLowerCase(), u.id])
        );
        const validIds = new Set(state.users.map((u) => u.id));
        const entries = [];

        for (const item of rawLogs) {
          let uid = item.user_id && validIds.has(item.user_id) ? item.user_id : null;
          if (!uid && item.employee) {
            uid = nameToId.get(String(item.employee).trim().toLowerCase()) || null;
          }
          const wDate = item.work_date || item.date;
          if (!uid || !wDate) continue;
          entries.push({
            user_id: uid,
            work_date: wDate,
            status: item.status || 'Ishda',
            arrival_time: item.arrival_time || item.arrivalTime || '',
            departure_time: item.departure_time || item.departureTime || '',
            verification_status: item.verification_status || 'admin_entry',
            note: item.note || '',
            penalty_status: item.penalty_status || item.penaltyStatus || "Yo'q",
            penalty_reason: item.penalty_reason || item.penaltyReason || '',
            punishment_status: item.punishment_status || item.punishmentStatus || 'Talab etilmaydi',
            extra_note: item.extra_note || item.extraNote || '',
          });
        }

        if (!entries.length) {
          showToast('Mos keluvchi xodim yozuvlari topilmadi', 'error');
          return;
        }

        await state.adapter.batchUpsertLogs(state.sessionToken, entries);
        await refreshWorkspaceData();
        showToast(`${entries.length} ta yozuv import qilindi!`, 'success');
      } catch (err) {
        showToast(err.message || 'JSON faylni o\'qishda xatolik', 'error');
      }
    });

    // Profile Modal: Copy Telegram ID, Set Own PIN, Logout
    $('copyMyTgIdBtn').addEventListener('click', () => {
      copyToClipboard($('myProfileTgId').textContent, 'Telegram ID nusxalandi!');
    });

    $('ownPinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const newPin = $('ownNewPinInput').value.trim();
      const curPin = $('ownCurrentPinInput').value.trim();
      if (newPin.length < 4) {
        showToast('PIN kamida 4 belgidan iborat bo\'lishi kerak', 'error');
        return;
      }
      try {
        const res = await state.adapter.setOwnPin(state.sessionToken, newPin, curPin);
        if (!res.ok) {
          showToast(res.error || 'PIN saqlashda xatolik', 'error');
          return;
        }
        await refreshWorkspaceData();
        closeModal('profileModal');
        showToast('Yangi PIN-parol saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('logoutBtn').addEventListener('click', async () => {
      try {
        if (state.adapter && state.sessionToken) {
          await state.adapter.logout(state.sessionToken);
        }
      } catch (_) {}
      localStorage.removeItem(STORAGE_KEYS.SESSION_TOKEN);
      state.sessionToken = '';
      state.me = null;
      closeModal('profileModal');
      await bootApplication();
      showToast('Tizimdan chiqdingiz', 'info');
    });
  }

  // ==========================================================================
  // 13. ISHGA TUSHIRISH (BOOTSTRAP)
  // ==========================================================================

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTelegramWebApp();
    const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME) || (state.tgWebApp ? 'auto' : 'light');
    applyTheme(savedTheme);
    bindEventListeners();
    registerServiceWorker();
    setInterval(tickServerClock, 15000);
    bootApplication();
  });
})();
