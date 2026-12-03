import {
  ACTIVE_USER_KEY,
  ALARM_NAME,
  CONFIG_STORAGE_KEY,
  DAY_NAMES,
  MONEV_API,
  REMINDER_STATE_KEY,
  USER_META_STORAGE_KEY,
  addDays,
  clampedMonthDate,
  defaultUserConfig,
  extractToken,
  findMonevTab,
  parseTimeHHMM,
  parseYMD,
  resolveApiOffDays,
  toYMD,
} from '../shared/utils.js';

const $ = (id) => document.getElementById(id);
const rp = (n) => new Intl.NumberFormat('id-ID', {
  style: 'currency', currency: 'IDR',
  minimumFractionDigits: 0, maximumFractionDigits: 0,
}).format(n);

function fmtDate(d) {
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

function showState(id) {
  ['state-loading', 'state-no-token', 'state-main'].forEach((s) => {
    $(s).style.display = (s === id) ? '' : 'none';
  });
}

async function api(path, token) {
  const r = await fetch(`${MONEV_API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error(r.status);
  const j = await r.json();
  return j.data ?? j;
}

let _gajiCache = null;
async function getGajiData() {
  if (_gajiCache) return _gajiCache;
  const r = await fetch(chrome.runtime.getURL('gaji-maganghub.json'));
  _gajiCache = await r.json();
  return _gajiCache;
}

function clean(s) {
  return s.toLowerCase()
    .replace(/\badm\b\.?/g, 'administrasi')
    .replace(/\bkab\b\.?/g, 'kabupaten')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ').trim();
}

function stripPrefix(s) {
  return s.replace(/\b(kabupaten|administrasi|kota)\b/g, '')
    .replace(/\s+/g, ' ').trim();
}

function lookupStipend(gajiData, city) {
  if (!city) return null;
  const c = clean(city);

  let found = gajiData.find((d) => clean(d.kota) === c);
  if (found) return found;

  found = gajiData.find((d) => clean(d.kota).includes(c) || c.includes(clean(d.kota)));
  if (found) return found;

  const bare = stripPrefix(c);
  found = gajiData.find((d) => stripPrefix(clean(d.kota)) === bare);
  if (found) return found;

  found = gajiData.find((d) => stripPrefix(clean(d.kota)).includes(bare));
  if (found) return found;

  const words = bare.split(' ').filter(Boolean);
  return (
    gajiData.find((d) => {
      const hay = stripPrefix(clean(d.kota));
      return words.length > 0 && words.every((w) => hay.includes(w));
    }) || null
  );
}

function computeCutoffPeriod(today, cutoffDay) {
  const safeDay = Math.min(31, Math.max(1, Number(cutoffDay) || 1));
  const candidateStart = clampedMonthDate(today.getFullYear(), today.getMonth(), safeDay);
  const start = today < candidateStart
    ? clampedMonthDate(today.getFullYear(), today.getMonth() - 1, safeDay)
    : candidateStart;
  const nextCycleStart = clampedMonthDate(start.getFullYear(), start.getMonth() + 1, safeDay);
  const end = addDays(nextCycleStart, -1);
  return { periodStart: toYMD(start), periodEnd: toYMD(end) };
}

function resolveActivePeriod(claims, home, profile, today, userConfig) {
  const todayStr = toYMD(today);

  if (userConfig.periodMode === 'manual') {
    const s = parseYMD(userConfig.manualStart);
    const e = parseYMD(userConfig.manualEnd);
    if (s && e) {
      const [start, end] = s <= e ? [s, e] : [e, s];
      return { periodStart: toYMD(start), periodEnd: toYMD(end), label: 'Periode manual' };
    }
  }

  if (userConfig.periodMode === 'cutoff') {
    const p = computeCutoffPeriod(today, userConfig.cutoffDay);
    return { ...p, label: `Cut-off tgl ${userConfig.cutoffDay}` };
  }

  const normalizedClaims = (Array.isArray(claims) ? claims : [])
    .map((c) => ({
      start: String(c?.period_start ?? '').slice(0, 10),
      end: String(c?.period_end ?? '').slice(0, 10),
    }))
    .filter((c) => parseYMD(c.start) && parseYMD(c.end));

  const activeClaim = normalizedClaims.find((c) => c.start <= todayStr && todayStr <= c.end);
  if (activeClaim) {
    return { periodStart: activeClaim.start, periodEnd: activeClaim.end, label: 'Periode aktif' };
  }

  const homeStart = String(home?.period_start ?? '').slice(0, 10);
  const homeEnd = String(home?.period_end ?? '').slice(0, 10);
  if (parseYMD(homeStart) && parseYMD(homeEnd) && homeStart <= todayStr && todayStr <= homeEnd) {
    return { periodStart: homeStart, periodEnd: homeEnd, label: 'Periode aktif' };
  }

  if (normalizedClaims.length > 0) {
    const sorted = [...normalizedClaims].sort((a, b) => b.start.localeCompare(a.start));
    const last = sorted[0];
    const lastStart = parseYMD(last.start);
    const lastEnd = parseYMD(last.end);

    if (todayStr > last.end) {
      const anchorDay = lastStart.getDate();
      let start = addDays(lastEnd, 1);
      let end = addDays(clampedMonthDate(start.getFullYear(), start.getMonth() + 1, anchorDay), -1);

      for (let i = 0; i < 36 && todayStr > toYMD(end); i++) {
        start = addDays(end, 1);
        end = addDays(clampedMonthDate(start.getFullYear(), start.getMonth() + 1, anchorDay), -1);
      }
      return { periodStart: toYMD(start), periodEnd: toYMD(end), label: 'Periode estimasi' };
    }

    const earliestStart = parseYMD(sorted[sorted.length - 1].start);
    const inferred = computeCutoffPeriod(today, earliestStart.getDate());
    return { ...inferred, label: 'Periode estimasi' };
  }

  const profileStart = parseYMD(profile?.internship_start_date || profile?.start_date || home?.internship_start_date);
  if (profileStart) {
    const inferred = computeCutoffPeriod(today, profileStart.getDate());
    return { ...inferred, label: 'Periode estimasi' };
  }

  const fallback = computeCutoffPeriod(today, 1);
  return { ...fallback, label: 'Bulan berjalan' };
}

function countWorkingDays(from, to, offDayNames, holidaySet) {
  const offDayNums = new Set(
    offDayNames
      .map((d) => DAY_NAMES.indexOf(d))
      .filter((n) => n >= 0)
  );
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  if (start > end) return 0;

  let count = 0;
  let cur = start;
  while (cur <= end) {
    const dow = cur.getDay();
    const ymd = toYMD(cur);
    if (!offDayNums.has(dow) && !holidaySet.has(ymd)) count++;
    cur = addDays(cur, 1);
  }
  return count;
}

function getUserStorageKey(profile) {
  return String(profile?.id ?? profile?.user_id ?? profile?.email ?? 'default');
}

async function loadUserConfig(userKey) {
  const stored = await chrome.storage.local.get([CONFIG_STORAGE_KEY, 'monev_city_override']);
  const all = stored[CONFIG_STORAGE_KEY] || {};
  const saved = all[userKey] || {};
  const merged = { ...defaultUserConfig(), ...saved };
  if (!merged.cityOverride && stored.monev_city_override) {
    merged.cityOverride = stored.monev_city_override;
  }
  return merged;
}

async function saveUserConfig(userKey, config) {
  const stored = await chrome.storage.local.get(CONFIG_STORAGE_KEY);
  const all = stored[CONFIG_STORAGE_KEY] || {};
  all[userKey] = config;
  await chrome.storage.local.set({ [CONFIG_STORAGE_KEY]: all, [ACTIVE_USER_KEY]: userKey });
}

async function saveUserMeta(userKey, meta) {
  const stored = await chrome.storage.local.get(USER_META_STORAGE_KEY);
  const all = stored[USER_META_STORAGE_KEY] || {};
  all[userKey] = meta;
  await chrome.storage.local.set({ [USER_META_STORAGE_KEY]: all, [ACTIVE_USER_KEY]: userKey });
}

function populateCitySelect(selectEl, gajiData, includeAutoOption, selectedValue) {
  selectEl.textContent = '';
  const firstOpt = document.createElement('option');
  firstOpt.value = '';
  firstOpt.textContent = includeAutoOption ? 'Otomatis (dari profil)' : '-- Pilih kota magang --';
  selectEl.appendChild(firstOpt);

  for (const d of gajiData) {
    const opt = document.createElement('option');
    opt.value = d.kota;
    opt.textContent = `${d.kota} · ${d.provinsi}`;
    selectEl.appendChild(opt);
  }
  selectEl.value = selectedValue || '';
}

function renderDowGrid(gridEl, selectedDays, disabled) {
  gridEl.classList.toggle('is-disabled', disabled);
  const activeSet = new Set(selectedDays);
  for (const chip of gridEl.querySelectorAll('.dow-chip')) {
    chip.classList.toggle('is-off', activeSet.has(chip.dataset.day));
  }
}

function computeStipendSummary(bulanan, totalHariKerja, hariHadir, hariCuti, maxPaidLeave) {
  const harian = totalHariKerja > 0 ? Math.floor(bulanan / totalHariKerja) : 0;
  const cutiDibayar = Math.min(hariCuti, Math.max(0, Number(maxPaidLeave) || 0));
  const hariTerbayar = Math.min(hariHadir + cutiDibayar, totalHariKerja);
  const earned = (hariTerbayar === totalHariKerja && totalHariKerja > 0)
    ? bulanan
    : hariTerbayar * harian;
  return { harian, earned };
}

function initSettingsUI(state) {
  const btnSettings = $('btn-settings');
  const viewDashboard = $('view-dashboard');
  const viewSettings = $('view-settings');
  const selPeriodMode = $('cfg-period-mode');
  const rowCutoff = $('cfg-cutoff-row');
  const rowManual = $('cfg-manual-row');
  const inpCutoffDay = $('cfg-cutoff-day');
  const inpManualStart = $('cfg-manual-start');
  const inpManualEnd = $('cfg-manual-end');
  const chkOffAuto = $('cfg-offdays-auto');
  const dowGrid = $('cfg-dow-grid');
  const inpHoliday = $('cfg-extra-holiday-input');
  const btnAddHoliday = $('btn-add-holiday');
  const holidayListEl = $('cfg-holiday-chips');
  const inpMaxLeave = $('cfg-max-leave');
  const selCity = $('cfg-city-override');
  const chkRemEnabled = $('cfg-reminder-enabled');
  const rowRemControls = $('cfg-reminder-controls');
  const inpRemTime = $('cfg-reminder-time');
  const chkRemSilent = $('cfg-reminder-silent');
  const btnTestNotif = $('btn-test-notif');
  const elTestNotifStatus = $('el-test-notif-status');
  const elReminderSchedule = $('el-reminder-schedule');
  const btnSave = $('btn-save-cfg');
  const btnCancel = $('btn-cancel-cfg');
  const btnReset = $('btn-reset-cfg');

  let draftOffDays = [];
  let draftExtraHolidays = [];

  function syncPeriodModeVisibility() {
    const mode = selPeriodMode.value;
    rowCutoff.style.display = mode === 'cutoff' ? '' : 'none';
    rowManual.style.display = mode === 'manual' ? '' : 'none';
  }

  function syncDowChips() {
    const isAuto = chkOffAuto.checked;
    renderDowGrid(dowGrid, isAuto ? state.apiOffDays : draftOffDays, isAuto);
  }

  function syncReminderState() {
    const enabled = chkRemEnabled.checked;
    rowRemControls.classList.toggle('is-disabled', !enabled);
    inpRemTime.disabled = !enabled;
    chkRemSilent.disabled = !enabled;
  }

  function renderHolidayChips() {
    holidayListEl.textContent = '';
    for (const ymd of draftExtraHolidays) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const d = parseYMD(ymd);
      const label = document.createElement('span');
      label.textContent = d ? fmtDate(d) : ymd;
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.textContent = '×';
      rmBtn.title = 'Hapus';
      rmBtn.addEventListener('click', () => {
        draftExtraHolidays = draftExtraHolidays.filter((item) => item !== ymd);
        renderHolidayChips();
      });
      chip.appendChild(label);
      chip.appendChild(rmBtn);
      holidayListEl.appendChild(chip);
    }
  }

  async function refreshReminderScheduleHint() {
    try {
      const [alarm, store] = await Promise.all([
        chrome.alarms.get(ALARM_NAME),
        chrome.storage.local.get(REMINDER_STATE_KEY),
      ]);
      const parts = [];
      if (alarm?.scheduledTime) {
        const d = new Date(alarm.scheduledTime);
        const todayStr = toYMD(new Date());
        const dayLabel = toYMD(d) === todayStr ? 'Hari ini' : fmtDate(d);
        const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        parts.push(`Jadwal: ${dayLabel} ${hm}`);
      } else if (chkRemEnabled.checked) {
        parts.push('Jadwal: belum tersinkron');
      }
      const lastStatus = store?.[REMINDER_STATE_KEY]?.[state.userKey]?.lastStatus;
      if (lastStatus) parts.push(`Terakhir: ${lastStatus}`);
      if (parts.length > 0) {
        elReminderSchedule.style.display = '';
        elReminderSchedule.textContent = parts.join(' · ');
      } else {
        elReminderSchedule.style.display = 'none';
      }
    } catch {
      elReminderSchedule.style.display = 'none';
    }
  }

  async function clearTodayReminderLock() {
    const store = await chrome.storage.local.get(REMINDER_STATE_KEY);
    const remState = store[REMINDER_STATE_KEY] || {};
    if (remState[state.userKey]?.lastNotifiedDate) {
      remState[state.userKey] = { ...remState[state.userKey], lastNotifiedDate: null };
      await chrome.storage.local.set({ [REMINDER_STATE_KEY]: remState });
    }
  }

  function loadFormFromConfig() {
    const cfg = state.userConfig;
    selPeriodMode.value = cfg.periodMode;
    inpCutoffDay.value = cfg.cutoffDay;
    inpManualStart.value = cfg.manualStart || state.currentPeriod.periodStart || '';
    inpManualEnd.value = cfg.manualEnd || state.currentPeriod.periodEnd || '';
    chkOffAuto.checked = cfg.offDaysAuto;
    draftOffDays = cfg.offDays.length > 0 ? [...cfg.offDays] : [...state.apiOffDays];
    draftExtraHolidays = [...cfg.extraHolidays];
    inpMaxLeave.value = cfg.maxPaidLeave;
    chkRemEnabled.checked = cfg.reminderEnabled;
    inpRemTime.value = parseTimeHHMM(cfg.reminderTime).text;
    chkRemSilent.checked = cfg.reminderSilent;
    elTestNotifStatus.style.display = 'none';
    populateCitySelect(selCity, state.gajiData, true, cfg.cityOverride);
    syncPeriodModeVisibility();
    syncDowChips();
    syncReminderState();
    renderHolidayChips();
    refreshReminderScheduleHint();
  }

  function toggleSettings(open) {
    const show = typeof open === 'boolean' ? open : viewSettings.style.display === 'none';
    if (show) loadFormFromConfig();
    viewSettings.style.display = show ? '' : 'none';
    viewDashboard.style.display = show ? 'none' : '';
    btnSettings.classList.toggle('active', show);
  }

  btnSettings.addEventListener('click', () => toggleSettings());
  btnCancel.addEventListener('click', () => toggleSettings(false));
  selPeriodMode.addEventListener('change', syncPeriodModeVisibility);
  chkRemEnabled.addEventListener('change', syncReminderState);

  chkOffAuto.addEventListener('change', () => {
    if (!chkOffAuto.checked && draftOffDays.length === 0 && state.apiOffDays.length > 0) {
      draftOffDays = [...state.apiOffDays];
    }
    syncDowChips();
  });

  for (const chip of dowGrid.querySelectorAll('.dow-chip')) {
    chip.addEventListener('click', () => {
      if (chkOffAuto.checked) return;
      const day = chip.dataset.day;
      draftOffDays = draftOffDays.includes(day)
        ? draftOffDays.filter((d) => d !== day)
        : [...draftOffDays, day];
      syncDowChips();
    });
  }

  btnAddHoliday.addEventListener('click', () => {
    const val = inpHoliday.value;
    if (!parseYMD(val)) return;
    if (!draftExtraHolidays.includes(val)) {
      draftExtraHolidays = [...draftExtraHolidays, val].sort();
      renderHolidayChips();
    }
    inpHoliday.value = '';
  });

  btnTestNotif.addEventListener('click', async () => {
    elTestNotifStatus.style.display = '';
    elTestNotifStatus.className = 'cfg-hint';
    elTestNotifStatus.textContent = 'Mengirim notifikasi tes...';
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'TEST_NOTIFICATION',
        time: inpRemTime.value,
        silent: chkRemSilent.checked,
      });
      if (res?.ok) {
        elTestNotifStatus.textContent = 'Notifikasi tes terkirim! Cek pojok layar / Notification Center.';
      } else {
        elTestNotifStatus.className = 'cfg-hint is-error';
        elTestNotifStatus.textContent = `Gagal mengirim: ${res?.error || 'unknown error'}`;
      }
    } catch (err) {
      elTestNotifStatus.className = 'cfg-hint is-error';
      elTestNotifStatus.textContent = `Gagal mengirim: ${err?.message || err}`;
    }
  });

  btnSave.addEventListener('click', async () => {
    const prevTime = state.userConfig.reminderTime;
    const prevEnabled = state.userConfig.reminderEnabled;
    const nextConfig = {
      periodMode: selPeriodMode.value,
      cutoffDay: Math.min(31, Math.max(1, parseInt(inpCutoffDay.value, 10) || 1)),
      manualStart: inpManualStart.value,
      manualEnd: inpManualEnd.value,
      offDaysAuto: chkOffAuto.checked,
      offDays: [...draftOffDays],
      extraHolidays: [...draftExtraHolidays],
      maxPaidLeave: Math.max(0, parseInt(inpMaxLeave.value, 10) || 0),
      cityOverride: selCity.value,
      reminderEnabled: chkRemEnabled.checked,
      reminderTime: parseTimeHHMM(inpRemTime.value).text,
      reminderSilent: chkRemSilent.checked,
    };
    if (nextConfig.reminderTime !== prevTime || (!prevEnabled && nextConfig.reminderEnabled)) {
      await clearTodayReminderLock();
    }
    state.userConfig = nextConfig;
    await saveUserConfig(state.userKey, nextConfig);
    await chrome.runtime.sendMessage({ type: 'SYNC_REMINDER' }).catch(() => { });
    state.renderDashboard();
    toggleSettings(false);
  });

  btnReset.addEventListener('click', async () => {
    await clearTodayReminderLock();
    state.userConfig = defaultUserConfig();
    await saveUserConfig(state.userKey, state.userConfig);
    await chrome.storage.local.remove('monev_city_override');
    await chrome.runtime.sendMessage({ type: 'SYNC_REMINDER' }).catch(() => { });
    state.renderDashboard();
    toggleSettings(false);
  });
}

async function main() {
  showState('state-loading');

  const tab = await findMonevTab();
  if (!tab) { showState('state-no-token'); return; }

  let token;
  try { token = await extractToken(tab.id); } catch { /* skip */ }
  if (!token) { showState('state-no-token'); return; }

  let gajiData, profile, home, attendances, holidays, claims;
  try {
    [gajiData, profile, home, attendances, holidays, claims] = await Promise.all([
      getGajiData(),
      api('/api/v1/users/me', token),
      api('/api/v1/users/me/home', token).catch(() => null),
      api('/api/v1/attendances?limit=200', token).catch(() => []),
      api('/api/v1/holidays', token).catch(() => []),
      api('/api/v1/stipend-claims', token).catch(() => []),
    ]);
  } catch {
    showState('state-no-token');
    return;
  }

  showState('state-main');
  $('el-user-name').textContent = profile.name || profile.email || '—';

  const userKey = getUserStorageKey(profile);
  const userConfig = await loadUserConfig(userKey);
  const { hasApiOffDays, offDays: apiOffDays } = resolveApiOffDays(profile);

  const apiHolidayDates = (Array.isArray(holidays) ? holidays : [])
    .filter((h) => {
      if (!h || !h.date) return false;
      if (h.scope === 'NATIONAL') return true;
      if (profile.internship_location_province_code && h.province_code === profile.internship_location_province_code) return true;
      if (profile.internship_location_regency_code && h.regency_code === profile.internship_location_regency_code) return true;
      return false;
    })
    .map((h) => String(h.date).slice(0, 10))
    .filter((d) => Boolean(parseYMD(d)));

  await saveUserMeta(userKey, { apiOffDays, apiHolidayDates });
  chrome.runtime.sendMessage({ type: 'SYNC_REMINDER' }).catch(() => { });

  const state = {
    gajiData,
    profile,
    home,
    attendances: Array.isArray(attendances) ? attendances : [],
    claims: Array.isArray(claims) ? claims : [],
    userKey,
    userConfig,
    hasApiOffDays,
    apiOffDays,
    apiHolidayDates,
    currentPeriod: { periodStart: '', periodEnd: '' },
    renderDashboard: () => { },
  };

  let inlineOffDays = [];
  const offDaysPicker = $('offdays-picker');
  const offDaysGrid = $('el-offdays-grid');

  for (const chip of offDaysGrid.querySelectorAll('.dow-chip')) {
    chip.addEventListener('click', () => {
      const day = chip.dataset.day;
      inlineOffDays = inlineOffDays.includes(day)
        ? inlineOffDays.filter((d) => d !== day)
        : [...inlineOffDays, day];
      renderDowGrid(offDaysGrid, inlineOffDays, false);
    });
  }

  $('btn-apply-offdays').addEventListener('click', async () => {
    state.userConfig.offDaysAuto = false;
    state.userConfig.offDays = [...inlineOffDays];
    await saveUserConfig(state.userKey, state.userConfig);
    chrome.runtime.sendMessage({ type: 'SYNC_REMINDER' }).catch(() => { });
    renderDashboard();
  });

  function renderDashboard() {
    const today = new Date();
    const todayLocal = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const todayStr = toYMD(todayLocal);

    const period = resolveActivePeriod(state.claims, state.home, state.profile, todayLocal, state.userConfig);
    state.currentPeriod = period;

    const periodStart = parseYMD(period.periodStart);
    const periodEnd = parseYMD(period.periodEnd);

    $('el-period-label').textContent = period.label;
    $('el-period').textContent = periodStart && periodEnd
      ? `${fmtDate(periodStart)} – ${fmtDate(periodEnd)}`
      : '—';

    const needsOffDaysChoice = state.userConfig.offDaysAuto && !state.hasApiOffDays;
    if (needsOffDaysChoice) {
      inlineOffDays = [...state.userConfig.offDays];
      renderDowGrid(offDaysGrid, inlineOffDays, false);
      offDaysPicker.style.display = '';
    } else {
      offDaysPicker.style.display = 'none';
    }

    const offDays = state.userConfig.offDaysAuto ? state.apiOffDays : state.userConfig.offDays;
    const holidaySet = new Set([
      ...state.apiHolidayDates,
      ...state.userConfig.extraHolidays,
    ]);

    let totalHariKerja = 0;
    let hariSudahLewat = 0;
    let hariSisa = 0;
    if (periodStart && periodEnd) {
      const capEnd = todayLocal < periodEnd ? todayLocal : periodEnd;
      totalHariKerja = countWorkingDays(periodStart, periodEnd, offDays, holidaySet);
      hariSudahLewat = countWorkingDays(periodStart, capEnd, offDays, holidaySet);
      hariSisa = Math.max(0, totalHariKerja - hariSudahLewat);
    }

    const fromStr = period.periodStart;
    const toStr = period.periodEnd;
    const list = state.attendances.filter((a) => {
      const d = String(a?.date ?? '').slice(0, 10);
      return d >= fromStr && d <= toStr;
    });

    const hariHadir = list.filter((a) => (a.status || '').toUpperCase() === 'PRESENT').length;
    const hariCuti = list.filter((a) => (a.status || '').toUpperCase() === 'ON_LEAVE').length;

    $('el-total-hari').textContent = totalHariKerja;
    $('el-hadir').textContent = hariHadir;
    $('el-cuti').textContent = hariCuti;
    $('el-sisa').textContent = hariSisa;

    const todayVal = $('el-today-val');
    const todayDowName = DAY_NAMES[todayLocal.getDay()];
    const todayAtt = list.find((a) => String(a?.date ?? '').slice(0, 10) === todayStr);
    const todayStatus = (todayAtt?.status || '').toUpperCase();
    const hasAttendance = state.home ? Boolean(state.home.has_attendance) : todayStatus === 'PRESENT';
    const isOnLeave = todayStatus === 'ON_LEAVE';
    const isOffDay = state.userConfig.offDaysAuto && state.home
      ? (state.home.is_scheduled_off_day || offDays.includes(todayDowName))
      : offDays.includes(todayDowName);
    const isHoliday = Boolean(state.home?.is_holiday) || holidaySet.has(todayStr);

    if (hasAttendance) {
      todayVal.textContent = 'Sudah absen';
      todayVal.className = 'today-val today-hadir';
    } else if (isOnLeave) {
      todayVal.textContent = 'Cuti';
      todayVal.className = 'today-val today-libur';
    } else if (isOffDay || isHoliday) {
      todayVal.textContent = 'Libur';
      todayVal.className = 'today-val today-libur';
    } else if (state.home && !state.home.active_internship) {
      todayVal.textContent = 'Tidak aktif';
      todayVal.className = 'today-val today-libur';
    } else {
      todayVal.textContent = 'Belum absen';
      todayVal.className = 'today-val today-belum';
    }

    const remFooter = $('el-reminder-footer');
    if (state.userConfig.reminderEnabled) {
      remFooter.textContent = `Pengingat: ${parseTimeHHMM(state.userConfig.reminderTime).text}`;
      remFooter.className = 'footer-rem is-on';
    } else {
      remFooter.textContent = 'Pengingat: Nonaktif';
      remFooter.className = 'footer-rem';
    }

    const cityRaw = state.userConfig.cityOverride
      || state.profile.internship_location_regency_name
      || state.profile.internship_company_regency_name
      || null;

    const stipend = lookupStipend(state.gajiData, cityRaw);

    if (stipend) {
      $('city-picker').style.display = 'none';
      $('el-kota').textContent = stipend.kota;
      $('el-provinsi').textContent = stipend.provinsi;
      const bulanan = stipend.uang_saku;
      const { harian, earned } = computeStipendSummary(
        bulanan, totalHariKerja, hariHadir, hariCuti, state.userConfig.maxPaidLeave
      );
      $('el-bulanan').textContent = rp(bulanan);
      $('el-harian').textContent = rp(harian);
      $('el-earned').textContent = rp(earned);
    } else {
      $('el-kota').textContent = cityRaw || 'Tidak diketahui';
      $('el-provinsi').textContent = '?';
      $('el-bulanan').textContent = '—';
      $('el-harian').textContent = '—';
      $('el-earned').textContent = '—';
      const sel = $('el-city-select');
      populateCitySelect(sel, state.gajiData, false, '');
      $('city-picker').style.display = '';
    }
  }

  $('el-city-select').addEventListener('change', async (e) => {
    const val = e.target.value;
    if (!val || !lookupStipend(state.gajiData, val)) return;
    state.userConfig.cityOverride = val;
    await saveUserConfig(state.userKey, state.userConfig);
    renderDashboard();
  });

  state.renderDashboard = renderDashboard;
  initSettingsUI(state);
  renderDashboard();
}

main();
