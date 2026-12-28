/* eslint-env node */
/* global process, Buffer */
// ── API Backup & Restore Database (khusus super_admin) ─────────────────────
// GET  /api/backup                      -> status + daftar backup + pengaturan
// GET  /api/backup?action=download&key= -> unduh file backup
// PUT  /api/backup { settings }         -> simpan pengaturan backup
// POST /api/backup { action: 'backup', parts? } -> backup manual ke R2
//      parts kosong = memakai bagian dari pengaturan tersimpan
// POST /api/backup { action: 'restore', key, confirm: 'RESTORE' }
// DELETE /api/backup { key, confirm: 'HAPUS' } -> hapus satu file backup dari R2
// Auth: JWT Supabase diverifikasi server, role super_admin dari user_roles.
// Service role hanya dipakai di server. Secret tidak pernah di-response.
import { createClient } from '@supabase/supabase-js';
import {
  BACKUP_GROUPS, createBackup, deleteBackup, describeSupabaseKey, downloadBackup,
  getBackupEncryptionStatus, getBackupSettings, getR2Config, isValidBackupKey,
  listBackups, restoreBackup, saveBackupSettings, validateBackupParts,
  validateBackupSettings,
} from './_lib/backup.js';

// 60 detik = batas maksimum function Vercel Hobby; ekspor diparalelkan
// di api/_lib/backup.js supaya selesai jauh di bawah batas ini.
export const config = { maxDuration: 60 };

function getSupabaseConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    anonKey:
      process.env.SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

async function requireSuperAdmin(req, res) {
  const { url, anonKey, serviceKey } = getSupabaseConfig();
  if (!url || !anonKey || !serviceKey) {
    res.status(500).json({ error: 'Konfigurasi Supabase server belum lengkap.' });
    return null;
  }
  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Autentikasi diperlukan.' });
    return null;
  }
  const authClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: authError } = await authClient.auth.getUser(token);
  const user = userData?.user;
  if (authError || !user) {
    res.status(401).json({ error: 'Sesi tidak valid atau kedaluwarsa.' });
    return null;
  }
  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: roleRow, error: roleError } = await supabase
    .from('user_roles')
    .select('role')
    .eq('user_id', user.id)
    .maybeSingle();
  if (roleError) {
    res.status(500).json({ error: 'Gagal memeriksa hak akses.' });
    return null;
  }
  if (roleRow?.role !== 'super_admin') {
    res.status(403).json({ error: 'Hanya Super Admin yang dapat mengakses backup & restore.' });
    return null;
  }
  return { supabase, user, keyKind: describeSupabaseKey(serviceKey) };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const auth = await requireSuperAdmin(req, res);
  if (!auth) return undefined;
  const { supabase, keyKind } = auth;
  const r2 = getR2Config();

  try {
    if (req.method === 'GET') {
      if (req.query?.action === 'download') {
        if (!r2.configured) {
          return res.status(503).json({ configured: false, missing: r2.missing, error: 'Cloudflare R2 belum terkonfigurasi.' });
        }
        const key = String(req.query?.key || '');
        if (!isValidBackupKey(key)) {
          return res.status(400).json({ error: 'Nama file backup tidak valid.' });
        }
        const data = await downloadBackup(r2, key);
        res.setHeader('Content-Type', 'application/gzip');
        res.setHeader('Content-Disposition', `attachment; filename="${key.split('/')[1]}"`);
        return res.status(200).send(data);
      }
      const settings = await getBackupSettings(supabase);
      // Hanya status (configured/valid), nilai kunci tidak pernah keluar.
      const encryption = getBackupEncryptionStatus();
      if (!r2.configured) {
        return res.status(200).json({
          configured: false, missing: r2.missing, backups: [], lastAutoBackup: null,
          settings, groups: BACKUP_GROUPS, encryption,
        });
      }
      const backups = await listBackups(r2, { withMeta: true });
      const lastAutoBackup = backups.find((b) => b.prefix === 'auto') || null;
      return res.status(200).json({
        configured: true, backups, lastAutoBackup, settings, groups: BACKUP_GROUPS,
        encryption,
      });
    }

    if (req.method === 'POST') {
      if (!r2.configured) {
        return res.status(503).json({ configured: false, missing: r2.missing, error: 'Cloudflare R2 belum terkonfigurasi.' });
      }
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      if (body.action === 'backup') {
        let parts;
        if (body.parts !== undefined) {
          const validated = validateBackupParts(body.parts);
          if (validated.error) return res.status(400).json({ error: validated.error });
          parts = validated.parts;
        } else {
          parts = (await getBackupSettings(supabase)).parts;
        }
        const result = await createBackup(supabase, r2, 'manual', { keyKind, parts });
        return res.status(200).json({ ok: true, ...result });
      }
      if (body.action === 'restore') {
        if (body.confirm !== 'RESTORE') {
          return res.status(400).json({ error: 'Konfirmasi restore tidak valid.' });
        }
        if (!isValidBackupKey(body.key)) {
          return res.status(400).json({ error: 'Nama file backup tidak valid.' });
        }
        const result = await restoreBackup(supabase, r2, body.key, { keyKind });
        return res.status(200).json({ ok: true, ...result });
      }
      return res.status(400).json({ error: 'Action tidak dikenal.' });
    }

    if (req.method === 'PUT') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      const { settings, error } = validateBackupSettings(body.settings);
      if (error) return res.status(400).json({ error });
      await saveBackupSettings(supabase, settings);
      console.log(
        `[backup] pengaturan disimpan: auto=${settings.autoEnabled ? 'on' : 'off'} ` +
        `jam=${settings.autoHourWib} WIB retensi=${settings.retentionDays} hari ` +
        `maksFile=${settings.maxAutoFiles} tabel=${settings.parts.tables.length} ` +
        `akunLogin=${settings.parts.authUsers}`,
      );
      return res.status(200).json({ ok: true, settings });
    }

    if (req.method === 'DELETE') {
      if (!r2.configured) {
        return res.status(503).json({ configured: false, missing: r2.missing, error: 'Cloudflare R2 belum terkonfigurasi.' });
      }
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      if (body.confirm !== 'HAPUS') {
        return res.status(400).json({ error: 'Konfirmasi hapus tidak valid. Ketik HAPUS untuk melanjutkan.' });
      }
      if (!isValidBackupKey(body.key)) {
        return res.status(400).json({ error: 'Nama file backup tidak valid.' });
      }
      await deleteBackup(r2, body.key);
      console.log(`[backup] file backup dihapus: ${body.key}`);
      return res.status(200).json({ ok: true, deleted: body.key });
    }

    return res.status(405).json({ error: 'Method tidak diizinkan.' });
  } catch (error) {
    console.error('[backup] gagal:', error?.message);
    return res.status(500).json({ error: error?.message || 'Terjadi kesalahan pada backup/restore.' });
  }
}
