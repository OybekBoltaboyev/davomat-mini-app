// Davomat Nazorati v4 — Supabase Realtime WebSocket Sinxronizatsiya Menejeri
// - public.realtime_events jadvalidagi PostgreSQL Changes oqimiga ulanadi.
// - Supabase Free Tier limitlaridan chiqmaslik uchun faqat faol foydalanuvchi va
//   faol sana/davrga tegishli o'zgarishlarni filtrlab, 240ms debounce bilan yangilaydi.
// - Telegram Mini App mobil hayot sikli (visibilitychange, activated, online)
//   hodisalarida WebSocket ulanishini avtomatik tiklaydi va chiqishda tozalaydi.

(/** @param {any} root @param {() => any} factory */ function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RealtimeSync = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  /**
   * @param {object} options
   * @param {() => any} options.getClient
   * @param {() => { userId: string | null, isAdmin: boolean, fromDate: string | null, toDate: string | null, dailyDate: string | null, todayDate: string | null }} options.getScope
   * @param {(reason: string) => Promise<void> | void} options.onSyncRequested
   * @param {(status: 'connecting' | 'live' | 'reconnecting' | 'offline') => void} [options.onStatusChange]
   */
  function createRealtimeManager(options) {
    let channel = null;
    let activeClient = null;
    let debounceTimer = null;
    let reconnectTimer = null;
    let isMounted = false;
    let isSyncing = false;
    let pendingSyncReason = '';
    let currentStatus = 'offline';
    let lifecycleBound = false;

    function setStatus(next) {
      if (currentStatus === next) return;
      currentStatus = next;
      if (typeof options.onStatusChange === 'function') {
        try {
          options.onStatusChange(next);
        } catch (_) {}
      }
    }

    function isEventRelevant(row) {
      const scope = options.getScope();
      if (!scope || !scope.userId) return false;

      if (!row || typeof row !== 'object') return true;
      const topic = String(row.topic || '');
      const targetUid = row.target_user_id ? String(row.target_user_id) : null;
      const workDate = row.work_date ? String(row.work_date) : null;

      // Xodim faqat o'ziga yoki umumiy sozlama/davrga tegishli o'zgarishlarni qabul qiladi
      if (!scope.isAdmin && targetUid && targetUid !== scope.userId) {
        return false;
      }

      // Global va kelajak sanalarga tegishli jadvallar (users, settings, periods, day_off_requests) har doim dolzarb
      if (topic === 'users' || topic === 'settings' || topic === 'periods' || topic === 'day_off_requests') {
        return true;
      }

      // Sana faol ko'rilayotgan davr yoki bugungi kun ichida ekanini tekshirish
      if (workDate) {
        if (scope.todayDate && workDate === scope.todayDate) return true;
        if (scope.dailyDate && workDate === scope.dailyDate) return true;
        const afterFrom = !scope.fromDate || workDate >= scope.fromDate;
        const beforeTo = !scope.toDate || workDate <= scope.toDate;
        return afterFrom && beforeTo;
      }

      return true;
    }

    async function flushSync(reason) {
      if (!isMounted) return;
      if (isSyncing) {
        pendingSyncReason = reason;
        return;
      }
      isSyncing = true;
      try {
        await options.onSyncRequested(reason);
      } catch (_) {
        // Tarmoq uzilishida UI'ni buzmaslik
      } finally {
        isSyncing = false;
        if (pendingSyncReason && isMounted) {
          const next = pendingSyncReason;
          pendingSyncReason = '';
          scheduleSync(next, 260);
        }
      }
    }

    function scheduleSync(reason, delayMs = 240) {
      if (!isMounted) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        flushSync(reason);
      }, delayMs);
    }

    function teardownChannel() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (channel && activeClient) {
        try {
          activeClient.removeChannel(channel);
        } catch (_) {
          try {
            channel.unsubscribe();
          } catch (__) {}
        }
      }
      channel = null;
    }

    function connectChannel() {
      teardownChannel();
      if (!isMounted) {
        setStatus('offline');
        return;
      }

      const client = options.getClient();
      const scope = options.getScope();
      if (!client || typeof client.channel !== 'function' || !scope || !scope.userId) {
        setStatus('offline');
        return;
      }

      activeClient = client;
      setStatus('connecting');

      const channelName = `davomat-v4-${scope.isAdmin ? 'admin' : scope.userId.slice(0, 8)}`;
      channel = client
        .channel(channelName)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'realtime_events',
          },
          (payload) => {
            const rec = (payload && (payload.new || payload.old)) || null;
            if (isEventRelevant(rec)) {
              scheduleSync(`rt:${(rec && rec.topic) || 'change'}`, 220);
            }
          }
        )
        .subscribe((status) => {
          if (!isMounted) return;
          if (status === 'SUBSCRIBED') {
            setStatus('live');
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            setStatus('reconnecting');
            if (!reconnectTimer && isMounted && (typeof document === 'undefined' || !document.hidden)) {
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                if (isMounted) connectChannel();
              }, 3500);
            }
          }
        });
    }

    function handleForegroundResume(source) {
      if (!isMounted) return;
      if (typeof document !== 'undefined' && document.hidden) return;

      if (currentStatus !== 'live' || !channel) {
        connectChannel();
      }
      scheduleSync(`resume:${source}`, 150);
    }

    function handleVisibilityChange() {
      if (!isMounted) return;
      if (typeof document !== 'undefined' && document.hidden) {
        // Orqa fonda uzoq qolganda ortiqcha ulanish kvotasini tejash
        return;
      }
      handleForegroundResume('visibility');
    }

    function handleOnline() {
      handleForegroundResume('online');
    }

    function handleTgActivated() {
      handleForegroundResume('tg_activated');
    }

    function bindLifecycleListeners() {
      if (lifecycleBound || typeof window === 'undefined') return;
      lifecycleBound = true;
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('online', handleOnline);
      window.addEventListener('focus', handleOnline);

      const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
      if (tg && typeof tg.onEvent === 'function') {
        try {
          tg.onEvent('activated', handleTgActivated);
        } catch (_) {}
      }
    }

    function unbindLifecycleListeners() {
      if (!lifecycleBound || typeof window === 'undefined') return;
      lifecycleBound = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleOnline);

      const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
      if (tg && typeof tg.offEvent === 'function') {
        try {
          tg.offEvent('activated', handleTgActivated);
        } catch (_) {}
      }
    }

    return {
      start() {
        isMounted = true;
        bindLifecycleListeners();
        connectChannel();
      },
      reconnect() {
        if (!isMounted) return;
        connectChannel();
      },
      stop() {
        isMounted = false;
        teardownChannel();
        unbindLifecycleListeners();
        setStatus('offline');
      },
      getStatus() {
        return currentStatus;
      },
    };
  }

  return { createRealtimeManager };
});
