import { supabase } from '@/lib/customSupabaseClient';

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const STORAGE_PREFIX = 'kr_national_holidays_';

// Cache in-memory per sesi agar tidak query berulang
const memoryCache = new Map();
const inFlightRequests = new Map();

/**
 * Batas tahun yang boleh di-fetch ke API eksternal:
 * maksimal 2 tahun (tahun berjalan & tahun berikutnya).
 */
export function isWithinFetchWindow(year, referenceYear = new Date().getFullYear()) {
  return year >= referenceYear && year <= referenceYear + 1;
}

export function isRecordFresh(updatedAt, nowMs = Date.now()) {
  if (!updatedAt) return false;
  const ts = new Date(updatedAt).getTime();
  if (Number.isNaN(ts)) return false;
  return nowMs - ts < ONE_YEAR_MS;
}

function readLocalFallback(year) {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${year}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.holidays === 'object') {
      return parsed;
    }
  } catch {
    // Abaikan error localStorage (private mode / quota)
  }
  return null;
}

function writeLocalFallback(year, holidays, updatedAt) {
  try {
    localStorage.setItem(
      `${STORAGE_PREFIX}${year}`,
      JSON.stringify({ holidays, updatedAt })
    );
  } catch {
    // Abaikan error localStorage
  }
}

async function fetchFromHolidayApi(year) {
  const response = await fetch(`https://tanggalmerah.upset.dev/api/holidays?year=${year}`);
  if (!response.ok) {
    throw new Error(`Holiday API returned ${response.status}`);
  }
  const payload = await response.json();
  const map = {};
  const list = Array.isArray(payload?.data) ? payload.data : [];
  for (const item of list) {
    if (item?.date && item?.name) {
      map[item.date] = item.name;
    }
  }
  return map;
}

/**
 * Ambil data libur nasional untuk 1 tahun tertentu.
 * - Prioritaskan data dari database Supabase (`national_holidays`).
 * - Hanya fetch API eksternal jika tahun berada dalam jendela maks 2 tahun
 *   (tahun ini & tahun depan) DAN data di DB belum ada atau berumur >= 1 tahun.
 * - Simpan hasil fetch API ke database Supabase (+ fallback localStorage).
 */
export async function getHolidaysForYear(year) {
  const numericYear = Number(year);
  if (!Number.isInteger(numericYear)) return {};

  const memEntry = memoryCache.get(numericYear);
  if (memEntry && (isRecordFresh(memEntry.updatedAt) || !isWithinFetchWindow(numericYear))) {
    return memEntry.holidays;
  }

  if (inFlightRequests.has(numericYear)) {
    return inFlightRequests.get(numericYear);
  }

  const task = (async () => {
    let staleData = null;

    // 1. Cek database Supabase
    try {
      const { data, error } = await supabase
        .from('national_holidays')
        .select('holidays, updated_at')
        .eq('year', numericYear)
        .maybeSingle();

      if (!error && data) {
        const holidays = data.holidays && typeof data.holidays === 'object' ? data.holidays : {};
        if (isRecordFresh(data.updated_at) || !isWithinFetchWindow(numericYear)) {
          memoryCache.set(numericYear, { holidays, updatedAt: data.updated_at });
          writeLocalFallback(numericYear, holidays, data.updated_at);
          return holidays;
        }
        staleData = holidays;
      }
    } catch {
      // Lanjut ke fallback localStorage jika DB gagal diakses
    }

    // 2. Cek fallback localStorage jika DB belum tersedia/gagal
    const localEntry = readLocalFallback(numericYear);
    if (localEntry) {
      if (isRecordFresh(localEntry.updatedAt) || !isWithinFetchWindow(numericYear)) {
        memoryCache.set(numericYear, localEntry);
        return localEntry.holidays;
      }
      if (!staleData) staleData = localEntry.holidays;
    }

    // 3. Di luar batas maks 2 tahun → jangan fetch API eksternal
    if (!isWithinFetchWindow(numericYear)) {
      return staleData || {};
    }

    // 4. Fetch API eksternal & simpan ke database
    try {
      const holidays = await fetchFromHolidayApi(numericYear);
      const nowIso = new Date().toISOString();

      memoryCache.set(numericYear, { holidays, updatedAt: nowIso });
      writeLocalFallback(numericYear, holidays, nowIso);

      // Simpan ke database Supabase (best-effort): tulis
      // national_holidays hanya admin/super_admin (RLS), jadi
      // sinkron dari sesi karyawan akan ditolak — itu tidak
      // masalah, data libur tetap dipakai dari API + localStorage
      // dan admin yang membuka kalender akan menyinkronkannya.
      try {
        await supabase
          .from('national_holidays')
          .upsert(
            { year: numericYear, holidays, updated_at: nowIso },
            { onConflict: 'year' }
          );
      } catch {
        // Abaikan: sinkron database bukan syarat kalender tampil.
      }

      return holidays;
    } catch {
      // Jika API gagal, kembalikan data lama jika ada agar kalender tetap berfungsi
      return staleData || {};
    }
  })().finally(() => {
    inFlightRequests.delete(numericYear);
  });

  inFlightRequests.set(numericYear, task);
  return task;
}

/**
 * Ambil gabungan data libur untuk beberapa tahun sekaligus (maks 2 tahun).
 */
export async function getHolidaysForYears(years) {
  const uniqueYears = [...new Set(years.map(Number).filter(Number.isInteger))];
  const results = await Promise.all(uniqueYears.map((y) => getHolidaysForYear(y)));
  return Object.assign({}, ...results);
}
