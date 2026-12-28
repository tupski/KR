/* eslint-env node */
/* global process */
// ── Cron auto-backup ke Cloudflare R2 ──────────────────────────────────────
// Vercel Hobby: cron hanya boleh 1x/hari per job (ekspresi lebih sering
// gagal deploy), jadi vercel.json mendaftarkan 24 entri harian — satu per
// jam UTC, semuanya ke endpoint ini. Endpoint memeriksa pengaturan backup
// (system_settings key backup_settings): hanya benar-benar backup bila
// autoEnabled dan jam WIB saat ini == autoHourWib, dan belum ada backup
// otomatis pada tanggal WIB yang sama (anti-dobel). Panggilan di jam lain
// selesai cepat sebagai "skipped" tanpa menyentuh R2/data.
// Dilindungi CRON_SECRET: Vercel mengirim Authorization: Bearer <CRON_SECRET>.
// Setelah backup, retensi diterapkan: file auto/ lebih tua dari
// retentionDays dihapus, dan bila jumlah file auto melebihi maxAutoFiles
// (>0) yang paling lama dihapus sampai pas. manual/ dan pre-restore/
// tidak pernah dihapus otomatis.
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import {
  createBackup, cronDecision, describeSupabaseKey, getBackupSettings,
  getR2Config, listBackups, pruneExpiredAutoBackups,
} from './_lib/backup.js';

// 60 detik = batas maksimum function Vercel Hobby; ekspor diparalelkan
// di api/_lib/backup.js supaya selesai jauh di bawah batas ini.
export const config = { maxDuration: 60 };

function secretMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method tidak diizinkan.' });
  }
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return res.status(500).json({ error: 'Env CRON_SECRET belum diset.' });
  }
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (!secretMatches(bearer, cronSecret)) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return res.status(500).json({ error: 'Konfigurasi Supabase server belum lengkap.' });
  }

  try {
    const supabase = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const settings = await getBackupSettings(supabase);

    // Keputusan awal tanpa R2: nonaktif / bukan jamnya -> selesai cepat.
    const decision = cronDecision(settings, new Date(), []);
    if (!decision.run) {
      console.log(`[backup-cron] dilewati: ${decision.reason}`);
      return res.status(200).json({ ok: true, skipped: true, reason: decision.reason });
    }

    const r2 = getR2Config();
    if (!r2.configured) {
      return res.status(503).json({ configured: false, missing: r2.missing, error: 'Cloudflare R2 belum terkonfigurasi.' });
    }

    // Anti-dobel: sudah ada backup otomatis tanggal WIB hari ini -> lewati.
    const existing = await listBackups(r2);
    const recheck = cronDecision(settings, new Date(), existing.map((b) => b.key));
    if (!recheck.run) {
      console.log(`[backup-cron] dilewati: ${recheck.reason}`);
      return res.status(200).json({ ok: true, skipped: true, reason: recheck.reason });
    }

    const backup = await createBackup(supabase, r2, 'auto', {
      keyKind: describeSupabaseKey(serviceKey),
      parts: settings.parts,
    });
    const retention = await pruneExpiredAutoBackups(r2, new Date(), settings);
    return res.status(200).json({ ok: true, backup, retention });
  } catch (error) {
    console.error('[backup-cron] gagal:', error?.message);
    return res.status(500).json({ ok: false, error: error?.message || 'Auto-backup gagal.' });
  }
}
