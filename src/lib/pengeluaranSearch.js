/**
 * Helper pencarian Pengeluaran (server-side via PostgREST `.or()`).
 *
 * Satu kata kunci mencari ke nama, keterangan, kategori, lokasi, dan unit.
 * Kata kunci angka (mis. "63500", "63.500", "Rp63.500") juga dicocokkan
 * persis ke nominal `jumlah`, titik pemisah ribuan diabaikan.
 */

export const PENGELUARAN_SEARCH_COLUMNS = [
  'nama_pengeluaran',
  'keterangan',
  'category',
  'apartment_location',
  'room_number',
];

/** Rapikan kata kunci: trim + buang awalan "Rp" untuk pencarian nominal. */
export function normalizePengeluaranSearch(keyword) {
  const trimmed = String(keyword ?? '').trim();
  return trimmed.replace(/^rp\s*/i, '').trim();
}

/**
 * Nominal dari kata kunci angka, atau null bila kata kunci bukan angka.
 * "63.500" -> 63500, "63500" -> 63500, "kevin" -> null, "sky 26q" -> null.
 */
export function parsePengeluaranSearchAmount(keyword) {
  const normalized = normalizePengeluaranSearch(keyword);
  if (!/^\d[\d. ]*$/.test(normalized)) return null;
  const digits = normalized.replace(/[^\d]/g, '');
  if (!digits) return null;
  const amount = Number(digits);
  return Number.isSafeInteger(amount) ? amount : null;
}

/**
 * Sanitasi kata kunci untuk pola ilike di dalam filter `.or()` PostgREST:
 * - karakter pemisah sintaks or() (koma, kurung, kutip, bintang) dibuang
 *   supaya tidak bisa menyuntikkan kondisi filter tambahan;
 * - wildcard LIKE (% dan _) serta backslash di-escape supaya dicari apa adanya.
 */
export function sanitizePengeluaranSearchTerm(keyword) {
  return normalizePengeluaranSearch(keyword)
    .replace(/[,()"'*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

/**
 * String filter untuk `query.or(...)`, atau null bila kata kunci kosong.
 * Contoh: "kevin" ->
 *   nama_pengeluaran.ilike.%kevin%,keterangan.ilike.%kevin%,...
 * Contoh: "63.500" -> ...teks...,jumlah.eq.63500
 */
export function buildPengeluaranSearchOrFilter(keyword) {
  const term = sanitizePengeluaranSearchTerm(keyword);
  if (!term) return null;

  const conditions = PENGELUARAN_SEARCH_COLUMNS.map(
    (column) => `${column}.ilike.%${term}%`
  );

  const amount = parsePengeluaranSearchAmount(keyword);
  if (amount !== null) {
    conditions.push(`jumlah.eq.${amount}`);
  }

  return conditions.join(',');
}
