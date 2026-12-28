/* eslint-env node */
/* global process */
// ── Cleanup blob KTP/bukti transfer yang sudah tua ────────────────────────
// DESTRUKTIF (menghapus file), jadi: POST saja (GET tidak boleh mengubah
// data), secret hanya lewat header Authorization: Bearer (?secret= tidak
// diterima — URL tercatat di log), dan `days` tidak boleh di bawah minimum
// retensi yang berlaku supaya secret bocor tidak bisa dipakai menghapus
// file yang masih muda (mis. days=1).
import { del, list } from '@vercel/blob';
import { authorizeCron } from './_lib/cron-auth.js';

const DAYS = 30;
// Minimum retensi = kebijakan cron saat ini (30 hari, lihat workflow
// blob-cleanup-cron). Menurunkan minimum berarti mengubah kebijakan
// retensi — lakukan sadar lewat perubahan kode, bukan parameter request.
export const MIN_CLEANUP_DAYS = 30;

/**
 * Tentukan `days` efektif dari input pemanggil.
 * Kosong -> default 30. Bukan bilangan bulat positif atau di bawah minimum
 * -> null (handler membalas 400, tidak menghapus apa pun).
 */
export function resolveCleanupDays(value) {
  if (value === undefined || value === null || value === '') return DAYS;
  const n = Number(value);
  if (!Number.isInteger(n) || n < MIN_CLEANUP_DAYS) return null;
  return n;
}

function getBlobDate(blob) {
  const raw = blob?.uploadedAt || blob?.createdAt || blob?.updatedAt || blob?.mtime;
  const d = raw ? new Date(raw) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader?.('Allow', 'POST');
    return res.status(405).json({ error: 'Method tidak diizinkan. Gunakan POST.' });
  }

  const authorized = authorizeCron(req, res, {
    route: 'cleanup-blobs',
    secrets: [process.env.BLOB_CLEANUP_SECRET],
    missingEnvMessage: 'Env BLOB_CLEANUP_SECRET belum diset.',
  });
  if (!authorized) return;

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    return res.status(500).json({ error: 'Env BLOB_READ_WRITE_TOKEN belum diset.' });
  }

  const days = resolveCleanupDays(req.body?.days ?? req.query?.days);
  if (days === null) {
    return res.status(400).json({
      error: `Parameter days harus bilangan bulat >= ${MIN_CLEANUP_DAYS} (minimum retensi).`,
    });
  }
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const prefixes = ['ktp-images/', 'transfer-proofs/'];

  const summary = {
    days,
    cutoffIso: new Date(cutoff).toISOString(),
    checked: 0,
    deleted: 0,
    skippedNoDate: 0,
    skippedNewer: 0,
    errors: [],
    byPrefix: {},
  };

  try {
    for (const prefix of prefixes) {
      summary.byPrefix[prefix] = { checked: 0, deleted: 0 };
      let cursor = undefined;

      do {
        // list() mengambil semua blob; gunakan prefix supaya hemat resource.
        const page = await list({ prefix, cursor, limit: 1000 });
        const blobs = page?.blobs || [];
        cursor = page?.cursor;

        for (const blob of blobs) {
          summary.checked += 1;
          summary.byPrefix[prefix].checked += 1;

          const d = getBlobDate(blob);
          if (!d) {
            summary.skippedNoDate += 1;
            continue;
          }

          if (d.getTime() > cutoff) {
            summary.skippedNewer += 1;
            continue;
          }

          try {
            await del(blob.url);
            summary.deleted += 1;
            summary.byPrefix[prefix].deleted += 1;
          } catch (e) {
            summary.errors.push({
              pathname: blob.pathname,
              url: blob.url,
              message: e?.message || 'Gagal delete blob',
            });
          }
        }
      } while (cursor);
    }

    return res.status(200).json({ ok: true, ...summary });
  } catch (e) {
    return res.status(500).json({
      ok: false,
      error: e?.message || 'Gagal menjalankan cleanup.',
      ...summary,
    });
  }
}

