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
// R2 diakses via S3-compatible API dengan SigV4 signing sendiri (tanpa
// dependency baru). Env server-only: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET. Secret tidak pernah masuk response/log.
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

export const BACKUP_PREFIXES = ['auto', 'manual', 'pre-restore'];
export const AUTO_RETENTION_DAYS = 30;
const PAGE_SIZE = 1000;
const UPSERT_CHUNK = 500;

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

// Retensi: hanya backup auto/ yang lebih tua dari batas yang boleh dihapus.
// manual/ dan pre-restore/ tidak pernah disentuh.
export function selectExpiredAutoBackups(keys, now = new Date(), retentionDays = AUTO_RETENTION_DAYS) {
  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  return keys.filter((key) => {
    if (!isValidBackupKey(key) || !key.startsWith('auto/')) return false;
    const date = parseBackupKeyDate(key);
    return date !== null && date.getTime() < cutoff;
  });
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
  const res = await fetch(url, { method, headers: { ...headers, ...signed }, body: body ?? undefined });
  return res;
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

export async function listBackups(config) {
  const items = [];
  let continuationToken = '';
  do {
    const params = new URLSearchParams({ 'list-type': '2', 'max-keys': '1000' });
    if (continuationToken) params.set('continuation-token', continuationToken);
    const res = await r2RequestOrThrow(config, 'GET', '', { query: `?${params.toString()}` });
    const xml = await res.text();
    for (const block of xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || []) {
      const key = xmlUnescape((/<Key>([\s\S]*?)<\/Key>/.exec(block) || [])[1] || '');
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
  return items.sort((a, b) => (a.key < b.key ? 1 : -1));
}

export async function downloadBackup(config, key) {
  if (!isValidBackupKey(key)) throw new Error('Nama file backup tidak valid.');
  const res = await r2RequestOrThrow(config, 'GET', key);
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteBackup(config, key) {
  if (!isValidBackupKey(key)) throw new Error('Nama file backup tidak valid.');
  await r2RequestOrThrow(config, 'DELETE', key);
}

// ── Ekspor / impor tabel ────────────────────────────────────────────────────
// Paginasi 1000 baris per request supaya tidak terpotong batas PostgREST.
export async function exportAllTables(supabase) {
  const tables = {};
  const warnings = [];
  for (const { name, pk } of BACKUP_TABLES) {
    const orderColumn = pk.split(',')[0];
    const rows = [];
    let offset = 0;
    for (;;) {
      const { data, error } = await supabase
        .from(name)
        .select('*')
        .order(orderColumn, { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) {
        warnings.push({ table: name, error: error.message });
        break;
      }
      rows.push(...(data || []));
      if (!data || data.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }
    tables[name] = rows;
  }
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
// muncul sebagai warning supaya tidak dianggap ikut ter-backup.
export async function exportAuthUsers(supabase) {
  try {
    const users = await listAllAuthUsers(supabase);
    return { users: users.map(sanitizeAuthUser).filter(Boolean), warning: null };
  } catch (e) {
    return { users: [], warning: { table: 'auth_users', error: e.message } };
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

export async function createBackup(supabase, config, prefix) {
  const { tables, warnings } = await exportAllTables(supabase);
  const auth = await exportAuthUsers(supabase);
  if (auth.warning) warnings.push(auth.warning);
  const payload = {
    format: 'kr-backup-v1',
    createdAt: new Date().toISOString(),
    prefix,
    tables,
    auth_users: auth.users,
  };
  const body = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  const key = makeBackupKey(prefix);
  await r2RequestOrThrow(config, 'PUT', key, { body, contentType: 'application/gzip' });
  return {
    key,
    size: body.length,
    createdAt: payload.createdAt,
    rowCounts: Object.fromEntries(Object.entries(tables).map(([t, r]) => [t, r.length])),
    authUserCount: auth.users.length,
    warnings,
  };
}

// Restore: upsert per PK, tanpa delete/truncate. Baris yang tidak ada di
// backup dibiarkan apa adanya. Tabel di luar daftar / tanpa PK jelas dilewati.
export async function restoreBackup(supabase, config, key) {
  if (!isValidBackupKey(key)) throw new Error('Nama file backup tidak valid.');

  // 1) Backup pengaman kondisi saat ini WAJIB berhasil sebelum menyentuh data.
  const safety = await createBackup(supabase, config, 'pre-restore');

  // 2) Unduh & parse file yang akan direstore.
  const gz = await downloadBackup(config, key);
  let payload;
  try {
    payload = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
  } catch {
    throw new Error('File backup rusak atau bukan format kr-backup-v1.');
  }
  if (payload?.format !== 'kr-backup-v1' || typeof payload.tables !== 'object' || !payload.tables) {
    throw new Error('File backup bukan format kr-backup-v1.');
  }

  // 3) Akun login dulu, supaya FK user_roles/user_profiles dll. nyambung.
  //    Backup lama tanpa field auth_users tetap bisa direstore.
  const authUsers = await restoreAuthUsers(supabase, payload.auth_users);

  // 4) Upsert per tabel sesuai urutan FK.
  const results = [];
  for (const { name, pk } of BACKUP_TABLES) {
    const rows = payload.tables[name];
    if (!Array.isArray(rows)) {
      results.push({ table: name, processed: 0, failed: 0, skipped: 'tidak ada di file backup' });
      continue;
    }
    let processed = 0;
    let failed = 0;
    const errors = [];
    for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
      const chunk = rows.slice(i, i + UPSERT_CHUNK);
      const { error } = await supabase.from(name).upsert(chunk, { onConflict: pk });
      if (!error) {
        processed += chunk.length;
        continue;
      }
      // Chunk gagal (mis. FK auth user sudah terhapus): selamatkan per baris.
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
    results.push({ table: name, processed, failed, ...(errors.length ? { errors } : {}) });
  }
  const unknownTables = Object.keys(payload.tables)
    .filter((t) => !BACKUP_TABLES.some((b) => b.name === t));
  return { restoredFrom: key, safetyBackupKey: safety.key, authUsers, results, unknownTables };
}

export async function pruneExpiredAutoBackups(config, now = new Date()) {
  const items = await listBackups(config);
  const expired = selectExpiredAutoBackups(items.map((i) => i.key), now);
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
