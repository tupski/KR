/* eslint-env node */
/* global process */
// ── Cron auto-backup harian ke Cloudflare R2 ───────────────────────────────
// Dipanggil Vercel Cron (vercel.json: 0 19 * * * UTC = 02:00 WIB).
// Dilindungi CRON_SECRET: Vercel mengirim Authorization: Bearer <CRON_SECRET>.
// Setelah backup, backup auto/ lebih tua dari 30 hari dihapus (manual/ dan
// pre-restore/ tidak pernah disentuh).
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import {
  createBackup, describeSupabaseKey, getR2Config, pruneExpiredAutoBackups,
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

  const r2 = getR2Config();
  if (!r2.configured) {
    return res.status(503).json({ configured: false, missing: r2.missing, error: 'Cloudflare R2 belum terkonfigurasi.' });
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
    const backup = await createBackup(supabase, r2, 'auto', {
      keyKind: describeSupabaseKey(serviceKey),
    });
    const retention = await pruneExpiredAutoBackups(r2);
    return res.status(200).json({ ok: true, backup, retention });
  } catch (error) {
    console.error('[backup-cron] gagal:', error?.message);
    return res.status(500).json({ ok: false, error: error?.message || 'Auto-backup gagal.' });
  }
}
