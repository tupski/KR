// Helper murni untuk Laporan Kamar (KetersediaanKamar).
//
// Dua bug yang diperbaiki di sini:
// 1. Query laporan sebelumnya mengambil semua baris sekaligus, sehingga
//    kepotong diam-diam di batas default Supabase (±1.000 baris) dan total
//    rentang panjang/Per Bulan jadi jauh lebih kecil dari jumlah harian.
//    fetchAllPages mengambil per halaman .range() sampai habis.
// 2. Tanggal awal pengeluaran sebelumnya dihitung dari
//    toISOString().slice(0, 10) (UTC), sehingga di WIB mundur 1 hari dan
//    pengeluaran hari sebelumnya ikut masuk. Batas tanggal sekarang
//    eksplisit Asia/Jakarta (UTC+7, tanpa DST).

export const ROOM_REPORT_PAGE_SIZE = 1000;

const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1000;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const pad2 = (value) => String(value).padStart(2, '0');

const formatDateOnly = (year, month, day) => `${year}-${pad2(month)}-${pad2(day)}`;

// Tanggal kalender (YYYY-MM-DD) -> instant 00:00 Asia/Jakarta sebagai ISO UTC.
const jakartaMidnightIso = (dateOnly) => {
  const [year, month, day] = dateOnly.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day) - JAKARTA_OFFSET_MS).toISOString();
};

// Geser tanggal kalender sejumlah hari (aritmetika UTC, aman lintas bulan/tahun).
const addDays = (dateOnly, days) => {
  const [year, month, day] = dateOnly.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return formatDateOnly(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
};

const todayJakarta = () => {
  const shifted = new Date(Date.now() + JAKARTA_OFFSET_MS);
  return formatDateOnly(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
};

/**
 * Batas laporan untuk mode Per Bulan / Rentang Tanggal.
 * - fromIso: inklusif, 00:00 Asia/Jakarta tanggal awal.
 * - toIso: eksklusif, 00:00 Asia/Jakarta hari setelah tanggal akhir
 *   (Per Bulan: tanggal 1 bulan berikutnya).
 * - fromDateOnly/toDateOnly: tanggal lokal persis untuk kolom `tanggal`
 *   pengeluaran, keduanya inklusif.
 */
export function getRoomReportRange({ filterType, month, startDate, endDate } = {}) {
  let fromDateOnly;
  let toDateOnly;

  if (filterType === 'bulan') {
    const [yearPart, monthPart] = (month || '').split('-').map(Number);
    const year = yearPart || new Date().getFullYear();
    const monthNumber = monthPart >= 1 && monthPart <= 12 ? monthPart : 1;
    fromDateOnly = formatDateOnly(year, monthNumber, 1);
    const nextMonth = monthNumber === 12
      ? formatDateOnly(year + 1, 1, 1)
      : formatDateOnly(year, monthNumber + 1, 1);
    toDateOnly = addDays(nextMonth, -1);
    return {
      fromIso: jakartaMidnightIso(fromDateOnly),
      toIso: jakartaMidnightIso(nextMonth),
      fromDateOnly,
      toDateOnly,
    };
  }

  fromDateOnly = DATE_ONLY_RE.test(startDate || '') ? startDate : todayJakarta();
  toDateOnly = DATE_ONLY_RE.test(endDate || '') ? endDate : fromDateOnly;
  return {
    fromIso: jakartaMidnightIso(fromDateOnly),
    toIso: jakartaMidnightIso(addDays(toDateOnly, 1)),
    fromDateOnly,
    toDateOnly,
  };
}

/**
 * Ambil semua baris per halaman sampai habis.
 * buildQuery(offset, end) harus mengembalikan query Supabase yang sudah
 * di-.order() stabil (mis. id) dan di-.range(offset, end), resolve ke
 * { data, error }. Berhenti saat halaman berisi < pageSize baris.
 * Error di halaman mana pun diteruskan apa adanya ({ data: null, error }).
 */
export async function fetchAllPages(buildQuery, pageSize = ROOM_REPORT_PAGE_SIZE) {
  const rows = [];
  let offset = 0;

  for (;;) {
    const { data, error } = await buildQuery(offset, offset + pageSize - 1);
    if (error) return { data: null, error };
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) return { data: rows, error: null };
    offset += pageSize;
  }
}
