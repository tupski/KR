// Logika murni fitur Edit Pengeluaran + Riwayat Edit.
//
// Dipakai HalamanTagihan (menu Pengeluaran) untuk:
// - menghitung field yang benar-benar berubah (diff sebelum → sesudah),
//   supaya edit tanpa perubahan tidak dicatat/dihitung;
// - label "✎ Diedit ..." di kartu pengeluaran;
// - menampilkan nilai field di popup Riwayat Edit.
//
// RPC update_pengeluaran_with_history di database menghitung diff yang
// sama secara atomik; helper di sini untuk UI + metadata log aktivitas,
// dan harus tetap konsisten dengan daftar field di migration SQL.

export const PENGELUARAN_EDIT_FIELDS = [
  { key: 'nama_pengeluaran', label: 'Nama Pengeluaran' },
  { key: 'jumlah', label: 'Jumlah' },
  { key: 'tanggal', label: 'Tanggal' },
  { key: 'category', label: 'Kategori' },
  { key: 'apartment_location', label: 'Lokasi Apartemen' },
  { key: 'room_number', label: 'Nomor Kamar' },
  { key: 'keterangan', label: 'Keterangan' },
];

export const PENGELUARAN_EDIT_FIELD_LABELS = Object.fromEntries(
  PENGELUARAN_EDIT_FIELDS.map((f) => [f.key, f.label]),
);

// Samakan representasi nilai sebelum dibandingkan: teks di-trim, string
// kosong jadi null, jumlah jadi angka (string "63.500"/"63500" dari form
// maupun numeric dari database harus dianggap sama).
export const normalizePengeluaranValue = (field, value) => {
  if (value === null || value === undefined) return null;
  if (field === 'jumlah') {
    const numeric = Number(String(value).replace(/[^0-9-]/g, ''));
    return Number.isFinite(numeric) ? numeric : null;
  }
  if (field === 'tanggal') {
    // Database bisa mengembalikan 'yyyy-MM-dd' atau timestamp ISO.
    const text = String(value).trim();
    return text ? text.slice(0, 10) : null;
  }
  const text = String(value).trim();
  return text === '' ? null : text;
};

// Ambil hanya field yang bisa diedit, sudah dinormalisasi.
export const pickPengeluaranEditValues = (record) => {
  const values = {};
  for (const { key } of PENGELUARAN_EDIT_FIELDS) {
    values[key] = normalizePengeluaranValue(key, record?.[key]);
  }
  return values;
};

// Diff sebelum → sesudah. Hanya field berubah yang masuk hasil;
// changedFields kosong berarti edit tanpa perubahan (tidak dicatat).
export const diffPengeluaran = (beforeRecord, afterRecord) => {
  const beforeAll = pickPengeluaranEditValues(beforeRecord);
  const afterAll = pickPengeluaranEditValues(afterRecord);
  const changedFields = [];
  const before = {};
  const after = {};
  for (const { key } of PENGELUARAN_EDIT_FIELDS) {
    if (beforeAll[key] !== afterAll[key]) {
      changedFields.push(key);
      before[key] = beforeAll[key];
      after[key] = afterAll[key];
    }
  }
  return { changedFields, before, after, hasChanges: changedFields.length > 0 };
};

/** Contoh: "31 Des 2026, 13.20 WIB" — waktu zona Asia/Jakarta. */
export const formatEditDateTimeWib = (iso) => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const core = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
  return `${core} WIB`;
};

// Label penanda di kartu; null bila belum pernah diedit (termasuk data
// lama sebelum migration SQL dijalankan: kolom penanda belum ada).
export const buildEditedLabel = (expense) => {
  const count = Number(expense?.edit_count || 0);
  if (!count || !expense?.edited_at) return null;
  return `✎ Diedit ${formatEditDateTimeWib(expense.edited_at)} · ${count}× edit`;
};

// Nilai field untuk ditampilkan di popup riwayat (sebelum → sesudah).
export const formatPengeluaranFieldValue = (field, value) => {
  const normalized = normalizePengeluaranValue(field, value);
  if (normalized === null) return '(kosong)';
  if (field === 'jumlah') {
    return `Rp${normalized.toLocaleString('id-ID')}`;
  }
  if (field === 'tanggal') {
    const [y, m, d] = normalized.split('-').map(Number);
    if (!y || !m || !d) return normalized;
    return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, d)));
  }
  return String(normalized);
};

// Baris perubahan satu entri riwayat: [{ field, label, before, after }]
// dengan nilai sudah terformat. changed_fields dari database jadi acuan;
// bila kosong/tidak ada, hitung ulang dari before/after.
export const buildHistoryChangeRows = (entry) => {
  const fields = Array.isArray(entry?.changed_fields) && entry.changed_fields.length > 0
    ? entry.changed_fields
    : diffPengeluaran(entry?.before, entry?.after).changedFields;
  return fields
    .filter((field) => field in PENGELUARAN_EDIT_FIELD_LABELS)
    .map((field) => ({
      field,
      label: PENGELUARAN_EDIT_FIELD_LABELS[field],
      before: formatPengeluaranFieldValue(field, entry?.before?.[field]),
      after: formatPengeluaranFieldValue(field, entry?.after?.[field]),
    }));
};
