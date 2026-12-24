/**
 * Jalur paksa pembaruan aplikasi (jaring pengaman kalau service worker
 * tidak kunjung menawarkan update):
 *   1. hapus CacheStorage aplikasi,
 *   2. unregister semua service worker origin ini,
 *   3. reload — browser mengambil index + aset terbaru dari jaringan dan
 *      mendaftarkan service worker baru.
 *
 * SENGAJA tidak menyentuh localStorage/cookies: sesi login dan draft form
 * karyawan harus selamat. Penjaga anti reload-loop: jalur otomatis hanya
 * boleh mencoba sekali per versi target (dicatat di localStorage);
 * tombol manual tetap bisa dipakai user kapan pun.
 */

export const FORCE_UPDATE_ATTEMPT_KEY = 'kr:force-update-attempted-for';

const defaultStorage = () => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch (_err) {
    return null;
  }
};

export function hasForceUpdateBeenAttempted(targetVersion, storage = defaultStorage()) {
  if (!targetVersion) return false;
  try {
    return storage?.getItem(FORCE_UPDATE_ATTEMPT_KEY) === targetVersion;
  } catch (_err) {
    return false;
  }
}

export function markForceUpdateAttempted(targetVersion, storage = defaultStorage()) {
  if (!targetVersion) return;
  try {
    storage?.setItem(FORCE_UPDATE_ATTEMPT_KEY, targetVersion);
  } catch (_err) {
    // Storage tidak tersedia: reload tetap jalan, penjaga di memori
    // komponen yang menahan pengulangan dalam sesi ini.
  }
}

/**
 * Terapkan jalur paksa lalu reload. Dependensi bisa disuntik untuk tes.
 * Kegagalan menghapus cache/unregister tidak membatalkan reload —
 * reload sendiri (navigasi network-first) sering sudah cukup.
 */
export async function forceAppUpdate({
  targetVersion = null,
  cachesImpl = typeof caches !== 'undefined' ? caches : null,
  serviceWorker =
    typeof navigator !== 'undefined' ? navigator.serviceWorker : null,
  storage = defaultStorage(),
  reload = () => window.location.reload(),
} = {}) {
  markForceUpdateAttempted(targetVersion, storage);

  try {
    if (cachesImpl?.keys) {
      const keys = await cachesImpl.keys();
      await Promise.all(keys.map((key) => cachesImpl.delete(key).catch(() => false)));
    }
  } catch (_err) {
    // lanjut ke unregister + reload
  }

  try {
    if (serviceWorker?.getRegistrations) {
      const registrations = await serviceWorker.getRegistrations();
      await Promise.all(
        registrations.map((reg) => reg.unregister().catch(() => false)),
      );
    }
  } catch (_err) {
    // lanjut ke reload
  }

  reload();
  return true;
}
