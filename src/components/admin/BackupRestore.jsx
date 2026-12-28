import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '../../lib/customSupabaseClient';
import { logActivityAsync } from '@/lib/activityLog';
import {
  DatabaseBackup, RefreshCw, Download, History,
  AlertTriangle, CheckCircle, Clock, HardDriveDownload,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { Badge } from '../ui/badge';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '../ui/alert-dialog';
import { toast } from '@/components/ui/use-toast';

const PREFIX_LABEL = {
  auto: 'Otomatis',
  manual: 'Manual',
  'pre-restore': 'Pengaman sebelum restore',
};

function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB';
}

async function authHeaders() {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

const BackupRestore = () => {
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(null);
  const [missing, setMissing] = useState([]);
  const [backups, setBackups] = useState([]);
  const [lastAutoBackup, setLastAutoBackup] = useState(null);
  const [busy, setBusy] = useState('');
  const [restoreTarget, setRestoreTarget] = useState(null);
  const [confirmText, setConfirmText] = useState('');
  const [restoreResult, setRestoreResult] = useState(null);
  const [backupWarnings, setBackupWarnings] = useState([]);

  const fetchBackups = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/backup', { headers: await authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal memuat daftar backup.');
      setConfigured(data.configured);
      setMissing(data.missing || []);
      setBackups(data.backups || []);
      setLastAutoBackup(data.lastAutoBackup || null);
    } catch (error) {
      toast({ title: 'Gagal memuat backup', description: error.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchBackups(); }, [fetchBackups]);

  const handleBackupNow = async () => {
    try {
      setBusy('backup');
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ action: 'backup' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Backup gagal.');
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];
      setBackupWarnings(warnings);
      if (warnings.length > 0) {
        toast({
          title: 'Backup selesai dengan PERINGATAN ⚠️',
          description: `${data.key} • ${data.authUserCount ?? 0} akun login. ` +
            warnings.map((w) => `${w.table}: ${w.error}`).join(' | '),
          variant: 'destructive',
        });
      } else {
        toast({
          title: 'Backup selesai ✅',
          description: `${data.key} (${formatSize(data.size)}) • ${data.authUserCount ?? 0} akun login ikut ter-backup`,
        });
      }
      logActivityAsync('Backup Database Manual', `Backup manual dibuat: ${data.key}`);
      await fetchBackups();
    } catch (error) {
      toast({ title: 'Backup gagal', description: error.message, variant: 'destructive' });
    } finally {
      setBusy('');
    }
  };

  const handleDownload = async (backup) => {
    try {
      setBusy(`download:${backup.key}`);
      const res = await fetch(`/api/backup?action=download&key=${encodeURIComponent(backup.key)}`, {
        headers: await authHeaders(),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Unduhan gagal.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = backup.key.split('/')[1];
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast({ title: 'Unduhan gagal', description: error.message, variant: 'destructive' });
    } finally {
      setBusy('');
    }
  };

  const handleRestore = async () => {
    if (!restoreTarget || confirmText !== 'RESTORE') return;
    try {
      setBusy('restore');
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ action: 'restore', key: restoreTarget.key, confirm: 'RESTORE' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Restore gagal.');
      setRestoreResult(data);
      toast({ title: 'Restore selesai ✅', description: `Dari ${data.restoredFrom}` });
      logActivityAsync('Restore Database', `Restore dari ${data.restoredFrom}, pengaman ${data.safetyBackupKey}`);
      setRestoreTarget(null);
      setConfirmText('');
      await fetchBackups();
    } catch (error) {
      toast({ title: 'Restore gagal', description: error.message, variant: 'destructive' });
    } finally {
      setBusy('');
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[300px] gap-4">
        <RefreshCw className="h-8 w-8 text-blue-600 animate-spin" />
        <p className="text-slate-500 text-sm font-medium">Memuat daftar backup...</p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between bg-white p-6 rounded-3xl border border-slate-100 shadow-sm">
        <div>
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <DatabaseBackup className="h-5 w-5 text-slate-400" /> Backup &amp; Restore Database
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            Backup tersimpan di Cloudflare R2, termasuk daftar akun login (tanpa password).
            Auto-backup harian pukul 02:00 WIB, retensi 30 hari.
          </p>
          <p className="text-xs text-slate-400 mt-1 flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            Auto-backup terakhir: {lastAutoBackup ? formatDate(lastAutoBackup.createdAt) : 'belum ada'}
          </p>
        </div>
        <Button
          onClick={handleBackupNow}
          disabled={busy !== '' || configured === false}
          className="bg-blue-600 hover:bg-blue-700 text-white rounded-2xl px-6 shadow-lg shadow-blue-100"
        >
          {busy === 'backup'
            ? <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
            : <HardDriveDownload className="h-4 w-4 mr-2" />}
          Backup Sekarang
        </Button>
      </div>

      {backupWarnings.length > 0 && (
        <div className="flex items-start gap-3 p-4 bg-red-50 rounded-2xl border border-red-200">
          <AlertTriangle className="h-5 w-5 text-red-600 shrink-0" />
          <div className="text-xs text-red-800 leading-relaxed">
            <strong>Backup terakhir selesai dengan peringatan — ada data yang TIDAK ikut ter-backup:</strong>
            <ul className="list-disc ml-4 mt-1 space-y-1">
              {backupWarnings.map((w, i) => (
                <li key={`${w.table}-${i}`}><strong>{w.table}</strong>: {w.error}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {configured === false && (
        <div className="flex items-start gap-3 p-4 bg-amber-50 rounded-2xl border border-amber-100">
          <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0" />
          <div className="text-xs text-amber-800 leading-relaxed">
            <strong>Cloudflare R2 belum terkonfigurasi.</strong> Env berikut belum terpasang di Vercel:
            {' '}{missing.join(', ')}. Setelah env terpasang dan redeploy, menu ini aktif otomatis.
          </div>
        </div>
      )}

      <Card className="rounded-[2rem] border-slate-100 shadow-sm overflow-hidden">
        <CardHeader className="bg-slate-50/50">
          <CardTitle className="text-base flex items-center gap-2">
            <History className="h-4 w-4 text-blue-500" /> Daftar Backup di R2
          </CardTitle>
          <CardDescription>
            Restore menimpa baris dengan primary key yang sama (upsert), tidak menghapus data lain.
            Sebelum restore, kondisi saat ini otomatis dibackup sebagai pengaman.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {backups.length === 0 ? (
            <p className="p-8 text-center text-slate-400 text-sm italic">
              {configured === false ? 'R2 belum terkonfigurasi.' : 'Belum ada backup. Klik "Backup Sekarang" untuk membuat yang pertama.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-50">
              {backups.map((backup) => (
                <div key={backup.key} className="flex flex-wrap items-center gap-3 p-4">
                  <div className="flex-1 min-w-[220px]">
                    <p className="text-sm font-semibold text-slate-800 break-all">{backup.key}</p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {formatDate(backup.createdAt)} • {formatSize(backup.size)}
                    </p>
                  </div>
                  <Badge variant="secondary">{PREFIX_LABEL[backup.prefix] || backup.prefix}</Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== ''}
                    onClick={() => handleDownload(backup)}
                    className="rounded-xl"
                  >
                    {busy === `download:${backup.key}`
                      ? <RefreshCw className="h-4 w-4 animate-spin" />
                      : <Download className="h-4 w-4" />}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== ''}
                    onClick={() => { setRestoreTarget(backup); setConfirmText(''); }}
                    className="rounded-xl text-amber-700 border-amber-200 hover:bg-amber-50"
                  >
                    Restore
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {restoreResult && (
        <Card className="rounded-[2rem] border-emerald-100 shadow-sm overflow-hidden">
          <CardHeader className="bg-emerald-50/50">
            <CardTitle className="text-base flex items-center gap-2">
              <CheckCircle className="h-4 w-4 text-emerald-600" /> Hasil Restore Terakhir
            </CardTitle>
            <CardDescription>
              Dari {restoreResult.restoredFrom} • Pengaman: {restoreResult.safetyBackupKey}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-6 space-y-4">
            {restoreResult.authUsers && (
              <div className="text-xs text-slate-600 space-y-1">
                <p className="font-semibold text-slate-800">Akun login</p>
                {restoreResult.authUsers.skipped ? (
                  <p className="text-slate-400">Dilewati ({restoreResult.authUsers.skipped}).</p>
                ) : (
                  <>
                    <p>
                      {restoreResult.authUsers.created?.length || 0} dibuat ulang •{' '}
                      {restoreResult.authUsers.existing?.length || 0} sudah ada (tidak diubah) •{' '}
                      {restoreResult.authUsers.failed?.length || 0} gagal
                    </p>
                    {(restoreResult.authUsers.created || []).map((u) => (
                      <p key={u.id}>Dibuat ulang: {u.email || u.id}</p>
                    ))}
                    {(restoreResult.authUsers.failed || []).map((u) => (
                      <p key={u.id} className="text-red-600">
                        Gagal: {u.email || u.id} — {u.error}
                      </p>
                    ))}
                    {(restoreResult.authUsers.created?.length || 0) > 0 && (
                      <p className="text-amber-700">
                        Akun yang dibuat ulang memakai password sementara acak dan
                        wajib reset password sebelum bisa login.
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-xs text-slate-600">
              {(restoreResult.results || []).map((r) => (
                <p key={r.table}>
                  <span className="font-semibold">{r.table}</span>: {r.processed} baris
                  {r.failed > 0 && <span className="text-red-600"> • {r.failed} gagal</span>}
                  {r.skipped && <span className="text-slate-400"> • dilewati ({r.skipped})</span>}
                </p>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <AlertDialog open={!!restoreTarget} onOpenChange={(open) => { if (!open) setRestoreTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore database dari backup ini?</AlertDialogTitle>
            <AlertDialogDescription>
              {restoreTarget?.key} — baris dengan primary key yang sama akan ditimpa isi backup.
              Data yang tidak ada di backup tidak dihapus. Akun login yang belum ada dibuat
              ulang dengan id yang sama dan password sementara acak (wajib reset password);
              akun yang sudah ada tidak diubah. Kondisi saat ini dibackup dulu
              sebagai pengaman (prefix pre-restore) sebelum restore berjalan.
              Ketik <strong>RESTORE</strong> untuk melanjutkan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder="Ketik RESTORE"
            className="rounded-xl border-slate-200"
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'restore'}>Batal</AlertDialogCancel>
            <AlertDialogAction
              disabled={confirmText !== 'RESTORE' || busy === 'restore'}
              onClick={(e) => { e.preventDefault(); handleRestore(); }}
              className="bg-amber-600 hover:bg-amber-700"
            >
              {busy === 'restore' ? 'Merestore...' : 'Restore Sekarang'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default BackupRestore;
