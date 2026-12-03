import {
  ACTIVE_USER_KEY,
  ALARM_NAME,
  CONFIG_STORAGE_KEY,
  DAY_NAMES,
  MONEV_API,
  MONEV_URL,
  REMINDER_STATE_KEY,
  USER_META_STORAGE_KEY,
  computeNextAlarmTimestamp,
  defaultUserConfig,
  extractToken,
  findMonevTab,
  parseTimeHHMM,
  toYMD,
} from './shared/utils.js';

let _iconDataUrl = null;
let _syncQueue = Promise.resolve();

async function getNotificationIconUrl() {
  if (_iconDataUrl) return _iconDataUrl;
  const fallback = chrome.runtime.getURL('icons/icon128.png');
  try {
    const res = await fetch(fallback);
    if (!res.ok) return fallback;
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    _iconDataUrl = `data:image/png;base64,${btoa(binary)}`;
    return _iconDataUrl;
  } catch {
    return fallback;
  }
}

async function getActiveReminderTarget() {
  const stored = await chrome.storage.local.get([CONFIG_STORAGE_KEY, USER_META_STORAGE_KEY, ACTIVE_USER_KEY]);
  const allConfigs = stored[CONFIG_STORAGE_KEY] || {};
  const allMeta = stored[USER_META_STORAGE_KEY] || {};
  const userKey = stored[ACTIVE_USER_KEY] || Object.keys(allConfigs)[0] || 'default';
  const config = { ...defaultUserConfig(), ...(allConfigs[userKey] || {}) };
  const meta = allMeta[userKey] || { apiOffDays: [], apiHolidayDates: [] };
  return { userKey, config, meta };
}

function syncReminderAlarm(minDelayMs = 0) {
  _syncQueue = _syncQueue.then(async () => {
    const { config } = await getActiveReminderTarget();
    await chrome.alarms.clear(ALARM_NAME);
    if (!config.reminderEnabled) return;
    const baseNow = new Date(Date.now() + minDelayMs);
    const when = computeNextAlarmTimestamp(baseNow, config.reminderTime);
    await chrome.alarms.create(ALARM_NAME, { when });
  }).catch(() => { });
  return _syncQueue;
}

async function saveReminderStatus(userKey, statusText, notifiedDate = null) {
  const store = await chrome.storage.local.get(REMINDER_STATE_KEY);
  const remState = store[REMINDER_STATE_KEY] || {};
  const prev = remState[userKey] || {};
  remState[userKey] = {
    lastNotifiedDate: notifiedDate ?? prev.lastNotifiedDate ?? null,
    lastStatus: statusText,
    lastCheckAt: Date.now(),
  };
  await chrome.storage.local.set({ [REMINDER_STATE_KEY]: remState });
}

async function showNotification({ id, title, message, silent }) {
  const iconUrl = await getNotificationIconUrl();
  await chrome.notifications.create(id, {
    type: 'basic',
    iconUrl,
    title,
    message,
    silent: Boolean(silent),
    priority: 2,
  });
}

async function fetchLiveHomeStatus() {
  const tab = await findMonevTab();
  if (!tab) return null;
  let token = null;
  try {
    token = await extractToken(tab.id);
  } catch {
    return null;
  }
  if (!token) return null;

  try {
    const r = await fetch(`${MONEV_API}/api/v1/users/me/home`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j.data ?? j;
  } catch {
    return null;
  }
}

async function handleDailyAlarm() {
  await syncReminderAlarm(5 * 60 * 1000);

  const { userKey, config, meta } = await getActiveReminderTarget();
  if (!config.reminderEnabled) return;

  const now = new Date();
  const todayStr = toYMD(now);
  const { hour, minute, text } = parseTimeHHMM(config.reminderTime);
  const targetToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (targetToday.getTime() - now.getTime() > 5 * 60 * 1000) return;

  const stateStore = await chrome.storage.local.get(REMINDER_STATE_KEY);
  const remState = stateStore[REMINDER_STATE_KEY] || {};
  if (remState[userKey]?.lastNotifiedDate === todayStr) return;

  const todayDow = DAY_NAMES[now.getDay()];
  const offDays = config.offDaysAuto ? (meta.apiOffDays || []) : (config.offDays || []);
  const holidaySet = new Set([...(meta.apiHolidayDates || []), ...(config.extraHolidays || [])]);
  if (offDays.includes(todayDow) || holidaySet.has(todayStr)) {
    await saveReminderStatus(userKey, 'Dilewati: hari libur');
    return;
  }

  const home = await fetchLiveHomeStatus();
  let message = `Waktunya cek & isi kehadiran hari ini (${text}). Klik untuk buka.`;
  if (home) {
    if (home.has_attendance) {
      await saveReminderStatus(userKey, 'Dilewati: sudah absen');
      return;
    }
    if (home.is_holiday || (config.offDaysAuto && home.is_scheduled_off_day)) {
      await saveReminderStatus(userKey, 'Dilewati: hari libur');
      return;
    }
    if (!home.active_internship) {
      await saveReminderStatus(userKey, 'Dilewati: magang tidak aktif');
      return;
    }
    message = `Belum terdeteksi absen hari ini (${text}). Klik untuk buka MONEVKemnaker.`;
  }

  await showNotification({
    id: `monev-reminder-${todayStr}-${Date.now()}`,
    title: 'Reminder MONEVKemnaker',
    message,
    silent: config.reminderSilent,
  });

  await saveReminderStatus(userKey, `Terkirim (${toYMD(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')})`, todayStr);
}

async function openOrFocusMonevTab() {
  const tab = await findMonevTab();
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId != null) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return;
  }
  await chrome.tabs.create({ url: MONEV_URL });
}

chrome.runtime.onInstalled.addListener(() => {
  syncReminderAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  syncReminderAlarm();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes[CONFIG_STORAGE_KEY] || changes[ACTIVE_USER_KEY])) {
    syncReminderAlarm();
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    handleDailyAlarm();
  }
});

chrome.notifications.onClicked.addListener((notifId) => {
  chrome.notifications.clear(notifId);
  openOrFocusMonevTab();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'SYNC_REMINDER') {
    syncReminderAlarm()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'TEST_NOTIFICATION') {
    const { text } = parseTimeHHMM(msg.time);
    showNotification({
      id: `monev-test-${Date.now()}`,
      title: 'EXTMonev',
      message: `Contoh pengingat jam ${text}. Klik notifikasi untuk buka MONEVKemnaker.`,
      silent: msg.silent,
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
