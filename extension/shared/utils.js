export const MONEV_API    = 'https://monev-api.maganghub.kemnaker.go.id';
export const MONEV_ORIGIN = 'monev.maganghub.kemnaker.go.id';
export const MONEV_URL    = `https://${MONEV_ORIGIN}`;

export const CONFIG_STORAGE_KEY    = 'monev_configs_v1';
export const USER_META_STORAGE_KEY = 'monev_user_meta_v1';
export const ACTIVE_USER_KEY       = 'monev_active_user';
export const REMINDER_STATE_KEY    = 'monev_reminder_state_v1';
export const ALARM_NAME            = 'monev-daily-reminder';

export const DAY_NAMES = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
export const DAY_ALIASES = {
  0: 'SUNDAY',    sunday: 'SUNDAY',       sun: 'SUNDAY',    minggu: 'SUNDAY',    ahad: 'SUNDAY', min: 'SUNDAY',
  1: 'MONDAY',    monday: 'MONDAY',       mon: 'MONDAY',    senin: 'MONDAY',     sen: 'MONDAY',
  2: 'TUESDAY',   tuesday: 'TUESDAY',     tue: 'TUESDAY',   selasa: 'TUESDAY',   sel: 'TUESDAY',
  3: 'WEDNESDAY', wednesday: 'WEDNESDAY', wed: 'WEDNESDAY', rabu: 'WEDNESDAY',   rab: 'WEDNESDAY',
  4: 'THURSDAY',  thursday: 'THURSDAY',   thu: 'THURSDAY',  kamis: 'THURSDAY',   kam: 'THURSDAY',
  5: 'FRIDAY',    friday: 'FRIDAY',       fri: 'FRIDAY',    jumat: 'FRIDAY',     "jum'at": 'FRIDAY', jum: 'FRIDAY',
  6: 'SATURDAY',  saturday: 'SATURDAY',   sat: 'SATURDAY',  sabtu: 'SATURDAY',   sab: 'SATURDAY',
};

export function parseYMD(value) {
  if (!value) return null;
  const match = String(value).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year  = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day   = Number(match[3]);
  const date  = new Date(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return date;
}

export function toYMD(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function clampedMonthDate(year, monthIndex, day) {
  const probe   = new Date(year, monthIndex, 1);
  const lastDay = new Date(probe.getFullYear(), probe.getMonth() + 1, 0).getDate();
  return new Date(probe.getFullYear(), probe.getMonth(), Math.min(Math.max(1, day), lastDay));
}

export function normalizeDayList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const result = [];
  for (const item of rawList) {
    const key = typeof item === 'number' ? item : String(item).trim().toLowerCase();
    const canonical = DAY_ALIASES[key];
    if (canonical && !result.includes(canonical)) result.push(canonical);
  }
  return result;
}

export function resolveApiOffDays(profile) {
  if (Array.isArray(profile?.off_days)) {
    return { hasApiOffDays: true, offDays: normalizeDayList(profile.off_days) };
  }
  const workList = profile?.working_days ?? profile?.work_days;
  if (Array.isArray(workList)) {
    const workSet = new Set(normalizeDayList(workList));
    return { hasApiOffDays: true, offDays: DAY_NAMES.filter((d) => !workSet.has(d)) };
  }
  return { hasApiOffDays: false, offDays: [] };
}

export function defaultUserConfig() {
  return {
    periodMode: 'auto',
    cutoffDay: 1,
    manualStart: '',
    manualEnd: '',
    offDaysAuto: true,
    offDays: [],
    extraHolidays: [],
    maxPaidLeave: 3,
    cityOverride: '',
    reminderEnabled: true,
    reminderTime: '15:40',
    reminderSilent: false,
  };
}

export function parseTimeHHMM(timeStr) {
  const match = String(timeStr || '').match(/^(\d{2}):(\d{2})$/);
  if (!match) return { hour: 15, minute: 40, text: '15:40' };
  const hour   = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return { hour: 15, minute: 40, text: '15:40' };
  }
  return {
    hour,
    minute,
    text: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

export function computeNextAlarmTimestamp(now, timeStr) {
  const { hour, minute } = parseTimeHHMM(timeStr);
  let target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, minute, 0, 0);
  }
  return target.getTime();
}

export async function findMonevTab() {
  const tabs = await chrome.tabs.query({ url: `*://${MONEV_ORIGIN}/*` });
  return tabs?.[0] ?? null;
}

export async function extractToken(tabId) {
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const t = sessionStorage.getItem('monev_access_token');
      if (t) return t;
      for (let i = 0; i < sessionStorage.length; i++) {
        const v = sessionStorage.getItem(sessionStorage.key(i));
        if (typeof v === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v)) return v;
      }
      return null;
    },
  });
  return res?.[0]?.result ?? null;
}
