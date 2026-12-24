// Identitas perangkat untuk log aktivitas.
//
// Semua karyawan memakai satu akun bersama, jadi user_id/user_name tidak
// membedakan orang. Pembeda utamanya adalah perangkat ini:
//  - kr_device_id   : UUID persisten, dibuat sekali per browser/HP.
//  - kr_device_name : nama manual yang diisi karyawan sekali
//                     (mis. "HP Budi — Skyhouse").
// Keduanya dipertahankan saat logout (lihat SupabaseAuthContext.signOut).
// Info otomatis (merk/model/OS/browser) hanya pelengkap: iPhone tidak
// membocorkan model persis dan Android Chrome membekukan user-agent,
// jadi jangan jadikan itu identitas utama.
import { APP_VERSION } from '@/lib/appVersion';

export const DEVICE_ID_KEY = 'kr_device_id';
export const DEVICE_NAME_KEY = 'kr_device_name';
const DEVICE_NAME_SNOOZE_KEY = 'kr_device_name_snoozed_at';

const storage = () => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
};

const newUuid = () => {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch { /* fallback di bawah */ }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export const getDeviceId = () => {
  const ls = storage();
  if (!ls) return null;
  let id = ls.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = newUuid();
    try { ls.setItem(DEVICE_ID_KEY, id); } catch { /* private mode */ }
  }
  return id;
};

export const getDeviceName = () => storage()?.getItem(DEVICE_NAME_KEY)?.trim() || null;

export const setDeviceName = (name) => {
  const ls = storage();
  if (!ls) return null;
  const clean = String(name || '').trim().slice(0, 80);
  if (clean) ls.setItem(DEVICE_NAME_KEY, clean);
  else ls.removeItem(DEVICE_NAME_KEY);
  ls.removeItem(DEVICE_NAME_SNOOZE_KEY);
  return clean || null;
};

// Prompt nama perangkat boleh ditunda, tapi diingatkan lagi setelah 1 hari.
export const snoozeDeviceNamePrompt = () => {
  try { storage()?.setItem(DEVICE_NAME_SNOOZE_KEY, String(Date.now())); } catch { /* abaikan */ }
};

export const shouldPromptDeviceName = () => {
  if (getDeviceName()) return false;
  const snoozedAt = Number(storage()?.getItem(DEVICE_NAME_SNOOZE_KEY) || 0);
  return !snoozedAt || Date.now() - snoozedAt > 24 * 60 * 60 * 1000;
};

const BRAND_PATTERNS = [
  [/iPhone/i, 'Apple iPhone'],
  [/iPad/i, 'Apple iPad'],
  [/SM-[A-Z0-9]+|Samsung/i, 'Samsung'],
  [/Redmi|POCO|Xiaomi|Mi \d|M2[0-9]{3}/i, 'Xiaomi'],
  [/CPH\d+|Oppo/i, 'Oppo'],
  [/vivo|V2[0-9]{3}/i, 'Vivo'],
  [/RMX\d+|Realme/i, 'Realme'],
  [/Infinix/i, 'Infinix'],
  [/itel/i, 'Itel'],
  [/TECNO/i, 'Tecno'],
  [/Huawei|HUAWEI/i, 'Huawei'],
  [/Pixel/i, 'Google Pixel'],
  [/OnePlus/i, 'OnePlus'],
];

export const parseUserAgent = (ua = '') => {
  let os = null; let osVersion = null;
  const android = ua.match(/Android[ /]([0-9.]+)/i);
  const ios = ua.match(/OS ([0-9_]+) like Mac OS X/i);
  if (android) { os = 'Android'; osVersion = android[1]; }
  else if (ios) { os = 'iOS'; osVersion = ios[1].replace(/_/g, '.'); }
  else if (/Windows NT ([0-9.]+)/i.test(ua)) { os = 'Windows'; osVersion = ua.match(/Windows NT ([0-9.]+)/i)[1]; }
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = null;
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  const brand = BRAND_PATTERNS.find(([re]) => re.test(ua))?.[1] || null;

  // Model dari UA Android: segmen setelah "Android x;" sebelum "Build/"
  let model = null;
  const androidModel = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build\/|\))/i);
  if (androidModel && !/^(K|wv)$/i.test(androidModel[1].trim())) model = androidModel[1].trim();
  if (/iPhone/i.test(ua)) model = 'iPhone (model persis tidak terbaca)';
  if (/iPad/i.test(ua)) model = 'iPad (model persis tidak terbaca)';

  return { brand, model, os, osVersion, browser };
};

export const collectDeviceInfo = async () => {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const ua = nav.userAgent || '';
  const parsed = parseUserAgent(ua);
  let model = parsed.model;
  let platform = null;
  let platformVersion = null;

  // Client Hints: di Android Chrome ini memberi model yang lebih akurat
  // daripada UA yang dibekukan. Tidak tersedia di iOS/Firefox.
  try {
    if (nav.userAgentData?.getHighEntropyValues) {
      const hints = await nav.userAgentData.getHighEntropyValues(['model', 'platform', 'platformVersion']);
      if (hints?.model) model = hints.model;
      platform = hints?.platform || null;
      platformVersion = hints?.platformVersion || null;
    }
  } catch { /* abaikan, fallback UA */ }

  const standalone =
    (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)')?.matches) ||
    nav.standalone === true;

  return {
    brand: parsed.brand,
    model,
    os: platform || parsed.os,
    os_version: platformVersion || parsed.osVersion,
    browser: parsed.browser,
    screen: typeof window !== 'undefined' && window.screen
      ? `${window.screen.width}x${window.screen.height}`
      : null,
    display_mode: standalone ? 'pwa' : 'browser',
    timezone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return null; } })(),
    language: nav.language || null,
    app_version: APP_VERSION,
    user_agent: ua || null,
  };
};

export const getDeviceIdentity = async () => ({
  device_id: getDeviceId(),
  device_name: getDeviceName(),
  device_info: await collectDeviceInfo(),
});
