/* ============================================================================
   Davomat Nazorati v4 — Ish haqi (Payroll), HR Katalog, Audit va Realtime Ilova
   - Telegram ID Auth (HMAC-SHA256 initData + 256-bit sessiya + bcrypt PIN + 6-xonali kod)
   - Faqat jonli old kamera selfi (getUserMedia + LocationManager + oqimni saqlash)
   - Shaffof Ish haqi hisob-kitobi: Me'yoriy soat, Overtime, Vaqtincha chiqishlar
     (to'lanadigan/to'lanmaydigan), Vazifa mukofotlari, Bonus va Jarimalar (UZS)
   - Xodim HR profili + Arxivlash + Davr Qulfi (OPEN / LOCKED / PAID) + Audit Jurnali
   - Supabase Realtime WebSocket (PostgreSQL Changes) — qayta yuklashsiz jonli yangilanish
   ============================================================================ */

(function () {
  'use strict';

  const P = window.PayrollEngine;
  const RT = window.RealtimeSync;

  const INITIAL_TEAM = [
    { full_name: 'Otabek', role: 'admin', position_title: 'Administrator', rate: 35000 },
    { full_name: 'Azizbek', role: 'employee', position_title: 'Katta sotuvchi', rate: 28000 },
    { full_name: 'Ahrorbek', role: 'employee', position_title: 'Sotuvchi', rate: 25000 },
    { full_name: 'Ğofurjon', role: 'employee', position_title: 'Omborchi', rate: 26000 },
    { full_name: 'Oybek', role: 'admin', position_title: 'Boshqaruvchi', rate: 35000 },
    { full_name: 'Muzaffar', role: 'employee', position_title: 'Sotuvchi', rate: 25000 },
    { full_name: 'Jörabek', role: 'employee', position_title: 'Yetkazib beruvchi', rate: 24000 },
    { full_name: 'Suhbatjon', role: 'employee', position_title: 'Kassir', rate: 27000 },
    { full_name: 'Sardor', role: 'employee', position_title: 'Sotuvchi', rate: 25000 },
    { full_name: 'Ixtiyor', role: 'employee', position_title: 'Yordamchi', rate: 22000 },
    { full_name: 'Ganjavoy', role: 'employee', position_title: 'Usta', rate: 30000 },
    { full_name: 'Mirzobek', role: 'employee', position_title: 'Sotuvchi', rate: 25000 },
    { full_name: 'Oşpaz', role: 'employee', position_title: 'Bosh oshpaz', rate: 28000 },
  ];

  const STORAGE_KEYS = {
    SESSION_TOKEN: 'davomat_v3_session_token',
    CUSTOM_SUPABASE: 'davomat_v3_custom_supabase',
    THEME: 'davomat_v3_theme',
    DEMO_DB: 'davomat_v4_3_demo_db',
    CAMERA_GRANTED: 'davomat_v4_camera_granted',
    CAMERA_DEVICE_ID: 'davomat_v4_camera_device_id',
  };

  const DEFAULT_SETTINGS = {
    id: 1,
    work_start: '09:00',
    work_end: '18:00',
    timezone: 'Asia/Tashkent',
    office_name: 'Asosiy ishxona',
    office_lat: 41.311081,
    office_lng: 69.240562,
    geofence_radius_m: 100,
    require_gps: false,
    auto_approve_users: false,
    default_hourly_rate_uzs: 25000,
    default_daily_hours: 9,
    default_overtime_multiplier: 1.0,
    max_shift_hours: 14,
    reminders_enabled: true,
    reminder_checkin_time: '08:50',
    reminder_late_checkin_enabled: true,
    reminder_late_checkin_time: '09:15',
    reminder_checkout_time: '18:00',
    reminder_unclosed_enabled: true,
    reminder_unclosed_time: '20:30',
    reminder_days: /** @type {number[]} */ ([1, 2, 3, 4, 5, 6, 7]),
    reminder_include_admins: false,
    webapp_url: 'https://davomat-mini-app-davomat-mini-app.vercel.app',
    admin_telegram_ids: /** @type {number[]} */ ([]),
    bot_token_configured: false,
  };

  const state = {
    mode: 'loading', // 'loading' | 'setup' | 'supabase' | 'demo'
    configSource: 'none',
    supabaseUrl: '',
    supabaseAnonKey: '',
    supabaseClient: null,
    adapter: null,
    realtime: null,
    rtStatus: 'offline',

    sessionToken: '',
    authMethod: '',
    botTokenConfigured: false,
    botUsername: 'Qrupni_davomat_bot',
    reminderStats: /** @type {any} */ (null),
    hmacVerified: false,

    tgWebApp: null,
    tgInitData: '',
    tgUser: null,

    me: null,
    users: [],
    logs: [],
    shiftExits: [],
    taskRewards: [],
    payrollAdjustments: [],
    payPeriods: [],
    auditLogs: [],
    dayOffRequests: /** @type {any[]} */ ([]),
    settings: { ...DEFAULT_SETTINGS },

    loadedFromDate: '',
    loadedToDate: '',

    serverBaseTs: Date.now(),
    clientBaseTs: Date.now(),
    serverDate: '',
    serverTime: '',

    viewAsEmployee: false,
    demoRole: 'admin',

    // Filtrlar va UI holati
    dailyDate: '',
    dailyFilter: 'all',

    empPeriodMode: 'current_month', // 'current_month' | 'prev_month' | 'custom'
    empFromDate: '',
    empToDate: '',
    empDayOffPreset: 'tomorrow',

    reportRange: 'current_month', // 'current_month' | 'prev_month' | 'week' | 'custom'
    reportView: 'card',

    teamFilter: 'active',
    journalTab: 'shifts', // 'shifts' | 'extras' | 'audit'

    // Kamera va modallar konteksti
    cameraStream: null,
    cameraAction: null,
    cameraGpsPromise: null,
    lastGps: null,
    tgLocationReady: false,
    pendingSelfie: null,
    pendingExitReason: '',

    inspectTargetType: 'log', // 'log' | 'exit'
    inspectingLogId: null,
    inspectingExitId: null,
    inspectKind: 'in',
    editingLogId: null,
    editingUserId: null,
    editingExitId: null,
    editingRewardId: null,
    editingAdjustmentId: null,
    inspectingEmployeeId: null,
    inviteModalData: null,
    pendingContextTgId: '',
    timePickerTarget: null,
    timePickerHour: 9,
    timePickerMin: 0,
  };

  /**
   * @param {string} id
   * @returns {any}
   */
  const $ = (id) => document.getElementById(id);

  // ==========================================================================
  // 1. YORDAMCHI FUNKSIYALAR (Vaqt, Sana, Formatlash, Kamera, GPS)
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

  function showToast(message, type = 'info') {
    const wrap = $('toastContainer');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'is-error' : type === 'success' ? 'is-success' : ''}`;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 3400);
  }

  async function copyToClipboard(text, okMsg = 'Nusxalandi!') {
    try {
      await navigator.clipboard.writeText(String(text || ''));
      showToast(okMsg, 'success');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = String(text || '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(okMsg, 'success');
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
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function formatTzParts(dateObj, tz = 'Asia/Tashkent') {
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
      fmt.formatToParts(dateObj).forEach((p) => {
        parts[p.type] = p.value;
      });
      const hh = parts.hour === '24' ? '00' : parts.hour;
      return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        time: `${hh}:${parts.minute}`,
      };
    } catch (_) {
      const utcMs = dateObj.getTime() + dateObj.getTimezoneOffset() * 60000;
      const tash = new Date(utcMs + 5 * 3600000);
      const y = tash.getFullYear();
      const m = String(tash.getMonth() + 1).padStart(2, '0');
      const d = String(tash.getDate()).padStart(2, '0');
      const hh = String(tash.getHours()).padStart(2, '0');
      const mm = String(tash.getMinutes()).padStart(2, '0');
      return { date: `${y}-${m}-${d}`, time: `${hh}:${mm}` };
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
    const nowDate = new Date(state.serverBaseTs + (Date.now() - state.clientBaseTs));
    const parts = formatTzParts(nowDate, (serverNow && serverNow.timezone) || state.settings.timezone || 'Asia/Tashkent');
    state.serverDate = (serverNow && serverNow.local_date) || parts.date;
    state.serverTime = (serverNow && serverNow.local_time) || parts.time;
  }

  function tickClock() {
    const elapsed = Date.now() - state.clientBaseTs;
    const cur = new Date(state.serverBaseTs + elapsed);
    const parts = formatTzParts(cur, state.settings.timezone || 'Asia/Tashkent');
    state.serverDate = parts.date;
    state.serverTime = parts.time;
    const timeMetric = $('empTimeMetric');
    if (timeMetric) timeMetric.textContent = state.serverTime;
    if (state.me) updateHeaderSubtitleOnly();
  }

  function shiftDateISO(isoDate, deltaDays) {
    if (!isoDate) return '';
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
    return dt.toISOString().slice(0, 10);
  }

  function startOfMonthISO(isoDate) {
    if (!isoDate) return '';
    return `${isoDate.slice(0, 7)}-01`;
  }

  function endOfMonthISO(isoDate) {
    if (!isoDate) return '';
    const [y, m] = isoDate.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0));
    return last.toISOString().slice(0, 10);
  }

  function prevMonthRangeISO(isoDate) {
    if (!isoDate) return { start: '', end: '', key: '' };
    const [y, m] = isoDate.split('-').map(Number);
    const prevLast = new Date(Date.UTC(y, (m || 1) - 1, 0));
    const end = prevLast.toISOString().slice(0, 10);
    const start = `${end.slice(0, 7)}-01`;
    return { start, end, key: end.slice(0, 7) };
  }

  function formatDateShortUz(isoDate) {
    if (!isoDate) return '—';
    const [y, m, d] = isoDate.split('-');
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

  function formatMonthKeyUz(periodKey) {
    if (!periodKey || !/^\d{4}-\d{2}$/.test(periodKey)) return periodKey || '—';
    const months = [
      'Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun',
      'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr',
    ];
    const [y, m] = periodKey.split('-').map(Number);
    return `${months[(m || 1) - 1] || ''} ${y}`;
  }

  function formatAuditTimestamp(isoTs) {
    if (!isoTs) return '—';
    const d = new Date(isoTs);
    if (Number.isNaN(d.getTime())) return String(isoTs);
    const p = formatTzParts(d, state.settings.timezone || 'Asia/Tashkent');
    return `${formatDateShortUz(p.date)} ${p.time}`;
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'XD';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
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

  function computeTimingMetrics(status, arrivalTime, departureTime, workStart, workEnd) {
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
    const startMin = P.parseMinutes(workStart) ?? 540;
    const endMin = P.parseMinutes(workEnd) ?? 1080;
    const arrMin = P.parseMinutes(arrivalTime);
    const depMin = P.parseMinutes(departureTime);

    let lateMinutes = 0;
    let earlyArrivalMinutes = 0;
    let arrivalStatus = '';
    if (arrMin !== null) {
      lateMinutes = Math.max(0, arrMin - startMin);
      earlyArrivalMinutes = Math.max(0, startMin - arrMin);
      arrivalStatus = lateMinutes > 0 ? 'Kech qoldi' : earlyArrivalMinutes > 0 ? 'Erta keldi' : 'Vaqtida';
    }

    let earlyMinutes = 0;
    let lateDepartureMinutes = 0;
    let departureStatus = '';
    if (depMin !== null) {
      earlyMinutes = Math.max(0, endMin - depMin);
      lateDepartureMinutes = Math.max(0, depMin - endMin);
      departureStatus = earlyMinutes > 0 ? 'Erta ketdi' : lateDepartureMinutes > 0 ? 'Kech ketdi' : 'Vaqtida';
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
    if (!forceFresh && state.lastGps && Date.now() - state.lastGps.ts < 45000) {
      return {
        lat: state.lastGps.lat,
        lng: state.lastGps.lng,
        accuracy: state.lastGps.accuracy,
        error: '',
      };
    }

    const tgLoc = await requestTelegramLocationManager(Math.min(timeoutMs, 6500));
    if (tgLoc && tgLoc.lat !== null && tgLoc.lng !== null) {
      state.lastGps = { ...tgLoc, ts: Date.now() };
      return tgLoc;
    }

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
  // 2. TELEGRAM MINI APP & MAVZU (LIGHT / DARK)
  // ==========================================================================

  function initTelegramWebApp() {
    const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
    state.tgWebApp = tg;
    if (!tg) return;

    try {
      tg.ready();
      tg.expand();
      if (typeof tg.disableVerticalSwipes === 'function') {
        tg.disableVerticalSwipes();
      }
      if (tg.LocationManager && typeof tg.LocationManager.init === 'function' && !tg.LocationManager.isInited) {
        tg.LocationManager.init(() => {
          state.tgLocationReady = true;
        });
      }
      if (tg.DeviceStorage && typeof tg.DeviceStorage.getItem === 'function') {
        tg.DeviceStorage.getItem(STORAGE_KEYS.CAMERA_DEVICE_ID, (_err, val) => {
          if (val && !localStorage.getItem(STORAGE_KEYS.CAMERA_DEVICE_ID)) {
            localStorage.setItem(STORAGE_KEYS.CAMERA_DEVICE_ID, String(val));
          }
        });
        tg.DeviceStorage.getItem(STORAGE_KEYS.CAMERA_GRANTED, (_err, val) => {
          if (val === '1') {
            localStorage.setItem(STORAGE_KEYS.CAMERA_GRANTED, '1');
          }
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
      tg.onEvent('deactivated', () => {
        hibernateCameraStream();
      });
      tg.onEvent('activated', () => {
        if ($('cameraCaptureModal') && !$('cameraCaptureModal').hidden && state.cameraAction) {
          openLiveCameraModal(state.cameraAction);
        }
      });
    }
  }

  function applyTheme(pref) {
    let effective = pref;
    if (pref === 'auto') {
      effective = state.tgWebApp && state.tgWebApp.colorScheme === 'dark' ? 'dark' : 'light';
    }
    document.documentElement.setAttribute('data-theme', effective === 'dark' ? 'dark' : 'light');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', effective === 'dark' ? '#1A1E28' : '#FFFFFF');
    }
    const icon = $('themeIcon');
    if (icon) {
      icon.innerHTML =
        effective === 'dark'
          ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>'
          : '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>';
    }
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    localStorage.setItem(STORAGE_KEYS.THEME, next);
    applyTheme(next);
  }

  // ==========================================================================
  // 3. SUPABASE BACKEND ADAPTER + REALTIME CLIENT
  // ==========================================================================

  function createSupabaseAdapter(supabaseUrl, supabaseAnonKey) {
    const client = window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { params: { eventsPerSecond: 5 } },
    });
    state.supabaseClient = client;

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
      client,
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
      employeeLogExit: (token, p) =>
        callRpc('rpc_employee_log_exit', {
          p_session_token: token,
          p_action: p.action,
          p_reason: p.reason || '',
          p_exit_id: p.exitId || null,
          p_selfie_url: p.selfieUrl || '',
          p_lat: p.lat ?? null,
          p_lng: p.lng ?? null,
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
      verifyExitSelfie: (token, exitId, decision, reason = '') =>
        callRpc('rpc_admin_verify_exit_selfie', {
          p_session_token: token,
          p_exit_id: exitId,
          p_decision: decision,
          p_reason: reason,
        }),
      deleteLog: (token, logId, reason = '') =>
        callRpc('rpc_admin_delete_log', {
          p_session_token: token,
          p_log_id: logId,
          p_reason: reason,
        }),
      saveShiftExit: (token, exitPayload) =>
        callRpc('rpc_admin_save_shift_exit', {
          p_session_token: token,
          p_exit: exitPayload,
        }),
      deleteShiftExit: (token, exitId, reason = '') =>
        callRpc('rpc_admin_delete_shift_exit', {
          p_session_token: token,
          p_exit_id: exitId,
          p_reason: reason,
        }),
      saveTaskReward: (token, rewardPayload) =>
        callRpc('rpc_admin_save_task_reward', {
          p_session_token: token,
          p_reward: rewardPayload,
        }),
      deleteTaskReward: (token, rewardId, reason = '') =>
        callRpc('rpc_admin_delete_task_reward', {
          p_session_token: token,
          p_reward_id: rewardId,
          p_reason: reason,
        }),
      saveAdjustment: (token, adjPayload) =>
        callRpc('rpc_admin_save_adjustment', {
          p_session_token: token,
          p_adj: adjPayload,
        }),
      deleteAdjustment: (token, adjId, reason = '') =>
        callRpc('rpc_admin_delete_adjustment', {
          p_session_token: token,
          p_adj_id: adjId,
          p_reason: reason,
        }),
      setPeriodStatus: (token, periodKey, status, note = '', snapshot = null) =>
        callRpc('rpc_admin_set_period_status', {
          p_session_token: token,
          p_period_key: periodKey,
          p_status: status,
          p_note: note,
          p_snapshot: snapshot,
        }),
      testTelegramReminder: (token, target = 'self') =>
        callRpc('rpc_admin_test_telegram_reminder', {
          p_session_token: token,
          p_target: target,
        }),
      requestDayOff: (token, p) =>
        callRpc('rpc_employee_request_day_off', {
          p_session_token: token,
          p_from_date: p.fromDate,
          p_to_date: p.toDate || p.fromDate,
          p_leave_kind: p.leaveKind || 'Dam olish',
          p_reason: p.reason || '',
        }),
      cancelDayOff: (token, requestId) =>
        callRpc('rpc_employee_cancel_day_off', {
          p_session_token: token,
          p_request_id: requestId,
        }),
      resolveDayOff: (token, requestId, decision, adminNote = '') =>
        callRpc('rpc_admin_resolve_day_off', {
          p_session_token: token,
          p_request_id: requestId,
          p_decision: decision,
          p_admin_note: adminNote,
        }),
      announceDayOff: (token, p) =>
        callRpc('rpc_admin_announce_day_off', {
          p_session_token: token,
          p_from_date: p.fromDate,
          p_to_date: p.toDate || p.fromDate,
          p_user_ids: Array.isArray(p.userIds) && p.userIds.length ? p.userIds : null,
          p_leave_kind: p.leaveKind || 'Dam olish',
          p_reason: p.reason || '',
        }),
    };
  }

  // ==========================================================================
  // 4. OFLAYN DEMO REJIM ADAPTERI (V4 Payroll + Exits + Rewards + Lock + Audit)
  // ==========================================================================

  function makeDemoSelfieSvgUrl(name, label) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480">
      <rect width="480" height="480" fill="#E2E8F0"/>
      <circle cx="240" cy="186" r="76" fill="#94A3B8"/>
      <path d="M108 420c14-78 68-122 132-122s118 44 132 122" fill="#94A3B8"/>
      <rect x="24" y="392" width="432" height="64" rx="14" fill="#0F172A" fill-opacity="0.82"/>
      <text x="240" y="421" text-anchor="middle" fill="#FFFFFF" font-family="sans-serif" font-size="19" font-weight="bold">${escapeHtml(name)} — ${escapeHtml(label)}</text>
      <text x="240" y="444" text-anchor="middle" fill="#CBD5E1" font-family="sans-serif" font-size="13">Jonli kamera namunasi</text>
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
      position_title: item.position_title,
      phone: idx === 1 ? '+998 90 123 45 67' : '',
      hire_date: '2026-03-01',
      hourly_rate_uzs: item.rate,
      standard_daily_hours: 9,
      overtime_multiplier: idx === 1 ? 1.5 : 1.0,
      payment_notes: idx === 1 ? '8600 1234 5678 9012 — Uzcard' : '',
      emergency_contact: idx === 1 ? 'Akasi: +998 90 999 88 77' : '',
      employment_status: 'active',
      hr_notes: '',
      has_pin: idx < 2,
      is_active: true,
      is_approved: true,
      invite_code: null,
      invite_expires_at: null,
      created_at: new Date().toISOString(),
      last_login_at: idx < 2 ? new Date().toISOString() : null,
    }));

    const logs = [
      {
        id: 'demo-log-1',
        user_id: 'demo-u-2',
        work_date: now.date,
        status: 'Ishda',
        check_in_at: new Date().toISOString(),
        arrival_time: '08:50',
        arrival_status: 'Erta keldi',
        late_minutes: 0,
        early_arrival_minutes: 10,
        check_in_selfie_url: makeDemoSelfieSvgUrl('Azizbek', '08:50 Keldi'),
        lat: 41.31112,
        lng: 69.2406,
        distance_meters: 14,
        check_out_at: new Date().toISOString(),
        departure_time: '19:20',
        departure_status: 'Kech ketdi',
        early_minutes: 0,
        late_departure_minutes: 80,
        check_out_selfie_url: makeDemoSelfieSvgUrl('Azizbek', '19:20 Ketdi'),
        scheduled_start: '09:00',
        scheduled_end: '18:00',
        hourly_rate_snapshot: 28000,
        standard_hours_snapshot: 9,
        overtime_multiplier_snapshot: 1.5,
        overtime_approved: true,
        verification_status: 'approved',
        note: '',
        extra_note: '',
      },
    ];

    const shiftExits = [
      {
        id: 'demo-exit-1',
        attendance_id: 'demo-log-1',
        user_id: 'demo-u-2',
        work_date: now.date,
        exit_time: '13:00',
        return_time: '14:00',
        duration_minutes: 60,
        reason: 'Shaxsiy ish (bank)',
        exit_selfie_url: makeDemoSelfieSvgUrl('Azizbek', '13:00 Chiqdi'),
        exit_distance_meters: 16,
        return_selfie_url: makeDemoSelfieSvgUrl('Azizbek', '14:00 Qaytdi'),
        return_distance_meters: 12,
        is_paid: false,
        status: 'approved',
        rejection_reason: '',
      },
      {
        id: 'demo-exit-2',
        attendance_id: 'demo-log-1',
        user_id: 'demo-u-2',
        work_date: now.date,
        exit_time: '16:00',
        return_time: '16:20',
        duration_minutes: 20,
        reason: 'Do\'kon topshirig\'i',
        exit_selfie_url: makeDemoSelfieSvgUrl('Azizbek', '16:00 Chiqdi'),
        exit_distance_meters: 18,
        return_selfie_url: makeDemoSelfieSvgUrl('Azizbek', '16:20 Qaytdi'),
        return_distance_meters: 15,
        is_paid: true,
        status: 'approved',
        rejection_reason: '',
      },
    ];

    const taskRewards = [
      {
        id: 'demo-rew-1',
        user_id: 'demo-u-2',
        work_date: now.date,
        task_title: 'Ombor inventarizatsiyasi',
        amount_uzs: 60000,
        note: 'To\'liq sanab topshirdi',
      },
    ];

    const payrollAdjustments = [
      {
        id: 'demo-adj-1',
        user_id: 'demo-u-2',
        work_date: now.date,
        kind: 'bonus',
        title: 'Savdo rejasi bonusi',
        amount_uzs: 100000,
        note: '',
      },
    ];

    const db = {
      settings: { ...DEFAULT_SETTINGS },
      botTokenConfigured: true,
      users,
      logs,
      shiftExits,
      taskRewards,
      payrollAdjustments,
      payPeriods: [],
      auditLogs: [],
    };
    localStorage.setItem(STORAGE_KEYS.DEMO_DB, JSON.stringify(db));
    return db;
  }

  function saveDemoDb(db) {
    localStorage.setItem(STORAGE_KEYS.DEMO_DB, JSON.stringify(db));
  }

  function createDemoAdapter() {
    const assertDemoUnlocked = (db, dateStr) => {
      const key = String(dateStr || '').slice(0, 7);
      const p = (db.payPeriods || []).find((x) => x.period_key === key);
      if (p && (p.status === 'LOCKED' || p.status === 'PAID')) {
        throw new Error(`Ushbu hisob-kitob davri (${key}) ${p.status} holatida qulflangan.`);
      }
    };

    const addDemoAudit = (db, action, table, recordId, targetUserId, reason) => {
      db.auditLogs = db.auditLogs || [];
      db.auditLogs.unshift({
        id: genUuid(),
        actor_name: 'Otabek (Demo Admin)',
        target_user_id: targetUserId || null,
        target_table: table,
        record_id: String(recordId),
        action,
        reason: reason || '',
        created_at: new Date().toISOString(),
      });
    };

    return {
      kind: 'demo',
      client: null,
      getWorkspaceData: async () => {
        const db = loadOrInitDemoDb();
        const now = formatTzParts(new Date(), db.settings.timezone);
        const isEmp = state.demoRole === 'employee';
        const meRaw = isEmp ? db.users[1] : db.users[0];
        const me = isEmp ? { ...meRaw, payment_notes: P.maskPaymentNotes(meRaw.payment_notes) } : meRaw;
        return {
          ok: true,
          server_now: {
            server_ts: new Date().toISOString(),
            local_date: now.date,
            local_time: now.time,
            timezone: db.settings.timezone,
          },
          bot_token_configured: db.botTokenConfigured,
          bot_username: 'Qrupni_davomat_bot',
          reminder_stats: isEmp
            ? null
            : {
                cron_active: true,
                bot_username: 'Qrupni_davomat_bot',
                today_sent: (db.reminderLogs || []).filter((x) => x.delivery_status === 'sent').length,
                today_queued: 0,
                today_failed: 0,
                linked_recipients: db.users.filter((u) => u.is_active && u.telegram_id && (db.settings.reminder_include_admins || u.role === 'employee')).length,
                unlinked_recipients: db.users.filter((u) => u.is_active && !u.telegram_id && (db.settings.reminder_include_admins || u.role === 'employee')).length,
                recent_logs: db.reminderLogs || [],
              },
          settings: db.settings,
          me,
          users: isEmp ? [me] : db.users,
          logs: isEmp ? db.logs.filter((l) => l.user_id === me.id) : db.logs,
          shift_exits: isEmp ? db.shiftExits.filter((e) => e.user_id === me.id) : db.shiftExits,
          task_rewards: isEmp ? db.taskRewards.filter((r) => r.user_id === me.id) : db.taskRewards,
          payroll_adjustments: isEmp ? db.payrollAdjustments.filter((a) => a.user_id === me.id) : db.payrollAdjustments,
          pay_periods: db.payPeriods || [],
          audit_logs: db.auditLogs || [],
          day_off_requests: isEmp
            ? (db.dayOffRequests || []).filter((d) => d.user_id === me.id)
            : db.dayOffRequests || [],
        };
      },
      uploadSelfie: async (_blob, _date, dataUrl) => dataUrl,
      submitCheck: async (_t, p) => {
        const db = loadOrInitDemoDb();
        const now = formatTzParts(new Date(), db.settings.timezone);
        assertDemoUnlocked(db, now.date);
        const me = state.demoRole === 'employee' ? db.users[1] : db.users[0];
        let row = db.logs.find((l) => l.user_id === me.id && l.work_date === now.date);
        if (p.action === 'check_in') {
          const t = computeTimingMetrics('Ishda', now.time, '', db.settings.work_start, db.settings.work_end);
          row = {
            id: row ? row.id : genUuid(),
            user_id: me.id,
            work_date: now.date,
            status: 'Ishda',
            check_in_at: new Date().toISOString(),
            arrival_time: now.time,
            arrival_status: t.arrival_status,
            late_minutes: t.late_minutes,
            early_arrival_minutes: t.early_arrival_minutes,
            check_in_selfie_url: p.selfieUrl,
            lat: p.lat,
            lng: p.lng,
            distance_meters: p.lat ? calculateDistanceMeters(p.lat, p.lng, db.settings.office_lat, db.settings.office_lng) : null,
            departure_time: '',
            scheduled_start: db.settings.work_start,
            scheduled_end: db.settings.work_end,
            hourly_rate_snapshot: me.hourly_rate_uzs || 25000,
            standard_hours_snapshot: me.standard_daily_hours || 9,
            overtime_multiplier_snapshot: me.overtime_multiplier || 1,
            overtime_approved: true,
            is_open_shift: true,
            verification_status: 'pending',
            note: p.note || '',
          };
          db.logs = [row, ...db.logs.filter((l) => l.id !== row.id)];
        } else {
          if (!row || !row.arrival_time) throw new Error('Avval kelishni belgilang.');
          const t = computeTimingMetrics('Ishda', row.arrival_time, now.time, row.scheduled_start, row.scheduled_end);
          row.check_out_at = new Date().toISOString();
          row.departure_time = now.time;
          row.departure_status = t.departure_status;
          row.early_minutes = t.early_minutes;
          row.late_departure_minutes = t.late_departure_minutes;
          row.check_out_selfie_url = p.selfieUrl;
          row.is_open_shift = false;
        }
        saveDemoDb(db);
        return { ok: true, log: row };
      },
      employeeLogExit: async (_t, p) => {
        const db = loadOrInitDemoDb();
        const now = formatTzParts(new Date(), db.settings.timezone);
        assertDemoUnlocked(db, now.date);
        if (!p.selfieUrl) throw new Error('Chiqib-kelishni tasdiqlash uchun jonli selfi yuborish shart.');
        const me = state.demoRole === 'employee' ? db.users[1] : db.users[0];
        const log = db.logs.find((l) => l.user_id === me.id && l.work_date === now.date);
        if (!log) throw new Error('Faol smena topilmadi.');
        const dist =
          p.lat !== null && p.lat !== undefined && p.lng !== null && p.lng !== undefined
            ? calculateDistanceMeters(p.lat, p.lng, db.settings.office_lat, db.settings.office_lng)
            : null;
        if (p.action === 'start_exit') {
          const ex = {
            id: genUuid(),
            attendance_id: log.id,
            user_id: me.id,
            work_date: now.date,
            exit_time: now.time,
            return_time: '',
            duration_minutes: 0,
            reason: p.reason,
            exit_selfie_url: p.selfieUrl,
            exit_lat: p.lat ?? null,
            exit_lng: p.lng ?? null,
            exit_distance_meters: dist,
            return_selfie_url: '',
            return_lat: null,
            return_lng: null,
            return_distance_meters: null,
            is_paid: false,
            status: 'pending',
            rejection_reason: '',
          };
          db.shiftExits.push(ex);
          saveDemoDb(db);
          return { ok: true, exit: ex };
        } else {
          const ex = db.shiftExits.find((e) => e.attendance_id === log.id && !e.return_time);
          if (!ex) throw new Error('Faol chiqish topilmadi.');
          ex.return_time = now.time;
          ex.duration_minutes = Math.max(1, (P.parseMinutes(now.time) || 0) - (P.parseMinutes(ex.exit_time) || 0));
          ex.return_selfie_url = p.selfieUrl;
          ex.return_lat = p.lat ?? null;
          ex.return_lng = p.lng ?? null;
          ex.return_distance_meters = dist;
          if (p.reason && p.reason !== ex.reason) {
            ex.reason = ex.reason ? `${ex.reason} | Qaytish: ${p.reason}` : `Qaytish: ${p.reason}`;
          }
          ex.status = 'pending';
          ex.rejection_reason = '';
          saveDemoDb(db);
          return { ok: true, exit: ex };
        }
      },
      saveSettings: async (_t, patch) => {
        const db = loadOrInitDemoDb();
        Object.assign(db.settings, patch);
        addDemoAudit(db, 'UPDATE', 'settings', '1', null, patch.audit_reason || 'Sozlamalar yangilandi');
        saveDemoDb(db);
        return { ok: true, settings: db.settings, bot_token_configured: db.botTokenConfigured };
      },
      testTelegramReminder: async (_t, target = 'self') => {
        const db = loadOrInitDemoDb();
        const now = formatTzParts(new Date(), db.settings.timezone);
        db.reminderLogs = db.reminderLogs || [];
        db.reminderLogs.unshift({
          id: genUuid(),
          full_name: target === 'self' ? 'Otabek (Admin)' : 'Azizbek',
          reminder_kind: 'admin_test',
          scheduled_time: now.time,
          delivery_status: 'sent',
          error_detail: '',
          created_at: new Date().toISOString(),
        });
        addDemoAudit(db, 'MANUAL_REMINDER', 'telegram_reminders', target, null, `Demo eslatma (${target})`);
        saveDemoDb(db);
        return { ok: true, target, queued_count: 1 };
      },
      requestDayOff: async (_t, p) => {
        const db = loadOrInitDemoDb();
        db.dayOffRequests = db.dayOffRequests || [];
        const me = state.demoRole === 'employee' ? db.users[1] : db.users[0];
        const fromD = p.fromDate;
        const toD = p.toDate || p.fromDate;
        let cur = fromD;
        let cnt = 0;
        while (cur <= toD && cnt < 14) {
          assertDemoUnlocked(db, cur);
          db.dayOffRequests = db.dayOffRequests.filter((x) => !(x.user_id === me.id && x.work_date === cur));
          db.dayOffRequests.unshift({
            id: genUuid(),
            user_id: me.id,
            full_name: me.full_name,
            position_title: me.position_title || 'Xodim',
            work_date: cur,
            leave_kind: p.leaveKind || 'Dam olish',
            source: 'employee_request',
            reason: p.reason || '',
            status: 'pending',
            admin_note: '',
            decided_by_name: '',
            created_at: new Date().toISOString(),
          });
          cur = shiftDateISO(cur, 1);
          cnt += 1;
        }
        saveDemoDb(db);
        return { ok: true, days_count: cnt, admins_notified: 1 };
      },
      cancelDayOff: async (_t, requestId) => {
        const db = loadOrInitDemoDb();
        db.dayOffRequests = (db.dayOffRequests || []).filter((x) => x.id !== requestId);
        saveDemoDb(db);
        return { ok: true };
      },
      resolveDayOff: async (_t, requestId, decision, adminNote = '') => {
        const db = loadOrInitDemoDb();
        db.dayOffRequests = db.dayOffRequests || [];
        const req = db.dayOffRequests.find((x) => x.id === requestId);
        if (!req) throw new Error('So\'rov topilmadi.');
        assertDemoUnlocked(db, req.work_date);
        req.status = decision;
        req.admin_note = adminNote || '';
        req.decided_by_name = 'Otabek';
        req.decided_at = new Date().toISOString();
        if (decision === 'approved') {
          let row = db.logs.find((l) => l.user_id === req.user_id && l.work_date === req.work_date);
          if (!row || !row.arrival_time) {
            if (!row) {
              row = { id: genUuid(), user_id: req.user_id, work_date: req.work_date };
              db.logs.unshift(row);
            }
            Object.assign(row, {
              status: req.leave_kind || 'Dam olish',
              arrival_time: '',
              departure_time: '',
              verification_status: 'admin_entry',
              note: `${req.leave_kind}: ${req.reason}`,
            });
          }
        }
        addDemoAudit(db, decision.toUpperCase(), 'day_off_requests', req.id, req.user_id, `${req.leave_kind} (${req.work_date}): ${decision}`);
        saveDemoDb(db);
        return { ok: true, request: req };
      },
      announceDayOff: async (_t, p) => {
        const db = loadOrInitDemoDb();
        db.dayOffRequests = db.dayOffRequests || [];
        const fromD = p.fromDate;
        const toD = p.toDate || p.fromDate;
        const kind = p.leaveKind || 'Dam olish';
        const reason = p.reason || 'Ma\'muriyat tomonidan belgilangan dam olish kuni';
        const targets = Array.isArray(p.userIds) && p.userIds.length
          ? db.users.filter((u) => p.userIds.includes(u.id))
          : db.users.filter((u) => u.is_active && u.employment_status === 'active' && u.role === 'employee');
        let daysCnt = 0;
        let cur = fromD;
        while (cur <= toD && daysCnt < 31) {
          assertDemoUnlocked(db, cur);
          for (const u of targets) {
            db.dayOffRequests = db.dayOffRequests.filter((x) => !(x.user_id === u.id && x.work_date === cur));
            db.dayOffRequests.unshift({
              id: genUuid(),
              user_id: u.id,
              full_name: u.full_name,
              position_title: u.position_title || 'Xodim',
              work_date: cur,
              leave_kind: kind,
              source: 'admin_assigned',
              reason,
              status: 'approved',
              admin_note: '',
              decided_by_name: 'Otabek',
              created_at: new Date().toISOString(),
            });
            let row = db.logs.find((l) => l.user_id === u.id && l.work_date === cur);
            if (!row || !row.arrival_time) {
              if (!row) {
                row = { id: genUuid(), user_id: u.id, work_date: cur };
                db.logs.unshift(row);
              }
              Object.assign(row, {
                status: kind,
                arrival_time: '',
                departure_time: '',
                verification_status: 'admin_entry',
                note: reason,
              });
            }
          }
          cur = shiftDateISO(cur, 1);
          daysCnt += 1;
        }
        addDemoAudit(db, 'ANNOUNCE_DAY_OFF', 'day_off_requests', fromD, null, `${kind} e'lon qilindi (${targets.length} xodim)`);
        saveDemoDb(db);
        return { ok: true, users_count: targets.length, days_count: daysCnt, notified_count: targets.length };
      },
      saveUser: async (_t, p) => {
        const db = loadOrInitDemoDb();
        let u = p.id ? db.users.find((x) => x.id === p.id) : null;
        const isActive = p.employment_status !== 'inactive';
        if (u) {
          Object.assign(u, {
            full_name: p.full_name,
            role: p.role,
            position_title: p.position_title || 'Xodim',
            phone: p.phone || '',
            hire_date: p.hire_date || null,
            hourly_rate_uzs: Number(p.hourly_rate_uzs || 25000),
            standard_daily_hours: Number(p.standard_daily_hours || 9),
            overtime_multiplier: Number(p.overtime_multiplier || 1),
            payment_notes: p.payment_notes || '',
            emergency_contact: p.emergency_contact || '',
            employment_status: p.employment_status || 'active',
            hr_notes: p.hr_notes || '',
            telegram_id: p.telegram_id ? Number(p.telegram_id) : null,
            telegram_username: p.telegram_username || '',
            is_active: isActive,
          });
          addDemoAudit(db, 'UPDATE', 'users', u.id, u.id, p.audit_reason || 'HR profil yangilandi');
        } else {
          u = {
            id: genUuid(),
            ...p,
            telegram_id: p.telegram_id ? Number(p.telegram_id) : null,
            hourly_rate_uzs: Number(p.hourly_rate_uzs || 25000),
            standard_daily_hours: Number(p.standard_daily_hours || 9),
            overtime_multiplier: Number(p.overtime_multiplier || 1),
            is_active: isActive,
            is_approved: true,
          };
          db.users.push(u);
          addDemoAudit(db, 'CREATE', 'users', u.id, u.id, p.audit_reason || 'Yangi xodim');
        }
        saveDemoDb(db);
        return { ok: true, user: u };
      },
      deleteUser: async (_t, id) => {
        const db = loadOrInitDemoDb();
        const u = db.users.find((x) => x.id === id);
        if (u) {
          u.is_active = false;
          u.employment_status = 'inactive';
          addDemoAudit(db, 'ARCHIVE', 'users', id, id, 'Xodim arxivlandi');
        }
        saveDemoDb(db);
        return { ok: true, archived: true };
      },
      generateInviteCode: async (_t, id) => {
        const db = loadOrInitDemoDb();
        const u = db.users.find((x) => x.id === id);
        const code = String(Math.floor(100000 + Math.random() * 900000));
        if (u) u.invite_code = code;
        saveDemoDb(db);
        return { ok: true, invite_code: code, user: u };
      },
      resolvePending: async () => ({ ok: true }),
      upsertLog: async (_t, p) => {
        const db = loadOrInitDemoDb();
        assertDemoUnlocked(db, p.work_date);
        const emp = db.users.find((u) => u.id === p.user_id);
        let row = db.logs.find((l) => l.user_id === p.user_id && l.work_date === p.work_date);
        const tm = computeTimingMetrics(p.status, p.arrival_time, p.departure_time, db.settings.work_start, db.settings.work_end);
        const patch = {
          user_id: p.user_id,
          work_date: p.work_date,
          status: p.status,
          arrival_time: tm.arrival_time,
          arrival_status: tm.arrival_status,
          late_minutes: tm.late_minutes,
          early_arrival_minutes: tm.early_arrival_minutes,
          departure_time: tm.departure_time,
          departure_status: tm.departure_status,
          early_minutes: tm.early_minutes,
          late_departure_minutes: tm.late_departure_minutes,
          hourly_rate_snapshot: Number(p.hourly_rate_snapshot ?? (row ? row.hourly_rate_snapshot : emp ? emp.hourly_rate_uzs : 25000)),
          standard_hours_snapshot: Number(p.standard_hours_snapshot ?? (row ? row.standard_hours_snapshot : emp ? emp.standard_daily_hours : 9)),
          overtime_multiplier_snapshot: Number(p.overtime_multiplier_snapshot ?? (row ? row.overtime_multiplier_snapshot : emp ? emp.overtime_multiplier : 1)),
          overtime_approved: p.overtime_approved !== undefined ? Boolean(p.overtime_approved) : true,
          verification_status: row ? row.verification_status : 'admin_entry',
          note: p.note || '',
        };
        if (row) Object.assign(row, patch);
        else {
          row = { id: genUuid(), ...patch };
          db.logs.unshift(row);
        }
        addDemoAudit(db, 'UPDATE', 'attendance_logs', row.id, p.user_id, p.audit_reason || 'Smena saqlandi');
        saveDemoDb(db);
        return { ok: true, log: row };
      },
      batchUpsertLogs: async (_t, entries) => {
        const ad = createDemoAdapter();
        for (const item of entries) await ad.upsertLog(_t, item);
        return { ok: true, saved_count: entries.length };
      },
      verifySelfie: async (_t, logId, decision, reason) => {
        const db = loadOrInitDemoDb();
        const row = db.logs.find((l) => l.id === logId);
        if (row) {
          row.verification_status = decision;
          row.rejection_reason = decision === 'rejected' ? reason : '';
        }
        saveDemoDb(db);
        return { ok: true, log: row };
      },
      verifyExitSelfie: async (_t, exitId, decision, reason) => {
        const db = loadOrInitDemoDb();
        const ex = db.shiftExits.find((x) => x.id === exitId);
        if (ex) {
          ex.status = decision;
          ex.rejection_reason = decision === 'rejected' ? reason : '';
          addDemoAudit(db, 'VERIFY', 'shift_exits', exitId, ex.user_id, reason || `Chiqish selfisi: ${decision}`);
        }
        saveDemoDb(db);
        return { ok: true, exit: ex };
      },
      deleteLog: async (_t, logId, reason) => {
        const db = loadOrInitDemoDb();
        const row = db.logs.find((l) => l.id === logId);
        if (row) assertDemoUnlocked(db, row.work_date);
        db.logs = db.logs.filter((l) => l.id !== logId);
        addDemoAudit(db, 'DELETE', 'attendance_logs', logId, row ? row.user_id : null, reason);
        saveDemoDb(db);
        return { ok: true };
      },
      saveShiftExit: async (_t, p) => {
        const db = loadOrInitDemoDb();
        assertDemoUnlocked(db, p.work_date);
        let log = db.logs.find((l) => l.user_id === p.user_id && l.work_date === p.work_date);
        if (!log) {
          log = { id: genUuid(), user_id: p.user_id, work_date: p.work_date, status: 'Ishda', arrival_time: '', departure_time: '' };
          db.logs.push(log);
        }
        const s = P.parseMinutes(p.exit_time) || 0;
        const e = P.parseMinutes(p.return_time);
        const dur = e !== null ? (e >= s ? e - s : e + 1440 - s) : 0;
        let row = p.id ? db.shiftExits.find((x) => x.id === p.id) : null;
        if (row) {
          Object.assign(row, { ...p, attendance_id: log.id, duration_minutes: dur });
        } else {
          row = { id: genUuid(), ...p, attendance_id: log.id, duration_minutes: dur };
          db.shiftExits.push(row);
        }
        addDemoAudit(db, 'UPDATE', 'shift_exits', row.id, p.user_id, p.reason);
        saveDemoDb(db);
        return { ok: true, exit: row };
      },
      deleteShiftExit: async (_t, id) => {
        const db = loadOrInitDemoDb();
        db.shiftExits = db.shiftExits.filter((x) => x.id !== id);
        saveDemoDb(db);
        return { ok: true };
      },
      saveTaskReward: async (_t, p) => {
        const db = loadOrInitDemoDb();
        assertDemoUnlocked(db, p.work_date);
        let row = p.id ? db.taskRewards.find((x) => x.id === p.id) : null;
        if (row) Object.assign(row, { ...p, amount_uzs: Number(p.amount_uzs) });
        else {
          row = { id: genUuid(), ...p, amount_uzs: Number(p.amount_uzs) };
          db.taskRewards.unshift(row);
        }
        addDemoAudit(db, 'CREATE', 'task_rewards', row.id, p.user_id, p.task_title);
        saveDemoDb(db);
        return { ok: true, reward: row };
      },
      deleteTaskReward: async (_t, id) => {
        const db = loadOrInitDemoDb();
        db.taskRewards = db.taskRewards.filter((x) => x.id !== id);
        saveDemoDb(db);
        return { ok: true };
      },
      saveAdjustment: async (_t, p) => {
        const db = loadOrInitDemoDb();
        assertDemoUnlocked(db, p.work_date);
        let row = p.id ? db.payrollAdjustments.find((x) => x.id === p.id) : null;
        if (row) Object.assign(row, { ...p, amount_uzs: Number(p.amount_uzs) });
        else {
          row = { id: genUuid(), ...p, amount_uzs: Number(p.amount_uzs) };
          db.payrollAdjustments.unshift(row);
        }
        addDemoAudit(db, 'CREATE', 'payroll_adjustments', row.id, p.user_id, p.title);
        saveDemoDb(db);
        return { ok: true, adjustment: row };
      },
      deleteAdjustment: async (_t, id) => {
        const db = loadOrInitDemoDb();
        db.payrollAdjustments = db.payrollAdjustments.filter((x) => x.id !== id);
        saveDemoDb(db);
        return { ok: true };
      },
      setPeriodStatus: async (_t, periodKey, status, note, snapshot) => {
        const db = loadOrInitDemoDb();
        db.payPeriods = db.payPeriods || [];
        let p = db.payPeriods.find((x) => x.period_key === periodKey);
        if (p) Object.assign(p, { status, note, snapshot_totals: snapshot });
        else db.payPeriods.push({ period_key: periodKey, status, note, snapshot_totals: snapshot });
        addDemoAudit(db, status, 'pay_periods', periodKey, null, note || `Davr holati: ${status}`);
        saveDemoDb(db);
        return { ok: true };
      },
      setOwnPin: async () => ({ ok: true }),
      logout: async () => ({ ok: true }),
    };
  }

  // ==========================================================================
  // 5. KONFIGURATSIYA ANIQLASH, AVTORIZATSIYA VA REALTIME BOSHQARUVI
  // ==========================================================================

  async function discoverSupabaseConfig() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 2400);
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

    const fallback = window.APP_CONFIG || {};
    const cfgUrl = normalizeSupabaseUrl(fallback.SUPABASE_URL);
    const cfgKey = String(fallback.SUPABASE_ANON_KEY || '').trim();
    if (cfgUrl && cfgKey && !/^sb_secret_/i.test(cfgKey)) {
      state.supabaseUrl = cfgUrl;
      state.supabaseAnonKey = cfgKey;
      state.configSource = 'config_js';
      return true;
    }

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

  function updateRealtimePill(status) {
    state.rtStatus = status;
    const pill = $('realtimeStatusPill');
    const txt = $('realtimeStatusText');
    if (!pill || !txt) return;

    if (!state.me || state.mode !== 'supabase') {
      pill.hidden = true;
      return;
    }

    pill.hidden = false;
    pill.classList.remove('is-live', 'is-connecting');
    if (status === 'live') {
      pill.classList.add('is-live');
      txt.textContent = 'Jonli';
    } else if (status === 'connecting' || status === 'reconnecting') {
      pill.classList.add('is-connecting');
      txt.textContent = 'Ulanmoqda';
    } else {
      txt.textContent = 'Oflayn';
    }
  }

  function startRealtimeSync() {
    stopRealtimeSync();
    if (state.mode !== 'supabase' || !state.supabaseClient || !state.me) {
      updateRealtimePill('offline');
      return;
    }

    state.realtime = RT.createRealtimeManager({
      getClient: () => state.supabaseClient,
      getScope: () => ({
        userId: state.me ? state.me.id : null,
        isAdmin: Boolean(state.me && state.me.role === 'admin'),
        fromDate: state.loadedFromDate || null,
        toDate: state.loadedToDate || null,
        dailyDate: state.dailyDate || state.serverDate || null,
        todayDate: state.serverDate || null,
      }),
      onSyncRequested: async () => {
        await refreshWorkspaceData({ silent: true });
      },
      onStatusChange: (st) => {
        updateRealtimePill(st);
      },
    });

    state.realtime.start();
  }

  function stopRealtimeSync() {
    if (state.realtime) {
      state.realtime.stop();
      state.realtime = null;
    }
    updateRealtimePill('offline');
  }

  function showOnlyAuthCard(cardId) {
    stopRealtimeSync();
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
    document.querySelectorAll('#authModeTabs .seg-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.authTab === tabName);
    });
    $('authPinForm').hidden = tabName !== 'pin';
    $('authCodeForm').hidden = tabName !== 'code';
    $('authRequestForm').hidden = tabName !== 'request';
    $('authLoginErrorBox').hidden = true;
  }

  function prefillTelegramFieldsInAuthForms(tgInfo) {
    const info =
      tgInfo ||
      (state.tgUser
        ? {
            telegram_id: state.tgUser.id,
            first_name: state.tgUser.first_name,
            last_name: state.tgUser.last_name,
            username: state.tgUser.username,
          }
        : null);

    if (!info || !info.telegram_id) {
      $('loginDetectedTgBanner').hidden = true;
      return;
    }

    const tgIdStr = String(info.telegram_id);
    const fullName = `${info.first_name || ''} ${info.last_name || ''}`.trim() || info.full_name || '';

    $('loginTgIdInput').value = tgIdStr;
    $('claimTgIdInput').value = tgIdStr;
    $('reqTgIdInput').value = tgIdStr;
    if (fullName && !$('reqFullNameInput').value) $('reqFullNameInput').value = fullName;
    if (info.username && !$('reqUsernameInput').value) $('reqUsernameInput').value = `@${info.username}`;

    if (state.tgInitData) {
      $('claimTgIdInput').readOnly = true;
      $('reqTgIdInput').readOnly = true;
      $('loginDetectedTgBanner').innerHTML = `Telegram ID aniqlandi: <strong class="tabular">${escapeHtml(tgIdStr)}</strong>`;
      $('loginDetectedTgBanner').hidden = false;
    }
  }

  function openBootstrapWizard(candidates, tgUserObj) {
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

    const detected =
      tgUserObj ||
      (state.tgUser
        ? {
            telegram_id: state.tgUser.id,
            full_name: `${state.tgUser.first_name || ''} ${state.tgUser.last_name || ''}`.trim(),
            username: state.tgUser.username || '',
          }
        : null);

    if (detected && detected.telegram_id) {
      const box = $('bootstrapTgDetectedBox');
      box.innerHTML = `Telegram profilingiz aniqlandi: <strong>${escapeHtml(detected.full_name)}</strong> (ID: <strong class="tabular">${escapeHtml(detected.telegram_id)}</strong>)`;
      box.hidden = false;
      $('bootstrapTgIdInput').value = String(detected.telegram_id);
      if (state.tgInitData) $('bootstrapTgIdInput').readOnly = true;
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
    if (!state.tgInitData && new URLSearchParams(window.location.search).get('demo') === '1') {
      await enterDemoMode();
      return;
    }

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

      if (!status.has_linked_admin) {
        openBootstrapWizard(status.bootstrap_candidates, null);
        return;
      }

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
      $('schemaErrorTitle').textContent = 'SQL v4 jadvallar hali o\'rnatilmagan';
      $('schemaErrorDesc').textContent =
        'Supabase ulandi! Endi supabase/schema.sql faylini SQL Editor orqali ishga tushiring.';
      $('schemaErrorDetail').innerHTML =
        'Supabase Dashboard → <strong>SQL Editor</strong> → <strong>+ New query</strong> → <code>supabase/schema.sql</code> kodini joylashtirib <strong>Run</strong> bosing.';
    } else {
      $('schemaErrorTitle').textContent = 'Supabase bilan ulanishda xatolik';
      $('schemaErrorDesc').textContent = 'Internet aloqasi yoki Supabase sozlamalarini tekshiring.';
      $('schemaErrorDetail').textContent = `Texnik tafsilot: ${msg || 'Tarmoq xatosi'}`;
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
    startRealtimeSync();
  }

  async function enterDemoMode() {
    stopRealtimeSync();
    state.mode = 'demo';
    state.adapter = createDemoAdapter();
    state.sessionToken = 'demo-session';
    state.viewAsEmployee = false;
    await refreshWorkspaceData();
    showToast('Demo v4 rejimi ochildi', 'info');
  }

  // ==========================================================================
  // 6. MA'LUMOTLARNI SINXRON YUKLASH VA DAVR ORALIG'INI BOSHQARISH
  // ==========================================================================

  function computeRequestedDateBounds() {
    const today = state.serverDate || formatTzParts(new Date(), 'Asia/Tashkent').date;
    const prev = prevMonthRangeISO(today);
    const candidatesFrom = [
      prev.start,
      state.empFromDate,
      $('reportFromInput') ? $('reportFromInput').value : '',
      $('logFromInput') ? $('logFromInput').value : '',
      state.dailyDate,
    ].filter(Boolean);

    const candidatesTo = [
      endOfMonthISO(today),
      state.empToDate,
      $('reportToInput') ? $('reportToInput').value : '',
      $('logToInput') ? $('logToInput').value : '',
      state.dailyDate,
    ].filter(Boolean);

    candidatesFrom.sort();
    candidatesTo.sort();

    return {
      fromDate: candidatesFrom[0] || prev.start || null,
      toDate: candidatesTo[candidatesTo.length - 1] || today || null,
    };
  }

  async function refreshWorkspaceData(opts = {}) {
    const bounds = computeRequestedDateBounds();
    const res = await state.adapter.getWorkspaceData(state.sessionToken, bounds.fromDate, bounds.toDate);
    if (!res || !res.ok) {
      if (!opts.silent) throw new Error('Ma\'lumotlarni yuklab bo\'lmadi.');
      return;
    }

    state.loadedFromDate = bounds.fromDate || '';
    state.loadedToDate = bounds.toDate || '';

    state.me = res.me;
    state.users = Array.isArray(res.users) ? res.users : [];
    state.logs = Array.isArray(res.logs) ? res.logs : [];
    state.shiftExits = Array.isArray(res.shift_exits) ? res.shift_exits : [];
    state.taskRewards = Array.isArray(res.task_rewards) ? res.task_rewards : [];
    state.payrollAdjustments = Array.isArray(res.payroll_adjustments) ? res.payroll_adjustments : [];
    state.payPeriods = Array.isArray(res.pay_periods) ? res.pay_periods : [];
    state.auditLogs = Array.isArray(res.audit_logs) ? res.audit_logs : [];
    state.dayOffRequests = Array.isArray(res.day_off_requests) ? res.day_off_requests : [];
    state.settings = { ...DEFAULT_SETTINGS, ...(res.settings || {}) };
    state.botTokenConfigured = Boolean(res.bot_token_configured);
    state.botUsername = String(res.bot_username || 'Qrupni_davomat_bot').replace(/^@/, '');
    state.reminderStats = res.reminder_stats || null;
    syncServerClock(res.server_now);

    if (!state.dailyDate) state.dailyDate = state.serverDate;
    initDateFilterInputsIfNeeded();
    renderActiveWorkspace();

    if (!$('empDetailModal').hidden && state.inspectingEmployeeId) {
      renderEmpDetailModalContent(state.inspectingEmployeeId);
    }
  }

  function initDateFilterInputsIfNeeded() {
    const today = state.serverDate;
    const monthStart = startOfMonthISO(today);
    const monthEnd = endOfMonthISO(today);

    if (!state.empFromDate) state.empFromDate = monthStart;
    if (!state.empToDate) state.empToDate = monthEnd;
    if (!$('empFromDateInput').value) $('empFromDateInput').value = state.empFromDate;
    if (!$('empToDateInput').value) $('empToDateInput').value = state.empToDate;

    if (!$('dailyDateInput').value) $('dailyDateInput').value = state.dailyDate || today;
    if (!$('reportFromInput').value) $('reportFromInput').value = monthStart;
    if (!$('reportToInput').value) $('reportToInput').value = monthEnd;
    if (!$('logFromInput').value) $('logFromInput').value = monthStart;
    if (!$('logToInput').value) $('logToInput').value = today;
  }

  function getPeriodStatusForRange(fromDate, toDate) {
    const key = String(fromDate || state.serverDate || '').slice(0, 7);
    const sameMonth = key && toDate && String(toDate).slice(0, 7) === key;
    const record = state.payPeriods.find((p) => p.period_key === key) || null;
    return {
      periodKey: key,
      isSingleMonth: Boolean(sameMonth),
      status: record ? record.status : 'OPEN',
      record,
    };
  }

  function renderPeriodBadgeHtml(status) {
    if (status === 'PAID') return '<span class="badge badge-green">TO\'LANGAN (PAID)</span>';
    if (status === 'LOCKED') return '<span class="badge badge-amber">QULFLANGAN (LOCKED)</span>';
    return '<span class="badge badge-neutral">OCHIQ</span>';
  }

  function updateHeaderSubtitleOnly() {
    const sub = $('headerSubtitle');
    if (!sub || !state.me) return;
    sub.textContent = `${state.settings.office_name || 'Davomat'} • ${state.serverTime}`;
  }

  function updateHeaderBar() {
    if (!state.me) return;
    const badge = $('headerRoleBadge');
    const isAdmin = state.me.role === 'admin';

    badge.textContent = isAdmin ? 'Admin' : 'Xodim';
    badge.className = isAdmin ? 'badge badge-blue badge-xs' : 'badge badge-green badge-xs';
    updateHeaderSubtitleOnly();
    updateRealtimePill(state.rtStatus);

    $('profileSecurityBtn').hidden = false;
    $('adminSelfCheckBtn').hidden = !isAdmin;
    $('quickCopyBtn').hidden = !isAdmin || state.viewAsEmployee;
    $('adminScheduleBar').hidden = !isAdmin || state.viewAsEmployee;
    $('workStartInput').value = state.settings.work_start || '09:00';
    $('workEndInput').value = state.settings.work_end || '18:00';

    $('demoBanner').hidden = state.mode !== 'demo';
    if (state.mode === 'demo') {
      $('demoRoleEmployeeBtn').classList.toggle('is-active', state.demoRole === 'employee');
      $('demoRoleAdminBtn').classList.toggle('is-active', state.demoRole === 'admin');
    }
  }

  function renderActiveWorkspace() {
    $('authSection').hidden = true;
    updateHeaderBar();

    const isAdmin = state.me && state.me.role === 'admin';
    const showEmployeeView = !isAdmin || state.viewAsEmployee;

    $('employeeWorkspace').hidden = !showEmployeeView;
    $('employeeBottomNav').hidden = !showEmployeeView;
    $('adminWorkspace').hidden = showEmployeeView;
    $('adminBottomNav').hidden = showEmployeeView;
    $('empBackBanner').hidden = !(isAdmin && state.viewAsEmployee);

    if (showEmployeeView) {
      renderEmployeeWorkspace();
    } else {
      renderAdminWorkspace();
    }
  }

  // ==========================================================================
  // 7. XODIM ISHCHI MAYDONI (1A: Bugun, 1B: Ish haqi va Jadval, 1C: HR Profil)
  // ==========================================================================

  function renderStatusBadgeHtml(status) {
    if (status === 'Ishda') return '<span class="badge badge-green">Ishda</span>';
    if (status === 'Ruxsatli') return '<span class="badge badge-blue">Ruxsatli</span>';
    if (status === 'Dam olish') return '<span class="badge badge-neutral">Dam olish</span>';
    if (status === 'Sababsiz kelmadi') return '<span class="badge badge-red">Sababsiz kelmadi</span>';
    return '<span class="badge badge-neutral">Belgilanmagan</span>';
  }

  function renderVerificationBadgeHtml(vStatus) {
    if (vStatus === 'approved') return '<span class="badge badge-green">Selfi tasdiqlangan</span>';
    if (vStatus === 'rejected') return '<span class="badge badge-red">Selfi rad etilgan</span>';
    if (vStatus === 'pending') return '<span class="badge badge-amber">Selfi kutmoqda</span>';
    return '<span class="badge badge-neutral">Admin kiritgan</span>';
  }

  function renderDistanceBadgeHtml(dist, lat, lng, prefix = '') {
    if (dist === null || dist === undefined || dist === '') return '';
    const outside = Number(dist) > (Number(state.settings.geofence_radius_m) || 100);
    const cls = outside ? 'badge-red' : 'badge-green';
    const label = `${prefix}GPS: ${dist} m`;
    if (lat !== null && lat !== undefined && lng !== null && lng !== undefined) {
      return `<a href="${escapeHtml(googleMapsUrl(lat, lng))}" target="_blank" rel="noopener noreferrer" class="badge ${cls} tabular">${escapeHtml(label)} ↗</a>`;
    }
    return `<span class="badge ${cls} tabular">${escapeHtml(label)}</span>`;
  }

  function isLogOutsideRadius(log) {
    if (!log) return false;
    const r = Number(state.settings.geofence_radius_m) || 100;
    const inOut = log.distance_meters !== null && log.distance_meters !== undefined && Number(log.distance_meters) > r;
    const outOut =
      log.check_out_distance_meters !== null &&
      log.check_out_distance_meters !== undefined &&
      Number(log.check_out_distance_meters) > r;
    return inOut || outOut;
  }

  function renderArrivalTimingBadge(log, showOnTime = true) {
    if (!log || log.status !== 'Ishda' || !log.arrival_time) return '';
    const late = Number(log.late_minutes || 0);
    const earlyIn = Number(log.early_arrival_minutes || 0);
    if (late > 0) return `<span class="badge badge-amber tabular">Kech: +${late} daq</span>`;
    if (earlyIn > 0) return `<span class="badge badge-blue tabular">Erta keldi: ${earlyIn} daq</span>`;
    return showOnTime ? '<span class="badge badge-green">Vaqtida keldi</span>' : '';
  }

  function renderDepartureTimingBadge(log, showOnTime = true) {
    if (!log || log.status !== 'Ishda' || !log.departure_time) return '';
    const earlyOut = Number(log.early_minutes || 0);
    const lateOut = Number(log.late_departure_minutes || 0);
    if (earlyOut > 0) return `<span class="badge badge-amber tabular">Erta ketdi: -${earlyOut} daq</span>`;
    if (lateOut > 0) return `<span class="badge badge-blue tabular">Kech ketdi: +${lateOut} daq</span>`;
    return showOnTime ? '<span class="badge badge-green">Vaqtida ketdi</span>' : '';
  }

  function renderEmployeeWorkspace() {
    const me = state.me;
    if (!me) return;

    $('empAvatar').textContent = getInitials(me.full_name);
    $('empName').textContent = me.full_name;
    const tgMeta = me.telegram_id ? `ID: ${me.telegram_id}` : 'TG bog\'lanmagan';
    $('empMeta').textContent = `${me.position_title || 'Xodim'} • ${tgMeta}`;
    $('empRoleBadge').textContent = me.role === 'admin' ? 'Admin' : me.position_title || 'Xodim';

    $('empDateMetric').textContent = formatDateShortUz(state.serverDate);
    $('empTimeMetric').textContent = state.serverTime;
    $('empScheduleMetric').textContent = `${P.formatUzs(me.hourly_rate_uzs || 0, false)} / ${me.standard_daily_hours || 9}s`;
    $('empRadiusMetric').textContent = `${state.settings.geofence_radius_m || 100} m`;

    const todayLog = state.logs.find((l) => l.user_id === me.id && l.work_date === state.serverDate) || null;
    const todayExits = todayLog ? state.shiftExits.filter((e) => e.attendance_id === todayLog.id) : [];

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

    renderEmployeeMidShiftExitBox(todayLog, todayExits);
    renderEmployeeTodayCard(todayLog, todayExits);
    renderEmployeeDayOffCard();
    renderEmployeePayrollTab();
    renderEmployeeHrInfoTab();
  }

  function renderEmployeeDayOffCard() {
    const me = state.me;
    if (!me) return;

    const today = state.serverDate || formatTzParts(new Date(), 'Asia/Tashkent').date;
    const tomorrow = shiftDateISO(today, 1);

    if (!$('empDayOffFromInput').value) {
      $('empDayOffFromInput').value = state.empDayOffPreset === 'today' ? today : tomorrow;
    }
    if (!$('empDayOffToInput').value) {
      $('empDayOffToInput').value = $('empDayOffFromInput').value;
    }
    $('empDayOffToGroup').hidden = state.empDayOffPreset !== 'range';

    const myRequests = (state.dayOffRequests || []).filter((d) => d.user_id === me.id);
    const pendingCnt = myRequests.filter((d) => d.status === 'pending').length;
    const upcomingApproved = myRequests.filter((d) => d.status === 'approved' && d.work_date >= today).length;

    const badge = $('empDayOffStatusBadge');
    if (pendingCnt > 0) {
      badge.textContent = `${pendingCnt} ta kutmoqda`;
      badge.className = 'badge badge-amber';
    } else if (upcomingApproved > 0) {
      badge.textContent = `${upcomingApproved} ta tasdiqlangan`;
      badge.className = 'badge badge-green';
    } else {
      badge.textContent = `@${state.botUsername || 'Qrupni_davomat_bot'}`;
      badge.className = 'badge badge-neutral';
    }

    const listEl = $('empDayOffList');
    if (!myRequests.length) {
      listEl.hidden = true;
      listEl.innerHTML = '';
      return;
    }

    listEl.hidden = false;
    listEl.innerHTML =
      `<div class="field-label">Mening dam olish / ruxsat kunlarim</div>` +
      myRequests
        .slice(0, 10)
        .map((item) => {
          const stBadge =
            item.status === 'approved'
              ? `<span class="badge badge-green badge-xs">${item.source === 'admin_assigned' ? 'Ma\'muriyat e\'loni' : 'Tasdiqlandi'}</span>`
              : item.status === 'rejected'
              ? '<span class="badge badge-red badge-xs">Rad etildi</span>'
              : '<span class="badge badge-amber badge-xs">Tasdiq kutmoqda</span>';
          const cancelBtn =
            item.status === 'pending'
              ? `<button type="button" class="btn btn-danger-soft btn-xs" data-cancel-dayoff="${escapeHtml(item.id)}">Bekor qilish</button>`
              : '';
          const adminNoteHtml = item.admin_note
            ? `<div class="dayoff-row-sub"><strong>Admin izohi:</strong> ${escapeHtml(item.admin_note)}</div>`
            : '';
          return `
            <div class="dayoff-row">
              <div class="dayoff-row-head">
                <div>
                  <strong class="tabular">${escapeHtml(formatDateShortUz(item.work_date))}</strong>
                  <span class="badge badge-neutral badge-xs">${escapeHtml(item.leave_kind || 'Dam olish')}</span>
                  ${stBadge}
                </div>
                ${cancelBtn}
              </div>
              ${item.reason ? `<div class="dayoff-row-sub">${escapeHtml(item.reason)}</div>` : ''}
              ${adminNoteHtml}
            </div>
          `;
        })
        .join('');
  }

  function renderEmployeeMidShiftExitBox(todayLog, todayExits) {
    const card = $('empMidShiftExitCard');
    const isActiveShift = Boolean(todayLog && todayLog.status === 'Ishda' && todayLog.arrival_time && !todayLog.departure_time);

    if (!isActiveShift && !todayExits.length) {
      card.hidden = true;
      return;
    }

    card.hidden = false;
    const activeExit = todayExits.find((e) => !e.return_time) || null;

    if (!isActiveShift) {
      $('empExitStartWrap').hidden = true;
      $('empExitReturnWrap').hidden = true;
      $('empActiveExitBadge').textContent = 'Smena yopilgan';
      $('empActiveExitBadge').className = 'badge badge-neutral';
    } else if (activeExit) {
      $('empExitStartWrap').hidden = true;
      $('empExitReturnWrap').hidden = false;
      $('empActiveExitBadge').textContent = 'Chiqishda';
      $('empActiveExitBadge').className = 'badge badge-amber';
      $('empActiveExitInfo').textContent = `${activeExit.exit_time} da chiqdingiz (${activeExit.reason || 'Sababsiz'})`;
    } else {
      $('empExitStartWrap').hidden = false;
      $('empExitReturnWrap').hidden = true;
      $('empActiveExitBadge').textContent = 'Smenada';
      $('empActiveExitBadge').className = 'badge badge-green';
    }

    $('empTodayExitsList').innerHTML = todayExits
      .map((ex) => {
        const typeBadge =
          ex.status === 'rejected'
            ? '<span class="badge badge-red">Rad etilgan</span>'
            : ex.is_paid && ex.status === 'approved'
            ? '<span class="badge badge-green">To\'lanadigan</span>'
            : `<span class="badge badge-amber">To'lanmaydigan${ex.return_time ? ` (-${ex.duration_minutes} daq)` : ''}</span>`;
        const verifyBadge =
          ex.status === 'pending' && (ex.exit_selfie_url || ex.return_selfie_url)
            ? '<span class="badge badge-blue">Selfi tekshirilmoqda</span>'
            : ex.status === 'approved' && (ex.exit_selfie_url || ex.return_selfie_url)
            ? '<span class="badge badge-green">Selfi ✓</span>'
            : '';
        const selfieBtns =
          ex.exit_selfie_url || ex.return_selfie_url
            ? `<div class="exit-chip-actions">
                ${
                  ex.exit_selfie_url
                    ? `<button type="button" class="btn btn-soft btn-xs" data-open-exit-selfie="${escapeHtml(ex.id)}" data-selfie-kind="in">Chiqish selfi</button>`
                    : ''
                }
                ${
                  ex.return_selfie_url
                    ? `<button type="button" class="btn btn-soft btn-xs" data-open-exit-selfie="${escapeHtml(ex.id)}" data-selfie-kind="out">Qaytish selfi</button>`
                    : ''
                }
              </div>`
            : '';
        return `
          <div class="exit-chip-row">
            <div class="exit-chip-main">
              <strong>${escapeHtml(ex.exit_time)} → ${escapeHtml(ex.return_time || '...')}</strong>
              ${typeBadge}
              ${verifyBadge}
              <span>${escapeHtml(ex.reason || '')}</span>
              ${
                ex.status === 'rejected' && ex.rejection_reason
                  ? `<span class="badge badge-red">Sabab: ${escapeHtml(ex.rejection_reason)}</span>`
                  : ''
              }
            </div>
            ${selfieBtns}
          </div>
        `;
      })
      .join('');
  }

  function renderEmployeeTodayCard(log, exits) {
    const card = $('empTodayResultCard');
    if (!log) {
      card.innerHTML = `
        <h3 class="section-title mb-xs">Bugungi smena</h3>
        <p class="section-desc mb-0">Bugun hali davomat qayd etilmagan. Ishga kelgach <strong>"Keldim (Selfi)"</strong> tugmasini bosing.</p>
      `;
      return;
    }

    const calc = P.computeShiftBreakdown(log, exits, state.me, state.settings);
    const openBadge = calc.isOpenShift ? '<span class="badge badge-blue">Ochiq smena (ketish kutilmoqda)</span>' : '';
    const longBadge = calc.flaggedLongShift ? '<span class="badge badge-red">14+ soat tekshiruv!</span>' : '';

    const rejectHtml =
      log.verification_status === 'rejected' && log.rejection_reason
        ? `<div class="alert-box alert-error mt-sm mb-0">Rad etish sababi: ${escapeHtml(log.rejection_reason)}</div>`
        : '';

    card.innerHTML = `
      <div class="flex-between">
        <h3 class="section-title">Bugungi smena</h3>
        ${renderStatusBadgeHtml(log.status)}
      </div>
      <div class="badge-row">
        ${openBadge}
        ${longBadge}
        ${renderArrivalTimingBadge(log, true)}
        ${renderDepartureTimingBadge(log, true)}
        ${renderVerificationBadgeHtml(log.verification_status)}
        ${renderDistanceBadgeHtml(log.distance_meters, log.lat, log.lng)}
      </div>
      <div class="time-strip cols-3">
        <div>
          <div class="time-cell-label">Keldi</div>
          <div class="time-cell-val">${escapeHtml(log.arrival_time || '—:—')}</div>
        </div>
        <div>
          <div class="time-cell-label">Ketdi</div>
          <div class="time-cell-val">${escapeHtml(log.departure_time || '—:—')}</div>
        </div>
        <div>
          <div class="time-cell-label">Hisoblangan</div>
          <div class="time-cell-val">${calc.isOpenShift ? 'Yopilgach' : escapeHtml(P.formatUzs(calc.totalShiftPayUzs))}</div>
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

  function buildPayrollLedgerHtml(summary, options = {}) {
    const isAdmin = Boolean(options.isAdmin);
    const isLocked = Boolean(options.isLocked);
    const u = summary.user;

    const rewardsSubHtml = summary.taskRewardsList.length
      ? `<div class="ledger-subitems">
          ${summary.taskRewardsList
            .map(
              (r) => `
              <div class="ledger-subitem">
                <span>${escapeHtml(formatDateShortUz(r.work_date))} — ${escapeHtml(r.task_title)}</span>
                <span style="display:inline-flex; align-items:center; gap:6px;">
                  <strong>+${escapeHtml(P.formatUzs(r.amount_uzs))}</strong>
                  ${isAdmin && !isLocked ? `<button type="button" class="text-btn" data-edit-reward="${escapeHtml(r.id)}">✎</button>` : ''}
                </span>
              </div>`
            )
            .join('')}
        </div>`
      : '';

    const bonusesSubHtml = summary.bonusesList.length
      ? `<div class="ledger-subitems">
          ${summary.bonusesList
            .map(
              (b) => `
              <div class="ledger-subitem">
                <span>${escapeHtml(formatDateShortUz(b.work_date))} — ${escapeHtml(b.title)}</span>
                <span style="display:inline-flex; align-items:center; gap:6px;">
                  <strong>+${escapeHtml(P.formatUzs(b.amount_uzs))}</strong>
                  ${isAdmin && !isLocked ? `<button type="button" class="text-btn" data-edit-adj="${escapeHtml(b.id)}">✎</button>` : ''}
                </span>
              </div>`
            )
            .join('')}
        </div>`
      : '';

    const penaltiesSubHtml = summary.penaltiesList.length
      ? `<div class="ledger-subitems">
          ${summary.penaltiesList
            .map(
              (p) => `
              <div class="ledger-subitem">
                <span>${escapeHtml(formatDateShortUz(p.work_date))} — ${escapeHtml(p.title)}</span>
                <span style="display:inline-flex; align-items:center; gap:6px;">
                  <strong>-${escapeHtml(P.formatUzs(p.amount_uzs))}</strong>
                  ${isAdmin && !isLocked ? `<button type="button" class="text-btn" data-edit-adj="${escapeHtml(p.id)}">✎</button>` : ''}
                </span>
              </div>`
            )
            .join('')}
        </div>`
      : '';

    const openNotice =
      summary.openShiftsCount > 0
        ? `<div class="alert-box alert-info mb-sm">
            Diqqat: <strong>${summary.openShiftsCount} ta ochiq smena</strong> hali ketish bilan yopilmagani uchun yakuniy to'lovga qo'shilmadi.
          </div>`
        : '';

    const longNotice =
      summary.flaggedLongShiftsCount > 0
        ? `<div class="alert-box alert-error mb-sm">
            Tekshiruv talab etiladi: <strong>${summary.flaggedLongShiftsCount} ta smena</strong> 14 soatdan oshgan!
          </div>`
        : '';

    const heroHtml = `
      ${openNotice}
      ${longNotice}
      <div class="payroll-hero">
        <div class="payroll-hero-top">
          <div>
            <div class="payroll-hero-label">To'lanadigan sof ish haqi (Net Payable)</div>
            <div class="payroll-hero-amount">${escapeHtml(P.formatUzs(summary.netPayableUzs))}</div>
          </div>
          <span class="badge badge-blue tabular">${escapeHtml(P.formatUzs(u.hourly_rate_uzs || 0))}/soat</span>
        </div>
        <div class="payroll-hero-formula tabular">
          Me'yor (${escapeHtml(P.formatUzs(summary.regularPayUzs, false))}) + Overtime (${escapeHtml(P.formatUzs(summary.overtimePayUzs, false))}) + Vazifalar (${escapeHtml(P.formatUzs(summary.taskRewardsTotalUzs, false))}) + Bonus (${escapeHtml(P.formatUzs(summary.bonusesTotalUzs, false))}) − Jarima (${escapeHtml(P.formatUzs(summary.penaltiesTotalUzs, false))})
        </div>
      </div>
    `;

    const ledgerHtml = `
      <div class="ledger-list">
        <div class="ledger-row">
          <div class="ledger-main">
            <div class="ledger-title">1. Me'yoriy soatlar haqi (1.0x)</div>
            <div class="ledger-sub">${escapeHtml(summary.regularHours)} soat (${escapeHtml(P.formatDurationUz(summary.regularMinutes))}) • Kunlik me'yor: ${escapeHtml(u.standard_daily_hours || 9)} soat</div>
          </div>
          <div class="ledger-amount is-pos">+${escapeHtml(P.formatUzs(summary.regularPayUzs))}</div>
        </div>

        <div class="ledger-row">
          <div class="ledger-main">
            <div class="ledger-title">2. Qo'shimcha ish haqi (Overtime ${escapeHtml(u.overtime_multiplier || 1)}x)</div>
            <div class="ledger-sub">${escapeHtml(summary.overtimeHours)} soat (${escapeHtml(P.formatDurationUz(summary.overtimeMinutes))})${summary.unapprovedOvertimeMinutes > 0 ? ` • Tasdiqlanmagan: ${summary.unapprovedOvertimeMinutes} daq` : ''}</div>
          </div>
          <div class="ledger-amount ${summary.overtimePayUzs > 0 ? 'is-pos' : 'is-muted'}">+${escapeHtml(P.formatUzs(summary.overtimePayUzs))}</div>
        </div>

        <div class="ledger-row">
          <div class="ledger-main">
            <div class="ledger-title">3. Smena ichidagi vaqtincha chiqishlar</div>
            <div class="ledger-sub">
              To'lanmaydigan: <strong>-${summary.unpaidExitMinutes} daq</strong> (soatdan chegirildi) • To'lanadigan: <strong>${summary.paidExitMinutes} daq</strong> (saqlandi)
            </div>
          </div>
          <div class="ledger-amount is-muted">${summary.exitsCount} ta qayd</div>
        </div>

        <div class="ledger-row">
          <div class="ledger-main">
            <div class="ledger-title">4. Qo'shimcha vazifa mukofotlari (${summary.taskRewardsList.length})</div>
            <div class="ledger-sub">Soatbay ishdan tashqari bajarilgan bir martalik ishlar</div>
            ${rewardsSubHtml}
          </div>
          <div class="ledger-amount ${summary.taskRewardsTotalUzs > 0 ? 'is-pos' : 'is-muted'}">+${escapeHtml(P.formatUzs(summary.taskRewardsTotalUzs))}</div>
        </div>

        <div class="ledger-row">
          <div class="ledger-main">
            <div class="ledger-title">5. Bonus va rag'batlar (${summary.bonusesList.length})</div>
            ${bonusesSubHtml}
          </div>
          <div class="ledger-amount ${summary.bonusesTotalUzs > 0 ? 'is-pos' : 'is-muted'}">+${escapeHtml(P.formatUzs(summary.bonusesTotalUzs))}</div>
        </div>

        <div class="ledger-row">
          <div class="ledger-main">
            <div class="ledger-title">6. Jarima va chegirmalar (${summary.penaltiesList.length})</div>
            ${penaltiesSubHtml}
          </div>
          <div class="ledger-amount ${summary.penaltiesTotalUzs > 0 ? 'is-neg' : 'is-muted'}">-${escapeHtml(P.formatUzs(summary.penaltiesTotalUzs))}</div>
        </div>

        <div class="ledger-row is-total">
          <div class="ledger-main">
            <div class="ledger-title">Jami to'lanadigan sof maosh</div>
            <div class="ledger-sub">${summary.workedShiftsCount} ta yopilgan smena (${escapeHtml(summary.netWorkedHours)} sof soat)</div>
          </div>
          <div class="ledger-amount">${escapeHtml(P.formatUzs(summary.netPayableUzs))}</div>
        </div>
      </div>
    `;

    return { heroHtml, ledgerHtml };
  }

  function renderEmployeePayrollTab() {
    const me = state.me;
    if (!me) return;

    const fromDate = state.empFromDate || startOfMonthISO(state.serverDate);
    const toDate = state.empToDate || endOfMonthISO(state.serverDate);
    const periodInfo = getPeriodStatusForRange(fromDate, toDate);

    const pBadge = $('empPeriodStatusBadge');
    pBadge.textContent =
      periodInfo.status === 'PAID'
        ? 'TO\'LANGAN'
        : periodInfo.status === 'LOCKED'
        ? 'QULFLANGAN'
        : 'OCHIQ';
    pBadge.className = `badge ${
      periodInfo.status === 'PAID'
        ? 'badge-green'
        : periodInfo.status === 'LOCKED'
        ? 'badge-amber'
        : 'badge-neutral'
    }`;

    const summary = P.computeEmployeePayroll({
      user: me,
      logs: state.logs,
      exits: state.shiftExits,
      rewards: state.taskRewards,
      adjustments: state.payrollAdjustments,
      fromDate,
      toDate,
      settings: state.settings,
    });

    const { heroHtml, ledgerHtml } = buildPayrollLedgerHtml(summary, { isAdmin: false });
    $('empPayrollHeroWrap').innerHTML = heroHtml;
    $('empPayrollLedgerWrap').innerHTML = ledgerHtml;

    const tbody = $('empShiftTableBody');
    if (!summary.dailyRows.length) {
      tbody.innerHTML = '<tr><td colspan="7">Tanlangan davrda smenalar mavjud emas.</td></tr>';
      $('empHistoryList').innerHTML = '';
      return;
    }

    tbody.innerHTML = summary.dailyRows
      .map(({ log, exits, calc }) => {
        const exitsLabel = exits.length
          ? `${calc.unpaidExitMinutes > 0 ? `-${calc.unpaidExitMinutes}d` : ''}${
              calc.paidExitMinutes > 0 ? ` (+${calc.paidExitMinutes}d ruxsat)` : ''
            }` || `${exits.length} ta`
          : '—';
        const hoursLabel = calc.isOpenShift
          ? 'Ochiq smena'
          : log.status !== 'Ishda'
          ? '—'
          : `${P.formatHoursDecimal(calc.regularMinutes)}s${
              calc.overtimeMinutes > 0 ? ` + ${P.formatHoursDecimal(calc.overtimeMinutes)}s OT` : ''
            }`;
        const payLabel = calc.isOpenShift
          ? 'Kutilmoqda'
          : log.status !== 'Ishda'
          ? '0'
          : P.formatUzs(calc.totalShiftPayUzs, false);

        return `
          <tr>
            <td><strong>${escapeHtml(formatDateShortUz(log.work_date))}</strong></td>
            <td>${escapeHtml(log.status)}${calc.flaggedLongShift ? ' ⚠️14+' : ''}</td>
            <td>${escapeHtml(log.arrival_time || '—')} – ${escapeHtml(log.departure_time || '—')}</td>
            <td>${escapeHtml(exitsLabel)}</td>
            <td>${escapeHtml(hoursLabel)}</td>
            <td>${escapeHtml(P.formatUzs(calc.hourlyRate, false))}</td>
            <td><strong>${escapeHtml(payLabel)}</strong></td>
          </tr>
        `;
      })
      .join('');

    $('empHistoryList').innerHTML = summary.dailyRows
      .map(({ log, exits, calc }) => {
        const exitsHtml = exits.length
          ? `<div class="exit-list">
              ${exits
                .map(
                  (ex) => `
                  <div class="exit-chip-row">
                    <div class="exit-chip-main">
                      <span>Chiqish: <strong>${escapeHtml(ex.exit_time)}–${escapeHtml(ex.return_time || '...')}</strong></span>
                      <span class="badge ${ex.is_paid && ex.status === 'approved' ? 'badge-green' : 'badge-amber'}">
                        ${ex.is_paid && ex.status === 'approved' ? 'To\'lanadigan' : `-${ex.duration_minutes} daq`}
                      </span>
                      <span>${escapeHtml(ex.reason || '')}</span>
                    </div>
                  </div>`
                )
                .join('')}
            </div>`
          : '';

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title tabular">${escapeHtml(formatDateShortUz(log.work_date))} • ${escapeHtml(formatDateHumanUz(log.work_date))}</div>
                <div class="item-sub tabular">Stavka snapshot: ${escapeHtml(P.formatUzs(calc.hourlyRate))}/soat • Me'yor: ${escapeHtml(calc.standardHours)}s • OT: ${escapeHtml(calc.overtimeMultiplier)}x</div>
              </div>
              <strong>${calc.isOpenShift ? 'Ochiq' : escapeHtml(P.formatUzs(calc.totalShiftPayUzs))}</strong>
            </div>
            <div class="badge-row">
              ${renderStatusBadgeHtml(log.status)}
              ${calc.isOpenShift ? '<span class="badge badge-blue">Ochiq smena</span>' : ''}
              ${calc.flaggedLongShift ? '<span class="badge badge-red">14+ soat!</span>' : ''}
              ${renderArrivalTimingBadge(log, false)}
              ${renderDepartureTimingBadge(log, false)}
              ${renderVerificationBadgeHtml(log.verification_status)}
            </div>
            ${exitsHtml}
            ${log.note ? `<div class="item-note">${escapeHtml(log.note)}</div>` : ''}
          </article>
        `;
      })
      .join('');
  }

  function buildHrGridHtml(u, isAdminView = false) {
    const statusText = u.employment_status === 'inactive' || !u.is_active ? 'Arxivlangan / Nofaol' : 'Faol (Active)';
    const cardDisplay = isAdminView
      ? u.payment_notes || 'Kiritilmagan'
      : P.maskPaymentNotes(u.payment_notes) || 'Kiritilmagan';

    return `
      <div class="hr-cell">
        <div class="hr-label">To'liq ism</div>
        <div class="hr-val">${escapeHtml(u.full_name || '—')}</div>
      </div>
      <div class="hr-cell">
        <div class="hr-label">Lavozim va Holat</div>
        <div class="hr-val">${escapeHtml(u.position_title || 'Xodim')} • ${escapeHtml(statusText)}</div>
      </div>
      <div class="hr-cell">
        <div class="hr-label">Soatlik stavka</div>
        <div class="hr-val">${escapeHtml(P.formatUzs(u.hourly_rate_uzs || 0))}</div>
      </div>
      <div class="hr-cell">
        <div class="hr-label">Me'yoriy kunlik soat / OT</div>
        <div class="hr-val">${escapeHtml(u.standard_daily_hours || 9)} soat • ${escapeHtml(u.overtime_multiplier || 1)}x overtime</div>
      </div>
      <div class="hr-cell">
        <div class="hr-label">Telefon raqami</div>
        <div class="hr-val">${escapeHtml(u.phone || 'Kiritilmagan')}</div>
      </div>
      <div class="hr-cell">
        <div class="hr-label">Telegram ID / Username</div>
        <div class="hr-val">${u.telegram_id ? escapeHtml(u.telegram_id) : 'Bog\'lanmagan'}${u.telegram_username ? ` (@${escapeHtml(u.telegram_username)})` : ''}</div>
      </div>
      <div class="hr-cell">
        <div class="hr-label">Ishga kirgan sana</div>
        <div class="hr-val">${u.hire_date ? escapeHtml(formatDateShortUz(u.hire_date)) : 'Kiritilmagan'}</div>
      </div>
      <div class="hr-cell">
        <div class="hr-label">Favqulodda aloqa</div>
        <div class="hr-val">${escapeHtml(u.emergency_contact || 'Kiritilmagan')}</div>
      </div>
      <div class="hr-cell span-2">
        <div class="hr-label">To'lov / Karta ma'lumoti</div>
        <div class="hr-val">${escapeHtml(cardDisplay)}</div>
      </div>
      ${
        isAdminView && u.hr_notes
          ? `<div class="hr-cell span-2">
              <div class="hr-label">Ichki HR eslatma (Faqat Admin)</div>
              <div class="hr-val">${escapeHtml(u.hr_notes)}</div>
            </div>`
          : ''
      }
    `;
  }

  function renderEmployeeHrInfoTab() {
    const me = state.me;
    if (!me) return;
    $('empHrProfileGrid').innerHTML = buildHrGridHtml(me, false);

    const remEnabled = state.settings.reminders_enabled !== false && state.botTokenConfigured;
    const remBadge = $('empReminderBadge');
    remBadge.textContent = remEnabled ? 'Faol' : 'O\'chirilgan';
    remBadge.className = `badge ${remEnabled ? 'badge-green' : 'badge-neutral'}`;
    const botHandle = `@${state.botUsername || 'Qrupni_davomat_bot'}`;
    $('empOpenBotChatBtn').textContent = `🔔 ${botHandle} ni ochish (/start)`;
    $('empReminderScheduleText').innerHTML = remEnabled
      ? `Bot har kuni kelish (<strong>${escapeHtml(state.settings.reminder_checkin_time || '08:50')}</strong>) va ketish (<strong>${escapeHtml(state.settings.reminder_checkout_time || '18:00')}</strong>) vaqtida eslatma yuboradi. Eslatmalar kelishi uchun ${escapeHtml(botHandle)} botiga kamida bir marta <strong>Start</strong> bosing.`
      : 'Hozircha kunlik bot eslatmalari administrator tomonidan vaqtincha o\'chirilgan.';

    const myAudits = state.auditLogs || [];
    const listEl = $('empAuditList');
    if (!myAudits.length) {
      listEl.innerHTML = '<div class="empty-box">Hozircha o\'zgarishlar qayd etilmagan.</div>';
      return;
    }

    listEl.innerHTML = myAudits
      .slice(0, 25)
      .map(
        (a) => `
        <div class="audit-card">
          <div class="audit-top">
            <span class="audit-actor">${escapeHtml(a.actor_name || 'Admin')} • <span class="badge badge-neutral badge-xs">${escapeHtml(a.action)}</span></span>
            <span class="audit-time">${escapeHtml(formatAuditTimestamp(a.created_at))}</span>
          </div>
          <div class="audit-reason">${escapeHtml(a.reason || a.target_table)}</div>
        </div>
      `
      )
      .join('');
  }

  // ==========================================================================
  // 8. JONLI OLD KAMERA VA SELFI TASDIQLASH OYNASI
  // ==========================================================================

  function hibernateCameraStream() {
    if (state.cameraStream) {
      try {
        state.cameraStream.getVideoTracks().forEach((t) => {
          t.enabled = false;
        });
      } catch (_) {}
    }
    const video = $('cameraVideo');
    if (video) {
      try {
        video.pause();
      } catch (_) {}
    }
    const livePill = $('cameraLivePill');
    if (livePill) livePill.hidden = true;
    const captureBtn = $('cameraCaptureBtn');
    if (captureBtn) {
      captureBtn.disabled = true;
      captureBtn.textContent = 'Suratga olish';
    }
  }

  function stopCameraStream() {
    if (state.cameraStream) {
      try {
        state.cameraStream.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      state.cameraStream = null;
    }
    hibernateCameraStream();
    const video = $('cameraVideo');
    if (video) video.srcObject = null;
  }

  function persistCameraStorageValue(key, val) {
    try {
      if (val) localStorage.setItem(key, val);
      else localStorage.removeItem(key);
    } catch (_) {}
    try {
      const ds = state.tgWebApp && state.tgWebApp.DeviceStorage ? state.tgWebApp.DeviceStorage : null;
      if (ds && typeof ds.setItem === 'function' && val) {
        ds.setItem(key, val, () => {});
      }
    } catch (_) {}
  }

  function rememberCameraGrant(stream) {
    persistCameraStorageValue(STORAGE_KEYS.CAMERA_GRANTED, '1');
    try {
      const track = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
      const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : null;
      if (settings && settings.deviceId) {
        persistCameraStorageValue(STORAGE_KEYS.CAMERA_DEVICE_ID, String(settings.deviceId));
        return;
      }
    } catch (_) {}
    if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          const videos = (devices || []).filter((d) => d.kind === 'videoinput' && d.deviceId);
          const front =
            videos.find((d) => /front|user|selfie|old/i.test(d.label || '')) || videos[0] || null;
          if (front && front.deviceId) {
            persistCameraStorageValue(STORAGE_KEYS.CAMERA_DEVICE_ID, String(front.deviceId));
          }
        })
        .catch(() => {});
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

    const cameraTitles = {
      check_in: 'Keldim — Jonli old kamera',
      check_out: 'Ketdim — Jonli old kamera',
      start_exit: 'Vaqtincha chiqish — Jonli old kamera',
      end_exit: 'Ishga qaytish — Jonli old kamera',
    };
    $('cameraCaptureTitle').textContent = cameraTitles[action] || 'Jonli old kamera';
    $('cameraErrorBox').hidden = true;
    $('cameraErrorBox').textContent = '';
    $('cameraRetryBtn').hidden = true;
    $('cameraCaptureBtn').textContent = 'Suratga olish';

    if (hasActiveCameraStream()) {
      try {
        state.cameraStream.getVideoTracks().forEach((t) => {
          t.enabled = true;
        });
      } catch (_) {}
      const video = $('cameraVideo');
      $('cameraOverlayState').hidden = true;
      $('cameraLivePill').hidden = false;
      $('cameraCaptureBtn').disabled = false;
      openModal('cameraCaptureModal');
      try {
        if (video.srcObject !== state.cameraStream) video.srcObject = state.cameraStream;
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
        'Ushbu qurilmada jonli kamera API mavjud emas. Ilovani Telegram ilovasi yoki HTTPS brauzerda oching.';
      $('cameraErrorBox').hidden = false;
      $('cameraRetryBtn').hidden = false;
      return;
    }

    try {
      let stream = null;
      const savedDeviceId = localStorage.getItem(STORAGE_KEYS.CAMERA_DEVICE_ID) || '';
      const attempts = [];
      if (savedDeviceId) {
        attempts.push({
          video: {
            deviceId: { ideal: savedDeviceId },
            facingMode: 'user',
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
      }
      attempts.push(
        { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
        { video: { facingMode: 'user' }, audio: false },
        { video: true, audio: false }
      );

      let lastErr = null;
      for (const constraints of attempts) {
        try {
          stream = await withTimeout(
            navigator.mediaDevices.getUserMedia(constraints),
            10000,
            'Kamera javob bermadi (vaqt tugadi). Telefon sozlamalarida Telegram uchun Kamera ruxsatini "Ilovadan foydalanilganda" (Doimiy) deb belgilang.'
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

      state.cameraStream = stream;
      rememberCameraGrant(stream);

      if ($('cameraCaptureModal').hidden) {
        hibernateCameraStream();
        return;
      }

      const video = $('cameraVideo');
      video.muted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('autoplay', '');
      video.setAttribute('muted', '');
      video.srcObject = stream;

      try {
        await withTimeout(video.play(), 4000, 'Video oqimini boshlab bo\'lmadi.');
      } catch (_) {}

      if (!video.videoWidth || !video.videoHeight) {
        await new Promise((resolve) => {
          const done = () => resolve();
          video.addEventListener('loadedmetadata', done, { once: true });
          video.addEventListener('canplay', done, { once: true });
          setTimeout(done, 1500);
        });
      }

      if ($('cameraCaptureModal').hidden) {
        hibernateCameraStream();
        return;
      }

      $('cameraOverlayState').hidden = true;
      $('cameraLivePill').hidden = false;
      $('cameraCaptureBtn').disabled = false;

      state.cameraGpsPromise = requestCurrentGps(7000);
    } catch (err) {
      stopCameraStream();
      $('cameraOverlayState').hidden = true;
      let msg = 'Kamerani ochib bo\'lmadi. Qayta urinib ko\'ring.';
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        msg =
          'Kameraga ruxsat berilmadi. Telefon Sozlamalari → Ilovalar → Telegram → Ruxsatlar → Kamera bo\'limidan "Ilovadan foydalanilganda" (Doimiy) bandini yoqing.';
      } else if (err && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
        msg = 'Qurilmada kamera topilmadi.';
      } else if (err && (err.name === 'NotReadableError' || err.name === 'TrackStartError')) {
        msg = 'Kamera boshqa ilova tomonidan band qilingan.';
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
          ? calculateDistanceMeters(gps.lat, gps.lng, state.settings.office_lat, state.settings.office_lng)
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

    const submitTitles = {
      check_in: 'Keldim (Selfi) — Tasdiqlash',
      check_out: 'Ketdim (Selfi) — Tasdiqlash',
      start_exit: 'Chiqdim (Selfi) — Tasdiqlash',
      end_exit: 'Qaytdim (Selfi) — Tasdiqlash',
    };
    $('selfieSubmitTitle').textContent = submitTitles[p.action] || 'Selfi — Tasdiqlash';
    $('selfiePreviewImg').src = p.dataUrl;
    $('selfieNoteInput').value = p.action === 'start_exit' ? state.pendingExitReason || '' : '';

    const nowMin = P.parseMinutes(state.serverTime) ?? 0;
    const startMin = P.parseMinutes(state.settings.work_start) ?? 540;
    const endMin = P.parseMinutes(state.settings.work_end) ?? 1080;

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
    } else if (p.action === 'check_out') {
      const early = Math.max(0, endMin - nowMin);
      const lateOut = Math.max(0, nowMin - endMin);
      isLateOrEarly = early > 0;
      timeBadge =
        early > 0
          ? `<span class="badge badge-amber tabular">Server: ${escapeHtml(state.serverTime)} (-${early} daq erta)</span>`
          : lateOut > 0
          ? `<span class="badge badge-blue tabular">Server: ${escapeHtml(state.serverTime)} (+${lateOut} daq kech)</span>`
          : `<span class="badge badge-green tabular">Server: ${escapeHtml(state.serverTime)} (Vaqtida)</span>`;
    } else if (p.action === 'start_exit') {
      timeBadge = `<span class="badge badge-amber tabular">Chiqish vaqti: ${escapeHtml(state.serverTime)}</span>`;
    } else {
      const activeEx = state.me
        ? state.shiftExits.find((e) => e.user_id === state.me.id && e.work_date === state.serverDate && !e.return_time)
        : null;
      const exStartMin = activeEx ? P.parseMinutes(activeEx.exit_time) : null;
      const durMin = exStartMin !== null ? Math.max(1, nowMin >= exStartMin ? nowMin - exStartMin : nowMin + 1440 - exStartMin) : null;
      timeBadge = `<span class="badge badge-blue tabular">Qaytish: ${escapeHtml(state.serverTime)}${
        durMin !== null ? ` (${durMin} daq)` : ''
      }</span>`;
    }

    const sizeBadge = `<span class="badge badge-neutral tabular">${p.sizeKb} KB</span>`;
    let gpsBadge = '';
    if (p.distanceMeters !== null) {
      const outside = p.distanceMeters > (Number(state.settings.geofence_radius_m) || 100);
      gpsBadge = outside
        ? `<span class="badge badge-red tabular">Ishxonadan ${p.distanceMeters} m uzoqda</span>`
        : `<span class="badge badge-green tabular">GPS: ${p.distanceMeters} m</span>`;
    } else {
      gpsBadge = `<span class="badge ${state.settings.require_gps ? 'badge-red' : 'badge-amber'}">${escapeHtml(p.gpsError || 'GPS olinmadi')}</span>`;
    }

    $('selfieSubmitBadges').innerHTML = `${timeBadge}${gpsBadge}${sizeBadge}`;
    if (p.action === 'start_exit') {
      $('selfieNoteLabel').textContent = 'Vaqtincha chiqish sababi (majburiy)';
      $('selfieNoteInput').placeholder = 'Masalan: Tushlik, bank ishi, topshiriq...';
    } else if (p.action === 'end_exit') {
      $('selfieNoteLabel').textContent = 'Qaytish izohi (ixtiyoriy)';
      $('selfieNoteInput').placeholder = 'Qo\'shimcha izoh bo\'lsa yozing...';
    } else {
      $('selfieNoteLabel').textContent = isLateOrEarly
        ? 'Kech qolish yoki erta ketish sababi (izoh qoldiring)'
        : 'Izoh (ixtiyoriy)';
      $('selfieNoteInput').placeholder = 'Kech qolish yoki erta ketish sababi bo\'lsa yozing...';
    }

    openModal('selfieSubmitModal');
  }

  async function confirmSelfieSubmission() {
    const p = state.pendingSelfie;
    if (!p) return;

    if (state.settings.require_gps && (p.lat === null || p.lng === null)) {
      showToast('GPS joylashuv majburiy! Geolokatsiyaga ruxsat bering.', 'error');
      return;
    }

    const noteVal = $('selfieNoteInput').value.trim();
    if (p.action === 'start_exit' && noteVal.length < 2) {
      $('selfieNoteInput').focus();
      showToast('Vaqtincha chiqish sababini kiriting', 'error');
      return;
    }

    const btn = $('confirmSelfieSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Yuborilmoqda...';

    try {
      const selfieUrl = await state.adapter.uploadSelfie(p.blob, state.serverDate, p.dataUrl);
      if (p.action === 'start_exit' || p.action === 'end_exit') {
        const activeEx =
          p.action === 'end_exit' && state.me
            ? state.shiftExits.find((e) => e.user_id === state.me.id && e.work_date === state.serverDate && !e.return_time)
            : null;
        await state.adapter.employeeLogExit(state.sessionToken, {
          action: p.action,
          reason: noteVal,
          exitId: activeEx ? activeEx.id : null,
          selfieUrl,
          lat: p.lat,
          lng: p.lng,
        });
        if (p.action === 'start_exit') {
          state.pendingExitReason = '';
          $('empExitReasonInput').value = '';
        }
      } else {
        await state.adapter.submitCheck(state.sessionToken, {
          action: p.action,
          selfieUrl,
          lat: p.lat,
          lng: p.lng,
          note: noteVal,
        });
      }

      state.pendingSelfie = null;
      closeModal('selfieSubmitModal');
      await refreshWorkspaceData();
      const toastMap = {
        check_in: 'Kelish va selfi muvaffaqiyatli qayd etildi!',
        check_out: 'Ketish va smena hisob-kitobi saqlandi!',
        start_exit: 'Vaqtincha chiqish va selfi qayd etildi!',
        end_exit: 'Ishga qaytish va selfi qayd etildi!',
      };
      showToast(toastMap[p.action] || 'Muvaffaqiyatli saqlandi!', 'success');
    } catch (err) {
      showToast(err.message || 'Yuborishda xatolik yuz berdi', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Tasdiqlash va yuborish';
    }
  }

  // ==========================================================================
  // 9. ADMIN ISHCHI MAYDONI (Kunlik, Oylik Payroll, Xodimlar HR, Jurnal, Sozlamalar)
  // ==========================================================================

  function getActiveApprovedTeam() {
    return state.users.filter((u) => u.is_approved && u.is_active && u.employment_status !== 'inactive');
  }

  function populateEmployeeSelects() {
    const approved = state.users.filter((u) => u.is_approved);
    const filterSelects = ['reportUserSelect', 'logUserSelect'];
    for (const id of filterSelects) {
      const sel = $(id);
      if (!sel) continue;
      const prev = sel.value || 'all';
      sel.innerHTML =
        '<option value="all">Barcha xodimlar</option>' +
        approved
          .map(
            (u) =>
              `<option value="${escapeHtml(u.id)}">${escapeHtml(u.full_name)}${
                u.employment_status === 'inactive' || !u.is_active ? ' (Arxiv)' : ''
              }</option>`
          )
          .join('');
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
    }

    const formSelects = ['editLogUserSelect', 'exitUserSelect', 'rewardUserSelect', 'adjUserSelect'];
    for (const id of formSelects) {
      const sel = $(id);
      if (!sel) continue;
      const prev = sel.value;
      sel.innerHTML = approved
        .map(
          (u) =>
            `<option value="${escapeHtml(u.id)}">${escapeHtml(u.full_name)} (${escapeHtml(u.position_title || 'Xodim')})</option>`
        )
        .join('');
      if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
    }
  }

  function renderAdminWorkspace() {
    populateEmployeeSelects();
    updateAdminNavBadges();
    renderAdminDaily();
    renderAdminPayroll();
    renderAdminTeam();
    renderAdminJournalSection();
    renderAdminSettings();
  }

  function updateAdminNavBadges() {
    const pendingUsers = state.users.filter((u) => !u.is_approved).length;
    const pendingTeamBadge = $('navTeamPendingBadge');
    pendingTeamBadge.hidden = pendingUsers === 0;
    pendingTeamBadge.textContent = String(pendingUsers);

    const todayDate = state.dailyDate || state.serverDate;
    const pendingSelfies = state.logs.filter(
      (l) => l.work_date === todayDate && l.verification_status === 'pending' && (l.check_in_selfie_url || l.check_out_selfie_url)
    ).length;
    const pendingExits = state.shiftExits.filter((e) => e.work_date === todayDate && e.status === 'pending').length;
    const pendingDayOffs = (state.dayOffRequests || []).filter((d) => d.status === 'pending').length;
    const totalDailyAttn = pendingSelfies + pendingExits + pendingDayOffs;
    const dailyBadge = $('navDailyPendingBadge');
    dailyBadge.hidden = totalDailyAttn === 0;
    dailyBadge.textContent = String(totalDailyAttn);
  }

  function renderAdminDayOffPendingCard() {
    const pending = (state.dayOffRequests || []).filter((d) => d.status === 'pending');
    const card = $('adminDayOffPendingCard');
    if (!pending.length) {
      card.hidden = true;
      $('adminDayOffPendingList').innerHTML = '';
      return;
    }

    card.hidden = false;
    $('adminDayOffPendingBadge').textContent = String(pending.length);
    $('adminDayOffPendingList').innerHTML = pending
      .map(
        (req) => `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(req.full_name || 'Xodim')} <span class="badge badge-blue badge-xs">${escapeHtml(req.leave_kind || 'Dam olish')}</span></div>
                <div class="item-sub tabular">📅 ${escapeHtml(formatDateShortUz(req.work_date))} • ${escapeHtml(req.position_title || 'Xodim')}</div>
              </div>
              <span class="badge badge-amber badge-xs">Kutmoqda</span>
            </div>
            <div class="dayoff-row-sub mb-xs">${escapeHtml(req.reason || 'Sabab ko\'rsatilmagan')}</div>
            <div style="display:flex; gap:6px; justify-content:flex-end;">
              <button type="button" class="btn btn-danger-soft btn-xs" data-reject-dayoff="${escapeHtml(req.id)}">Rad etish</button>
              <button type="button" class="btn btn-primary btn-xs" data-approve-dayoff="${escapeHtml(req.id)}">✅ Tasdiqlash</button>
            </div>
          </article>
        `
      )
      .join('');
  }

  function nextSundayISO(baseIso) {
    const [y, m, d] = String(baseIso).split('-').map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
    const dow = dt.getUTCDay(); // 0 = Sunday
    const diff = dow === 0 ? 7 : 7 - dow;
    return shiftDateISO(baseIso, diff);
  }

  function openDayOffAnnounceModal() {
    const today = state.serverDate || formatTzParts(new Date(), 'Asia/Tashkent').date;
    const tomorrow = shiftDateISO(today, 1);
    $('announceFromDateInput').value = tomorrow;
    $('announceToDateInput').value = tomorrow;
    $('announceKindSelect').value = 'Dam olish';
    $('announceTargetModeSelect').value = 'all';
    $('announceUsersWrap').hidden = true;
    $('announceReasonInput').value = '';

    document.querySelectorAll('#announcePresetChips [data-announce-preset]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.announcePreset === 'tomorrow');
    });

    const activeUsers = state.users.filter((u) => u.is_active && u.employment_status === 'active' && u.is_approved);
    $('announceUsersList').innerHTML = activeUsers
      .map(
        (u) => `
          <label class="user-check-item">
            <input type="checkbox" value="${escapeHtml(u.id)}" data-announce-user="${escapeHtml(u.id)}" ${u.role === 'employee' ? 'checked' : ''}>
            <span>${escapeHtml(u.full_name)}</span>
          </label>
        `
      )
      .join('');

    openModal('dayOffAnnounceModal');
  }

  // 9A. Kunlik Jonli Nazorat
  function renderAdminDaily() {
    renderAdminDayOffPendingCard();
    const date = state.dailyDate || state.serverDate;
    $('dailyDateInput').value = date;
    $('dailyDateHuman').textContent = formatDateHumanUz(date);

    const team = getActiveApprovedTeam();
    const dayLogsMap = new Map();
    for (const l of state.logs) {
      if (l.work_date === date) dayLogsMap.set(l.user_id, l);
    }

    const exitsByAtt = new Map();
    for (const ex of state.shiftExits) {
      if (ex.work_date === date) {
        const arr = exitsByAtt.get(ex.attendance_id) || [];
        arr.push(ex);
        exitsByAtt.set(ex.attendance_id, arr);
      }
    }

    let presentCount = 0;
    let openShiftCount = 0;
    let longShiftCount = 0;
    let onExitCount = 0;
    let lateCount = 0;
    let pendingSelfieCount = 0;

    const rows = team.map((user) => {
      const log = dayLogsMap.get(user.id) || null;
      const exits = log ? exitsByAtt.get(log.id) || [] : [];
      const calc = log ? P.computeShiftBreakdown(log, exits, user, state.settings) : null;
      const hasOpenExit = exits.some((e) => !e.return_time);

      const hasPendingExit = exits.some((e) => e.status === 'pending');

      if (log && log.status === 'Ishda') {
        presentCount++;
        if (calc && calc.isOpenShift) openShiftCount++;
        if (Number(log.late_minutes || 0) > 0) lateCount++;
      }
      if (calc && calc.flaggedLongShift) longShiftCount++;
      if (hasOpenExit) onExitCount++;
      if (
        (log && log.verification_status === 'pending' && (log.check_in_selfie_url || log.check_out_selfie_url)) ||
        hasPendingExit
      ) {
        pendingSelfieCount++;
      }

      return { user, log, exits, calc, hasOpenExit, hasPendingExit };
    });

    $('dailyKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-val">${presentCount}/${team.length}</div><div class="kpi-label">Ishda</div></div>
      <div class="kpi-card"><div class="kpi-val">${openShiftCount}</div><div class="kpi-label">Ochiq smena</div></div>
      <div class="kpi-card"><div class="kpi-val">${longShiftCount}</div><div class="kpi-label">14+ soat bayroq</div></div>
      <div class="kpi-card"><div class="kpi-val">${onExitCount}</div><div class="kpi-label">Chiqishda</div></div>
      <div class="kpi-card"><div class="kpi-val">${lateCount}</div><div class="kpi-label">Kech qoldi</div></div>
      <div class="kpi-card"><div class="kpi-val">${pendingSelfieCount}</div><div class="kpi-label">Selfi kutmoqda</div></div>
    `;

    const filtered = rows.filter(({ log, calc, hasOpenExit, hasPendingExit }) => {
      const f = state.dailyFilter;
      if (f === 'all') return true;
      if (f === 'present') return log && log.status === 'Ishda';
      if (f === 'open_shift') return calc && calc.isOpenShift;
      if (f === 'long_shift') return calc && calc.flaggedLongShift;
      if (f === 'on_exit') return hasOpenExit;
      if (f === 'late') return log && log.status === 'Ishda' && Number(log.late_minutes || 0) > 0;
      if (f === 'pending') return (log && log.verification_status === 'pending') || hasPendingExit;
      if (f === 'outside') return log && isLogOutsideRadius(log);
      if (f === 'absent') return !log || log.status === 'Sababsiz kelmadi';
      return true;
    });

    const listEl = $('adminDailyList');
    if (!filtered.length) {
      listEl.innerHTML = '<div class="card empty-box">Tanlangan filtr bo\'yicha xodimlar yo\'q.</div>';
      return;
    }

    listEl.innerHTML = filtered
      .map(({ user, log, exits, calc }) => {
        if (!log) {
          return `
            <article class="item-card">
              <div class="item-head">
                <div>
                  <div class="item-title">${escapeHtml(user.full_name)}</div>
                  <div class="item-sub">${escapeHtml(user.position_title || 'Xodim')} • ${escapeHtml(P.formatUzs(user.hourly_rate_uzs || 0))}/soat</div>
                </div>
                <span class="badge badge-neutral">Belgilanmagan</span>
              </div>
              <div class="item-actions">
                <button type="button" class="btn btn-soft btn-xs" data-quick-status="Ruxsatli" data-user-id="${escapeHtml(user.id)}">Ruxsatli</button>
                <button type="button" class="btn btn-secondary btn-xs" data-quick-status="Dam olish" data-user-id="${escapeHtml(user.id)}">Dam olish</button>
                <button type="button" class="btn btn-primary btn-xs" data-edit-daily-user="${escapeHtml(user.id)}">Smena kiritish</button>
              </div>
            </article>
          `;
        }

        const hasAnySelfie = Boolean(log.check_in_selfie_url || log.check_out_selfie_url);
        const exitsHtml = exits.length
          ? `<div class="exit-list">
              ${exits
                .map(
                  (ex) => `
                  <div class="exit-chip-row">
                    <div class="exit-chip-main">
                      <strong>${escapeHtml(ex.exit_time)} → ${escapeHtml(ex.return_time || '...')}</strong>
                      <span class="badge ${
                        ex.status === 'rejected'
                          ? 'badge-red'
                          : ex.is_paid && ex.status === 'approved'
                          ? 'badge-green'
                          : 'badge-amber'
                      }">
                        ${
                          ex.status === 'rejected'
                            ? 'Rad etilgan'
                            : ex.is_paid && ex.status === 'approved'
                            ? `To'lanadigan (${ex.duration_minutes}d)`
                            : `To'lanmaydigan (-${ex.duration_minutes}d)`
                        }
                      </span>
                      ${ex.status === 'pending' ? '<span class="badge badge-blue">Selfi kutmoqda</span>' : ''}
                      <span>${escapeHtml(ex.reason || '')}</span>
                    </div>
                    <div class="exit-chip-actions">
                      ${
                        ex.exit_selfie_url
                          ? `<button type="button" class="btn btn-soft btn-xs" data-open-exit-selfie="${escapeHtml(ex.id)}" data-selfie-kind="in">Chiqish selfi</button>`
                          : ''
                      }
                      ${
                        ex.return_selfie_url
                          ? `<button type="button" class="btn btn-soft btn-xs" data-open-exit-selfie="${escapeHtml(ex.id)}" data-selfie-kind="out">Qaytish selfi</button>`
                          : ''
                      }
                      ${
                        ex.status === 'pending'
                          ? `<button type="button" class="btn btn-success btn-xs" data-quick-verify-exit="approved" data-exit-id="${escapeHtml(ex.id)}">✓</button>`
                          : ''
                      }
                      <button type="button" class="btn btn-soft btn-xs" data-edit-exit="${escapeHtml(ex.id)}">Tahrir</button>
                    </div>
                  </div>`
                )
                .join('')}
            </div>`
          : '';

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(user.full_name)}</div>
                <div class="item-sub">${escapeHtml(user.position_title || 'Xodim')} • Snapshot: ${escapeHtml(P.formatUzs(calc.hourlyRate))}/soat</div>
              </div>
              ${renderStatusBadgeHtml(log.status)}
            </div>

            <div class="badge-row">
              ${calc.isOpenShift ? '<span class="badge badge-blue">Ochiq smena</span>' : ''}
              ${calc.flaggedLongShift ? '<span class="badge badge-red">14+ soat tekshiruv!</span>' : ''}
              ${renderArrivalTimingBadge(log, true)}
              ${renderDepartureTimingBadge(log, true)}
              ${hasAnySelfie || log.verification_status !== 'admin_entry' ? renderVerificationBadgeHtml(log.verification_status) : ''}
              ${renderDistanceBadgeHtml(log.distance_meters, log.lat, log.lng)}
            </div>

            ${
              log.status === 'Ishda'
                ? `<div class="time-strip cols-3">
                    <div><div class="time-cell-label">Keldi–Ketdi</div><div class="time-cell-val">${escapeHtml(log.arrival_time || '—')}–${escapeHtml(log.departure_time || '—')}</div></div>
                    <div><div class="time-cell-label">Sof soat</div><div class="time-cell-val">${calc.isOpenShift ? 'Ochiq' : `${P.formatHoursDecimal(calc.netWorkedMinutes)} s`}</div></div>
                    <div><div class="time-cell-label">Smena haqi</div><div class="time-cell-val">${calc.isOpenShift ? '—' : escapeHtml(P.formatUzs(calc.totalShiftPayUzs, false))}</div></div>
                  </div>`
                : ''
            }

            ${exitsHtml}

            ${
              hasAnySelfie
                ? `<div class="media-row">
                    ${
                      log.check_in_selfie_url
                        ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="in">
                            <img src="${escapeHtml(log.check_in_selfie_url)}" alt="" class="selfie-thumb-img">
                            <span>Kelish</span>
                          </button>`
                        : ''
                    }
                    ${
                      log.check_out_selfie_url
                        ? `<button type="button" class="selfie-thumb-btn" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="out">
                            <img src="${escapeHtml(log.check_out_selfie_url)}" alt="" class="selfie-thumb-img">
                            <span>Ketish</span>
                          </button>`
                        : ''
                    }
                  </div>`
                : ''
            }

            ${log.note ? `<div class="item-note">${escapeHtml(log.note)}</div>` : ''}

            <div class="item-actions">
              ${
                log.verification_status === 'pending' && hasAnySelfie
                  ? `<button type="button" class="btn btn-success btn-xs" data-quick-verify="approved" data-log-id="${escapeHtml(log.id)}">Selfi ✓</button>
                     <button type="button" class="btn btn-danger-soft btn-xs" data-open-selfie="${escapeHtml(log.id)}" data-selfie-kind="in">Rad</button>`
                  : ''
              }
              ${
                log.status === 'Ishda'
                  ? `<button type="button" class="btn btn-soft btn-xs" data-add-exit-user="${escapeHtml(user.id)}" data-add-exit-date="${escapeHtml(date)}">+ Chiqish</button>`
                  : ''
              }
              <button type="button" class="btn btn-soft btn-xs" data-open-emp-detail="${escapeHtml(user.id)}">Maosh</button>
              <button type="button" class="btn btn-secondary btn-xs" data-edit-log="${escapeHtml(log.id)}">Tahrirlash</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function buildDailySummaryText(date) {
    const team = getActiveApprovedTeam();
    const map = new Map();
    for (const l of state.logs) {
      if (l.work_date === date) map.set(l.user_id, l);
    }

    const onTime = [];
    const late = [];
    const openShifts = [];
    const leave = [];
    const dayOff = [];
    const absent = [];

    for (const u of team) {
      const l = map.get(u.id);
      if (!l) {
        absent.push(`${u.full_name} (belgilanmagan)`);
        continue;
      }
      if (l.status === 'Ishda') {
        if (!l.departure_time) openShifts.push(`${u.full_name} (${l.arrival_time} dan)`);
        if (Number(l.late_minutes || 0) > 0) {
          late.push(`${u.full_name} (${l.arrival_time}, +${l.late_minutes} daq)`);
        } else {
          onTime.push(`${u.full_name} (${l.arrival_time || '—'}${l.departure_time ? '–' + l.departure_time : ''})`);
        }
      } else if (l.status === 'Ruxsatli') {
        leave.push(u.full_name);
      } else if (l.status === 'Dam olish') {
        dayOff.push(u.full_name);
      } else {
        absent.push(u.full_name);
      }
    }

    return [
      `📅 Davomat v4 hisoboti — ${formatDateShortUz(date)}`,
      `🏢 ${state.settings.office_name} (${state.settings.work_start} – ${state.settings.work_end})`,
      '',
      `✅ Vaqtida/erta keldi (${onTime.length}): ${onTime.length ? onTime.join(', ') : '—'}`,
      `⚠️ Kech qoldi (${late.length}): ${late.length ? late.join('; ') : '—'}`,
      `🕒 Ochiq smenalar (${openShifts.length}): ${openShifts.length ? openShifts.join(', ') : '—'}`,
      `🟦 Ruxsatli (${leave.length}): ${leave.length ? leave.join(', ') : '—'}`,
      `🏖 Dam olish (${dayOff.length}): ${dayOff.length ? dayOff.join(', ') : '—'}`,
      `❌ Kelmadi (${absent.length}): ${absent.length ? absent.join(', ') : '—'}`,
    ].join('\n');
  }

  // 9B. Oylik Ish Haqi (Payroll), Period Lock va CSV Eksport
  function getAdminPayrollData() {
    const fromDate = $('reportFromInput').value || startOfMonthISO(state.serverDate);
    const toDate = $('reportToInput').value || endOfMonthISO(state.serverDate);
    const userFilter = $('reportUserSelect').value || 'all';
    const company = P.computeCompanyPayroll({
      users: state.users,
      logs: state.logs,
      exits: state.shiftExits,
      rewards: state.taskRewards,
      adjustments: state.payrollAdjustments,
      fromDate,
      toDate,
      settings: state.settings,
      userFilter,
    });
    return { fromDate, toDate, userFilter, company };
  }

  function renderAdminPayroll() {
    const { fromDate, toDate, company } = getAdminPayrollData();
    const { rows, totals } = company;

    // Period Lock bar
    const periodInfo = getPeriodStatusForRange(fromDate, toDate);
    const bar = $('periodLockBar');
    bar.classList.remove('is-locked', 'is-paid');
    if (periodInfo.status === 'LOCKED') bar.classList.add('is-locked');
    if (periodInfo.status === 'PAID') bar.classList.add('is-paid');

    $('periodLockTitleText').textContent = `Hisob davri: ${formatMonthKeyUz(periodInfo.periodKey)}`;
    const pBadge = $('periodLockBadge');
    pBadge.textContent = periodInfo.status;
    pBadge.className = `badge ${
      periodInfo.status === 'PAID' ? 'badge-green' : periodInfo.status === 'LOCKED' ? 'badge-amber' : 'badge-neutral'
    }`;

    if (periodInfo.status === 'PAID') {
      $('periodLockDesc').textContent = 'Ushbu oy maoshlari TO\'LANGAN va qulflangan. Kelajakdagi stavka o\'zgarishlari bu davrga ta\'sir qilmaydi.';
      $('lockPeriodBtn').hidden = true;
      $('markPaidPeriodBtn').hidden = true;
      $('unlockPeriodBtn').hidden = false;
    } else if (periodInfo.status === 'LOCKED') {
      $('periodLockDesc').textContent = 'Ushbu oy QULFLANGAN — smenalar va mukofotlarni tasodifiy o\'zgartirish bloklangan.';
      $('lockPeriodBtn').hidden = true;
      $('markPaidPeriodBtn').hidden = false;
      $('unlockPeriodBtn').hidden = false;
    } else {
      $('periodLockDesc').textContent = 'Davr ochiq — smenalar, vaqtincha chiqishlar, vazifa mukofotlari va jarimalar kiritilishi mumkin.';
      $('lockPeriodBtn').hidden = false;
      $('markPaidPeriodBtn').hidden = false;
      $('unlockPeriodBtn').hidden = true;
    }

    $('reportKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-val">${escapeHtml(P.formatUzs(totals.netPayableUzs, false))}</div><div class="kpi-label">Jami sof maosh (UZS)</div></div>
      <div class="kpi-card"><div class="kpi-val">${escapeHtml(P.formatUzs(totals.regularPayUzs, false))}</div><div class="kpi-label">Me'yoriy (${escapeHtml(P.formatHoursDecimal(totals.regularMinutes))}s)</div></div>
      <div class="kpi-card"><div class="kpi-val">${escapeHtml(P.formatUzs(totals.overtimePayUzs, false))}</div><div class="kpi-label">Overtime (${escapeHtml(P.formatHoursDecimal(totals.overtimeMinutes))}s)</div></div>
      <div class="kpi-card"><div class="kpi-val">${escapeHtml(P.formatUzs(totals.taskRewardsTotalUzs, false))}</div><div class="kpi-label">Vazifa mukofotlari</div></div>
      <div class="kpi-card"><div class="kpi-val">+${escapeHtml(P.formatUzs(totals.bonusesTotalUzs, false))} / -${escapeHtml(P.formatUzs(totals.penaltiesTotalUzs, false))}</div><div class="kpi-label">Bonus / Jarima</div></div>
      <div class="kpi-card"><div class="kpi-val">${totals.openShiftsCount} / ${totals.flaggedLongShiftsCount}</div><div class="kpi-label">Ochiq / 14+ smena</div></div>
    `;

    const isCard = state.reportView === 'card';
    $('reportCardsWrap').hidden = !isCard;
    $('reportTableWrap').hidden = isCard;

    if (!rows.length) {
      $('reportCardsWrap').innerHTML = '<div class="card empty-box">Tanlangan davr uchun ma\'lumot topilmadi.</div>';
      $('reportTableBody').innerHTML = '<tr><td colspan="13">Ma\'lumot topilmadi</td></tr>';
      return;
    }

    $('reportCardsWrap').innerHTML = rows
      .map(
        (r) => `
        <article class="item-card">
          <div class="item-head">
            <div>
              <div class="item-title">${escapeHtml(r.user.full_name)}</div>
              <div class="item-sub">${escapeHtml(r.user.position_title || 'Xodim')} • ${escapeHtml(P.formatUzs(r.user.hourly_rate_uzs || 0))}/soat • Me'yor ${escapeHtml(r.user.standard_daily_hours || 9)}s</div>
            </div>
            <strong class="tabular" style="font-size:15px;">${escapeHtml(P.formatUzs(r.netPayableUzs))}</strong>
          </div>

          <div class="badge-row">
            ${r.openShiftsCount > 0 ? `<span class="badge badge-blue">${r.openShiftsCount} ochiq smena</span>` : ''}
            ${r.flaggedLongShiftsCount > 0 ? `<span class="badge badge-red">${r.flaggedLongShiftsCount} ta 14+ soat!</span>` : ''}
            ${r.user.employment_status === 'inactive' ? '<span class="badge badge-neutral">Arxivlangan</span>' : ''}
          </div>

          <div class="stat-mini-grid">
            <div class="stat-mini"><span class="stat-mini-lbl">Me'yoriy (${escapeHtml(r.regularHours)}s)</span><span class="stat-mini-val">${escapeHtml(P.formatUzs(r.regularPayUzs, false))}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Overtime (${escapeHtml(r.overtimeHours)}s)</span><span class="stat-mini-val">${escapeHtml(P.formatUzs(r.overtimePayUzs, false))}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Chiqish (-daq)</span><span class="stat-mini-val">-${r.unpaidExitMinutes}d / +${r.paidExitMinutes}d</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Vazifa mukofoti</span><span class="stat-mini-val">+${escapeHtml(P.formatUzs(r.taskRewardsTotalUzs, false))}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Bonuslar</span><span class="stat-mini-val">+${escapeHtml(P.formatUzs(r.bonusesTotalUzs, false))}</span></div>
            <div class="stat-mini"><span class="stat-mini-lbl">Jarimalar</span><span class="stat-mini-val">-${escapeHtml(P.formatUzs(r.penaltiesTotalUzs, false))}</span></div>
          </div>

          <div class="item-actions">
            <button type="button" class="btn btn-soft btn-xs" data-add-reward-user="${escapeHtml(r.user.id)}">+ Vazifa</button>
            <button type="button" class="btn btn-soft btn-xs" data-add-adj-user="${escapeHtml(r.user.id)}">+ Bonus/Jarima</button>
            <button type="button" class="btn btn-primary btn-xs" data-open-emp-detail="${escapeHtml(r.user.id)}">Batafsil varaqasi</button>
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
          <td>${escapeHtml(r.user.position_title || 'Xodim')}</td>
          <td>${escapeHtml(P.formatUzs(r.user.hourly_rate_uzs || 0, false))}</td>
          <td>${escapeHtml(r.regularHours)}</td>
          <td>${escapeHtml(P.formatUzs(r.regularPayUzs, false))}</td>
          <td>${escapeHtml(r.overtimeHours)}</td>
          <td>${escapeHtml(P.formatUzs(r.overtimePayUzs, false))}</td>
          <td>-${r.unpaidExitMinutes}</td>
          <td>${escapeHtml(P.formatUzs(r.taskRewardsTotalUzs, false))}</td>
          <td>${escapeHtml(P.formatUzs(r.bonusesTotalUzs, false))}</td>
          <td>${escapeHtml(P.formatUzs(r.penaltiesTotalUzs, false))}</td>
          <td><strong>${escapeHtml(P.formatUzs(r.netPayableUzs, false))}</strong></td>
          <td><button type="button" class="btn btn-soft btn-xs" data-open-emp-detail="${escapeHtml(r.user.id)}">Ochish</button></td>
        </tr>
      `
      )
      .join('');
  }

  function exportPayrollCsv() {
    const { fromDate, toDate, company } = getAdminPayrollData();
    const csv = P.buildPayrollCsv(company, fromDate, toDate);
    downloadFile(`davomat-payroll_${fromDate}_${toDate}.csv`, csv, 'text/csv;charset=utf-8');
    showToast('Oylik Payroll CSV (UTF-8 BOM) yuklab olindi!', 'success');
  }

  // 9C. Xodimlar va HR Katalog
  function renderAdminTeam() {
    const pending = state.users.filter((u) => !u.is_approved);
    const approved = state.users.filter((u) => u.is_approved);
    const unbound = approved.filter((u) => !u.telegram_id && u.is_active && u.employment_status !== 'inactive');

    $('pendingRequestsCard').hidden = pending.length === 0;
    $('pendingRequestsBadge').textContent = String(pending.length);

    if (pending.length) {
      const mergeOpts = unbound
        .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.full_name)} (${escapeHtml(u.position_title || 'Xodim')})</option>`)
        .join('');

      $('pendingRequestsList').innerHTML = pending
        .map(
          (p) => `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(p.full_name)}</div>
                <div class="item-sub tabular">TG ID: ${escapeHtml(p.telegram_id || '—')}${p.telegram_username ? ' • @' + escapeHtml(p.telegram_username) : ''}</div>
              </div>
              <span class="badge badge-amber">So'rov</span>
            </div>
            ${
              unbound.length
                ? `<div class="input-action-row mt-sm">
                    <select class="form-select" data-merge-select="${escapeHtml(p.id)}">${mergeOpts}</select>
                    <button type="button" class="btn btn-primary btn-sm" data-resolve-pending="${escapeHtml(p.id)}" data-resolve-action="merge_into">Biriktirish</button>
                  </div>`
                : ''
            }
            <div class="item-actions">
              <button type="button" class="btn btn-danger-soft btn-xs" data-resolve-pending="${escapeHtml(p.id)}" data-resolve-action="reject">Rad etish</button>
              <button type="button" class="btn btn-success btn-xs" data-resolve-pending="${escapeHtml(p.id)}" data-resolve-action="approve_new">Yangi xodim sifatida</button>
            </div>
          </article>
        `
        )
        .join('');
    }

    const q = ($('teamSearchInput').value || '').trim().toLowerCase();
    const filter = state.teamFilter;

    const filtered = approved.filter((u) => {
      const isActive = u.is_active && u.employment_status !== 'inactive';
      if (filter === 'active' && !isActive) return false;
      if (filter === 'inactive' && isActive) return false;
      if (filter === 'unlinked' && (u.telegram_id || !isActive)) return false;
      if (q) {
        const hay = `${u.full_name} ${u.position_title || ''} ${u.phone || ''} ${u.telegram_username || ''} ${u.telegram_id || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const wrap = $('teamMembersList');
    if (!filtered.length) {
      wrap.innerHTML = '<div class="empty-box">Mos xodimlar topilmadi.</div>';
      return;
    }

    wrap.innerHTML = filtered
      .map((u) => {
        const isActive = u.is_active && u.employment_status !== 'inactive';
        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(u.full_name)}</div>
                <div class="item-sub">${escapeHtml(u.position_title || 'Xodim')}${u.phone ? ' • ' + escapeHtml(u.phone) : ''}</div>
              </div>
              <div style="display:flex; gap:5px; align-items:center;">
                ${u.role === 'admin' ? '<span class="badge badge-blue">Admin</span>' : ''}
                <span class="badge ${isActive ? 'badge-green' : 'badge-neutral'}">${isActive ? 'Faol' : 'Arxiv'}</span>
              </div>
            </div>

            <div class="badge-row">
              <span class="badge badge-neutral tabular">${escapeHtml(P.formatUzs(u.hourly_rate_uzs || 0))}/soat</span>
              <span class="badge badge-neutral tabular">Me'yor: ${escapeHtml(u.standard_daily_hours || 9)}s • OT ${escapeHtml(u.overtime_multiplier || 1)}x</span>
              ${
                u.telegram_id
                  ? `<span class="badge badge-green tabular">TG: ${escapeHtml(u.telegram_id)}</span>`
                  : '<span class="badge badge-amber">TG ulanmagan</span>'
              }
              ${u.invite_code ? `<span class="badge badge-blue tabular">Kod: ${escapeHtml(u.invite_code)}</span>` : ''}
            </div>

            <div class="item-actions">
              <button type="button" class="btn btn-soft btn-xs" data-gen-invite="${escapeHtml(u.id)}">6-xonali kod</button>
              <button type="button" class="btn btn-soft btn-xs" data-open-emp-detail="${escapeHtml(u.id)}">Oylik & HR</button>
              <button type="button" class="btn btn-secondary btn-xs" data-edit-user="${escapeHtml(u.id)}">HR tahrirlash</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // 9D. Jurnal: Smenalar, Mukofot/Jarimalar va Audit Tarixi
  function renderAdminJournalSection() {
    const tab = state.journalTab;
    $('journalShiftsControls').hidden = tab !== 'shifts';
    $('journalExtrasControls').hidden = tab !== 'extras';
    $('journalAuditControls').hidden = tab !== 'audit';

    $('logListWrap').hidden = tab !== 'shifts';
    $('extrasListWrap').hidden = tab !== 'extras';
    $('auditListWrap').hidden = tab !== 'audit';

    if (tab === 'shifts') renderAdminShiftsJournal();
    else if (tab === 'extras') renderAdminExtrasJournal();
    else renderAdminAuditJournal();
  }

  function getFilteredJournalLogs() {
    const fromDate = $('logFromInput').value || null;
    const toDate = $('logToInput').value || null;
    const userFilter = $('logUserSelect').value || 'all';
    const statusFilter = $('logStatusSelect').value || 'all';
    const query = ($('logSearchInput').value || '').trim().toLowerCase();
    const userMap = new Map(state.users.map((u) => [u.id, u]));

    return state.logs
      .filter((l) => {
        if (fromDate && l.work_date < fromDate) return false;
        if (toDate && l.work_date > toDate) return false;
        if (userFilter !== 'all' && l.user_id !== userFilter) return false;
        if (statusFilter === 'open_shift') {
          if (!(l.status === 'Ishda' && l.arrival_time && !l.departure_time)) return false;
        } else if (statusFilter === 'long_shift') {
          if (!l.flagged_long_shift) return false;
        } else if (statusFilter !== 'all' && l.status !== statusFilter) {
          return false;
        }
        if (query) {
          const u = userMap.get(l.user_id);
          const hay = `${u ? u.full_name : ''} ${l.note || ''} ${l.extra_note || ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => (a.work_date < b.work_date ? 1 : a.work_date > b.work_date ? -1 : 0));
  }

  function renderAdminShiftsJournal() {
    const logs = getFilteredJournalLogs();
    const userMap = new Map(state.users.map((u) => [u.id, u]));
    $('logCountText').textContent = `${logs.length} ta smena`;

    const wrap = $('logListWrap');
    if (!logs.length) {
      wrap.innerHTML = '<div class="card empty-box">Smena yozuvlari topilmadi.</div>';
      return;
    }

    wrap.innerHTML = logs
      .map((l) => {
        const u = userMap.get(l.user_id);
        const exits = state.shiftExits.filter((e) => e.attendance_id === l.id);
        const calc = P.computeShiftBreakdown(l, exits, u, state.settings);

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(u ? u.full_name : 'Noma\'lum')}</div>
                <div class="item-sub tabular">${escapeHtml(formatDateShortUz(l.work_date))} • Stavka: ${escapeHtml(P.formatUzs(calc.hourlyRate))}/soat</div>
              </div>
              <strong>${calc.isOpenShift ? 'Ochiq' : escapeHtml(P.formatUzs(calc.totalShiftPayUzs))}</strong>
            </div>
            <div class="badge-row">
              ${renderStatusBadgeHtml(l.status)}
              ${calc.isOpenShift ? '<span class="badge badge-blue">Ochiq smena</span>' : ''}
              ${calc.flaggedLongShift ? '<span class="badge badge-red">14+ soat!</span>' : ''}
              ${renderArrivalTimingBadge(l, false)}
              ${renderDepartureTimingBadge(l, false)}
              ${exits.length ? `<span class="badge badge-neutral">${exits.length} ta chiqish (-${calc.unpaidExitMinutes}d)</span>` : ''}
            </div>
            ${
              l.status === 'Ishda'
                ? `<div class="time-strip cols-3">
                    <div><div class="time-cell-label">Keldi–Ketdi</div><div class="time-cell-val">${escapeHtml(l.arrival_time || '—')}–${escapeHtml(l.departure_time || '—')}</div></div>
                    <div><div class="time-cell-label">Me'yor / OT</div><div class="time-cell-val">${P.formatHoursDecimal(calc.regularMinutes)}s / ${P.formatHoursDecimal(calc.overtimeMinutes)}s</div></div>
                    <div><div class="time-cell-label">OT tasdiq</div><div class="time-cell-val">${calc.overtimeApproved ? 'Ha' : 'Yo\'q'}</div></div>
                  </div>`
                : ''
            }
            ${l.note ? `<div class="item-note">${escapeHtml(l.note)}</div>` : ''}
            <div class="item-actions">
              <button type="button" class="btn btn-soft btn-xs" data-add-exit-user="${escapeHtml(l.user_id)}" data-add-exit-date="${escapeHtml(l.work_date)}">+ Chiqish</button>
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
      'Holat',
      'Keldi',
      'Ketdi',
      'Ochiq smena',
      '14+ soat bayroq',
      'To\'lanmaydigan chiqish (daq)',
      'To\'lanadigan ruxsat (daq)',
      'Sof ish (soat)',
      'Me\'yoriy (soat)',
      'Overtime (soat)',
      'Stavka snapshot (UZS)',
      'Smena maoshi (UZS)',
      'Izoh',
    ];
    const lines = [headers.map(P.toCsvCell).join(',')];
    for (const l of logs) {
      const u = userMap.get(l.user_id);
      const exits = state.shiftExits.filter((e) => e.attendance_id === l.id);
      const calc = P.computeShiftBreakdown(l, exits, u, state.settings);
      lines.push(
        [
          l.work_date,
          u ? u.full_name : '',
          l.status,
          l.arrival_time,
          l.departure_time,
          calc.isOpenShift ? 'Ha' : 'Yo\'q',
          calc.flaggedLongShift ? 'Ha' : 'Yo\'q',
          calc.unpaidExitMinutes,
          calc.paidExitMinutes,
          P.formatHoursDecimal(calc.netWorkedMinutes),
          P.formatHoursDecimal(calc.regularMinutes),
          P.formatHoursDecimal(calc.overtimeMinutes),
          calc.hourlyRate,
          calc.totalShiftPayUzs,
          l.note || '',
        ]
          .map(P.toCsvCell)
          .join(',')
      );
    }
    downloadFile(`davomat-smenalar_${state.serverDate}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    showToast('Smenalar CSV (UTF-8 BOM) yuklab olindi!', 'success');
  }

  function renderAdminExtrasJournal() {
    const userMap = new Map(state.users.map((u) => [u.id, u]));
    const items = [
      ...state.taskRewards.map((r) => ({
        kind: 'reward',
        id: r.id,
        user_id: r.user_id,
        work_date: r.work_date,
        title: r.task_title,
        amount_uzs: r.amount_uzs,
        note: r.note,
      })),
      ...state.payrollAdjustments.map((a) => ({
        kind: a.kind,
        id: a.id,
        user_id: a.user_id,
        work_date: a.work_date,
        title: a.title,
        amount_uzs: a.amount_uzs,
        note: a.note,
      })),
    ].sort((a, b) => (a.work_date < b.work_date ? 1 : -1));

    const wrap = $('extrasListWrap');
    if (!items.length) {
      wrap.innerHTML = '<div class="card empty-box">Vazifa mukofotlari, bonuslar yoki jarimalar kiritilmagan.</div>';
      return;
    }

    wrap.innerHTML = items
      .map((it) => {
        const u = userMap.get(it.user_id);
        const badge =
          it.kind === 'reward'
            ? '<span class="badge badge-blue">Vazifa mukofoti</span>'
            : it.kind === 'bonus'
            ? '<span class="badge badge-green">Bonus</span>'
            : '<span class="badge badge-red">Jarima</span>';
        const sign = it.kind === 'penalty' ? '-' : '+';
        const editAttr = it.kind === 'reward' ? `data-edit-reward="${escapeHtml(it.id)}"` : `data-edit-adj="${escapeHtml(it.id)}"`;

        return `
          <article class="item-card">
            <div class="item-head">
              <div>
                <div class="item-title">${escapeHtml(u ? u.full_name : 'Xodim')} — ${escapeHtml(it.title)}</div>
                <div class="item-sub tabular">${escapeHtml(formatDateShortUz(it.work_date))}${it.note ? ' • ' + escapeHtml(it.note) : ''}</div>
              </div>
              <strong class="tabular">${sign}${escapeHtml(P.formatUzs(it.amount_uzs))}</strong>
            </div>
            <div class="flex-between mt-xs">
              ${badge}
              <button type="button" class="btn btn-secondary btn-xs" ${editAttr}>Tahrirlash</button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderAdminAuditJournal() {
    const q = ($('auditSearchInput').value || '').trim().toLowerCase();
    const userMap = new Map(state.users.map((u) => [u.id, u]));

    const list = (state.auditLogs || []).filter((a) => {
      if (!q) return true;
      const targetName = a.target_user_id && userMap.get(a.target_user_id) ? userMap.get(a.target_user_id).full_name : '';
      const hay = `${a.actor_name || ''} ${targetName} ${a.target_table || ''} ${a.action || ''} ${a.reason || ''}`.toLowerCase();
      return hay.includes(q);
    });

    const wrap = $('auditListWrap');
    if (!list.length) {
      wrap.innerHTML = '<div class="card empty-box">Audit yozuvlari topilmadi.</div>';
      return;
    }

    wrap.innerHTML = list
      .map((a) => {
        const targetUser = a.target_user_id ? userMap.get(a.target_user_id) : null;
        return `
          <div class="audit-card">
            <div class="audit-top">
              <span class="audit-actor">
                ${escapeHtml(a.actor_name || 'Admin')}
                <span class="badge badge-blue badge-xs">${escapeHtml(a.action)}</span>
                <span class="badge badge-neutral badge-xs">${escapeHtml(a.target_table)}</span>
              </span>
              <span class="audit-time">${escapeHtml(formatAuditTimestamp(a.created_at))}</span>
            </div>
            <div class="audit-reason">
              ${targetUser ? `<strong>${escapeHtml(targetUser.full_name)}:</strong> ` : ''}${escapeHtml(a.reason || '—')}
            </div>
          </div>
        `;
      })
      .join('');
  }

  function formatMinutesToHhmm(totalMinutes) {
    const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
    const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
    const mm = String(wrapped % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  function formatReminderKindUz(kind) {
    const map = {
      checkin: 'Kelish',
      late_checkin: 'Kechikish',
      checkout: 'Ketish',
      unclosed: 'Ochiq smena',
      admin_test: 'Qo\'lda/Sinov',
    };
    return map[kind] || kind || 'Eslatma';
  }

  // 9E. Admin Sozlamalar
  function renderAdminSettings() {
    const s = state.settings || DEFAULT_SETTINGS;
    const stats = state.reminderStats || null;
    const botHandle = `@${(stats && stats.bot_username) || state.botUsername || 'Qrupni_davomat_bot'}`;
    const remEnabled = s.reminders_enabled !== false;

    $('reminderBotMetaText').textContent = `${botHandle} • ${s.timezone || 'Asia/Tashkent'} (24 soatlik)`;
    const remBadge = $('reminderStatusBadge');
    if (!state.botTokenConfigured) {
      remBadge.textContent = 'Token kiritilmagan';
      remBadge.className = 'badge badge-amber';
    } else if (!remEnabled) {
      remBadge.textContent = 'O\'chirilgan';
      remBadge.className = 'badge badge-neutral';
    } else if (stats && stats.cron_active === false) {
      remBadge.textContent = 'Cron nofaol';
      remBadge.className = 'badge badge-amber';
    } else {
      remBadge.textContent = 'pg_cron Faol';
      remBadge.className = 'badge badge-green';
    }

    if (stats) {
      const unlinkedTxt = stats.unlinked_recipients > 0 ? ` • IDsiz: ${stats.unlinked_recipients}` : '';
      const failedTxt = stats.today_failed > 0 ? ` • Xato: ${stats.today_failed}` : '';
      $('reminderStatsSummary').textContent =
        `Telegram ulangan: ${stats.linked_recipients || 0} ta${unlinkedTxt} • Bugun yuborildi: ${stats.today_sent || 0} ta${failedTxt}`;
    } else {
      const linkedCount = state.users.filter(
        (u) => u.is_active && u.employment_status === 'active' && u.telegram_id && (s.reminder_include_admins || u.role === 'employee')
      ).length;
      $('reminderStatsSummary').textContent = `Telegram ID ulangan qabul qiluvchilar: ${linkedCount} ta`;
    }

    $('remindersEnabledToggle').checked = remEnabled;
    $('reminderCheckinInput').value = s.reminder_checkin_time || '08:50';
    $('reminderCheckoutInput').value = s.reminder_checkout_time || '18:00';
    $('reminderLateEnabledToggle').checked = s.reminder_late_checkin_enabled !== false;
    $('reminderLateCheckinInput').value = s.reminder_late_checkin_time || '09:15';
    $('reminderUnclosedEnabledToggle').checked = s.reminder_unclosed_enabled !== false;
    $('reminderUnclosedInput').value = s.reminder_unclosed_time || '20:30';
    $('reminderIncludeAdminsToggle').checked = Boolean(s.reminder_include_admins);

    const activeDays = new Set(
      (Array.isArray(s.reminder_days) && s.reminder_days.length ? s.reminder_days : [1, 2, 3, 4, 5, 6, 7]).map(Number)
    );
    document.querySelectorAll('#reminderDaysWrap [data-reminder-day]').forEach((btn) => {
      const d = Number(btn.dataset.reminderDay);
      btn.classList.toggle('is-active', activeDays.has(d));
    });

    const logsBox = $('reminderRecentLogsWrap');
    const recentLogs = stats && Array.isArray(stats.recent_logs) ? stats.recent_logs : [];
    if (recentLogs.length) {
      logsBox.hidden = false;
      logsBox.innerHTML =
        `<div class="field-label mb-xs">Oxirgi yuborilgan eslatmalar</div>` +
        recentLogs
          .slice(0, 8)
          .map((item) => {
            const stBadge =
              item.delivery_status === 'sent'
                ? '<span class="badge badge-green badge-xs">Yuborildi</span>'
                : item.delivery_status === 'failed'
                ? '<span class="badge badge-red badge-xs">Xato</span>'
                : '<span class="badge badge-neutral badge-xs">Navbatda</span>';
            const errNote = item.error_detail ? ` • ${escapeHtml(item.error_detail)}` : '';
            return `
              <div class="reminder-log-row">
                <div>
                  <strong>${escapeHtml(item.full_name || 'Xodim')}</strong>
                  <span class="reminder-log-meta"> • ${escapeHtml(formatReminderKindUz(item.reminder_kind))} (${escapeHtml(item.scheduled_time || '—')})${errNote}</span>
                </div>
                ${stBadge}
              </div>
            `;
          })
          .join('');
    } else {
      logsBox.hidden = true;
      logsBox.innerHTML = '';
    }

    $('defaultRateInput').value = state.settings.default_hourly_rate_uzs ?? 25000;
    $('defaultHoursInput').value = state.settings.default_daily_hours ?? 9;
    $('defaultOtMultInput').value = state.settings.default_overtime_multiplier ?? 1.0;

    const botBadge = $('botTokenStatusBadge');
    botBadge.textContent = state.botTokenConfigured ? 'HMAC-SHA256 Faol' : 'Token kiritilmagan';
    botBadge.className = `badge ${state.botTokenConfigured ? 'badge-green' : 'badge-amber'}`;

    const adminIds = Array.isArray(state.settings.admin_telegram_ids) ? state.settings.admin_telegram_ids : [];
    $('adminIdsInput').value = adminIds.join(', ');
    $('autoApproveToggle').checked = Boolean(state.settings.auto_approve_users);

    $('officeNameInput').value = state.settings.office_name || '';
    $('officeLatInput').value = state.settings.office_lat ?? 41.311081;
    $('officeLngInput').value = state.settings.office_lng ?? 69.240562;
    $('officeRadiusInput').value = state.settings.geofence_radius_m ?? 100;
    $('requireGpsToggle').checked = Boolean(state.settings.require_gps);
    $('openOfficeMapLink').href = googleMapsUrl(state.settings.office_lat, state.settings.office_lng);
  }

  // ==========================================================================
  // 10. MODALLAR VA TAHRIRLASH OYNALARI
  // ==========================================================================

  let modalZCounter = 0;

  function syncOpenModalBodyState() {
    const hasOpen = document.querySelectorAll('.modal-backdrop:not([hidden])').length > 0;
    document.documentElement.classList.toggle('has-open-modal', hasOpen);
    document.body.classList.toggle('has-open-modal', hasOpen);
    if (!hasOpen) {
      modalZCounter = 0;
    }
  }

  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.hidden = false;
    el.style.zIndex = String(60 + ++modalZCounter);
    const sheet = el.querySelector('.modal-sheet');
    if (sheet) sheet.scrollTop = 0;
    const body = el.querySelector('.modal-body');
    if (body) body.scrollTop = 0;
    syncOpenModalBodyState();
  }

  function closeModal(id) {
    if (id === 'cameraCaptureModal' || id === 'selfieSubmitModal') {
      hibernateCameraStream();
    }
    if (id === 'empDetailModal') {
      state.inspectingEmployeeId = null;
    }
    if (id === 'timePickerModal') {
      state.timePickerTarget = null;
    }
    const el = $(id);
    if (el) {
      el.hidden = true;
      el.style.zIndex = '';
    }
    syncOpenModalBodyState();
  }

  function formatTime24Mask(raw) {
    const cleaned = String(raw || '').replace(/[^\d:]/g, '');
    if (!cleaned) return '';
    if (cleaned.includes(':')) {
      const parts = cleaned.split(':');
      const hh = parts[0].replace(/\D/g, '').slice(0, 2);
      const mm = parts.slice(1).join('').replace(/\D/g, '').slice(0, 2);
      return `${hh}:${mm}`;
    }
    const digits = cleaned.replace(/\D/g, '').slice(0, 4);
    if (digits.length <= 2) return digits;
    return `${digits.slice(0, 2)}:${digits.slice(2)}`;
  }

  function normalizeTime24h(raw, allowEmpty = true) {
    const s = String(raw || '').trim();
    if (!s) return allowEmpty ? '' : null;

    let hh = NaN;
    let mm = NaN;

    const colonMatch = s.match(/^(\d{1,2}):(\d{1,2})$/);
    if (colonMatch) {
      hh = Number(colonMatch[1]);
      mm = Number(colonMatch[2]);
    } else if (/^\d{1,2}$/.test(s)) {
      hh = Number(s);
      mm = 0;
    } else if (/^\d{3}$/.test(s)) {
      hh = Number(s.slice(0, 1));
      mm = Number(s.slice(1, 3));
    } else if (/^\d{4}$/.test(s)) {
      hh = Number(s.slice(0, 2));
      mm = Number(s.slice(2, 4));
    } else {
      return null;
    }

    if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      return null;
    }
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  function readAndValidateTimeInput(el, { allowEmpty = true, label = 'Vaqt' } = {}) {
    if (!el) return allowEmpty ? '' : null;
    const norm = normalizeTime24h(el.value, allowEmpty);
    if (norm === null) {
      el.classList.add('is-invalid-time');
      el.focus();
      showToast(`${label} 24 soatlik formatda bo'lishi kerak (masalan: 09:00 yoki 18:30)`, 'error');
      return null;
    }
    el.classList.remove('is-invalid-time');
    el.value = norm;
    return norm;
  }

  function updateTimePickerPreview() {
    const hh = String(state.timePickerHour).padStart(2, '0');
    const mm = String(state.timePickerMin).padStart(2, '0');
    $('timePickerPreview').textContent = `${hh}:${mm}`;

    document.querySelectorAll('#timePickerHoursGrid .tp-btn').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.tpHour) === state.timePickerHour);
    });
    document.querySelectorAll('#timePickerMinsGrid .tp-btn').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.tpMin) === state.timePickerMin);
    });
  }

  function renderTimePickerGrids() {
    const hGrid = $('timePickerHoursGrid');
    if (hGrid && !hGrid.childElementCount) {
      let html = '';
      for (let h = 0; h < 24; h++) {
        const lbl = String(h).padStart(2, '0');
        html += `<button type="button" class="tp-btn" data-tp-hour="${h}">${lbl}</button>`;
      }
      hGrid.innerHTML = html;
    }
    const mGrid = $('timePickerMinsGrid');
    if (mGrid && !mGrid.childElementCount) {
      let html = '';
      for (let m = 0; m < 60; m += 5) {
        const lbl = String(m).padStart(2, '0');
        html += `<button type="button" class="tp-btn" data-tp-min="${m}">${lbl}</button>`;
      }
      mGrid.innerHTML = html;
    }
  }

  function openTimePickerModal(targetInput) {
    if (!targetInput) return;
    renderTimePickerGrids();
    state.timePickerTarget = targetInput;

    const current = normalizeTime24h(targetInput.value, false);
    const fallback =
      targetInput.id === 'workEndInput' || targetInput.id === 'editDepartureInput'
        ? state.settings.work_end || '18:00'
        : state.settings.work_start || '09:00';
    const base = current || normalizeTime24h(fallback, false) || '09:00';
    const [hh, mm] = base.split(':').map(Number);
    state.timePickerHour = Number.isInteger(hh) ? hh : 9;
    state.timePickerMin = Number.isInteger(mm) ? mm : 0;

    let titleText = 'Vaqtni tanlang (24 soat)';
    if (targetInput.id) {
      const lbl = document.querySelector(`label[for="${targetInput.id}"]`);
      if (lbl && lbl.textContent) {
        titleText = `${lbl.textContent.replace(/\s*\(24s\)\s*/i, '').trim()} (24 soat)`;
      }
    } else if (targetInput.dataset && targetInput.dataset.batchArr !== undefined) {
      titleText = 'Kelgan vaqt (24 soat)';
    } else if (targetInput.dataset && targetInput.dataset.batchDep !== undefined) {
      titleText = 'Ketgan vaqt (24 soat)';
    }
    $('timePickerModalTitle').textContent = titleText;
    $('timePickerClearBtn').hidden = Boolean(targetInput.required);

    updateTimePickerPreview();
    openModal('timePickerModal');
  }

  function openSelfieInspectModal(logId, preferredKind = 'in') {
    const log = state.logs.find((l) => l.id === logId);
    if (!log) return;

    state.inspectTargetType = 'log';
    state.inspectingLogId = logId;
    state.inspectingExitId = null;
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

  function openExitSelfieInspectModal(exitId, preferredKind = 'in') {
    const ex = state.shiftExits.find((x) => x.id === exitId);
    if (!ex) return;

    state.inspectTargetType = 'exit';
    state.inspectingExitId = exitId;
    state.inspectingLogId = null;
    const hasIn = Boolean(ex.exit_selfie_url);
    const hasOut = Boolean(ex.return_selfie_url);
    if (!hasIn && !hasOut) return;
    state.inspectKind = preferredKind === 'out' && hasOut ? 'out' : hasIn ? 'in' : 'out';

    $('inspectKindTabs').hidden = !(hasIn && hasOut);
    renderSelfieInspectContent();

    const isAdmin = state.me && state.me.role === 'admin' && !state.viewAsEmployee;
    $('inspectAdminControls').hidden = !isAdmin;
    $('inspectModalFooter').hidden = !isAdmin;
    $('rejectReasonInput').value = ex.rejection_reason || '';

    openModal('selfieInspectModal');
  }

  function renderSelfieInspectContent() {
    const isExit = state.inspectTargetType === 'exit';
    const tabIn = document.querySelector('#inspectKindTabs [data-inspect-kind="in"]');
    const tabOut = document.querySelector('#inspectKindTabs [data-inspect-kind="out"]');
    if (tabIn) tabIn.textContent = isExit ? 'Chiqish selfisi' : 'Kelish selfisi';
    if (tabOut) tabOut.textContent = isExit ? 'Qaytish selfisi' : 'Ketish selfisi';

    document.querySelectorAll('#inspectKindTabs .seg-btn').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.inspectKind === state.inspectKind);
    });

    if (isExit) {
      const ex = state.shiftExits.find((x) => x.id === state.inspectingExitId);
      if (!ex) return;
      const u = state.users.find((x) => x.id === ex.user_id) || state.me;
      const isReturn = state.inspectKind === 'out';

      $('selfieInspectTitle').textContent = `${u ? u.full_name : 'Xodim'} — ${isReturn ? 'Qaytish' : 'Chiqish'} selfisi`;
      $('inspectSelfieImg').src = isReturn ? ex.return_selfie_url : ex.exit_selfie_url;

      const time = isReturn ? ex.return_time : ex.exit_time;
      const dist = isReturn ? ex.return_distance_meters : ex.exit_distance_meters;
      const lat = isReturn ? ex.return_lat : ex.exit_lat;
      const lng = isReturn ? ex.return_lng : ex.exit_lng;

      $('inspectMetaContent').innerHTML = `
        <div class="badge-row">
          <span class="badge badge-neutral tabular">${escapeHtml(formatDateShortUz(ex.work_date))} • ${escapeHtml(time || '—')}</span>
          ${renderVerificationBadgeHtml(ex.status)}
          ${renderDistanceBadgeHtml(dist, lat, lng)}
          ${ex.reason ? `<span class="badge badge-blue">${escapeHtml(ex.reason)}</span>` : ''}
        </div>
      `;
      return;
    }

    const log = state.logs.find((l) => l.id === state.inspectingLogId);
    if (!log) return;
    const u = state.users.find((x) => x.id === log.user_id) || state.me;
    const isOut = state.inspectKind === 'out';

    $('selfieInspectTitle').textContent = `${u ? u.full_name : 'Xodim'} — ${isOut ? 'Ketish' : 'Kelish'} selfisi`;
    $('inspectSelfieImg').src = isOut ? log.check_out_selfie_url : log.check_in_selfie_url;

    const time = isOut ? log.departure_time : log.arrival_time;
    const dist = isOut ? log.check_out_distance_meters : log.distance_meters;
    const lat = isOut ? log.check_out_lat : log.lat;
    const lng = isOut ? log.check_out_lng : log.lng;

    $('inspectMetaContent').innerHTML = `
      <div class="badge-row">
        <span class="badge badge-neutral tabular">${escapeHtml(formatDateShortUz(log.work_date))} • ${escapeHtml(time || '—')}</span>
        ${renderVerificationBadgeHtml(log.verification_status)}
        ${renderDistanceBadgeHtml(dist, lat, lng)}
      </div>
    `;
  }

  function openLogEditModal(logId = null, presetUserId = null, presetDate = null) {
    populateEmployeeSelects();
    const log = logId ? state.logs.find((l) => l.id === logId) : null;
    state.editingLogId = log ? log.id : null;

    const uid = log ? log.user_id : presetUserId || ($('editLogUserSelect').options[0] && $('editLogUserSelect').options[0].value);
    const emp = state.users.find((u) => u.id === uid);
    const date = log ? log.work_date : presetDate || state.dailyDate || state.serverDate;

    $('logEditTitle').textContent = log ? 'Smena qaydini tahrirlash' : 'Smena qaydini kiritish';
    if (uid) $('editLogUserSelect').value = uid;
    $('editLogDateInput').value = date;
    $('editLogStatusSelect').value = log ? log.status : 'Ishda';
    $('editArrivalInput').value = log ? log.arrival_time : state.settings.work_start;
    $('editDepartureInput').value = log ? log.departure_time : state.settings.work_end;

    $('editHourlySnapInput').value = log
      ? log.hourly_rate_snapshot
      : emp
      ? emp.hourly_rate_uzs
      : state.settings.default_hourly_rate_uzs;
    $('editStdHoursSnapInput').value = log
      ? log.standard_hours_snapshot
      : emp
      ? emp.standard_daily_hours
      : state.settings.default_daily_hours;
    $('editOtMultSnapInput').value = log
      ? log.overtime_multiplier_snapshot
      : emp
      ? emp.overtime_multiplier
      : state.settings.default_overtime_multiplier;
    $('editOtApprovedToggle').checked = log ? Boolean(log.overtime_approved) : true;

    $('editLogNoteInput').value = log ? log.note || '' : '';
    $('editLogAuditReasonInput').value = '';
    $('deleteLogBtn').hidden = !log;

    updateLogEditCalcHints();
    openModal('logEditModal');
  }

  function updateLogEditCalcHints() {
    const isWork = $('editLogStatusSelect').value === 'Ishda';
    $('editLogTimesSection').hidden = !isWork;
    if (!isWork) return;

    const m = computeTimingMetrics(
      'Ishda',
      $('editArrivalInput').value,
      $('editDepartureInput').value,
      state.settings.work_start,
      state.settings.work_end
    );
    $('editArrivalCalcHint').textContent = m.arrival_time
      ? m.late_minutes > 0
        ? `Kech qoldi: +${m.late_minutes} daq`
        : m.early_arrival_minutes > 0
        ? `Erta keldi: ${m.early_arrival_minutes} daq`
        : 'Vaqtida (0 daq)'
      : `Reja: ${state.settings.work_start}`;

    $('editDepartureCalcHint').textContent = m.departure_time
      ? m.early_minutes > 0
        ? `Erta ketdi: -${m.early_minutes} daq`
        : m.late_departure_minutes > 0
        ? `Kech ketdi: +${m.late_departure_minutes} daq`
        : 'Vaqtida'
      : 'Bo\'sh qolsa ochiq smena hisoblanadi';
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
              <div class="time-24h-wrap">
                <input type="text" class="form-input tabular" inputmode="numeric" maxlength="5" placeholder="09:00" pattern="^([01][0-9]|2[0-3]):[0-5][0-9]$" autocomplete="off" spellcheck="false" data-batch-arr data-time-24h value="${escapeHtml(arr)}" aria-label="Kelgan vaqt (24 soatlik)" style="min-height: 35px; padding: 5px 32px 5px 8px;">
                <button type="button" class="time-24h-btn" data-open-time-picker-rel="prev" title="24 soatlik vaqt tanlash" aria-label="Kelgan vaqtni tanlash">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9"></circle>
                    <path d="M12 7v5l3 2"></path>
                  </svg>
                </button>
              </div>
              <div class="time-24h-wrap">
                <input type="text" class="form-input tabular" inputmode="numeric" maxlength="5" placeholder="18:00" pattern="^([01][0-9]|2[0-3]):[0-5][0-9]$" autocomplete="off" spellcheck="false" data-batch-dep data-time-24h value="${escapeHtml(dep)}" aria-label="Ketgan vaqt (24 soatlik)" style="min-height: 35px; padding: 5px 32px 5px 8px;">
                <button type="button" class="time-24h-btn" data-open-time-picker-rel="prev" title="24 soatlik vaqt tanlash" aria-label="Ketgan vaqtni tanlash">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9"></circle>
                    <path d="M12 7v5l3 2"></path>
                  </svg>
                </button>
              </div>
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

    $('userEditTitle').textContent = u ? `${u.full_name} — HR va Maosh kartasi` : 'Yangi xodim qo\'shish';
    $('userFullNameInput').value = u ? u.full_name : '';
    $('userPositionInput').value = u ? u.position_title || 'Xodim' : 'Xodim';
    $('userPhoneInput').value = u ? u.phone || '' : '';
    $('userHireDateInput').value = u && u.hire_date ? u.hire_date : '';
    $('userHourlyRateInput').value = u ? u.hourly_rate_uzs ?? 25000 : state.settings.default_hourly_rate_uzs ?? 25000;
    $('userDailyHoursInput').value = u ? u.standard_daily_hours ?? 9 : state.settings.default_daily_hours ?? 9;
    $('userOtMultInput').value = u ? u.overtime_multiplier ?? 1.0 : state.settings.default_overtime_multiplier ?? 1.0;
    $('userEmpStatusSelect').value = u && (u.employment_status === 'inactive' || !u.is_active) ? 'inactive' : 'active';
    $('userPaymentNotesInput').value = u ? u.payment_notes || '' : '';
    $('userEmergencyInput').value = u ? u.emergency_contact || '' : '';
    $('userRoleSelect').value = u ? u.role : 'employee';
    $('userTelegramIdInput').value = u && u.telegram_id ? String(u.telegram_id) : '';
    $('userUsernameInput').value = u && u.telegram_username ? u.telegram_username : '';
    $('userNewPinInput').value = '';
    $('userPinStatusHint').textContent =
      u && u.has_pin ? 'PIN o\'rnatilgan. Yangilash uchun kiriting.' : 'Hozircha veb-PIN o\'rnatilmagan.';
    $('userHrNotesInput').value = u ? u.hr_notes || '' : '';
    $('userAuditReasonInput').value = '';

    $('deleteUserBtn').hidden = !u || (state.me && u.id === state.me.id);
    openModal('userEditModal');
  }

  function openShiftExitModal(exitId = null, presetUserId = null, presetDate = null) {
    populateEmployeeSelects();
    const ex = exitId ? state.shiftExits.find((x) => x.id === exitId) : null;
    state.editingExitId = ex ? ex.id : null;

    $('shiftExitModalTitle').textContent = ex ? 'Vaqtinchalik chiqishni tahrirlash' : 'Vaqtinchalik chiqish qo\'shish';
    if (ex) $('exitUserSelect').value = ex.user_id;
    else if (presetUserId) $('exitUserSelect').value = presetUserId;

    $('exitDateInput').value = ex ? ex.work_date : presetDate || state.dailyDate || state.serverDate;
    $('exitStartTimeInput').value = ex ? ex.exit_time : '13:00';
    $('exitReturnTimeInput').value = ex ? ex.return_time || '' : '14:00';
    $('exitReasonInput').value = ex ? ex.reason || '' : '';
    $('exitStatusSelect').value = ex ? ex.status || 'approved' : 'approved';
    $('exitIsPaidToggle').checked = ex ? Boolean(ex.is_paid) : false;
    $('deleteShiftExitBtn').hidden = !ex;

    openModal('shiftExitModal');
  }

  function openTaskRewardModal(rewardId = null, presetUserId = null, presetDate = null) {
    populateEmployeeSelects();
    const r = rewardId ? state.taskRewards.find((x) => x.id === rewardId) : null;
    state.editingRewardId = r ? r.id : null;

    $('taskRewardModalTitle').textContent = r ? 'Vazifa mukofotini tahrirlash' : 'Qo\'shimcha vazifa mukofoti';
    if (r) $('rewardUserSelect').value = r.user_id;
    else if (presetUserId) $('rewardUserSelect').value = presetUserId;

    $('rewardDateInput').value = r ? r.work_date : presetDate || state.dailyDate || state.serverDate;
    $('rewardTitleInput').value = r ? r.task_title : '';
    $('rewardAmountInput').value = r ? r.amount_uzs : '';
    $('rewardNoteInput').value = r ? r.note || '' : '';
    $('deleteTaskRewardBtn').hidden = !r;

    openModal('taskRewardModal');
  }

  function openAdjustmentModal(adjId = null, presetUserId = null, presetKind = 'penalty', presetDate = null) {
    populateEmployeeSelects();
    const a = adjId ? state.payrollAdjustments.find((x) => x.id === adjId) : null;
    state.editingAdjustmentId = a ? a.id : null;

    $('adjustmentModalTitle').textContent = a ? 'Bonus / Jarimani tahrirlash' : 'Bonus yoki Jarima qo\'shish';
    if (a) $('adjUserSelect').value = a.user_id;
    else if (presetUserId) $('adjUserSelect').value = presetUserId;

    $('adjDateInput').value = a ? a.work_date : presetDate || state.dailyDate || state.serverDate;
    $('adjKindSelect').value = a ? a.kind : presetKind;
    $('adjAmountInput').value = a ? a.amount_uzs : '';
    $('adjTitleInput').value = a ? a.title : '';
    $('adjNoteInput').value = a ? a.note || '' : '';
    $('deleteAdjustmentBtn').hidden = !a;

    openModal('adjustmentModal');
  }

  function openEmpDetailModal(userId) {
    state.inspectingEmployeeId = userId;
    renderEmpDetailModalContent(userId);
    openModal('empDetailModal');
  }

  function renderEmpDetailModalContent(userId) {
    const u = state.users.find((x) => x.id === userId);
    if (!u) return;

    const fromDate = $('reportFromInput').value || startOfMonthISO(state.serverDate);
    const toDate = $('reportToInput').value || endOfMonthISO(state.serverDate);
    const periodInfo = getPeriodStatusForRange(fromDate, toDate);
    const isLocked = periodInfo.status !== 'OPEN';

    $('empDetailModalTitle').textContent = `${u.full_name} — Oylik va HR varaqasi`;

    const summary = P.computeEmployeePayroll({
      user: u,
      logs: state.logs,
      exits: state.shiftExits,
      rewards: state.taskRewards,
      adjustments: state.payrollAdjustments,
      fromDate,
      toDate,
      settings: state.settings,
    });

    const { heroHtml, ledgerHtml } = buildPayrollLedgerHtml(summary, { isAdmin: true, isLocked });

    const shiftsRowsHtml = summary.dailyRows.length
      ? summary.dailyRows
          .map(({ log, exits, calc }) => {
            const exSummary = exits.length
              ? exits
                  .map(
                    (e) =>
                      `${e.exit_time}–${e.return_time || '...'} (${e.is_paid && e.status === 'approved' ? 'ruxsat' : `-${e.duration_minutes}d`})`
                  )
                  .join(', ')
              : '—';
            return `
              <tr>
                <td>${escapeHtml(formatDateShortUz(log.work_date))}</td>
                <td>${escapeHtml(log.arrival_time || '—')}–${escapeHtml(log.departure_time || '—')}</td>
                <td>${escapeHtml(exSummary)}</td>
                <td>${calc.isOpenShift ? 'Ochiq' : `${P.formatHoursDecimal(calc.regularMinutes)}s + ${P.formatHoursDecimal(calc.overtimeMinutes)}s`}</td>
                <td><strong>${calc.isOpenShift ? '—' : escapeHtml(P.formatUzs(calc.totalShiftPayUzs, false))}</strong></td>
                <td>${!isLocked ? `<button type="button" class="text-btn" data-edit-log="${escapeHtml(log.id)}">✎</button>` : ''}</td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="6">Ushbu davrda smenalar kiritilmagan</td></tr>';

    $('empDetailModalBody').innerHTML = `
      <div class="flex-between mb-sm">
        <span class="badge badge-neutral tabular">${escapeHtml(formatDateShortUz(fromDate))} — ${escapeHtml(formatDateShortUz(toDate))}</span>
        ${renderPeriodBadgeHtml(periodInfo.status)}
      </div>

      ${heroHtml}

      ${
        !isLocked
          ? `<div class="toolbar-wrap mb-sm" style="margin-top:0; padding-top:0; border-top:none;">
              <button type="button" class="btn btn-soft btn-xs" data-add-reward-user="${escapeHtml(u.id)}">+ Vazifa mukofoti</button>
              <button type="button" class="btn btn-soft btn-xs" data-add-adj-user="${escapeHtml(u.id)}" data-add-adj-kind="bonus">+ Bonus</button>
              <button type="button" class="btn btn-soft btn-xs" data-add-adj-user="${escapeHtml(u.id)}" data-add-adj-kind="penalty">+ Jarima</button>
              <button type="button" class="btn btn-soft btn-xs" data-add-exit-user="${escapeHtml(u.id)}">+ Vaqtincha chiqish</button>
            </div>`
          : ''
      }

      ${ledgerHtml}

      <h4 class="section-title mt-md mb-xs">Kunlik smenalar (${summary.dailyRows.length})</h4>
      <div class="table-scroll mb-md">
        <table class="data-table">
          <thead>
            <tr>
              <th>Sana</th>
              <th>Vaqt</th>
              <th>Chiqishlar</th>
              <th>Me'yor + OT</th>
              <th>UZS</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${shiftsRowsHtml}</tbody>
        </table>
      </div>

      <h4 class="section-title mb-xs">HR ma'lumotlari</h4>
      <div class="hr-grid">${buildHrGridHtml(u, true)}</div>
    `;
  }

  function openProfileModal() {
    if (!state.me) return;
    $('myProfileTgId').textContent = state.me.telegram_id ? String(state.me.telegram_id) : 'Bog\'lanmagan';
    $('myProfileNameRole').textContent = `${state.me.full_name} • ${state.me.position_title || 'Xodim'}`;

    const needCurrentPin = Boolean(state.me.has_pin && state.authMethod === 'telegram_pin');
    $('currentPinGroup').hidden = !needCurrentPin;
    $('ownCurrentPinInput').value = '';
    $('ownNewPinInput').value = '';
    $('ownPinStatusText').textContent = state.me.has_pin
      ? 'Profilingizda veb-kirish PIN-paroli faol. Istalgan vaqt yangilashingiz mumkin.'
      : 'PIN o\'rnatsangiz, kompyuter brauzeridan Telegram ID + PIN bilan ham kira olasiz.';

    openModal('profileModal');
  }

  // ==========================================================================
  // 11. EVENT LISTENERLARNI ULASH
  // ==========================================================================

  function bindEventListeners() {
    $('themeToggleBtn').addEventListener('click', toggleTheme);

    document.addEventListener('focusin', (e) => {
      const target = /** @type {any} */ (e.target);
      if (!target || typeof target.matches !== 'function') return;
      if (!target.matches('input, select, textarea')) return;
      const body = target.closest ? target.closest('.modal-body') : null;
      if (!body) return;
      const sheet = target.closest('.modal-sheet');
      if (sheet) sheet.scrollTop = 0;
      setTimeout(() => {
        if (sheet) sheet.scrollTop = 0;
        if (typeof target.scrollIntoView === 'function') {
          try {
            target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          } catch (_) {
            target.scrollIntoView(false);
          }
        }
      }, 80);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const openModals = Array.from(document.querySelectorAll('.modal-backdrop:not([hidden])'));
      if (!openModals.length) return;
      let topModal = /** @type {any} */ (openModals[0]);
      let topZ = Number(topModal.style && topModal.style.zIndex) || 0;
      for (const m of openModals.slice(1)) {
        const el = /** @type {any} */ (m);
        const z = Number(el.style && el.style.zIndex) || 0;
        if (z >= topZ) {
          topZ = z;
          topModal = el;
        }
      }
      if (topModal && topModal.id) {
        closeModal(topModal.id);
      }
    });

    document.addEventListener('input', (e) => {
      const target = /** @type {any} */ (e.target);
      if (!target || typeof target.matches !== 'function' || !target.matches('[data-time-24h]')) return;
      const masked = formatTime24Mask(target.value);
      if (target.value !== masked) target.value = masked;
      if (target.classList) target.classList.remove('is-invalid-time');
      if (target.id === 'editArrivalInput' || target.id === 'editDepartureInput') {
        updateLogEditCalcHints();
      }
    });

    document.addEventListener('focusout', (e) => {
      const target = /** @type {any} */ (e.target);
      if (!target || typeof target.matches !== 'function' || !target.matches('[data-time-24h]')) return;
      const norm = normalizeTime24h(target.value, true);
      if (norm !== null) {
        target.value = norm;
        if (target.classList) target.classList.remove('is-invalid-time');
        if (target.id === 'editArrivalInput' || target.id === 'editDepartureInput') {
          updateLogEditCalcHints();
        }
      } else if (target.value.trim()) {
        if (target.classList) target.classList.add('is-invalid-time');
      }
    });

    $('timePickerHoursGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tp-hour]');
      if (!btn) return;
      state.timePickerHour = Number(btn.dataset.tpHour);
      updateTimePickerPreview();
    });

    $('timePickerMinsGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tp-min]');
      if (!btn) return;
      state.timePickerMin = Number(btn.dataset.tpMin);
      updateTimePickerPreview();
    });

    $('timePickerMinMinusBtn').addEventListener('click', () => {
      state.timePickerMin = (state.timePickerMin + 59) % 60;
      updateTimePickerPreview();
    });

    $('timePickerMinPlusBtn').addEventListener('click', () => {
      state.timePickerMin = (state.timePickerMin + 1) % 60;
      updateTimePickerPreview();
    });

    $('timePickerClearBtn').addEventListener('click', () => {
      const target = state.timePickerTarget;
      if (target) {
        target.value = '';
        target.classList.remove('is-invalid-time');
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
      }
      closeModal('timePickerModal');
    });

    $('timePickerApplyBtn').addEventListener('click', () => {
      const target = state.timePickerTarget;
      if (target) {
        const hh = String(state.timePickerHour).padStart(2, '0');
        const mm = String(state.timePickerMin).padStart(2, '0');
        target.value = `${hh}:${mm}`;
        target.classList.remove('is-invalid-time');
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
      }
      closeModal('timePickerModal');
    });

    document.addEventListener('click', async (e) => {
      const tpBtn = e.target.closest('[data-open-time-picker]');
      if (tpBtn) {
        const targetEl = $(tpBtn.dataset.openTimePicker);
        if (targetEl) openTimePickerModal(targetEl);
        return;
      }
      const tpRelBtn = e.target.closest('[data-open-time-picker-rel]');
      if (tpRelBtn) {
        const prev = tpRelBtn.previousElementSibling;
        if (prev && typeof prev.matches === 'function' && prev.matches('[data-time-24h]')) {
          openTimePickerModal(prev);
        }
        return;
      }
      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.dataset.closeModal);
        return;
      }
      if (e.target.classList.contains('modal-backdrop')) {
        closeModal(e.target.id);
        return;
      }

      // Delegated action buttons across cards, tables, and inspector
      const selfieBtn = e.target.closest('[data-open-selfie]');
      if (selfieBtn) {
        openSelfieInspectModal(selfieBtn.dataset.openSelfie, selfieBtn.dataset.selfieKind || 'in');
        return;
      }

      const exitSelfieBtn = e.target.closest('[data-open-exit-selfie]');
      if (exitSelfieBtn) {
        openExitSelfieInspectModal(exitSelfieBtn.dataset.openExitSelfie, exitSelfieBtn.dataset.selfieKind || 'in');
        return;
      }

      const quickVerifyBtn = e.target.closest('[data-quick-verify]');
      if (quickVerifyBtn) {
        try {
          await state.adapter.verifySelfie(state.sessionToken, quickVerifyBtn.dataset.logId, quickVerifyBtn.dataset.quickVerify, '');
          await refreshWorkspaceData();
          showToast('Selfi tasdiqlandi!', 'success');
        } catch (err) {
          showToast(err.message || 'Xatolik', 'error');
        }
        return;
      }

      const quickVerifyExitBtn = e.target.closest('[data-quick-verify-exit]');
      if (quickVerifyExitBtn) {
        try {
          await state.adapter.verifyExitSelfie(
            state.sessionToken,
            quickVerifyExitBtn.dataset.exitId,
            quickVerifyExitBtn.dataset.quickVerifyExit,
            ''
          );
          await refreshWorkspaceData();
          showToast('Chiqish/qaytish selfisi tasdiqlandi!', 'success');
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
          });
          await refreshWorkspaceData();
          showToast('Saqlandi!', 'success');
        } catch (err) {
          showToast(err.message || 'Xatolik', 'error');
        }
        return;
      }

      const editDailyUserBtn = e.target.closest('[data-edit-daily-user]');
      if (editDailyUserBtn) {
        openLogEditModal(null, editDailyUserBtn.dataset.editDailyUser, state.dailyDate || state.serverDate);
        return;
      }

      const editLogBtn = e.target.closest('[data-edit-log]');
      if (editLogBtn) {
        openLogEditModal(editLogBtn.dataset.editLog);
        return;
      }

      const editUserBtn = e.target.closest('[data-edit-user]');
      if (editUserBtn) {
        openUserEditModal(editUserBtn.dataset.editUser);
        return;
      }

      const empDetailBtn = e.target.closest('[data-open-emp-detail]');
      if (empDetailBtn) {
        openEmpDetailModal(empDetailBtn.dataset.openEmpDetail);
        return;
      }

      const addExitBtn = e.target.closest('[data-add-exit-user]');
      if (addExitBtn) {
        openShiftExitModal(null, addExitBtn.dataset.addExitUser, addExitBtn.dataset.addExitDate || state.dailyDate || state.serverDate);
        return;
      }

      const editExitBtn = e.target.closest('[data-edit-exit]');
      if (editExitBtn) {
        openShiftExitModal(editExitBtn.dataset.editExit);
        return;
      }

      const addRewardBtn = e.target.closest('[data-add-reward-user]');
      if (addRewardBtn) {
        openTaskRewardModal(null, addRewardBtn.dataset.addRewardUser, state.dailyDate || state.serverDate);
        return;
      }

      const editRewardBtn = e.target.closest('[data-edit-reward]');
      if (editRewardBtn) {
        openTaskRewardModal(editRewardBtn.dataset.editReward);
        return;
      }

      const addAdjBtn = e.target.closest('[data-add-adj-user]');
      if (addAdjBtn) {
        openAdjustmentModal(null, addAdjBtn.dataset.addAdjUser, addAdjBtn.dataset.addAdjKind || 'penalty', state.dailyDate || state.serverDate);
        return;
      }

      const editAdjBtn = e.target.closest('[data-edit-adj]');
      if (editAdjBtn) {
        openAdjustmentModal(editAdjBtn.dataset.editAdj);
        return;
      }

      const inviteBtn = e.target.closest('[data-gen-invite]');
      if (inviteBtn) {
        try {
          const res = await state.adapter.generateInviteCode(state.sessionToken, inviteBtn.dataset.genInvite);
          const u = res.user || state.users.find((x) => x.id === inviteBtn.dataset.genInvite);
          state.inviteModalData = { code: res.invite_code, name: u ? u.full_name : 'Xodim' };
          $('inviteCodeEmployeeLabel').textContent = `${state.inviteModalData.name} uchun 6-xonali bog'lash kodi (48 soat amal qiladi):`;
          $('inviteCodeDisplay').textContent = `${res.invite_code.slice(0, 3)} ${res.invite_code.slice(3)}`;
          openModal('inviteCodeModal');
          await refreshWorkspaceData({ silent: true });
        } catch (err) {
          showToast(err.message || 'Kod yaratishda xatolik', 'error');
        }
        return;
      }

      const resolveBtn = e.target.closest('[data-resolve-pending]');
      if (resolveBtn) {
        const pendingId = resolveBtn.dataset.resolvePending;
        const action = resolveBtn.dataset.resolveAction;
        let targetId = null;
        if (action === 'merge_into') {
          const sel = document.querySelector(`[data-merge-select="${pendingId}"]`);
          targetId = sel ? sel.value : null;
        }
        try {
          await state.adapter.resolvePending(state.sessionToken, pendingId, action, targetId);
          await refreshWorkspaceData();
          showToast('So\'rov ko\'rib chiqildi!', 'success');
        } catch (err) {
          showToast(err.message || 'Xatolik', 'error');
        }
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
    $('empOpenPinModalBtn').addEventListener('click', openProfileModal);

    $('saveScheduleBtn').addEventListener('click', async () => {
      const workStart = readAndValidateTimeInput($('workStartInput'), { allowEmpty: false, label: 'Kelish vaqti' });
      if (workStart === null) return;
      const workEnd = readAndValidateTimeInput($('workEndInput'), { allowEmpty: false, label: 'Ketish vaqti' });
      if (workEnd === null) return;
      try {
        await state.adapter.saveSettings(state.sessionToken, {
          work_start: workStart,
          work_end: workEnd,
          audit_reason: 'Ish boshlanish/tugash vaqti yangilandi',
        });
        await refreshWorkspaceData();
        showToast('Ish vaqti saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Demo banner
    $('exitDemoBtn').addEventListener('click', () => {
      if (window.location.search.includes('demo=1')) {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('demo');
        window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search);
      }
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

    // Supabase setup & Auth
    $('browserSupabaseForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = $('setupConnectError');
      errBox.hidden = true;
      const url = normalizeSupabaseUrl($('setupSupabaseUrlInput').value);
      const key = $('setupSupabaseKeyInput').value.trim();
      if (!/^https?:\/\/.+/i.test(url)) {
        errBox.textContent = 'Supabase Project URL manzilini to\'g\'ri kiriting.';
        errBox.hidden = false;
        return;
      }
      if (/^sb_secret_/i.test(key)) {
        errBox.textContent = 'DIQQAT: sb_secret_ kalitini brauzerga kiritmang! Publishable kalitdan foydalaning.';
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
        showToast('Administrator faollashtirildi!', 'success');
      } catch (err) {
        errBox.textContent = err.message || 'Server xatosi';
        errBox.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Administrator sifatida faollashtirish';
      }
    });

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
      try {
        const res = await state.adapter.authTelegramPin(tgId, pin);
        if (!res.ok) {
          showAuthLoginError(res.error || 'Kirishda xatolik.');
          return;
        }
        await finalizeAuthenticatedSession(res, 'telegram_pin');
        showToast(`Xush kelibsiz, ${state.me.full_name}!`, 'success');
      } catch (err) {
        showAuthLoginError(err.message || 'Server bilan bog\'lanib bo\'lmadi.');
      } finally {
        btn.disabled = false;
      }
    });

    $('authCodeForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('authLoginErrorBox').hidden = true;
      const inviteCode = $('claimCodeInput').value.replace(/\D/g, '');
      const tgId = $('claimTgIdInput').value.trim();
      const pin = $('claimPinInput').value.trim();
      if (inviteCode.length !== 6 || !/^\d+$/.test(tgId)) {
        showAuthLoginError('6-xonali kod va Telegram ID raqamini to\'g\'ri kiriting.');
        return;
      }
      const btn = $('claimCodeSubmitBtn');
      btn.disabled = true;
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
        openPendingApprovalScreen({ telegram_id: tgId, full_name: fullName, username });
        showToast('So\'rov administratorga yuborildi!', 'success');
      } catch (err) {
        showAuthLoginError(err.message || 'Server xatosi.');
      } finally {
        btn.disabled = false;
      }
    });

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

    // Employee Bottom Nav & Actions
    $('employeeBottomNav').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-emp-tab]');
      if (!tab) return;
      const targetId = tab.dataset.empTab;
      document.querySelectorAll('#employeeBottomNav .nav-tab').forEach((b) => b.classList.toggle('is-active', b === tab));
      document.querySelectorAll('#employeeWorkspace .tab-panel').forEach((p) => p.classList.toggle('is-active', p.id === targetId));
    });

    $('empCheckInCard').addEventListener('click', () => {
      if (!$('empCheckInCard').disabled) openLiveCameraModal('check_in');
    });
    $('empCheckOutCard').addEventListener('click', () => {
      if (!$('empCheckOutCard').disabled) openLiveCameraModal('check_out');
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
      if (document.hidden) {
        hibernateCameraStream();
      } else if (!$('cameraCaptureModal').hidden && state.cameraAction) {
        openLiveCameraModal(state.cameraAction);
      }
    });

    // Employee Mid-Shift Exits (Jonli old kamera selfi bilan tasdiqlash)
    $('empStartExitBtn').addEventListener('click', () => {
      const reason = $('empExitReasonInput').value.trim();
      if (reason.length < 2) {
        $('empExitReasonInput').focus();
        showToast('Avval chiqish sababini kiriting, so\'ng selfi oling', 'error');
        return;
      }
      state.pendingExitReason = reason;
      openLiveCameraModal('start_exit');
    });

    $('empEndExitBtn').addEventListener('click', () => {
      openLiveCameraModal('end_exit');
    });

    // Employee Payroll Period Selector
    $('empPeriodChips').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-emp-period]');
      if (!btn) return;
      const mode = btn.dataset.empPeriod;
      state.empPeriodMode = mode;
      document.querySelectorAll('#empPeriodChips .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      $('empCustomDatesWrap').hidden = mode !== 'custom';

      if (mode === 'current_month') {
        state.empFromDate = startOfMonthISO(state.serverDate);
        state.empToDate = endOfMonthISO(state.serverDate);
      } else if (mode === 'prev_month') {
        const prev = prevMonthRangeISO(state.serverDate);
        state.empFromDate = prev.start;
        state.empToDate = prev.end;
      }
      $('empFromDateInput').value = state.empFromDate;
      $('empToDateInput').value = state.empToDate;
      await refreshWorkspaceData();
    });

    ['empFromDateInput', 'empToDateInput'].forEach((id) => {
      $(id).addEventListener('change', async () => {
        state.empFromDate = $('empFromDateInput').value;
        state.empToDate = $('empToDateInput').value;
        await refreshWorkspaceData();
      });
    });

    $('empRefreshBtn').addEventListener('click', async () => {
      await refreshWorkspaceData();
      showToast('Ma\'lumotlar yangilandi', 'success');
    });

    // Admin Bottom Nav
    $('adminBottomNav').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-admin-tab]');
      if (!tab) return;
      const targetId = tab.dataset.adminTab;
      document.querySelectorAll('#adminBottomNav .nav-tab').forEach((b) => b.classList.toggle('is-active', b === tab));
      document.querySelectorAll('#adminWorkspace .tab-panel').forEach((p) => p.classList.toggle('is-active', p.id === targetId));
    });

    // Admin Daily Controls
    $('prevDateBtn').addEventListener('click', async () => {
      state.dailyDate = shiftDateISO(state.dailyDate || state.serverDate, -1);
      await refreshWorkspaceData();
    });
    $('nextDateBtn').addEventListener('click', async () => {
      state.dailyDate = shiftDateISO(state.dailyDate || state.serverDate, 1);
      await refreshWorkspaceData();
    });
    $('todayDateBtn').addEventListener('click', async () => {
      state.dailyDate = state.serverDate;
      await refreshWorkspaceData();
    });
    $('dailyDateInput').addEventListener('change', async (e) => {
      if (e.target.value) {
        state.dailyDate = e.target.value;
        await refreshWorkspaceData();
      }
    });
    $('dailyFilterChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-daily-filter]');
      if (!btn) return;
      state.dailyFilter = btn.dataset.dailyFilter;
      document.querySelectorAll('#dailyFilterChips .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderAdminDaily();
    });

    $('openBatchModalBtn').addEventListener('click', openBatchModal);
    $('dailyAddRewardBtn').addEventListener('click', () => openTaskRewardModal(null, null, state.dailyDate || state.serverDate));
    $('dailyAddAdjBtn').addEventListener('click', () => openAdjustmentModal(null, null, 'penalty', state.dailyDate || state.serverDate));
    $('dailyCopySummaryBtn').addEventListener('click', () => {
      copyToClipboard(buildDailySummaryText(state.dailyDate || state.serverDate), 'Kunlik hisobot nusxalandi!');
    });
    $('dailyMarkAbsentBtn').addEventListener('click', async () => {
      const date = state.dailyDate || state.serverDate;
      const marked = new Set(state.logs.filter((l) => l.work_date === date).map((l) => l.user_id));
      const unmarked = getActiveApprovedTeam().filter((u) => !marked.has(u.id));
      if (!unmarked.length) {
        showToast('Barcha xodimlar allaqachon belgilangan', 'info');
        return;
      }
      try {
        await state.adapter.batchUpsertLogs(
          state.sessionToken,
          unmarked.map((u) => ({ user_id: u.id, work_date: date, status: 'Sababsiz kelmadi' }))
        );
        await refreshWorkspaceData();
        showToast(`${unmarked.length} xodim "Sababsiz kelmadi" deb belgilandi`, 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Admin Payroll Controls & Period Lock
    $('reportViewCardBtn').addEventListener('click', () => {
      state.reportView = 'card';
      $('reportViewCardBtn').classList.add('is-active');
      $('reportViewTableBtn').classList.remove('is-active');
      renderAdminPayroll();
    });
    $('reportViewTableBtn').addEventListener('click', () => {
      state.reportView = 'table';
      $('reportViewTableBtn').classList.add('is-active');
      $('reportViewCardBtn').classList.remove('is-active');
      renderAdminPayroll();
    });

    $('reportRangeChips').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-report-range]');
      if (!btn) return;
      const range = btn.dataset.reportRange;
      state.reportRange = range;
      document.querySelectorAll('#reportRangeChips .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));

      if (range === 'current_month') {
        $('reportFromInput').value = startOfMonthISO(state.serverDate);
        $('reportToInput').value = endOfMonthISO(state.serverDate);
      } else if (range === 'prev_month') {
        const prev = prevMonthRangeISO(state.serverDate);
        $('reportFromInput').value = prev.start;
        $('reportToInput').value = prev.end;
      } else if (range === 'week') {
        $('reportFromInput').value = shiftDateISO(state.serverDate, -6);
        $('reportToInput').value = state.serverDate;
      }
      await refreshWorkspaceData();
    });

    ['reportFromInput', 'reportToInput', 'reportUserSelect'].forEach((id) => {
      $(id).addEventListener('change', async () => {
        await refreshWorkspaceData();
      });
    });

    const handlePeriodStatusChange = async (targetStatus) => {
      const { fromDate, toDate, company } = getAdminPayrollData();
      const key = String(fromDate || state.serverDate).slice(0, 7);
      try {
        await state.adapter.setPeriodStatus(
          state.sessionToken,
          key,
          targetStatus,
          `Admin tomonidan ${targetStatus} holatiga o'tkazildi`,
          company.totals
        );
        await refreshWorkspaceData();
        showToast(`Hisob davri (${key}) holati: ${targetStatus}`, 'success');
      } catch (err) {
        showToast(err.message || 'Davr holatini o\'zgartirishda xatolik', 'error');
      }
    };

    $('lockPeriodBtn').addEventListener('click', () => handlePeriodStatusChange('LOCKED'));
    $('markPaidPeriodBtn').addEventListener('click', () => handlePeriodStatusChange('PAID'));
    $('unlockPeriodBtn').addEventListener('click', () => handlePeriodStatusChange('OPEN'));

    $('exportPayrollCsvBtn').addEventListener('click', exportPayrollCsv);
    $('payrollAddRewardBtn').addEventListener('click', () => openTaskRewardModal(null, null, $('reportToInput').value || state.serverDate));
    $('payrollAddAdjBtn').addEventListener('click', () => openAdjustmentModal(null, null, 'bonus', $('reportToInput').value || state.serverDate));
    $('copyReportBtn').addEventListener('click', () => {
      const { fromDate, toDate, company } = getAdminPayrollData();
      const lines = [
        `💰 Oylik maosh hisoboti (${formatDateShortUz(fromDate)} — ${formatDateShortUz(toDate)})`,
        `Jami to'lanadigan sof fond: ${P.formatUzs(company.totals.netPayableUzs)}`,
        '',
        ...company.rows.map(
          (r) =>
            `• ${r.user.full_name} (${r.user.position_title || 'Xodim'}): ${P.formatUzs(r.netPayableUzs)} [Me'yor ${r.regularHours}s, OT ${r.overtimeHours}s, Vazifa +${P.formatUzs(r.taskRewardsTotalUzs, false)}, Bonus +${P.formatUzs(r.bonusesTotalUzs, false)}, Jarima -${P.formatUzs(r.penaltiesTotalUzs, false)}]`
        ),
      ];
      copyToClipboard(lines.join('\n'), 'Oylik xulosasi nusxalandi!');
    });

    // Team & HR Directory Controls
    $('addUserBtn').addEventListener('click', () => openUserEditModal(null));
    $('teamSearchInput').addEventListener('input', renderAdminTeam);
    $('teamFilterChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-team-filter]');
      if (!btn) return;
      state.teamFilter = btn.dataset.teamFilter;
      document.querySelectorAll('#teamFilterChips .chip-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderAdminTeam();
    });

    // Journal Sub-tabs & Controls
    $('journalSubTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-journal-tab]');
      if (!btn) return;
      state.journalTab = btn.dataset.journalTab;
      document.querySelectorAll('#journalSubTabs .seg-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderAdminJournalSection();
    });

    ['logFromInput', 'logToInput', 'logUserSelect', 'logStatusSelect'].forEach((id) => {
      $(id).addEventListener('change', async () => {
        await refreshWorkspaceData();
      });
    });
    $('logSearchInput').addEventListener('input', renderAdminShiftsJournal);
    $('clearLogFiltersBtn').addEventListener('click', () => {
      $('logFromInput').value = startOfMonthISO(state.serverDate);
      $('logToInput').value = state.serverDate;
      $('logUserSelect').value = 'all';
      $('logStatusSelect').value = 'all';
      $('logSearchInput').value = '';
      renderAdminShiftsJournal();
    });
    $('exportLogCsvBtn').addEventListener('click', exportJournalCsv);
    $('journalAddRewardBtn').addEventListener('click', () => openTaskRewardModal(null));
    $('journalAddAdjBtn').addEventListener('click', () => openAdjustmentModal(null));
    $('auditSearchInput').addEventListener('input', renderAdminAuditJournal);

    // Settings Controls: Telegram Bot Daily Reminders
    $('empOpenBotChatBtn').addEventListener('click', () => {
      const botUser = state.botUsername || 'Qrupni_davomat_bot';
      const url = `https://t.me/${encodeURIComponent(botUser)}?start=eslatma`;
      if (state.tgWebApp && typeof state.tgWebApp.openTelegramLink === 'function') {
        state.tgWebApp.openTelegramLink(url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    });

    $('reminderDaysWrap').addEventListener('click', (e) => {
      const pill = e.target.closest('[data-reminder-day]');
      if (!pill) return;
      pill.classList.toggle('is-active');
    });

    $('syncReminderToScheduleBtn').addEventListener('click', () => {
      const startMin = P.parseMinutes(state.settings.work_start) ?? 540;
      const endMin = P.parseMinutes(state.settings.work_end) ?? 1080;
      $('reminderCheckinInput').value = formatMinutesToHhmm(startMin - 10);
      $('reminderLateCheckinInput').value = formatMinutesToHhmm(startMin + 15);
      $('reminderCheckoutInput').value = formatMinutesToHhmm(endMin);
      $('reminderUnclosedInput').value = formatMinutesToHhmm(endMin + 150);
      showToast('Vaqtlar ish jadvaliga moslandi — Saqlashni bosing', 'info');
    });

    $('saveReminderSettingsBtn').addEventListener('click', async () => {
      const checkinTime = readAndValidateTimeInput($('reminderCheckinInput'), {
        allowEmpty: false,
        label: 'Kelish eslatmasi vaqti',
      });
      if (checkinTime === null) return;

      const checkoutTime = readAndValidateTimeInput($('reminderCheckoutInput'), {
        allowEmpty: false,
        label: 'Ketish eslatmasi vaqti',
      });
      if (checkoutTime === null) return;

      const lateTime = readAndValidateTimeInput($('reminderLateCheckinInput'), {
        allowEmpty: false,
        label: 'Kechikkanlarga qayta eslatish vaqti',
      });
      if (lateTime === null) return;

      const unclosedTime = readAndValidateTimeInput($('reminderUnclosedInput'), {
        allowEmpty: false,
        label: 'Ochiq smena ogohlantirish vaqti',
      });
      if (unclosedTime === null) return;

      const days = [...document.querySelectorAll('#reminderDaysWrap [data-reminder-day].is-active')]
        .map((el) => Number(el.dataset.reminderDay))
        .filter((d) => d >= 1 && d <= 7);

      const enabled = $('remindersEnabledToggle').checked;
      if (enabled && !days.length) {
        showToast('Kamida bitta hafta kunini tanlang', 'error');
        return;
      }

      const btn = $('saveReminderSettingsBtn');
      btn.disabled = true;
      try {
        await state.adapter.saveSettings(state.sessionToken, {
          reminders_enabled: enabled,
          reminder_checkin_time: checkinTime,
          reminder_checkout_time: checkoutTime,
          reminder_late_checkin_enabled: $('reminderLateEnabledToggle').checked,
          reminder_late_checkin_time: lateTime,
          reminder_unclosed_enabled: $('reminderUnclosedEnabledToggle').checked,
          reminder_unclosed_time: unclosedTime,
          reminder_days: days.length ? days : [1, 2, 3, 4, 5, 6, 7],
          reminder_include_admins: $('reminderIncludeAdminsToggle').checked,
          audit_reason: `Telegram bot kunlik eslatmalari yangilandi (${checkinTime} / ${checkoutTime})`,
        });
        await refreshWorkspaceData();
        showToast('Kunlik bot eslatmalari saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    const triggerManualReminder = async (target, btnEl) => {
      if (btnEl) btnEl.disabled = true;
      try {
        const res = await state.adapter.testTelegramReminder(state.sessionToken, target);
        const cnt = res && typeof res.queued_count === 'number' ? res.queued_count : 0;
        await new Promise((r) => setTimeout(r, 1200));
        await refreshWorkspaceData();
        if (target === 'self') {
          showToast('Sinov eslatmasi Telegramingizga yuborildi!', 'success');
        } else if (cnt > 0) {
          showToast(`${cnt} ta xodimga Telegram eslatma yuborildi!`, 'success');
        } else {
          showToast('Hozir ushbu toifada eslatma yuboriladigan xodim yo\'q (0 ta)', 'info');
        }
      } catch (err) {
        showToast(err.message || 'Eslatma yuborishda xatolik', 'error');
      } finally {
        if (btnEl) btnEl.disabled = false;
      }
    };

    $('testSelfReminderBtn').addEventListener('click', () =>
      triggerManualReminder('self', $('testSelfReminderBtn'))
    );
    $('sendMissingCheckinBtn').addEventListener('click', () =>
      triggerManualReminder('missing_checkin', $('sendMissingCheckinBtn'))
    );
    $('sendOpenCheckoutBtn').addEventListener('click', () =>
      triggerManualReminder('open_checkout', $('sendOpenCheckoutBtn'))
    );

    // Employee Day-Off Request Controls
    $('empDayOffPresetChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-emp-dayoff-preset]');
      if (!btn) return;
      const preset = btn.dataset.empDayOffPreset;
      state.empDayOffPreset = preset;
      document.querySelectorAll('#empDayOffPresetChips .chip-btn').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      const today = state.serverDate || formatTzParts(new Date(), 'Asia/Tashkent').date;
      const tomorrow = shiftDateISO(today, 1);
      if (preset === 'today') {
        $('empDayOffFromInput').value = today;
        $('empDayOffToInput').value = today;
      } else if (preset === 'tomorrow') {
        $('empDayOffFromInput').value = tomorrow;
        $('empDayOffToInput').value = tomorrow;
      } else if (preset === 'range') {
        const base = $('empDayOffFromInput').value || tomorrow;
        $('empDayOffFromInput').value = base;
        $('empDayOffToInput').value = shiftDateISO(base, 1);
      }
      $('empDayOffToGroup').hidden = preset !== 'range';
    });

    $('empDayOffForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fromDate = $('empDayOffFromInput').value;
      const toDate = state.empDayOffPreset === 'range' ? $('empDayOffToInput').value || fromDate : fromDate;
      const leaveKind = $('empDayOffKindSelect').value || 'Dam olish';
      const reason = $('empDayOffReasonInput').value.trim();

      if (!fromDate) {
        showToast('Sanani tanlang', 'error');
        return;
      }
      if (reason.length < 2) {
        $('empDayOffReasonInput').focus();
        showToast('Sababni qisqacha kiriting', 'error');
        return;
      }

      const btn = $('empDayOffSubmitBtn');
      btn.disabled = true;
      try {
        await state.adapter.requestDayOff(state.sessionToken, {
          fromDate,
          toDate,
          leaveKind,
          reason,
        });
        $('empDayOffReasonInput').value = '';
        await refreshWorkspaceData();
        showToast('So\'rovingiz adminga va botga yuborildi!', 'success');
      } catch (err) {
        showToast(err.message || 'Yuborishda xatolik', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    $('empDayOffList').addEventListener('click', async (e) => {
      const cancelBtn = e.target.closest('[data-cancel-dayoff]');
      if (!cancelBtn) return;
      const reqId = cancelBtn.dataset.cancelDayoff;
      cancelBtn.disabled = true;
      try {
        await state.adapter.cancelDayOff(state.sessionToken, reqId);
        await refreshWorkspaceData();
        showToast('So\'rov bekor qilindi', 'info');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      } finally {
        cancelBtn.disabled = false;
      }
    });

    // Admin Day-Off Announcement & Approval Controls
    $('openDayOffAnnounceModalBtn').addEventListener('click', openDayOffAnnounceModal);
    $('settingsAnnounceDayOffBtn').addEventListener('click', openDayOffAnnounceModal);

    $('adminDayOffPendingList').addEventListener('click', async (e) => {
      const appBtn = e.target.closest('[data-approve-dayoff]');
      const rejBtn = e.target.closest('[data-reject-dayoff]');
      if (!appBtn && !rejBtn) return;
      const reqId = appBtn ? appBtn.dataset.approveDayoff : rejBtn.dataset.rejectDayoff;
      const decision = appBtn ? 'approved' : 'rejected';
      const note = decision === 'rejected' ? window.prompt('Rad etish sababi (ixtiyoriy):', '') || '' : '';
      const targetBtn = appBtn || rejBtn;
      targetBtn.disabled = true;
      try {
        await state.adapter.resolveDayOff(state.sessionToken, reqId, decision, note);
        await refreshWorkspaceData();
        showToast(
          decision === 'approved'
            ? 'Tasdiqlandi! Jurnalda belgilandi va bot xodimga xabar yubordi.'
            : 'So\'rov rad etildi va bot xodimga xabar yubordi.',
          decision === 'approved' ? 'success' : 'info'
        );
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      } finally {
        targetBtn.disabled = false;
      }
    });

    $('announcePresetChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-announce-preset]');
      if (!btn) return;
      const preset = btn.dataset.announcePreset;
      document.querySelectorAll('#announcePresetChips .chip-btn').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      const today = state.serverDate || formatTzParts(new Date(), 'Asia/Tashkent').date;
      const target =
        preset === 'today' ? today : preset === 'sunday' ? nextSundayISO(today) : shiftDateISO(today, 1);
      $('announceFromDateInput').value = target;
      $('announceToDateInput').value = target;
    });

    $('announceTargetModeSelect').addEventListener('change', (e) => {
      $('announceUsersWrap').hidden = e.target.value !== 'selected';
    });

    $('dayOffAnnounceForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fromDate = $('announceFromDateInput').value;
      const toDate = $('announceToDateInput').value || fromDate;
      const leaveKind = $('announceKindSelect').value || 'Dam olish';
      const targetMode = $('announceTargetModeSelect').value;
      const reason = $('announceReasonInput').value.trim();

      let userIds = null;
      if (targetMode === 'selected') {
        userIds = [...document.querySelectorAll('#announceUsersList input[data-announce-user]:checked')].map(
          (el) => el.value
        );
        if (!userIds.length) {
          showToast('Kamida bitta xodimni tanlang', 'error');
          return;
        }
      }

      const btn = $('announceDayOffSubmitBtn');
      btn.disabled = true;
      try {
        const res = await state.adapter.announceDayOff(state.sessionToken, {
          fromDate,
          toDate,
          userIds,
          leaveKind,
          reason,
        });
        closeModal('dayOffAnnounceModal');
        await refreshWorkspaceData();
        const cnt = res && typeof res.users_count === 'number' ? res.users_count : 0;
        showToast(`${cnt} ta xodimga dam olish kuni belgilandi va botdan xabar yuborildi!`, 'success');
      } catch (err) {
        showToast(err.message || 'E\'lon qilishda xatolik', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    $('saveDefaultPayrollSettingsBtn').addEventListener('click', async () => {
      try {
        await state.adapter.saveSettings(state.sessionToken, {
          default_hourly_rate_uzs: Number($('defaultRateInput').value || 25000),
          default_daily_hours: Number($('defaultHoursInput').value || 9),
          default_overtime_multiplier: Number($('defaultOtMultInput').value || 1.0),
          audit_reason: 'Standart soatlik stavka va me\'yorlar yangilandi',
        });
        await refreshWorkspaceData();
        showToast('Standart me\'yorlar saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('saveSecuritySettingsBtn').addEventListener('click', async () => {
      const ids = $('adminIdsInput')
        .value.split(',')
        .map((s) => s.trim())
        .filter((s) => /^\d+$/.test(s));
      const patch = {
        admin_telegram_ids: ids,
        auto_approve_users: $('autoApproveToggle').checked,
        audit_reason: 'Telegram xavfsizlik sozlamalari yangilandi',
      };
      const tok = $('settingsBotTokenInput').value.trim();
      if (tok) patch.telegram_bot_token = tok;

      try {
        await state.adapter.saveSettings(state.sessionToken, patch);
        $('settingsBotTokenInput').value = '';
        await refreshWorkspaceData();
        showToast('Xavfsizlik sozlamalari saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('useMyGpsBtn').addEventListener('click', async () => {
      const gps = await requestCurrentGps(8000, true);
      if (gps.lat === null) {
        showToast(gps.error || 'GPS olinmadi', 'error');
        return;
      }
      $('officeLatInput').value = gps.lat;
      $('officeLngInput').value = gps.lng;
      showToast('Joriy GPS koordinata olindi!', 'success');
    });

    $('saveGeofenceBtn').addEventListener('click', async () => {
      try {
        await state.adapter.saveSettings(state.sessionToken, {
          office_name: $('officeNameInput').value.trim(),
          office_lat: Number($('officeLatInput').value),
          office_lng: Number($('officeLngInput').value),
          geofence_radius_m: Number($('officeRadiusInput').value || 100),
          require_gps: $('requireGpsToggle').checked,
          audit_reason: 'Ishxona GPS geofencing yangilandi',
        });
        await refreshWorkspaceData();
        showToast('GPS sozlamalari saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('exportJsonBtn').addEventListener('click', () => {
      const backup = {
        version: '4.0.0',
        exported_at: new Date().toISOString(),
        settings: state.settings,
        users: state.users,
        logs: state.logs,
        shift_exits: state.shiftExits,
        task_rewards: state.taskRewards,
        payroll_adjustments: state.payrollAdjustments,
        pay_periods: state.payPeriods,
        audit_logs: state.auditLogs,
      };
      downloadFile(`davomat-v4-backup_${state.serverDate}.json`, JSON.stringify(backup, null, 2), 'application/json');
      showToast('To\'liq JSON zaxira yuklab olindi!', 'success');
    });

    // Modal Forms: Selfie Inspect
    $('inspectKindTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-inspect-kind]');
      if (!btn) return;
      state.inspectKind = btn.dataset.inspectKind;
      renderSelfieInspectContent();
    });

    $('approveSelfieBtn').addEventListener('click', async () => {
      try {
        if (state.inspectTargetType === 'exit') {
          await state.adapter.verifyExitSelfie(state.sessionToken, state.inspectingExitId, 'approved', '');
        } else {
          await state.adapter.verifySelfie(state.sessionToken, state.inspectingLogId, 'approved', '');
        }
        closeModal('selfieInspectModal');
        await refreshWorkspaceData();
        showToast('Selfi tasdiqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('rejectSelfieBtn').addEventListener('click', async () => {
      const reason = $('rejectReasonInput').value.trim();
      try {
        if (state.inspectTargetType === 'exit') {
          await state.adapter.verifyExitSelfie(state.sessionToken, state.inspectingExitId, 'rejected', reason);
        } else {
          await state.adapter.verifySelfie(state.sessionToken, state.inspectingLogId, 'rejected', reason);
        }
        closeModal('selfieInspectModal');
        await refreshWorkspaceData();
        showToast('Selfi rad etildi', 'info');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Modal Form: Log Edit
    ['editLogStatusSelect', 'editArrivalInput', 'editDepartureInput'].forEach((id) => {
      $(id).addEventListener('change', updateLogEditCalcHints);
    });
    $('editLogUserSelect').addEventListener('change', () => {
      if (!state.editingLogId) {
        const emp = state.users.find((u) => u.id === $('editLogUserSelect').value);
        if (emp) {
          $('editHourlySnapInput').value = emp.hourly_rate_uzs ?? 25000;
          $('editStdHoursSnapInput').value = emp.standard_daily_hours ?? 9;
          $('editOtMultSnapInput').value = emp.overtime_multiplier ?? 1.0;
        }
      }
    });

    $('logEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const statusVal = $('editLogStatusSelect').value;
      let arrVal = '';
      let depVal = '';
      if (statusVal === 'Ishda') {
        const checkedArr = readAndValidateTimeInput($('editArrivalInput'), { allowEmpty: true, label: 'Kelgan vaqt' });
        if (checkedArr === null) return;
        const checkedDep = readAndValidateTimeInput($('editDepartureInput'), { allowEmpty: true, label: 'Ketgan vaqt' });
        if (checkedDep === null) return;
        arrVal = checkedArr;
        depVal = checkedDep;
      }
      try {
        await state.adapter.upsertLog(state.sessionToken, {
          user_id: $('editLogUserSelect').value,
          work_date: $('editLogDateInput').value,
          status: statusVal,
          arrival_time: arrVal,
          departure_time: depVal,
          hourly_rate_snapshot: $('editHourlySnapInput').value,
          standard_hours_snapshot: $('editStdHoursSnapInput').value,
          overtime_multiplier_snapshot: $('editOtMultSnapInput').value,
          overtime_approved: $('editOtApprovedToggle').checked,
          note: $('editLogNoteInput').value.trim(),
          audit_reason: $('editLogAuditReasonInput').value.trim(),
        });
        closeModal('logEditModal');
        await refreshWorkspaceData();
        showToast('Smena va maosh hisob-kitobi saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      }
    });

    $('deleteLogBtn').addEventListener('click', async () => {
      if (!state.editingLogId) return;
      try {
        await state.adapter.deleteLog(state.sessionToken, state.editingLogId, $('editLogAuditReasonInput').value.trim() || 'Admin o\'chirdi');
        closeModal('logEditModal');
        await refreshWorkspaceData();
        showToast('Smena yozuvi o\'chirildi', 'info');
      } catch (err) {
        showToast(err.message || 'O\'chirishda xatolik', 'error');
      }
    });

    // Modal: Batch Attendance
    $('batchRowsContainer').addEventListener('change', (e) => {
      if (e.target.matches('[data-batch-status]')) {
        const row = e.target.closest('.batch-row');
        const times = row && row.querySelector('.batch-times');
        if (times) times.hidden = e.target.value !== 'Ishda';
      }
    });

    $('batchFillAllOnTimeBtn').addEventListener('click', () => {
      document.querySelectorAll('#batchRowsContainer .batch-row').forEach((row) => {
        const sel = row.querySelector('[data-batch-status]');
        const arr = row.querySelector('[data-batch-arr]');
        const dep = row.querySelector('[data-batch-dep]');
        const times = row.querySelector('.batch-times');
        if (sel) sel.value = 'Ishda';
        if (arr) arr.value = state.settings.work_start;
        if (dep) dep.value = state.settings.work_end;
        if (times) times.hidden = false;
      });
    });

    $('saveBatchBtn').addEventListener('click', async () => {
      const date = state.dailyDate || state.serverDate;
      const entries = [];
      let valid = true;
      document.querySelectorAll('#batchRowsContainer .batch-row').forEach((row) => {
        if (!valid) return;
        const uid = row.dataset.batchUser;
        const st = row.querySelector('[data-batch-status]').value;
        let arr = '';
        let dep = '';
        if (st === 'Ishda') {
          const checkedArr = readAndValidateTimeInput(row.querySelector('[data-batch-arr]'), { allowEmpty: true, label: 'Kelgan vaqt' });
          if (checkedArr === null) { valid = false; return; }
          const checkedDep = readAndValidateTimeInput(row.querySelector('[data-batch-dep]'), { allowEmpty: true, label: 'Ketgan vaqt' });
          if (checkedDep === null) { valid = false; return; }
          arr = checkedArr;
          dep = checkedDep;
        }
        entries.push({
          user_id: uid,
          work_date: date,
          status: st,
          arrival_time: st === 'Ishda' ? arr : '',
          departure_time: st === 'Ishda' ? dep : '',
          audit_reason: 'Jamoaviy belgilash orqali saqlandi',
        });
      });
      if (!valid) return;

      const btn = $('saveBatchBtn');
      btn.disabled = true;
      try {
        await state.adapter.batchUpsertLogs(state.sessionToken, entries);
        closeModal('batchModal');
        await refreshWorkspaceData();
        showToast('Barcha xodimlar davomati saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // Modal: User HR Edit
    $('userEditForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        id: state.editingUserId || '',
        full_name: $('userFullNameInput').value.trim(),
        position_title: $('userPositionInput').value.trim(),
        phone: $('userPhoneInput').value.trim(),
        hire_date: $('userHireDateInput').value,
        hourly_rate_uzs: $('userHourlyRateInput').value,
        standard_daily_hours: $('userDailyHoursInput').value,
        overtime_multiplier: $('userOtMultInput').value,
        employment_status: $('userEmpStatusSelect').value,
        payment_notes: $('userPaymentNotesInput').value.trim(),
        emergency_contact: $('userEmergencyInput').value.trim(),
        role: $('userRoleSelect').value,
        telegram_id: $('userTelegramIdInput').value.trim(),
        telegram_username: $('userUsernameInput').value.trim(),
        new_pin: $('userNewPinInput').value.trim(),
        hr_notes: $('userHrNotesInput').value.trim(),
        audit_reason: $('userAuditReasonInput').value.trim(),
        is_approved: true,
      };
      try {
        await state.adapter.saveUser(state.sessionToken, payload);
        closeModal('userEditModal');
        await refreshWorkspaceData();
        showToast('Xodim HR va stavka ma\'lumotlari saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Saqlashda xatolik', 'error');
      }
    });

    $('deleteUserBtn').addEventListener('click', async () => {
      if (!state.editingUserId) return;
      try {
        const res = await state.adapter.deleteUser(state.sessionToken, state.editingUserId);
        closeModal('userEditModal');
        await refreshWorkspaceData();
        showToast(
          res && res.archived
            ? 'Xodim tarixiy maosh yozuvlari bilan xavfsiz arxivlandi!'
            : 'Profil o\'chirildi',
          'info'
        );
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Modal: Shift Exit CRUD
    $('shiftExitForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const exitTime = readAndValidateTimeInput($('exitStartTimeInput'), { allowEmpty: false, label: 'Chiqish vaqti' });
      if (exitTime === null) return;
      const returnTime = readAndValidateTimeInput($('exitReturnTimeInput'), { allowEmpty: true, label: 'Qaytish vaqti' });
      if (returnTime === null) return;
      try {
        await state.adapter.saveShiftExit(state.sessionToken, {
          id: state.editingExitId || '',
          user_id: $('exitUserSelect').value,
          work_date: $('exitDateInput').value,
          exit_time: exitTime,
          return_time: returnTime,
          reason: $('exitReasonInput').value.trim(),
          status: $('exitStatusSelect').value,
          is_paid: $('exitIsPaidToggle').checked,
        });
        closeModal('shiftExitModal');
        await refreshWorkspaceData();
        showToast('Vaqtinchalik chiqish saqlandi va smena qayta hisoblandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('deleteShiftExitBtn').addEventListener('click', async () => {
      if (!state.editingExitId) return;
      try {
        await state.adapter.deleteShiftExit(state.sessionToken, state.editingExitId, 'Admin o\'chirdi');
        closeModal('shiftExitModal');
        await refreshWorkspaceData();
        showToast('Chiqish yozuvi o\'chirildi', 'info');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Modal: Task Reward CRUD
    $('taskRewardForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await state.adapter.saveTaskReward(state.sessionToken, {
          id: state.editingRewardId || '',
          user_id: $('rewardUserSelect').value,
          work_date: $('rewardDateInput').value,
          task_title: $('rewardTitleInput').value.trim(),
          amount_uzs: $('rewardAmountInput').value,
          note: $('rewardNoteInput').value.trim(),
          audit_reason: $('rewardNoteInput').value.trim(),
        });
        closeModal('taskRewardModal');
        await refreshWorkspaceData();
        showToast('Vazifa mukofoti saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('deleteTaskRewardBtn').addEventListener('click', async () => {
      if (!state.editingRewardId) return;
      try {
        await state.adapter.deleteTaskReward(state.sessionToken, state.editingRewardId, 'Admin o\'chirdi');
        closeModal('taskRewardModal');
        await refreshWorkspaceData();
        showToast('Vazifa mukofoti o\'chirildi', 'info');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Modal: Bonus / Penalty Adjustment CRUD
    $('adjustmentForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await state.adapter.saveAdjustment(state.sessionToken, {
          id: state.editingAdjustmentId || '',
          user_id: $('adjUserSelect').value,
          work_date: $('adjDateInput').value,
          kind: $('adjKindSelect').value,
          amount_uzs: $('adjAmountInput').value,
          title: $('adjTitleInput').value.trim(),
          note: $('adjNoteInput').value.trim(),
          audit_reason: $('adjNoteInput').value.trim(),
        });
        closeModal('adjustmentModal');
        await refreshWorkspaceData();
        showToast('Bonus / Jarima saqlandi!', 'success');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    $('deleteAdjustmentBtn').addEventListener('click', async () => {
      if (!state.editingAdjustmentId) return;
      try {
        await state.adapter.deleteAdjustment(state.sessionToken, state.editingAdjustmentId, 'Admin o\'chirdi');
        closeModal('adjustmentModal');
        await refreshWorkspaceData();
        showToast('Bonus / Jarima o\'chirildi', 'info');
      } catch (err) {
        showToast(err.message || 'Xatolik', 'error');
      }
    });

    // Modal: Employee Inspector -> Edit HR
    $('empDetailEditHrBtn').addEventListener('click', () => {
      const uid = state.inspectingEmployeeId;
      if (uid) openUserEditModal(uid);
    });

    // Modal: Invite Code Copy
    $('copyInviteMsgBtn').addEventListener('click', () => {
      if (!state.inviteModalData) return;
      const msg = `${state.inviteModalData.name}, Davomat botiga ulanish uchun 6-xonali kodingiz: ${state.inviteModalData.code}`;
      copyToClipboard(msg, 'Kod xabari nusxalandi!');
    });

    // Modal: Profile PIN & Logout
    $('copyMyTgIdBtn').addEventListener('click', () => {
      copyToClipboard($('myProfileTgId').textContent, 'Telegram ID nusxalandi!');
    });

    $('ownPinForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await state.adapter.setOwnPin(
          state.sessionToken,
          $('ownNewPinInput').value.trim(),
          $('ownCurrentPinInput').value.trim()
        );
        if (res && res.user) state.me = res.user;
        closeModal('profileModal');
        showToast('PIN-parol yangilandi!', 'success');
      } catch (err) {
        showToast(err.message || 'PIN saqlashda xatolik', 'error');
      }
    });

    $('logoutBtn').addEventListener('click', async () => {
      stopRealtimeSync();
      stopCameraStream();
      try {
        if (state.adapter && state.sessionToken) {
          await state.adapter.logout(state.sessionToken);
        }
      } catch (_) {}
      localStorage.removeItem(STORAGE_KEYS.SESSION_TOKEN);
      state.sessionToken = '';
      state.me = null;
      closeModal('profileModal');
      showOnlyAuthCard('authLoginCard');
      switchAuthTab('pin');
      showToast('Tizimdan chiqdingiz', 'info');
    });
  }

  // ==========================================================================
  // 12. ISHGA TUSHIRISH
  // ==========================================================================

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initTelegramWebApp();
    applyTheme(localStorage.getItem(STORAGE_KEYS.THEME) || 'light');
    bindEventListeners();
    registerServiceWorker();
    setInterval(tickClock, 15000);
    bootApplication();
  });
})();
