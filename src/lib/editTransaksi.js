// Helper murni untuk form edit transaksi check-in (menu Laporan) dan
// riwayat "✎ Diedit". Dipisah dari komponen agar logika checkout,
// tabrakan jadwal, validasi, dan diff riwayat bisa diuji tanpa UI.
import { calcEndAt, findOverlappingTransaction, getRentalConfig } from './roomUtils';

// Field transactions yang boleh diubah lewat form edit. Daftar ini juga
// yang dibandingkan untuk diff riwayat: metadata log aktivitas
// 'Edit Transaksi' menyimpan { transaction_id, before, after } dengan
// before = baris transaksi sebelum edit dan after = data yang disimpan,
// jadi diff cukup dihitung dari kedua objek itu (tanpa migration).
export const EDITABLE_TRANSACTION_FIELDS = [
  'customer_name',
  'apartment_location',
  'room_number',
  'marketing_name',
  'checkin_at',
  'checkout_at',
  'rental_duration',
  'shift',
  'input_by',
  'cash_amount',
  'transfer_amount',
  'transfer_to',
  'marketing_fee',
  'deposit_cash',
  'deposit_transfer',
  'ktp_image_url',
  'transfer_proof_url',
];

export const EDIT_FIELD_LABELS = {
  customer_name: 'Nama customer',
  apartment_location: 'Lokasi',
  room_number: 'Kamar',
  marketing_name: 'Marketing',
  checkin_at: 'Check-in',
  checkout_at: 'Checkout',
  rental_duration: 'Durasi (jam)',
  shift: 'Shift',
  input_by: 'Diinput oleh',
  cash_amount: 'Tunai',
  transfer_amount: 'Transfer',
  transfer_to: 'Transfer ke',
  marketing_fee: 'Fee marketing',
  deposit_cash: 'Deposit tunai',
  deposit_transfer: 'Deposit transfer',
  ktp_image_url: 'Berkas KTP',
  transfer_proof_url: 'Bukti transfer',
};

const MONEY_FIELDS = new Set([
  'cash_amount', 'transfer_amount', 'marketing_fee', 'deposit_cash', 'deposit_transfer',
]);
const DATE_FIELDS = new Set(['checkin_at', 'checkout_at']);
const FILE_FIELDS = new Set(['ktp_image_url', 'transfer_proof_url']);

// Normalisasi nilai sebelum dibandingkan: null/'' dianggap sama, angka
// dibandingkan sebagai angka, tanggal dibandingkan per menit (form
// datetime-local hanya presisi menit, data lama bisa punya detik),
// teks dibandingkan tanpa peduli kapitalisasi/spasi tepi (nama customer
// dikapitalisasi saat simpan, itu bukan perubahan nyata).
const normalizeForCompare = (field, value) => {
  if (value === null || value === undefined || value === '') return null;
  if (MONEY_FIELDS.has(field) || field === 'rental_duration') {
    const num = Number(value);
    return Number.isNaN(num) ? String(value) : num;
  }
  if (DATE_FIELDS.has(field)) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return Math.floor(date.getTime() / 60000);
  }
  return String(value).trim().toLowerCase();
};

export const formatEditFieldValue = (field, value) => {
  if (value === null || value === undefined || value === '') return '(kosong)';
  if (MONEY_FIELDS.has(field)) {
    return `Rp${new Intl.NumberFormat('id-ID').format(Number(value) || 0)}`;
  }
  if (DATE_FIELDS.has(field)) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleString('id-ID', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  }
  // URL berkas panjang dan tidak informatif di riwayat; cukup tandai ada/tidak.
  if (FILE_FIELDS.has(field)) return '(berkas terlampir)';
  return String(value);
};

/**
 * Diff sebelum→sesudah untuk satu log 'Edit Transaksi'. Hanya field yang
 * benar-benar berubah yang dikembalikan, urut mengikuti daftar field edit.
 */
export const buildEditDiff = (before, after) => {
  if (!before || !after) return [];
  return EDITABLE_TRANSACTION_FIELDS
    .filter((field) => normalizeForCompare(field, before[field]) !== normalizeForCompare(field, after[field]))
    .map((field) => ({
      field,
      label: EDIT_FIELD_LABELS[field] || field,
      before: formatEditFieldValue(field, before[field]),
      after: formatEditFieldValue(field, after[field]),
    }));
};

/**
 * Kelompokkan baris activity_logs 'Edit Transaksi' per transaction_id
 * untuk satu halaman kartu Laporan (satu query untuk semua kartu, bukan
 * N+1). Hasil per transaksi terurut terbaru dulu, lengkap dengan diff.
 */
export const groupEditHistoryByTransaction = (logs) => {
  const grouped = {};
  (logs || []).forEach((log) => {
    const transactionId = log?.metadata?.transaction_id;
    if (!transactionId) return;
    const entry = {
      id: log.id,
      createdAt: log.created_at,
      editedBy: log.user_name || log.role || '-',
      details: log.details || '',
      diffs: buildEditDiff(log.metadata.before, log.metadata.after),
    };
    if (!grouped[transactionId]) grouped[transactionId] = [];
    grouped[transactionId].push(entry);
  });
  Object.values(grouped).forEach((entries) =>
    entries.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
  return grouped;
};

/**
 * Tentukan checkout hasil edit.
 *
 * Aturan utama: checkout awal DIPERTAHANKAN bila check-in dan durasi
 * tidak diubah — form lama selalu menghitung ulang dari durasi sehingga
 * checkout aktual (mis. checkout awal yang ditimpa jam keluar sebenarnya)
 * diam-diam berubah walau user hanya mengedit field lain.
 *
 * - manualCheckoutAt terisi (user mengedit checkout sendiri) → pakai itu,
 *   durasi dihitung dari selisih check-in→checkout.
 * - jadwal berubah (check-in/durasi) → hitung ulang seperti form input baru.
 * - tidak ada yang berubah → checkout & rental_duration awal apa adanya.
 */
export const resolveEditCheckout = ({
  originalCheckinAt,
  originalCheckoutAt,
  originalRentalDuration,
  checkinAt,
  rentalType,
  durationLabel,
  customDuration,
  scheduleChanged,
  manualCheckoutAt = null,
}) => {
  const checkInDate = new Date(checkinAt);
  if (manualCheckoutAt) {
    const checkoutDate = new Date(manualCheckoutAt);
    const rentalHours = Math.max(Math.ceil((checkoutDate.getTime() - checkInDate.getTime()) / 3600000), 1);
    return { checkoutDate, rentalHours, preserved: false, manual: true };
  }
  if (!scheduleChanged) {
    const checkoutDate = originalCheckoutAt
      ? new Date(originalCheckoutAt)
      : calcEndAt({ checkin_at: originalCheckinAt, checkout_at: null, rental_duration: originalRentalDuration });
    return {
      checkoutDate,
      rentalHours: Number(originalRentalDuration) || Math.max(Math.ceil((checkoutDate.getTime() - checkInDate.getTime()) / 3600000), 1),
      preserved: true,
      manual: false,
    };
  }
  const config = getRentalConfig(rentalType, durationLabel, customDuration, checkInDate);
  return { checkoutDate: config.checkoutDate, rentalHours: config.rentalHours, preserved: false, manual: false };
};

/**
 * Cek tabrakan jadwal saat edit: logika anti-double-booking yang sama
 * dengan form input baru (findOverlappingTransaction), tetapi transaksi
 * yang sedang diedit dikecualikan agar tidak bentrok dengan dirinya.
 */
export const findEditConflict = (transactions, start, end, excludeTransactionId) =>
  findOverlappingTransaction(
    (transactions || []).filter((tx) => String(tx.id) !== String(excludeTransactionId)),
    start,
    end,
  );

/**
 * Validasi form edit. Mengembalikan { field: pesan } — kosong berarti valid.
 * Nominal diterima sebagai angka (sudah di-parse dari format Rupiah).
 */
export const validateEditTransaksi = (values) => {
  const errors = {};
  if (!String(values.customer_name || '').trim()) {
    errors.customer_name = 'Nama customer wajib diisi.';
  }
  if (!String(values.apartment_location || '').trim()) {
    errors.apartment_location = 'Lokasi wajib dipilih.';
  }
  if (!String(values.room_number || '').trim()) {
    errors.room_number = 'Kamar wajib dipilih.';
  }
  MONEY_FIELDS.forEach((field) => {
    const num = Number(values[field] ?? 0);
    if (Number.isNaN(num) || num < 0) {
      errors[field] = `${EDIT_FIELD_LABELS[field]} tidak boleh negatif.`;
    }
  });
  if (!values.durationLabel) {
    errors.durationLabel = 'Durasi sewa wajib dipilih.';
  } else if (values.durationLabel === 'Custom') {
    const custom = Number(values.customDuration);
    const max = values.rentalType === 'PER_MALAM' ? 30 : 168;
    if (!Number.isFinite(custom) || custom < 1 || custom > max) {
      errors.customDuration = values.rentalType === 'PER_MALAM'
        ? 'Jumlah malam custom harus 1–30.'
        : 'Jumlah jam custom harus 1–168.';
    }
  }
  const checkIn = new Date(values.checkin_at);
  const checkOut = new Date(values.checkout_at);
  if (Number.isNaN(checkIn.getTime())) {
    errors.checkin_at = 'Waktu check-in tidak valid.';
  } else if (Number.isNaN(checkOut.getTime()) || checkOut <= checkIn) {
    errors.checkout_at = 'Checkout harus setelah check-in.';
  }
  return errors;
};
