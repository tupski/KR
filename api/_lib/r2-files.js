/* eslint-env node */
/* global process, Buffer */
// ── Cloudflare R2 untuk file transaksi (migrasi dari Vercel Blob) ───────────
// Bucket file TERPISAH dari bucket backup database, bahkan beda akun
// Cloudflare, jadi env-nya sendiri (server-only, jangan pakai prefix VITE_):
//   R2_FILES_ACCOUNT_ID, R2_FILES_ACCESS_KEY_ID,
//   R2_FILES_SECRET_ACCESS_KEY, R2_FILES_BUCKET (default: kr-files)
// Key objek = pathname Blob persis (mis. ktp-images/1735...-ab12cd.jpg),
// sehingga nilai URL proxy di DB tidak perlu diubah.
// Signing SigV4 memakai ulang implementasi backup yang sudah teruji.
import { signSigV4 } from './backup.js';

export const R2_FILES_TIMEOUT_MS = 20000;

export function getFilesR2Config(env = process.env) {
  const config = {
    accountId: env.R2_FILES_ACCOUNT_ID || '',
    accessKeyId: env.R2_FILES_ACCESS_KEY_ID || '',
    secretAccessKey: env.R2_FILES_SECRET_ACCESS_KEY || '',
    bucket: env.R2_FILES_BUCKET || 'kr-files',
  };
  const missing = [
    ['R2_FILES_ACCOUNT_ID', config.accountId],
    ['R2_FILES_ACCESS_KEY_ID', config.accessKeyId],
    ['R2_FILES_SECRET_ACCESS_KEY', config.secretAccessKey],
  ].filter(([, v]) => !v).map(([k]) => k);
  return { ...config, missing, configured: missing.length === 0 };
}

// Tujuan upload aktif. Default tetap Vercel Blob sampai flip eksplisit
// STORAGE_PROVIDER=r2 di jam sepi; rollback cukup kembalikan env ini.
export function storageProvider(env = process.env) {
  return String(env.STORAGE_PROVIDER || '').toLowerCase() === 'r2'
    ? 'r2'
    : 'vercel_blob';
}

function objectUrl(config, key) {
  const encodedKey = String(key).split('/').map(encodeURIComponent).join('/');
  return `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}/${encodedKey}`;
}

async function r2FilesRequest(config, method, key, { body = null, contentType } = {}) {
  const url = objectUrl(config, key);
  const headers = contentType ? { 'Content-Type': contentType } : {};
  const signed = signSigV4({
    method,
    url,
    headers,
    body,
    region: 'auto',
    service: 's3',
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  });
  try {
    return await fetch(url, {
      method,
      headers: { ...headers, ...signed },
      body: body ?? undefined,
      signal: AbortSignal.timeout(config.timeoutMs ?? R2_FILES_TIMEOUT_MS),
    });
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new Error(`R2 files ${method} timeout.`);
    }
    throw e;
  }
}

// Upload satu file. Melempar Error berisi status saja (tanpa body upstream)
// bila R2 menolak, supaya detail internal tidak bocor ke klien/log.
export async function putFileToR2(config, key, body, contentType) {
  const res = await r2FilesRequest(config, 'PUT', key, { body, contentType });
  if (!res.ok) {
    throw new Error(`R2 files PUT gagal (HTTP ${res.status}).`);
  }
  return { pathname: key };
}

// Ambil satu file. Response dikembalikan apa adanya: pemanggil membedakan
// 404 (objek belum termigrasi -> fallback Blob saat dual-read) dari error lain.
export async function getFileFromR2(config, key) {
  return r2FilesRequest(config, 'GET', key);
}
