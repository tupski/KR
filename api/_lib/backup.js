/* eslint-env node */
/* global process, Buffer */
// ── Backup & Restore database ke Cloudflare R2 ──────────────────────────────
// Aditif murni: tidak ada migrasi, tidak mengubah tabel/kolom/data existing.
// Backup = ekspor JSON.gz semua tabel public yang dipakai aplikasi plus
// daftar akun login Supabase Auth (tanpa password/hash — memang tidak
// tersedia dari Admin API).
// Restore = buat ulang akun login yang belum ada (id sama, password
// sementara acak yang tidak ditampilkan/dilog; user wajib reset password),
// lalu upsert tabel per primary key (tanpa truncate/delete massal), selalu
// didahului backup pengaman prefix pre-restore/. Akun yang sudah ada tidak
// pernah diubah passwordnya/ditimpa.
//
// Backup baru format kr-backup-v2: payload JSON di-gzip, lalu dienkripsi
// AES-256-GCM dan ditandatangani HMAC-SHA256 (encrypt-then-MAC) dengan
// kunci turunan HKDF dari env server BACKUP_ENCRYPTION_KEY. Backup lama
// kr-backup-v1 (gzip JSON polos) tetap bisa dibaca saat restore, tapi
// ditandai legacy tidak terenkripsi dan bagian identitasnya dilewati
// (lihat LEGACY_SKIPPED_TABLES). Tanpa kunci yang valid, backup baru
// GAGAL (fail-closed) — tidak pernah diam-diam menulis plaintext.
// R2 diakses via S3-compatible API dengan SigV4 signing sendiri (tanpa
// dependency baru). Env server-only: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET, BACKUP_ENCRYPTION_KEY. Secret tidak
// pernah masuk response/log.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

// Daftar tabel eksplisit dari supabase/supabase-schema.sql + supabase/migrations,
// urutan restore memperhatikan foreign key (induk sebelum anak).
// pk = kolom primary key / unique untuk upsert onConflict.
export const BACKUP_TABLES = [
  { name: 'lokasi_apartemen', pk: 'id' },
  { name: 'nomor_kamar', pk: 'id' },
  { name: 'karyawan_list', pk: 'id' },
  { name: 'marketing_list', pk: 'id' },
  { name: 'pengeluaran_categories', pk: 'id' },
  { name: 'system_settings', pk: 'key' },
  { name: 'national_holidays', pk: 'year' },
  { name: 'menu_configuration', pk: 'id' },
  { name: 'role_menu_visibility', pk: 'id' },
  { name: 'user_profiles', pk: 'id' },
  { name: 'user_roles', pk: 'id' },
  { name: 'user_permissions', pk: 'id' },
  { name: 'user_location_assignments', pk: 'id' },
  { name: 'notification_preferences', pk: 'user_id' },
  { name: 'transactions', pk: 'id' },
  { name: 'pengeluaran', pk: 'id' },
  { name: 'tagihan_bulanan', pk: 'id' },
  { name: 'tagihan_fee_lunas', pk: 'id' },
  { name: 'tagihan_fee_lunas_items', pk: 'id' },
  { name: 'requests', pk: 'id' },
  { name: 'notifications', pk: 'id' },
  { name: 'notification_reads', pk: 'notification_id,user_id' },
  { name: 'notification_hidden', pk: 'notification_id,user_id' },
  { name: 'push_subscriptions', pk: 'id' },
  { name: 'activity_logs', pk: 'id' },
  { name: 'menu_access_logs', pk: 'id' },
];

// Kelompok bagian backup untuk dialog manual + pengaturan default.
// Setiap tabel BACKUP_TABLES masuk tepat satu kelompok; akun login adalah
// bagian tersendiri (parts.authUsers), bukan tabel.
export const BACKUP_GROUPS = [
  {
    id: 'transaksi-keuangan',
    label: 'Transaksi & Keuangan',
    description: 'Transaksi check-in, pengeluaran, kategori, tagihan unit & fee.',
    tables: [
      'transactions', 'pengeluaran', 'pengeluaran_categories',
      'tagihan_bulanan', 'tagihan_fee_lunas', 'tagihan_fee_lunas_items',
    ],
  },
  {
    id: 'kamar-apartemen',
    label: 'Kamar & Apartemen',
    description: 'Daftar lokasi apartemen dan nomor kamar/unit.',
    tables: ['lokasi_apartemen', 'nomor_kamar'],
  },
  {
    id: 'karyawan-akun',
    label: 'Karyawan & Akun',
    description: 'Karyawan, marketing, profil/role/izin user, penugasan lokasi, preferensi notifikasi.',
    tables: [
      'karyawan_list', 'marketing_list', 'user_profiles', 'user_roles',
      'user_permissions', 'user_location_assignments',
      'notification_preferences', 'push_subscriptions',
    ],
  },
  {
    id: 'pengaturan-lainnya',
    label: 'Pengaturan & Lainnya',
    description: 'Pengaturan sistem, hari libur, menu, request, notifikasi, dan log aktivitas.',
    tables: [
      'system_settings', 'national_holidays', 'menu_configuration',
      'role_menu_visibility', 'requests', 'notifications',
      'notification_reads', 'notification_hidden', 'activity_logs',
      'menu_access_logs',
    ],
  },
];

export const BACKUP_SETTINGS_KEY = 'backup_settings';
const ALL_TABLE_NAMES = BACKUP_TABLES.map((t) => t.name);

// Default = perilaku sebelum ada pengaturan: auto on 02:00 WIB, retensi
// 30 hari, tanpa batas jumlah file (0), semua bagian ikut.
export const DEFAULT_BACKUP_SETTINGS = {
  autoEnabled: true,
  autoHourWib: 2,
  retentionDays: 30,
  maxAutoFiles: 0,
  parts: { tables: [...ALL_TABLE_NAMES], authUsers: true },
};

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

// Validasi bagian backup { tables: [...], authUsers: bool }.
// Mengembalikan { parts } ternormalisasi (urutan tabel mengikuti
// BACKUP_TABLES, tanpa duplikat) atau { error }.
export function validateBackupParts(input) {
  if (!isPlainObject(input)) return { error: 'Bagian backup tidak valid.' };
  const tablesIn = input.tables === undefined ? [] : input.tables;
  if (!Array.isArray(tablesIn) || tablesIn.some((t) => typeof t !== 'string')) {
    return { error: 'Daftar tabel backup tidak valid.' };
  }
  const unknown = tablesIn.filter((t) => !ALL_TABLE_NAMES.includes(t));
  if (unknown.length > 0) {
    return { error: `Tabel tidak dikenal: ${unknown.join(', ')}` };
  }
  if (input.authUsers !== undefined && typeof input.authUsers !== 'boolean') {
    return { error: 'Pilihan akun login tidak valid.' };
  }
  const wanted = new Set(tablesIn);
  const tables = ALL_TABLE_NAMES.filter((t) => wanted.has(t));
  const authUsers = input.authUsers === true;
  if (tables.length === 0 && !authUsers) {
    return { error: 'Pilih minimal satu bagian untuk dibackup.' };
  }
  return { parts: { tables, authUsers } };
}

// Kelompok yang tercakup penuh oleh parts (untuk label cakupan/UI).
export function groupsForParts(parts) {
  const wanted = new Set(parts?.tables || []);
  const groups = BACKUP_GROUPS
    .filter((g) => g.tables.every((t) => wanted.has(t)))
    .map((g) => g.id);
  const covered = new Set(BACKUP_GROUPS.filter((g) => groups.includes(g.id)).flatMap((g) => g.tables));
  const partial = [...wanted].some((t) => !covered.has(t));
  return { groups, partial, authUsers: parts?.authUsers === true };
}

export function isFullBackupParts(parts) {
  return Boolean(parts) && parts.authUsers === true &&
    ALL_TABLE_NAMES.every((t) => (parts.tables || []).includes(t));
}

// Validasi pengaturan backup lengkap. Field yang tidak dikirim memakai
// default; field yang dikirim tapi salah ditolak dengan pesan jelas.
export function validateBackupSettings(input) {
  if (!isPlainObject(input)) return { error: 'Pengaturan backup tidak valid.' };
  const d = DEFAULT_BACKUP_SETTINGS;
  const settings = {
    autoEnabled: input.autoEnabled === undefined ? d.autoEnabled : input.autoEnabled,
    autoHourWib: input.autoHourWib === undefined ? d.autoHourWib : input.autoHourWib,
    retentionDays: input.retentionDays === undefined ? d.retentionDays : input.retentionDays,
    maxAutoFiles: input.maxAutoFiles === undefined ? d.maxAutoFiles : input.maxAutoFiles,
    parts: d.parts,
  };
  if (typeof settings.autoEnabled !== 'boolean') {
    return { error: 'Switch auto backup tidak valid.' };
  }
  if (!Number.isInteger(settings.autoHourWib) || settings.autoHourWib < 0 || settings.autoHourWib > 23) {
    return { error: 'Jam auto backup harus bilangan bulat 0-23 (WIB).' };
  }
  if (!Number.isInteger(settings.retentionDays) || settings.retentionDays < 1 || settings.retentionDays > 3650) {
    return { error: 'Retensi harus bilangan bulat 1-3650 hari.' };
  }
  if (!Number.isInteger(settings.maxAutoFiles) || settings.maxAutoFiles < 0 || settings.maxAutoFiles > 10000) {
    return { error: 'Maksimal file auto backup harus bilangan bulat 0-10000 (0 = tanpa batas).' };
  }
  if (input.parts !== undefined) {
    const { parts, error } = validateBackupParts(input.parts);
    if (error) return { error };
    settings.parts = parts;
  }
  return { settings };
}

// Baca pengaturan dari system_settings (key backup_settings). Belum ada /
// rusak -> default, tidak pernah menggagalkan backup.
export async function getBackupSettings(supabase) {
  try {
    const { data, error } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', BACKUP_SETTINGS_KEY)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data?.value) return structuredClone(DEFAULT_BACKUP_SETTINGS);
    const { settings, error: invalid } = validateBackupSettings(data.value);
    if (invalid) {
      logWarning(`pengaturan backup tersimpan tidak valid (${invalid}); memakai default.`);
      return structuredClone(DEFAULT_BACKUP_SETTINGS);
    }
    return settings;
  } catch (e) {
    logWarning(`gagal membaca pengaturan backup (${e.message}); memakai default.`);
    return structuredClone(DEFAULT_BACKUP_SETTINGS);
  }
}

export async function saveBackupSettings(supabase, settings) {
  const { error } = await supabase
    .from('system_settings')
    .upsert(
      { key: BACKUP_SETTINGS_KEY, value: settings, updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    );
  if (error) throw new Error(`Gagal menyimpan pengaturan backup: ${error.message}`);
  return settings;
}

// Keputusan cron: jalan hanya bila autoEnabled dan jam WIB saat ini sama
// dengan autoHourWib, dan belum ada backup auto pada tanggal WIB yang sama
// (anti-dobel bila cron terpicu dua kali / jam diubah setelah backup jalan).
// WIB = UTC+7 tetap, tanpa DST.
export function wibParts(now = new Date()) {
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return {
    hour: wib.getUTCHours(),
    date: `${wib.getUTCFullYear()}-${p(wib.getUTCMonth() + 1)}-${p(wib.getUTCDate())}`,
  };
}

export function cronDecision(settings, now = new Date(), existingKeys = []) {
  if (!settings.autoEnabled) return { run: false, reason: 'auto backup nonaktif' };
  const { hour, date } = wibParts(now);
  if (hour !== settings.autoHourWib) {
    return { run: false, reason: `bukan jam auto backup (sekarang ${hour}:00 WIB, diatur ${settings.autoHourWib}:00 WIB)` };
  }
  const alreadyToday = existingKeys.some((key) => {
    if (!key.startsWith('auto/')) return false;
    const d = parseBackupKeyDate(key);
    return d !== null && wibParts(d).date === date;
  });
  if (alreadyToday) return { run: false, reason: 'backup otomatis hari ini sudah ada' };
  return { run: true, reason: 'jadwal auto backup' };
}

export const BACKUP_PREFIXES = ['auto', 'manual', 'pre-restore'];
export const AUTO_RETENTION_DAYS = 30;
const PAGE_SIZE = 1000;
const UPSERT_CHUNK = 500;
// Ekspor sekuensial 26 tabel terbukti melewati batas 60 detik Vercel Hobby
// (504 di production 28 Des 2026). Halaman-halaman diambil paralel dengan
// concurrency terbatas supaya total request ratusan selesai jauh di bawah
// batas, tanpa membanjiri PostgREST.
export const EXPORT_CONCURRENCY = 12;
const RESTORE_CHUNK_CONCURRENCY = 4;
// Request R2 yang macet harus gagal cepat dengan pesan jelas, bukan
// menggantung sampai function timeout 504 tanpa keterangan.
export const R2_TIMEOUT_MS = 20000;

// Log tahap server (tanpa secret/data pribadi) untuk diagnosis timeout.
function logStage(message) {
  console.log(`[backup] ${message}`);
}

function logWarning(message) {
  console.error(`[backup] PERINGATAN: ${message}`);
}

// ── Enkripsi & integritas backup (format v2) ────────────────────────────────
// Envelope yang disimpan (lalu di-gzip, nama file tetap .json.gz supaya
// daftar/retensi lama tidak berubah):
//   { format:'kr-backup-v2', createdAt, prefix,
//     encryption:{ alg:'AES-256-GCM', iv:<b64 12 byte>, tag:<b64 16 byte> },
//     ciphertext:<b64 dari gzip(payload JSON v1)>,
//     hmac:<b64 HMAC-SHA256> }
// HMAC dihitung atas string kanonis format|alg|iv|tag|ciphertext dan
// diverifikasi (timingSafeEqual) SEBELUM dekripsi; tag GCM diverifikasi
// saat dekripsi dengan AAD tetap. Kunci enkripsi dan kunci HMAC adalah
// turunan HKDF-SHA256 terpisah dari BACKUP_ENCRYPTION_KEY (32 byte,
// base64 atau hex) — satu env, dua kunci yang tidak saling bisa dipakai.
export const BACKUP_FORMAT_V2 = 'kr-backup-v2';
export const BACKUP_ENCRYPTION_ENV = 'BACKUP_ENCRYPTION_KEY';
// Batas ukuran restore: file terkompresi dan hasil dekompresi. Backup
// production saat ini jauh di bawah ini; batas mencegah zip-bomb / file
// raksasa menghabiskan memori function sebelum verifikasi selesai.
export const MAX_BACKUP_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_BACKUP_DECOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_BACKUP_TOTAL_ROWS = 2000000;
export const MAX_BACKUP_AUTH_USERS = 10000;
// Bagian identitas yang TIDAK direstore dari file legacy tak bertanda
// tangan: sisipan user_roles/user_permissions/akun login dari file yang
// ditamper tidak boleh diterima diam-diam. Backup v2 terenkripsi +
// terverifikasi HMAC boleh memulihkan semuanya.
export const LEGACY_SKIPPED_TABLES = ['user_roles', 'user_permissions'];

export function parseBackupEncryptionKey(value) {
  if (!value || typeof value !== 'string' || !value.trim()) return null;
  const v = value.trim();
  let buf = null;
  if (/^[0-9a-fA-F]{64}$/.test(v)) buf = Buffer.from(v, 'hex');
  else if (/^[A-Za-z0-9+/=_-]+$/.test(v)) {
    try { buf = Buffer.from(v, 'base64'); } catch { buf = null; }
  }
  return buf && buf.length === 32 ? buf : null;
}

// Status tanpa membocorkan nilai kunci, untuk UI/status API.
export function getBackupEncryptionStatus(env = process.env) {
  const raw = env?.[BACKUP_ENCRYPTION_ENV];
  if (!raw) return { configured: false, valid: false, missing: [BACKUP_ENCRYPTION_ENV] };
  const valid = parseBackupEncryptionKey(raw) !== null;
  return { configured: true, valid, missing: valid ? [] : [BACKUP_ENCRYPTION_ENV] };
}

// Kunci wajib untuk membuat backup baru / membuka backup v2. `override`
// hanya untuk test (Buffer 32 byte atau string base64/hex).
export function requireBackupEncryptionKey(override) {
  const key = override === undefined
    ? parseBackupEncryptionKey(process.env[BACKUP_ENCRYPTION_ENV])
    : (Buffer.isBuffer(override) ? override : parseBackupEncryptionKey(override));
  if (!key || key.length !== 32) {
    throw new Error(
      `Env ${BACKUP_ENCRYPTION_ENV} belum diset atau tidak valid (harus 32 byte, ` +
      'base64/hex). Backup baru dibatalkan (fail-closed) supaya tidak ada backup ' +
      'plaintext baru. Set env di Vercel (Production + Preview) lalu redeploy.',
    );
  }
  return key;
}

function deriveBackupKeys(masterKey) {
  const salt = Buffer.from('kr-backup-v2', 'utf8');
  return {
    encKey: Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, 'kr-backup-v2 encryption', 32)),
    macKey: Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, 'kr-backup-v2 hmac', 32)),
  };
}

function backupHmac(macKey, { iv, tag, ciphertext }) {
  const canonical = [BACKUP_FORMAT_V2, 'AES-256-GCM', iv, tag, ciphertext].join('|');
  return crypto.createHmac('sha256', macKey).update(canonical, 'utf8').digest();
}

// payload (objek v1) -> Buffer file siap upload (gzip envelope v2).
export function encodeBackupPayload(payload, masterKey) {
  const key = requireBackupEncryptionKey(masterKey);
  const { encKey, macKey } = deriveBackupKeys(key);
  const plaintext = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(Buffer.from(BACKUP_FORMAT_V2, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope = {
    format: BACKUP_FORMAT_V2,
    createdAt: payload?.createdAt || null,
    prefix: payload?.prefix || null,
    encryption: {
      alg: 'AES-256-GCM',
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    },
    ciphertext: ciphertext.toString('base64'),
  };
  envelope.hmac = backupHmac(macKey, {
    iv: envelope.encryption.iv, tag: envelope.encryption.tag,
    ciphertext: envelope.ciphertext,
  }).toString('base64');
  return zlib.gzipSync(Buffer.from(JSON.stringify(envelope), 'utf8'));
}

function gunzipBounded(buffer, label) {
  try {
    return zlib.gunzipSync(buffer, { maxOutputLength: MAX_BACKUP_DECOMPRESSED_BYTES });
  } catch {
    throw new Error(
      `File backup rusak, bukan gzip, atau hasil dekompresi melebihi batas ` +
      `${Math.round(MAX_BACKUP_DECOMPRESSED_BYTES / 1024 / 1024)} MB (${label}).`,
    );
  }
}

function validateBackupPayload(payload) {
  if (payload?.format !== 'kr-backup-v1' || !isPlainObject(payload.tables)) {
    throw new Error('Isi backup bukan format kr-backup-v1 yang dikenal.');
  }
  let totalRows = 0;
  for (const rows of Object.values(payload.tables)) {
    if (!Array.isArray(rows)) throw new Error('Isi backup tidak valid: tabel bukan daftar baris.');
    totalRows += rows.length;
  }
  if (totalRows > MAX_BACKUP_TOTAL_ROWS) {
    throw new Error(`Isi backup melebihi batas ${MAX_BACKUP_TOTAL_ROWS} baris.`);
  }
  if (Array.isArray(payload.auth_users) && payload.auth_users.length > MAX_BACKUP_AUTH_USERS) {
    throw new Error(`Isi backup melebihi batas ${MAX_BACKUP_AUTH_USERS} akun login.`);
  }
  return payload;
}

// Buffer file dari R2 -> { payload, encrypted, legacy, format }.
// v2: HMAC diverifikasi dulu, lalu dekripsi GCM; kunci salah / file
// ditamper -> throw SEBELUM pemanggil menyentuh data apa pun.
// v1 legacy: dikembalikan dengan legacy:true supaya pemanggil menandai
// dan melewati bagian identitas (LEGACY_SKIPPED_TABLES + akun login).
export function decodeBackupFile(buffer, masterKeyOverride) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('File backup kosong.');
  }
  if (buffer.length > MAX_BACKUP_FILE_BYTES) {
    throw new Error(
      `File backup melebihi batas ukuran restore ` +
      `${Math.round(MAX_BACKUP_FILE_BYTES / 1024 / 1024)} MB.`,
    );
  }
  let outer;
  try {
    outer = JSON.parse(gunzipBounded(buffer, 'envelope').toString('utf8'));
  } catch (e) {
    if (e.message.includes('melebihi batas')) throw e;
    throw new Error('File backup rusak atau bukan format backup KR.');
  }
  if (outer?.format === 'kr-backup-v1') {
    return {
      payload: validateBackupPayload(outer),
      encrypted: false, legacy: true, format: 'kr-backup-v1',
    };
  }
  if (outer?.format !== BACKUP_FORMAT_V2) {
    throw new Error('File backup bukan format kr-backup-v1/v2 yang dikenal.');
  }
  const ivB64 = outer.encryption?.iv;
  const tagB64 = outer.encryption?.tag;
  if (outer.encryption?.alg !== 'AES-256-GCM' ||
      typeof ivB64 !== 'string' || typeof tagB64 !== 'string' ||
      typeof outer.ciphertext !== 'string' || typeof outer.hmac !== 'string') {
    throw new Error('Envelope backup v2 tidak lengkap/rusak.');
  }
  const key = requireBackupEncryptionKey(masterKeyOverride);
  const { encKey, macKey } = deriveBackupKeys(key);
  const expected = backupHmac(macKey, { iv: ivB64, tag: tagB64, ciphertext: outer.ciphertext });
  const provided = Buffer.from(outer.hmac, 'base64');
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    throw new Error(
      'Verifikasi integritas backup GAGAL (HMAC tidak cocok): file mungkin ' +
      'ditamper/rusak atau BACKUP_ENCRYPTION_KEY tidak sama dengan saat backup ' +
      'dibuat. Restore dibatalkan sebelum data diubah.',
    );
  }
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm', encKey, Buffer.from(ivB64, 'base64'),
    );
    decipher.setAAD(Buffer.from(BACKUP_FORMAT_V2, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    plaintext = Buffer.concat([
      decipher.update(Buffer.from(outer.ciphertext, 'base64')),
      decipher.final(),
    ]);
  } catch {
    throw new Error(
      'Dekripsi backup GAGAL (tag AES-GCM tidak cocok): file ditamper/rusak ' +
      'atau kunci salah. Restore dibatalkan sebelum data diubah.',
    );
  }
  let payload;
  try {
    payload = JSON.parse(gunzipBounded(plaintext, 'isi backup').toString('utf8'));
  } catch (e) {
    if (e.message.includes('melebihi batas')) throw e;
    throw new Error('Isi backup terenkripsi rusak setelah dekripsi.');
  }
  return {
    payload: validateBackupPayload(payload),
    encrypted: true, legacy: false, format: BACKUP_FORMAT_V2,
  };
}

// Allowlist kolom restore: hanya nama kolom identifier polos yang diteruskan
// ke upsert; kunci aneh (mis. mengandung spasi/karakter PostgREST) dibuang.
// Baris bukan objek / tanpa primary key tidak di-upsert (dihitung gagal).
const COLUMN_NAME_RE = /^[a-z_][a-z0-9_]*$/;
export function sanitizeRestoreRows(rows, pk) {
  const pkColumns = String(pk).split(',').map((c) => c.trim());
  const clean = [];
  let rejected = 0;
  for (const row of rows) {
    if (!isPlainObject(row)) { rejected += 1; continue; }
    const out = {};
    for (const [col, value] of Object.entries(row)) {
      if (COLUMN_NAME_RE.test(col)) out[col] = value;
    }
    if (pkColumns.some((c) => out[c] === undefined || out[c] === null)) {
      rejected += 1;
      continue;
    }
    clean.push(out);
  }
  return { rows: clean, rejected };
}

// Kenali jenis key Supabase TANPA menampilkan nilainya. Auth Admin API
// (listUsers/createUser) hanya menerima legacy service_role JWT
// (payload role=service_role). Key baru sb_secret_ bisa membaca tabel
// lewat PostgREST tapi ditolak sebagian versi GoTrue untuk endpoint
// admin, dan sb_publishable_/anon pasti ditolak. Diagnosis 28 Des 2026:
// backup tabel sukses 111 ribu baris tapi 0 akun login — pola khas key
// yang bukan legacy service_role.
export function describeSupabaseKey(key) {
  if (!key || typeof key !== 'string') return 'missing';
  if (key.startsWith('sb_publishable_')) return 'sb_publishable';
  if (key.startsWith('sb_secret_')) return 'sb_secret';
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (payload.role === 'service_role') return 'service_role_jwt';
      if (payload.role === 'anon') return 'anon_jwt';
      return 'jwt_lain';
    } catch {
      return 'tidak_dikenal';
    }
  }
  return 'tidak_dikenal';
}

export function authExportHint(errorMessage, keyKind) {
  const msg = String(errorMessage || '');
  if (keyKind && keyKind !== 'service_role_jwt') {
    return `SUPABASE_SERVICE_ROLE_KEY terdeteksi jenis "${keyKind}", bukan legacy ` +
      'service_role JWT. Auth Admin API Supabase hanya menerima service_role JWT ' +
      '(Dashboard Supabase → Settings → API → service_role). Ganti env di Vercel ' +
      'lalu redeploy.';
  }
  if (/not allowed|unauthorized|invalid.*jwt|jwt.*invalid|403/i.test(msg)) {
    return 'Ditolak Auth Admin API. Periksa SUPABASE_SERVICE_ROLE_KEY di Vercel: ' +
      'harus legacy service_role JWT (Dashboard Supabase → Settings → API → ' +
      'service_role), bukan anon/publishable/sb_secret_.';
  }
  return null;
}

// Jalankan worker atas items dengan maksimal `limit` bersamaan.
// Hasil dikembalikan sesuai urutan items, bukan urutan selesai.
export async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  }
  const runners = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    () => run(),
  );
  await Promise.all(runners);
  return results;
}

// Nama file hanya bentuk yang dihasilkan server sendiri — validasi ketat
// ini sekaligus mencegah path traversal dan akses objek di luar backup.
const BACKUP_KEY_RE = /^(auto|manual|pre-restore)\/kr-backup-(\d{8})-(\d{6})Z\.json\.gz$/;

export function isValidBackupKey(key) {
  return typeof key === 'string' && BACKUP_KEY_RE.test(key);
}

export function parseBackupKeyDate(key) {
  const m = BACKUP_KEY_RE.exec(String(key || ''));
  if (!m) return null;
  const [, , d, t] = m;
  const date = new Date(Date.UTC(
    Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)),
    Number(t.slice(0, 2)), Number(t.slice(2, 4)), Number(t.slice(4, 6)),
  ));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function makeBackupKey(prefix, date = new Date()) {
  if (!BACKUP_PREFIXES.includes(prefix)) throw new Error(`Prefix backup tidak valid: ${prefix}`);
  const p = (n) => String(n).padStart(2, '0');
  const stamp =
    `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}` +
    `-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  return `${prefix}/kr-backup-${stamp}.json.gz`;
}

// Retensi: hanya backup auto/ yang boleh dihapus otomatis, dengan dua
// aturan gabungan: (1) lebih tua dari retentionDays, (2) bila jumlah file
// auto melebihi maxAutoFiles (>0), yang paling lama dihapus sampai pas.
// manual/ dan pre-restore/ tidak pernah disentuh.
export function selectAutoBackupsToPrune(
  keys,
  now = new Date(),
  { retentionDays = AUTO_RETENTION_DAYS, maxAutoFiles = 0 } = {},
) {
  const auto = keys
    .filter((key) => isValidBackupKey(key) && key.startsWith('auto/'))
    .map((key) => ({ key, date: parseBackupKeyDate(key) }))
    .filter(({ date }) => date !== null)
    .sort((a, b) => a.date - b.date); // paling lama dulu
  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  const doomed = new Set(auto.filter(({ date }) => date.getTime() < cutoff).map(({ key }) => key));
  if (maxAutoFiles > 0) {
    const survivors = auto.filter(({ key }) => !doomed.has(key));
    const excess = survivors.length - maxAutoFiles;
    if (excess > 0) {
      for (const { key } of survivors.slice(0, excess)) doomed.add(key);
    }
  }
  return auto.filter(({ key }) => doomed.has(key)).map(({ key }) => key);
}

export function selectExpiredAutoBackups(keys, now = new Date(), retentionDays = AUTO_RETENTION_DAYS) {
  return selectAutoBackupsToPrune(keys, now, { retentionDays, maxAutoFiles: 0 });
}

// ── AWS Signature V4 ────────────────────────────────────────────────────────
const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// URI-encode ala SigV4: unreserved A-Za-z0-9-._~ dibiarkan, sisanya %XX.
function uriEncode(value, encodeSlash = true) {
  return String(value).split('').map((ch) => {
    if (/[A-Za-z0-9\-._~]/.test(ch)) return ch;
    if (ch === '/' && !encodeSlash) return ch;
    return `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
  }).join('');
}

// Tandatangani request. Mengembalikan header tambahan (Authorization,
// x-amz-date, x-amz-content-sha256 untuk s3). body: Buffer|string|null.
export function signSigV4({ method, url, headers = {}, body = null, region, service, accessKeyId, secretAccessKey, date = new Date() }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body ?? '');

  const signed = { host: u.host, ...Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]),
  ) };
  signed['x-amz-date'] = amzDate;
  if (service === 's3') {
    signed['x-amz-content-sha256'] = payloadHash;
  }
  const signedHeaderNames = Object.keys(signed).sort();
  const canonicalHeaders = signedHeaderNames.map((k) => `${k}:${signed[k]}\n`).join('');
  const canonicalUri = uriEncode(u.pathname, false) || '/';
  const canonicalQuery = [...u.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = [
    method.toUpperCase(), canonicalUri, canonicalQuery,
    canonicalHeaders, signedHeaderNames.join(';'), payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const out = {
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaderNames.join(';')}, Signature=${signature}`,
  };
  out['x-amz-date'] = amzDate;
  if (service === 's3') {
    out['x-amz-content-sha256'] = payloadHash;
  }
  return out;
}

// ── Konfigurasi R2 ──────────────────────────────────────────────────────────
export function getR2Config(env = process.env) {
  const config = {
    accountId: env.R2_ACCOUNT_ID || '',
    accessKeyId: env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: env.R2_SECRET_ACCESS_KEY || '',
    bucket: env.R2_BUCKET || '',
  };
  const missing = [
    ['R2_ACCOUNT_ID', config.accountId],
    ['R2_ACCESS_KEY_ID', config.accessKeyId],
    ['R2_SECRET_ACCESS_KEY', config.secretAccessKey],
    ['R2_BUCKET', config.bucket],
  ].filter(([, v]) => !v).map(([k]) => k);
  return { ...config, missing, configured: missing.length === 0 };
}

async function r2Request(config, method, key, { body = null, query = '', contentType } = {}) {
  const path = key ? `/${config.bucket}/${key}` : `/${config.bucket}`;
  const url = `https://${config.accountId}.r2.cloudflarestorage.com${path}${query}`;
  const headers = contentType ? { 'Content-Type': contentType } : {};
  const signed = signSigV4({
    method, url, headers, body,
    region: 'auto', service: 's3',
    accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey,
  });
  const timeoutMs = config.timeoutMs ?? R2_TIMEOUT_MS;
  try {
    return await fetch(url, {
      method,
      headers: { ...headers, ...signed },
      body: body ?? undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new Error(
        `R2 ${method} timeout setelah ${Math.round(timeoutMs / 1000)} detik ` +
        '(koneksi ke Cloudflare R2 macet/lambat). Coba lagi; bila berulang, ' +
        'periksa status R2 dan env R2_ACCOUNT_ID/R2_BUCKET.',
      );
    }
    throw e;
  }
}

async function r2RequestOrThrow(config, method, key, options) {
  const res = await r2Request(config, method, key, options);
  if (!res.ok) {
    // Jangan teruskan body error mentah (bisa memuat detail internal).
    throw new Error(`R2 ${method} gagal (HTTP ${res.status}).`);
  }
  return res;
}

const xmlUnescape = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&');

// Sidecar metadata kecil di samping file backup (…​.meta.json) berisi
// cakupan bagian yang dibackup, supaya daftar/UI bisa menampilkan label
// cakupan tanpa mengunduh file backup yang besar. Backup lama tanpa
// sidecar tetap valid; cakupannya dianggap tidak diketahui/lengkap.
export function metaKeyFor(key) {
  return isValidBackupKey(key) ? key.replace(/\.json\.gz$/, '.meta.json') : null;
}

const META_KEY_RE = /^(auto|manual|pre-restore)\/kr-backup-\d{8}-\d{6}Z\.meta\.json$/;
export function isValidMetaKey(key) {
  return typeof key === 'string' && META_KEY_RE.test(key);
}

export async function listBackups(config, { withMeta = false } = {}) {
  const items = [];
  const metaKeys = new Set();
  let continuationToken = '';
  do {
    const params = new URLSearchParams({ 'list-type': '2', 'max-keys': '1000' });
    if (continuationToken) params.set('continuation-token', continuationToken);
    const res = await r2RequestOrThrow(config, 'GET', '', { query: `?${params.toString()}` });
    const xml = await res.text();
    for (const block of xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || []) {
      const key = xmlUnescape((/<Key>([\s\S]*?)<\/Key>/.exec(block) || [])[1] || '');
      if (isValidMetaKey(key)) { metaKeys.add(key); continue; }
      if (!isValidBackupKey(key)) continue;
      items.push({
        key,
        prefix: key.split('/')[0],
        size: Number((/<Size>(\d+)<\/Size>/.exec(block) || [])[1] || 0),
        lastModified: (/<LastModified>([^<]+)<\/LastModified>/.exec(block) || [])[1] || null,
        createdAt: parseBackupKeyDate(key)?.toISOString() || null,
      });
    }
    const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
    continuationToken = truncated
      ? xmlUnescape((/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml) || [])[1] || '')
      : '';
  } while (continuationToken);
  items.sort((a, b) => (a.key < b.key ? 1 : -1));
  if (withMeta) {
    await mapWithConcurrency(items, 8, async (item) => {
      const metaKey = metaKeyFor(item.key);
      // encrypted: true = v2 terenkripsi, false = sidecar era plaintext
      // (legacy), null = tanpa sidecar (status tidak tercatat, perlakukan
      // sebagai legacy tidak terenkripsi di UI).
      if (!metaKey || !metaKeys.has(metaKey)) {
        item.scope = null; item.encrypted = null; return;
      }
      try {
        const res = await r2RequestOrThrow(config, 'GET', metaKey);
        const meta = JSON.parse(await res.text());
        item.scope = isPlainObject(meta?.parts) ? meta.parts : null;
        item.encrypted = meta?.encryption?.encrypted === true;
      } catch {
        item.scope = null; item.encrypted = null;
      }
    });
  }
  return items;
}

export async function downloadBackup(config, key) {
  if (!isValidBackupKey(key)) throw new Error('Nama file backup tidak valid.');
  const res = await r2RequestOrThrow(config, 'GET', key);
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteBackup(config, key) {
  if (!isValidBackupKey(key)) throw new Error('Nama file backup tidak valid.');
  await r2RequestOrThrow(config, 'DELETE', key);
  // Sidecar metadata ikut dihapus (best-effort; file utama sudah terhapus).
  const metaKey = metaKeyFor(key);
  if (metaKey) await r2Request(config, 'DELETE', metaKey).catch(() => null);
}

// ── Ekspor / impor tabel ────────────────────────────────────────────────────
// Paginasi 1000 baris per request supaya tidak terpotong batas PostgREST.
// Jumlah baris per tabel dihitung dulu (head count exact), lalu semua
// halaman semua tabel diambil paralel dengan concurrency terbatas.
// Urutan baris per tabel deterministik: order by pk + halaman disusun
// kembali sesuai offset, bukan urutan request selesai.
export async function exportAllTables(
  supabase,
  { concurrency = EXPORT_CONCURRENCY, tables: tableDefs = BACKUP_TABLES } = {},
) {
  const startedAt = Date.now();
  const warnings = [];

  // 1) Count per tabel, paralel.
  const counts = await mapWithConcurrency(tableDefs, concurrency, async ({ name }) => {
    const { count, error } = await supabase
      .from(name)
      .select('*', { count: 'exact', head: true });
    if (error) {
      warnings.push({ table: name, error: error.message });
      return 0;
    }
    return count ?? 0;
  });

  // 2) Semua halaman semua tabel dalam satu antrean paralel.
  const pageJobs = [];
  tableDefs.forEach(({ name, pk }, tableIndex) => {
    const pages = Math.ceil(counts[tableIndex] / PAGE_SIZE);
    for (let page = 0; page < pages; page += 1) {
      pageJobs.push({ name, orderColumn: pk.split(',')[0], tableIndex, page });
    }
  });
  logStage(
    `ekspor mulai: ${tableDefs.length} tabel, ` +
    `${counts.reduce((a, b) => a + b, 0)} baris, ${pageJobs.length} halaman, ` +
    `concurrency ${concurrency}`,
  );
  const pageResults = await mapWithConcurrency(pageJobs, concurrency, async (job) => {
    const offset = job.page * PAGE_SIZE;
    const { data, error } = await supabase
      .from(job.name)
      .select('*')
      .order(job.orderColumn, { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) {
      warnings.push({ table: job.name, error: error.message });
      return [];
    }
    return data || [];
  });

  // 3) Susun kembali per tabel sesuai urutan halaman.
  const tables = {};
  tableDefs.forEach(({ name }, tableIndex) => {
    tables[name] = pageJobs
      .map((job, jobIndex) => ({ job, rows: pageResults[jobIndex] }))
      .filter(({ job }) => job.tableIndex === tableIndex)
      .sort((a, b) => a.job.page - b.job.page)
      .flatMap(({ rows }) => rows);
  });
  const totalRows = Object.values(tables).reduce((a, r) => a + r.length, 0);
  logStage(`ekspor selesai: ${totalRows} baris dalam ${Date.now() - startedAt} ms`);
  return { tables, warnings };
}

// ── Akun login Supabase Auth ────────────────────────────────────────────────
const AUTH_PAGE_SIZE = 1000;

// Hanya field aman yang ikut backup. Password/hash tidak pernah tersedia
// dari Admin API dan tidak pernah ditulis ke file backup.
export function sanitizeAuthUser(user) {
  if (!user || typeof user !== 'object' || !user.id) return null;
  const clean = {
    id: user.id,
    email: user.email || null,
    phone: user.phone || null,
    user_metadata: user.user_metadata || {},
    app_metadata: user.app_metadata || {},
    email_confirmed_at: user.email_confirmed_at || null,
    phone_confirmed_at: user.phone_confirmed_at || null,
    created_at: user.created_at || null,
  };
  if (user.banned_until) clean.banned_until = user.banned_until;
  return clean;
}

async function listAllAuthUsers(supabase) {
  const users = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page, perPage: AUTH_PAGE_SIZE,
    });
    if (error) throw new Error(error.message);
    const batch = data?.users || [];
    users.push(...batch);
    if (batch.length < AUTH_PAGE_SIZE) break;
  }
  return users;
}

// Gagal membaca auth users tidak menggagalkan backup tabel, tapi wajib
// ter-log di server DAN muncul sebagai warning di response/UI supaya
// tidak diam-diam dianggap ikut ter-backup (kejadian 28 Des 2026:
// backup sukses tapi 0 akun login tanpa peringatan terlihat).
export async function exportAuthUsers(supabase, { keyKind = null } = {}) {
  try {
    const users = await listAllAuthUsers(supabase);
    const clean = users.map(sanitizeAuthUser).filter(Boolean);
    if (clean.length === 0) {
      const hint = authExportHint('daftar akun kosong', keyKind);
      const error = 'Auth Admin API mengembalikan 0 akun login.' +
        (hint ? ` ${hint}` : '');
      logWarning(`ekspor akun login kosong: ${error}`);
      return { users: [], warning: { table: 'auth_users', error } };
    }
    logStage(`ekspor akun login selesai: ${clean.length} akun`);
    return { users: clean, warning: null };
  } catch (e) {
    const hint = authExportHint(e.message, keyKind);
    const error = hint ? `${e.message} — ${hint}` : e.message;
    logWarning(`ekspor akun login GAGAL, backup tanpa akun login: ${error}`);
    return { users: [], warning: { table: 'auth_users', error } };
  }
}

function temporaryPassword() {
  // Acak kuat, tidak pernah ditampilkan/dilog/disimpan — akun hasil restore
  // wajib reset password sebelum bisa dipakai login.
  return `${crypto.randomBytes(32).toString('base64url')}Aa1!`;
}

// Buat ulang akun yang belum ada dengan id yang sama supaya FK user_roles
// dll. nyambung. Akun yang sudah ada (id sama) dilewati tanpa diubah
// apa pun. Email yang sudah dipakai akun ber-id lain dilaporkan gagal,
// tidak ditimpa.
export async function restoreAuthUsers(supabase, backupUsers) {
  if (!Array.isArray(backupUsers)) {
    return {
      total: 0, created: [], existing: [], failed: [],
      skipped: 'backup lama tanpa data akun login',
    };
  }
  const wanted = backupUsers.map(sanitizeAuthUser).filter(Boolean);
  const result = { total: wanted.length, created: [], existing: [], failed: [] };

  let current;
  try {
    current = await listAllAuthUsers(supabase);
  } catch (e) {
    for (const u of wanted) {
      result.failed.push({ id: u.id, email: u.email, error: `gagal membaca akun saat ini: ${e.message}` });
    }
    return result;
  }
  const existingIds = new Set(current.map((u) => u.id));
  const emailOwner = new Map(
    current.filter((u) => u.email).map((u) => [u.email.toLowerCase(), u.id]),
  );

  for (const u of wanted) {
    if (existingIds.has(u.id)) {
      result.existing.push({ id: u.id, email: u.email });
      continue;
    }
    if (u.email && emailOwner.has(u.email.toLowerCase())) {
      result.failed.push({
        id: u.id, email: u.email,
        error: 'email sudah dipakai akun lain dengan id berbeda',
      });
      continue;
    }
    if (!u.email && !u.phone) {
      result.failed.push({ id: u.id, email: u.email, error: 'akun tanpa email/nomor telepon' });
      continue;
    }
    const attrs = {
      id: u.id,
      password: temporaryPassword(),
      user_metadata: u.user_metadata,
      app_metadata: u.app_metadata,
    };
    if (u.email) {
      attrs.email = u.email;
      attrs.email_confirm = Boolean(u.email_confirmed_at);
    }
    if (u.phone) {
      attrs.phone = u.phone;
      attrs.phone_confirm = Boolean(u.phone_confirmed_at);
    }
    const { error } = await supabase.auth.admin.createUser(attrs);
    if (error) {
      // Balapan dengan pembuatan akun yang sama: anggap sudah ada.
      if (/already|exists|duplicate/i.test(error.message || '')) {
        result.existing.push({ id: u.id, email: u.email });
      } else {
        result.failed.push({ id: u.id, email: u.email, error: error.message });
      }
      continue;
    }
    existingIds.add(u.id);
    if (u.email) emailOwner.set(u.email.toLowerCase(), u.id);
    // Pulihkan status banned bila masih berlaku (best-effort).
    if (u.banned_until && new Date(u.banned_until).getTime() > Date.now()) {
      const hours = Math.ceil((new Date(u.banned_until).getTime() - Date.now()) / 3600000);
      await supabase.auth.admin.updateUserById(u.id, { ban_duration: `${hours}h` })
        .catch(() => null);
    }
    result.created.push({ id: u.id, email: u.email });
  }
  return result;
}

// parts = bagian yang dibackup { tables, authUsers }; default semua.
// Backup parsial hanya mengekspor tabel terpilih; akun login hanya bila
// dipilih (auth_users: null di file bila tidak dipilih, supaya restore
// membedakannya dari "dipilih tapi gagal/kosong").
export async function createBackup(supabase, config, prefix, { keyKind = null, parts = null, encryptionKey } = {}) {
  const startedAt = Date.now();
  // Fail-closed SEBELUM ekspor: tanpa kunci valid tidak ada backup baru
  // sama sekali, bukan backup plaintext diam-diam.
  const masterKey = requireBackupEncryptionKey(encryptionKey);
  const { parts: selected, error: partsError } = validateBackupParts(
    parts || DEFAULT_BACKUP_SETTINGS.parts,
  );
  if (partsError) throw new Error(partsError);
  const tableDefs = BACKUP_TABLES.filter((t) => selected.tables.includes(t.name));
  logStage(
    `backup ${prefix} mulai (jenis key: ${keyKind || 'tidak dicek'}, ` +
    `${tableDefs.length} tabel, akun login ${selected.authUsers ? 'ikut' : 'tidak ikut'})`,
  );
  if (selected.authUsers && keyKind && keyKind !== 'service_role_jwt') {
    logWarning(
      `SUPABASE_SERVICE_ROLE_KEY jenis "${keyKind}", bukan legacy service_role JWT — ` +
      'ekspor akun login kemungkinan gagal walau ekspor tabel bisa jalan.',
    );
  }
  // Tabel dan akun login diekspor bersamaan.
  const [{ tables, warnings }, auth] = await Promise.all([
    exportAllTables(supabase, { tables: tableDefs }),
    selected.authUsers
      ? exportAuthUsers(supabase, { keyKind })
      : Promise.resolve({ users: [], warning: null }),
  ]);
  if (auth.warning) warnings.push(auth.warning);
  for (const w of warnings) logWarning(`${w.table}: ${w.error}`);
  const scope = { ...selected, ...groupsForParts(selected), full: isFullBackupParts(selected) };
  const payload = {
    format: 'kr-backup-v1',
    createdAt: new Date().toISOString(),
    prefix,
    parts: scope,
    tables,
    auth_users: selected.authUsers ? auth.users : null,
  };
  const body = encodeBackupPayload(payload, masterKey);
  const key = makeBackupKey(prefix);
  logStage(`upload mulai: ${key} (${body.length} byte gzip, ${auth.users.length} akun login)`);
  await r2RequestOrThrow(config, 'PUT', key, { body, contentType: 'application/gzip' });
  // Sidecar metadata cakupan (kecil) untuk label daftar backup. Gagal
  // menulis sidecar tidak menggagalkan backup yang sudah terupload.
  try {
    const meta = {
      format: 'kr-backup-meta-v1', key, createdAt: payload.createdAt,
      prefix, size: body.length, parts: scope,
      authUserCount: auth.users.length,
      encryption: { encrypted: true, format: BACKUP_FORMAT_V2, alg: 'AES-256-GCM+HMAC-SHA256' },
    };
    await r2RequestOrThrow(config, 'PUT', metaKeyFor(key), {
      body: Buffer.from(JSON.stringify(meta), 'utf8'),
      contentType: 'application/json',
    });
  } catch (e) {
    logWarning(`sidecar metadata ${key} gagal ditulis: ${e.message}`);
  }
  logStage(`backup ${prefix} selesai: ${key} dalam ${Date.now() - startedAt} ms`);
  return {
    key,
    encrypted: true,
    format: BACKUP_FORMAT_V2,
    size: body.length,
    createdAt: payload.createdAt,
    parts: scope,
    rowCounts: Object.fromEntries(Object.entries(tables).map(([t, r]) => [t, r.length])),
    authUserCount: auth.users.length,
    warnings,
  };
}

// Restore: upsert per PK, tanpa delete/truncate. Baris yang tidak ada di
// backup dibiarkan apa adanya. Tabel di luar daftar / tanpa PK jelas dilewati.
export async function restoreBackup(supabase, config, key, { keyKind = null, encryptionKey } = {}) {
  if (!isValidBackupKey(key)) throw new Error('Nama file backup tidak valid.');

  // 1) Unduh + verifikasi DULU, sebelum menyentuh data apa pun (termasuk
  // sebelum backup pengaman): batas ukuran, HMAC, dekripsi AES-GCM.
  // File ditamper / kunci salah gagal di sini, nol upsert, nol akun dibuat.
  const raw = await downloadBackup(config, key);
  const { payload, encrypted, legacy, format } = decodeBackupFile(raw, encryptionKey);
  const warnings = [];
  if (legacy) {
    const msg =
      'File backup LEGACY tidak terenkripsi dan tidak bertanda tangan ' +
      '(format kr-backup-v1). Bagian identitas (akun login, user_roles, ' +
      'user_permissions) DILEWATI supaya sisipan dari file tak terverifikasi ' +
      'tidak diterima; tabel lain tetap direstore.';
    logWarning(`restore ${key}: ${msg}`);
    warnings.push(msg);
  } else {
    logStage(`restore ${key}: integritas HMAC + dekripsi AES-GCM terverifikasi (${format})`);
  }

  // 2) Backup pengaman kondisi saat ini WAJIB berhasil sebelum upsert.
  // Selalu lengkap + terenkripsi; bila BACKUP_ENCRYPTION_KEY belum diset,
  // restore berhenti di sini dengan data belum berubah.
  const safety = await createBackup(supabase, config, 'pre-restore', { keyKind, encryptionKey });

  // 3) Akun login dulu (hanya dari backup terverifikasi), supaya FK
  // user_roles/user_profiles dll. nyambung.
  const authUsers = legacy
    ? {
      total: Array.isArray(payload.auth_users) ? payload.auth_users.length : 0,
      created: [], existing: [], failed: [],
      skipped: 'backup legacy tidak terenkripsi/tidak bertanda tangan',
    }
    : await restoreAuthUsers(supabase, payload.auth_users);

  // 4) Upsert per tabel sesuai urutan FK, kolom di-allowlist, baris tanpa
  // primary key ditolak. Tabel identitas dilewati untuk legacy.
  const results = [];
  for (const { name, pk } of BACKUP_TABLES) {
    const rows = payload.tables[name];
    if (!Array.isArray(rows)) {
      results.push({ table: name, processed: 0, failed: 0, skipped: 'tidak ada di file backup' });
      continue;
    }
    if (legacy && LEGACY_SKIPPED_TABLES.includes(name)) {
      results.push({
        table: name, processed: 0, failed: 0,
        skipped: 'legacy tidak bertanda tangan — tabel identitas tidak direstore',
      });
      continue;
    }
    const { rows: cleanRows, rejected } = sanitizeRestoreRows(rows, pk);
    let processed = 0;
    let failed = rejected;
    const errors = rejected > 0 ? [`${rejected} baris ditolak (bukan objek/tanpa primary key)`] : [];
    const chunks = [];
    for (let i = 0; i < cleanRows.length; i += UPSERT_CHUNK) {
      chunks.push(cleanRows.slice(i, i + UPSERT_CHUNK));
    }
    // Chunk dalam satu tabel paralel terbatas. Urutan antar-tabel tetap
    // sekuensial mengikuti FK. Chunk yang gagal diselamatkan per baris
    // SETELAH semua chunk selesai, supaya baris induk sudah masuk.
    const failedChunks = [];
    await mapWithConcurrency(chunks, RESTORE_CHUNK_CONCURRENCY, async (chunk) => {
      const { error } = await supabase.from(name).upsert(chunk, { onConflict: pk });
      if (error) failedChunks.push(chunk);
      else processed += chunk.length;
    });
    for (const chunk of failedChunks) {
      for (const row of chunk) {
        const { error: rowError } = await supabase.from(name).upsert(row, { onConflict: pk });
        if (rowError) {
          failed += 1;
          if (errors.length < 3) errors.push(rowError.message);
        } else {
          processed += 1;
        }
      }
    }
    logStage(`restore tabel ${name}: ${processed} diproses, ${failed} gagal`);
    results.push({ table: name, processed, failed, ...(errors.length ? { errors } : {}) });
  }
  const unknownTables = Object.keys(payload.tables)
    .filter((t) => !BACKUP_TABLES.some((b) => b.name === t));
  const scope = isPlainObject(payload.parts)
    ? payload.parts
    : {
      tables: Object.keys(payload.tables).filter((t) => ALL_TABLE_NAMES.includes(t)),
      authUsers: Array.isArray(payload.auth_users),
      legacy: true,
    };
  return {
    restoredFrom: key, safetyBackupKey: safety.key, scope, authUsers, results,
    unknownTables, encrypted, legacy, format, warnings,
  };
}

export async function pruneExpiredAutoBackups(config, now = new Date(), settings = null) {
  const items = await listBackups(config);
  const expired = selectAutoBackupsToPrune(items.map((i) => i.key), now, {
    retentionDays: settings?.retentionDays ?? AUTO_RETENTION_DAYS,
    maxAutoFiles: settings?.maxAutoFiles ?? 0,
  });
  const deleted = [];
  const errors = [];
  for (const key of expired) {
    try {
      await deleteBackup(config, key);
      deleted.push(key);
    } catch (e) {
      errors.push({ key, error: e.message });
    }
  }
  return { deleted, errors };
}
