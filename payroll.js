// Davomat Nazorati v4 — Deterministik Ish Haqi (Payroll) va UTF-8 BOM CSV Dvigateli
// Brauzerda (window.PayrollEngine) va Node.js testlarida (module.exports) birdek ishlaydi.

(/** @param {any} root @param {() => any} factory */ function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PayrollEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  /**
   * @param {string | null | undefined} hhmm
   * @returns {number | null}
   */
  function parseMinutes(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  /**
   * @param {number | string | null | undefined} amount
   * @param {boolean} [withCurrency=true]
   * @returns {string}
   */
  function formatUzs(amount, withCurrency = true) {
    const num = Math.round(Number(amount || 0));
    const sign = num < 0 ? '-' : '';
    const absStr = Math.abs(num)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return withCurrency ? `${sign}${absStr} so'm` : `${sign}${absStr}`;
  }

  /**
   * @param {number | null | undefined} minutes
   * @returns {string}
   */
  function formatHoursDecimal(minutes) {
    const min = Math.max(0, Number(minutes || 0));
    return (min / 60).toFixed(2);
  }

  /**
   * @param {number | null | undefined} minutes
   * @returns {string}
   */
  function formatDurationUz(minutes) {
    const total = Math.max(0, Math.round(Number(minutes || 0)));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m} daq`;
    if (m === 0) return `${h} soat`;
    return `${h}s ${m}d`;
  }

  /**
   * @param {string | null | undefined} raw
   * @returns {string}
   */
  function maskPaymentNotes(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    const digits = clean.replace(/\D/g, '');
    if (digits.length >= 4) {
      return `•••• ${digits.slice(-4)}`;
    }
    return '•••• (Kiritilgan)';
  }

  /**
   * @param {any} val
   * @returns {string}
   */
  function toCsvCell(val) {
    const s = String(val ?? '');
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  /**
   * Bitta smena yozuvi va uning vaqtinchalik chiqishlari bo'yicha aniq hisob-kitob.
   * Postgres ichidagi recalculate_shift_payroll() bilan 1:1 bir xil natija beradi.
   *
   * @param {any} log
   * @param {any[]} exitsForLog
   * @param {any} [user]
   * @param {any} [settings]
   */
  function computeShiftBreakdown(log, exitsForLog = [], user = null, settings = null) {
    const maxHours = Number((settings && settings.max_shift_hours) || 14);
    const maxShiftMin = Math.round(maxHours * 60);

    const hourlyRate = Number(
      log && log.hourly_rate_snapshot !== undefined && log.hourly_rate_snapshot !== null
        ? log.hourly_rate_snapshot
        : (user && user.hourly_rate_uzs) ?? (settings && settings.default_hourly_rate_uzs) ?? 25000
    );

    const standardHours = Number(
      log && log.standard_hours_snapshot !== undefined && log.standard_hours_snapshot !== null
        ? log.standard_hours_snapshot
        : (user && user.standard_daily_hours) ?? (settings && settings.default_daily_hours) ?? 9
    );

    const overtimeMultiplier = Number(
      log && log.overtime_multiplier_snapshot !== undefined && log.overtime_multiplier_snapshot !== null
        ? log.overtime_multiplier_snapshot
        : (user && user.overtime_multiplier) ?? (settings && settings.default_overtime_multiplier) ?? 1
    );

    const overtimeApproved =
      log && log.overtime_approved !== undefined && log.overtime_approved !== null
        ? Boolean(log.overtime_approved)
        : true;

    let unpaidExitMinutes = 0;
    let paidExitMinutes = 0;
    let openExitCount = 0;

    for (const ex of exitsForLog || []) {
      if (!ex || ex.status === 'rejected') continue;
      if (!ex.return_time) {
        openExitCount++;
        continue;
      }
      const startM = parseMinutes(ex.exit_time);
      const endM = parseMinutes(ex.return_time);
      const dur =
        ex.duration_minutes !== undefined && ex.duration_minutes !== null && Number(ex.duration_minutes) > 0
          ? Number(ex.duration_minutes)
          : startM !== null && endM !== null
          ? endM >= startM
            ? endM - startM
            : endM + 1440 - startM
          : 0;

      if (ex.is_paid && ex.status === 'approved') {
        paidExitMinutes += Math.max(0, dur);
      } else if (!ex.is_paid) {
        unpaidExitMinutes += Math.max(0, dur);
      }
    }

    if (!log || log.status !== 'Ishda') {
      return {
        hourlyRate,
        standardHours,
        overtimeMultiplier,
        overtimeApproved,
        grossMinutes: 0,
        unpaidExitMinutes,
        paidExitMinutes,
        openExitCount,
        netWorkedMinutes: 0,
        regularMinutes: 0,
        overtimeMinutes: 0,
        unapprovedOvertimeMinutes: 0,
        regularPayUzs: 0,
        overtimePayUzs: 0,
        totalShiftPayUzs: 0,
        isOpenShift: false,
        flaggedLongShift: false,
      };
    }

    const arrMin = parseMinutes(log.arrival_time);
    const depMin = parseMinutes(log.departure_time);

    if (arrMin !== null && depMin === null) {
      let flaggedLong = Boolean(log.flagged_long_shift);
      if (!flaggedLong && log.check_in_at) {
        const elapsedMin = (Date.now() - new Date(log.check_in_at).getTime()) / 60000;
        if (elapsedMin > maxShiftMin) flaggedLong = true;
      }
      return {
        hourlyRate,
        standardHours,
        overtimeMultiplier,
        overtimeApproved,
        grossMinutes: 0,
        unpaidExitMinutes,
        paidExitMinutes,
        openExitCount,
        netWorkedMinutes: 0,
        regularMinutes: 0,
        overtimeMinutes: 0,
        unapprovedOvertimeMinutes: 0,
        regularPayUzs: 0,
        overtimePayUzs: 0,
        totalShiftPayUzs: 0,
        isOpenShift: true,
        flaggedLongShift: flaggedLong,
      };
    }

    if (arrMin === null || depMin === null) {
      return {
        hourlyRate,
        standardHours,
        overtimeMultiplier,
        overtimeApproved,
        grossMinutes: 0,
        unpaidExitMinutes,
        paidExitMinutes,
        openExitCount,
        netWorkedMinutes: 0,
        regularMinutes: 0,
        overtimeMinutes: 0,
        unapprovedOvertimeMinutes: 0,
        regularPayUzs: 0,
        overtimePayUzs: 0,
        totalShiftPayUzs: 0,
        isOpenShift: false,
        flaggedLongShift: false,
      };
    }

    const grossMinutes = depMin >= arrMin ? depMin - arrMin : depMin + 1440 - arrMin;
    const flaggedLongShift = Boolean(log.flagged_long_shift) || grossMinutes > maxShiftMin;
    const netWorkedMinutes = Math.max(0, grossMinutes - unpaidExitMinutes);
    const stdMinutes = Math.max(1, Math.round(standardHours * 60));
    const regularMinutes = Math.min(netWorkedMinutes, stdMinutes);
    const rawOvertime = Math.max(0, netWorkedMinutes - stdMinutes);
    const overtimeMinutes = overtimeApproved ? rawOvertime : 0;
    const unapprovedOvertimeMinutes = overtimeApproved ? 0 : rawOvertime;

    const regularPayUzs = Math.round((regularMinutes / 60) * hourlyRate);
    const overtimePayUzs = Math.round((overtimeMinutes / 60) * hourlyRate * overtimeMultiplier);

    return {
      hourlyRate,
      standardHours,
      overtimeMultiplier,
      overtimeApproved,
      grossMinutes,
      unpaidExitMinutes,
      paidExitMinutes,
      openExitCount,
      netWorkedMinutes,
      regularMinutes,
      overtimeMinutes,
      unapprovedOvertimeMinutes,
      regularPayUzs,
      overtimePayUzs,
      totalShiftPayUzs: regularPayUzs + overtimePayUzs,
      isOpenShift: false,
      flaggedLongShift,
    };
  }

  /**
   * Bitta xodim uchun tanlangan davr bo'yicha to'liq ish haqi xulosasi va kunlik smenalar ro'yxati.
   *
   * @param {object} params
   * @param {any} params.user
   * @param {any[]} params.logs
   * @param {any[]} params.exits
   * @param {any[]} params.rewards
   * @param {any[]} params.adjustments
   * @param {string | null} [params.fromDate]
   * @param {string | null} [params.toDate]
   * @param {any} [params.settings]
   */
  function computeEmployeePayroll(params) {
    const {
      user,
      logs = [],
      exits = [],
      rewards = [],
      adjustments = [],
      fromDate = null,
      toDate = null,
      settings = null,
    } = params;

    const inRange = (d) => {
      if (!d) return false;
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      return true;
    };

    const userLogs = logs
      .filter((l) => l.user_id === user.id && inRange(l.work_date))
      .sort((a, b) => (a.work_date < b.work_date ? 1 : a.work_date > b.work_date ? -1 : 0));

    const exitsByAttendance = new Map();
    const userExits = exits.filter((e) => e.user_id === user.id && inRange(e.work_date));
    for (const ex of userExits) {
      const list = exitsByAttendance.get(ex.attendance_id) || [];
      list.push(ex);
      exitsByAttendance.set(ex.attendance_id, list);
    }

    const userRewards = rewards
      .filter((r) => r.user_id === user.id && inRange(r.work_date))
      .sort((a, b) => (a.work_date < b.work_date ? 1 : -1));

    const userAdjustments = adjustments
      .filter((a) => a.user_id === user.id && inRange(a.work_date))
      .sort((a, b) => (a.work_date < b.work_date ? 1 : -1));

    let regularMinutes = 0;
    let overtimeMinutes = 0;
    let unapprovedOvertimeMinutes = 0;
    let netWorkedMinutes = 0;
    let grossMinutes = 0;
    let unpaidExitMinutes = 0;
    let paidExitMinutes = 0;
    let regularPayUzs = 0;
    let overtimePayUzs = 0;

    let workedShiftsCount = 0;
    let openShiftsCount = 0;
    let flaggedLongShiftsCount = 0;
    let lateDays = 0;
    let lateMinutesTotal = 0;
    let earlyInDays = 0;
    let earlyInMinutesTotal = 0;
    let earlyLeaveDays = 0;
    let earlyLeaveMinutesTotal = 0;
    let leaveDays = 0;
    let offDays = 0;
    let absentDays = 0;

    const dailyRows = userLogs.map((log) => {
      const shiftExits = exitsByAttendance.get(log.id) || [];
      const calc = computeShiftBreakdown(log, shiftExits, user, settings);

      unpaidExitMinutes += calc.unpaidExitMinutes;
      paidExitMinutes += calc.paidExitMinutes;

      if (log.status === 'Ishda') {
        if (calc.isOpenShift) {
          openShiftsCount++;
        } else if (log.arrival_time && log.departure_time) {
          workedShiftsCount++;
          grossMinutes += calc.grossMinutes;
          netWorkedMinutes += calc.netWorkedMinutes;
          regularMinutes += calc.regularMinutes;
          overtimeMinutes += calc.overtimeMinutes;
          unapprovedOvertimeMinutes += calc.unapprovedOvertimeMinutes;
          regularPayUzs += calc.regularPayUzs;
          overtimePayUzs += calc.overtimePayUzs;
        }

        if (Number(log.late_minutes || 0) > 0) {
          lateDays++;
          lateMinutesTotal += Number(log.late_minutes || 0);
        } else if (Number(log.early_arrival_minutes || 0) > 0) {
          earlyInDays++;
          earlyInMinutesTotal += Number(log.early_arrival_minutes || 0);
        }

        if (Number(log.early_minutes || 0) > 0) {
          earlyLeaveDays++;
          earlyLeaveMinutesTotal += Number(log.early_minutes || 0);
        }
      } else if (log.status === 'Ruxsatli') {
        leaveDays++;
      } else if (log.status === 'Dam olish') {
        offDays++;
      } else if (log.status === 'Sababsiz kelmadi') {
        absentDays++;
      }

      if (calc.flaggedLongShift) {
        flaggedLongShiftsCount++;
      }

      return {
        log,
        exits: shiftExits,
        calc,
      };
    });

    const bonusesList = userAdjustments.filter((a) => a.kind === 'bonus');
    const penaltiesList = userAdjustments.filter((a) => a.kind === 'penalty');

    const taskRewardsTotalUzs = userRewards.reduce((acc, r) => acc + Math.round(Number(r.amount_uzs || 0)), 0);
    const bonusesTotalUzs = bonusesList.reduce((acc, b) => acc + Math.round(Number(b.amount_uzs || 0)), 0);
    const penaltiesTotalUzs = penaltiesList.reduce((acc, p) => acc + Math.round(Number(p.amount_uzs || 0)), 0);

    const netPayableUzs =
      regularPayUzs + overtimePayUzs + taskRewardsTotalUzs + bonusesTotalUzs - penaltiesTotalUzs;

    return {
      user,
      fromDate,
      toDate,
      grossMinutes,
      unpaidExitMinutes,
      paidExitMinutes,
      exitsCount: userExits.length,
      netWorkedMinutes,
      regularMinutes,
      overtimeMinutes,
      unapprovedOvertimeMinutes,
      regularHours: formatHoursDecimal(regularMinutes),
      overtimeHours: formatHoursDecimal(overtimeMinutes),
      netWorkedHours: formatHoursDecimal(netWorkedMinutes),
      regularPayUzs,
      overtimePayUzs,
      taskRewardsTotalUzs,
      taskRewardsList: userRewards,
      bonusesTotalUzs,
      bonusesList,
      penaltiesTotalUzs,
      penaltiesList,
      netPayableUzs,
      workedShiftsCount,
      openShiftsCount,
      flaggedLongShiftsCount,
      lateDays,
      lateMinutesTotal,
      earlyInDays,
      earlyInMinutesTotal,
      earlyLeaveDays,
      earlyLeaveMinutesTotal,
      leaveDays,
      offDays,
      absentDays,
      dailyRows,
    };
  }

  /**
   * Butun jamoa bo'yicha oylik maosh hisob-kitobi.
   * Arxivlangan xodimlarda ham shu davrda smena/mukofot/jarima bo'lsa yo'qolmaydi.
   */
  function computeCompanyPayroll(params) {
    const {
      users = [],
      logs = [],
      exits = [],
      rewards = [],
      adjustments = [],
      fromDate = null,
      toDate = null,
      settings = null,
      userFilter = 'all',
    } = params;

    const approvedUsers = users.filter((u) => u.is_approved);
    const rows = [];

    for (const u of approvedUsers) {
      if (userFilter !== 'all' && u.id !== userFilter) continue;
      const summary = computeEmployeePayroll({
        user: u,
        logs,
        exits,
        rewards,
        adjustments,
        fromDate,
        toDate,
        settings,
      });

      const isActive = u.is_active && u.employment_status !== 'inactive';
      const hasActivity =
        summary.dailyRows.length > 0 ||
        summary.taskRewardsList.length > 0 ||
        summary.bonusesList.length > 0 ||
        summary.penaltiesList.length > 0;

      if (isActive || hasActivity || userFilter === u.id) {
        rows.push(summary);
      }
    }

    const totals = rows.reduce(
      (acc, r) => {
        acc.regularMinutes += r.regularMinutes;
        acc.overtimeMinutes += r.overtimeMinutes;
        acc.unpaidExitMinutes += r.unpaidExitMinutes;
        acc.paidExitMinutes += r.paidExitMinutes;
        acc.regularPayUzs += r.regularPayUzs;
        acc.overtimePayUzs += r.overtimePayUzs;
        acc.taskRewardsTotalUzs += r.taskRewardsTotalUzs;
        acc.bonusesTotalUzs += r.bonusesTotalUzs;
        acc.penaltiesTotalUzs += r.penaltiesTotalUzs;
        acc.netPayableUzs += r.netPayableUzs;
        acc.openShiftsCount += r.openShiftsCount;
        acc.flaggedLongShiftsCount += r.flaggedLongShiftsCount;
        acc.workedShiftsCount += r.workedShiftsCount;
        return acc;
      },
      {
        employeesCount: rows.length,
        regularMinutes: 0,
        overtimeMinutes: 0,
        unpaidExitMinutes: 0,
        paidExitMinutes: 0,
        regularPayUzs: 0,
        overtimePayUzs: 0,
        taskRewardsTotalUzs: 0,
        bonusesTotalUzs: 0,
        penaltiesTotalUzs: 0,
        netPayableUzs: 0,
        openShiftsCount: 0,
        flaggedLongShiftsCount: 0,
        workedShiftsCount: 0,
      }
    );

    return { rows, totals };
  }

  /**
   * UTF-8 BOM (\uFEFF) bilan Excel va Google Sheets uchun to'liq Payroll CSV eksporti.
   * O'zbek lotin harflari (Ş, Ç, Ö, Ğ, O', G') buzilmasdan toza ochiladi.
   */
  function buildPayrollCsv(companyPayroll, fromDate, toDate) {
    const headers = [
      'Davr boshi',
      'Davr oxiri',
      'Xodim',
      'Lavozim',
      'Ish holati',
      'Telefon',
      'Telegram ID',
      'Soatlik stavka (UZS)',
      'Kunlik me\'yor (soat)',
      'Overtime koeff.',
      'Yopilgan smenalar (kun)',
      'Ochiq smenalar (kun)',
      '14+ soat bayroqli (kun)',
      'Me\'yoriy ish (soat)',
      'Me\'yoriy ish haqi (UZS)',
      'Overtime (soat)',
      'Overtime haqi (UZS)',
      'To\'lanmaydigan chiqish (daq)',
      'To\'lanadigan ruxsat (daq)',
      'Vazifa mukofotlari (UZS)',
      'Bonuslar (UZS)',
      'Jarimalar (UZS)',
      'To\'lanadigan sof maosh (UZS)',
      'To\'lov / Karta eslatmasi',
    ];

    const lines = [headers.map(toCsvCell).join(',')];

    for (const r of companyPayroll.rows) {
      const u = r.user;
      lines.push(
        [
          fromDate || '',
          toDate || '',
          u.full_name || '',
          u.position_title || 'Xodim',
          u.employment_status === 'inactive' || !u.is_active ? 'Arxivlangan' : 'Faol',
          u.phone || '',
          u.telegram_id || '',
          u.hourly_rate_uzs ?? 0,
          u.standard_daily_hours ?? 9,
          u.overtime_multiplier ?? 1,
          r.workedShiftsCount,
          r.openShiftsCount,
          r.flaggedLongShiftsCount,
          r.regularHours,
          r.regularPayUzs,
          r.overtimeHours,
          r.overtimePayUzs,
          r.unpaidExitMinutes,
          r.paidExitMinutes,
          r.taskRewardsTotalUzs,
          r.bonusesTotalUzs,
          r.penaltiesTotalUzs,
          r.netPayableUzs,
          u.payment_notes || '',
        ]
          .map(toCsvCell)
          .join(',')
      );
    }

    const t = companyPayroll.totals;
    lines.push(
      [
        fromDate || '',
        toDate || '',
        'JAMI',
        `${t.employeesCount} xodim`,
        '',
        '',
        '',
        '',
        '',
        '',
        t.workedShiftsCount,
        t.openShiftsCount,
        t.flaggedLongShiftsCount,
        formatHoursDecimal(t.regularMinutes),
        t.regularPayUzs,
        formatHoursDecimal(t.overtimeMinutes),
        t.overtimePayUzs,
        t.unpaidExitMinutes,
        t.paidExitMinutes,
        t.taskRewardsTotalUzs,
        t.bonusesTotalUzs,
        t.penaltiesTotalUzs,
        t.netPayableUzs,
        '',
      ]
        .map(toCsvCell)
        .join(',')
    );

    return '\uFEFF' + lines.join('\r\n');
  }

  return {
    parseMinutes,
    formatUzs,
    formatHoursDecimal,
    formatDurationUz,
    maskPaymentNotes,
    toCsvCell,
    computeShiftBreakdown,
    computeEmployeePayroll,
    computeCompanyPayroll,
    buildPayrollCsv,
  };
});
