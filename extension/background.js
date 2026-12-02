import {
  ACTIVE_USER_KEY,
  CONFIG_STORAGE_KEY,
  DAY_NAMES,
  MONEV_API,
  MONEV_URL,
  USER_META_STORAGE_KEY,
  computeNextAlarmTimestamp,
  defaultUserConfig,
  extractToken,
  findMonevTab,
  parseTimeHHMM,
  toYMD,
} from './shared/utils.js';

const ALARM_NAME = 'monev-daily-reminder';
const REMINDER_STATE_KEY = 'monev_reminder_state_v1';
let _iconDataUrl = null;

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

async function syncReminderAlarm() {
  const { config } = await getActiveReminderTarget();
  await chrome.alarms.clear(ALARM_NAME);
  if (!config.reminderEnabled) return;
  const when = computeNextAlarmTimestamp(new Date(), config.reminderTime);
  await chrome.alarms.create(ALARM_NAME, { when });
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
  await syncReminderAlarm();

  const { userKey, config, meta } = await getActiveReminderTarget();
  if (!config.reminderEnabled) return;

  const now = new Date();
  const todayStr = toYMD(now);
  const { hour, minute, text } = parseTimeHHMM(config.reminderTime);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const targetMinutes = hour * 60 + minute;
  if (nowMinutes < targetMinutes) return;

  const stateStore = await chrome.storage.local.get(REMINDER_STATE_KEY);
  const remState = stateStore[REMINDER_STATE_KEY] || {};
  if (remState[userKey]?.lastNotifiedDate === todayStr) return;

  const todayDow = DAY_NAMES[now.getDay()];
  const offDays = config.offDaysAuto ? (meta.apiOffDays || []) : (config.offDays || []);
  const holidaySet = new Set([...(meta.apiHolidayDates || []), ...(config.extraHolidays || [])]);
  if (offDays.includes(todayDow) || holidaySet.has(todayStr)) return;

  const home = await fetchLiveHomeStatus();
  let message = `Waktunya cek & isi kehadiran Monev hari ini (${text}). Klik untuk buka.`;
  if (home) {
    if (home.has_attendance) return;
    if (home.is_holiday || (config.offDaysAuto && home.is_scheduled_off_day)) return;
    if (!home.active_internship) return;
    message = `Belum terdeteksi absen Monev hari ini (${text}). Klik untuk buka Kemnaker Monev.`;
  }

  await showNotification({
    id: `monev-reminder-${todayStr}`,
    title: 'Pengingat Isi Monev',
    message,
    silent: config.reminderSilent,
  });

  remState[userKey] = { lastNotifiedDate: todayStr };
  await chrome.storage.local.set({ [REMINDER_STATE_KEY]: remState });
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
      title: 'EXTMonev | TES NOTIFIKASI',
      message: `pengingat jam ${text}. Klik notifikasi untuk buka KEMNAKERMONEV.`,
      silent: msg.silent,
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
