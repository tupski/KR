import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '../../lib/customSupabaseClient';
import { logActivityAsync } from '@/lib/activityLog';
import {
  DatabaseBackup, RefreshCw, Download, History, Trash2, Lock, LockOpen,
  AlertTriangle, CheckCircle, Clock, HardDriveDownload, Settings2, Save,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../ui/card';
import { Badge } from '../ui/badge';
import { Switch } from '../ui/switch';
import { Label } from '../ui/label';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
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


// Label cakupan dari sidecar metadata (backup.scope). Backup lama tanpa
// sidecar: cakupan tidak diketahui, diasumsikan lengkap.
function scopeLabel(backup, groups) {
  const scope = backup?.scope;
  if (!scope) return null;
  if (scope.full) return 'Lengkap';
  const labels = (scope.groups || [])
    .map((id) => groups.find((g) => g.id === id)?.label || id);
  if (scope.partial) labels.push('sebagian tabel');
  if (scope.authUsers) labels.push('Akun Login');
  return labels.length ? `Parsial: ${labels.join(', ')}` : 'Parsial';
}

// Status enkripsi dari sidecar metadata (backup.encrypted):
// true = v2 terenkripsi, false/null = legacy plaintext / tidak tercatat.
function EncryptionBadge({ backup }) {
  if (backup?.encrypted === true) {
    return (
      <Badge variant="outline" className="text-emerald-700 border-emerald-200 bg-emerald-50">
        <Lock className="h-3 w-3 mr-1" /> Terenkripsi
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50">
      <LockOpen className="h-3 w-3 mr-1" /> Legacy tidak terenkripsi
    </Badge>
  );
}

// Checkbox per kelompok tabel + akun login. value = { tables, authUsers }.
function PartsPicker({ groups, value, onChange, disabled }) {
  const selected = new Set(value?.tables || []);
  const toggleGroup = (group, checked) => {
    const next = new Set(selected);
    for (const t of group.tables) {
      if (checked) next.add(t); else next.delete(t);
    }
    onChange({ tables: [...next], authUsers: value?.authUsers === true });
  };
  return (
    <div className="space-y-2">
      {groups.map((group) => {
        const checkedCount = group.tables.filter((t) => selected.has(t)).length;
        const checked = checkedCount === group.tables.length;
        return (
          <label key={group.id} className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(e) => toggleGroup(group, e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-blue-600"
            />
            <span>
              <span className="font-semibold">{group.label}</span>
              <span className="text-slate-400"> ({group.tables.length} tabel
                {checkedCount > 0 && !checked ? `, ${checkedCount} dipilih` : ''})</span>
              <span className="block text-xs text-slate-400">{group.description}</span>
            </span>
          </label>
        );
      })}
      <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
        <input
          type="checkbox"
          checked={value?.authUsers === true}
          disabled={disabled}
          onChange={(e) => onChange({ tables: [...selected], authUsers: e.target.checked })}
          className="mt-0.5 h-4 w-4 accent-blue-600"
        />
        <span>
          <span className="font-semibold">Akun Login</span>
          <span className="block text-xs text-slate-400">
            Daftar akun Supabase Auth (tanpa password; akun hasil restore wajib reset password).
          </span>
        </span>
      </label>
    </div>
  );
}

const partsEmpty = (parts) =>
  !(parts?.tables?.length > 0) && parts?.authUsers !== true;

const BackupRestore = () => {
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(null);
  const [missing, setMissing] = useState([]);
  const [backups, setBackups] = useState([]);
  const [lastAutoBackup, setLastAutoBackup] = useState(null);
  const [busy, setBusy] = useState('');
  const [restoreTarget, setRestoreTarget] = useState(null);
  const [restoreStep, setRestoreStep] = useState(1);
  const [understandImpact, setUnderstandImpact] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [restoreResult, setRestoreResult] = useState(null);
  const [backupWarnings, setBackupWarnings] = useState([]);
  const [encryption, setEncryption] = useState(null);
  const [settings, setSettings] = useState(null);
  const [groups, setGroups] = useState([]);
  const [listTab, setListTab] = useState('semua');
  const [manualDialogOpen, setManualDialogOpen] = useState(false);
  const [manualParts, setManualParts] = useState(null);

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
      if (data.encryption) setEncryption(data.encryption);
      if (data.settings) setSettings(data.settings);
      if (Array.isArray(data.groups)) setGroups(data.groups);
    } catch (error) {
      toast({ title: 'Gagal memuat backup', description: error.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchBackups(); }, [fetchBackups]);

  const openManualDialog = () => {
    setManualParts(settings?.parts || { tables: [], authUsers: true });
    setManualDialogOpen(true);
  };

  const handleSaveSettings = async () => {
    if (!settings) return;
    try {
      setBusy('settings');
      const res = await fetch('/api/backup', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ settings }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan pengaturan.');
      setSettings(data.settings);
      toast({ title: 'Pengaturan backup disimpan ✅' });
      logActivityAsync('Ubah Pengaturan Backup', JSON.stringify(data.settings));
    } catch (error) {
      toast({ title: 'Gagal menyimpan pengaturan', description: error.message, variant: 'destructive' });
    } finally {
      setBusy('');
    }
  };

  const handleBackupNow = async () => {
    if (partsEmpty(manualParts)) return;
    try {
      setBusy('backup');
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ action: 'backup', parts: manualParts }),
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
      setManualDialogOpen(false);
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

  const openRestore = (backup) => {
    setRestoreTarget(backup);
    setRestoreStep(1);
    setUnderstandImpact(false);
    setConfirmText('');
  };

  const closeRestore = () => {
    setRestoreTarget(null);
    setRestoreStep(1);
    setUnderstandImpact(false);
    setConfirmText('');
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleteConfirmText !== 'HAPUS') return;
    try {
      setBusy(`delete:${deleteTarget.key}`);
      const res = await fetch('/api/backup', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ key: deleteTarget.key, confirm: 'HAPUS' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Hapus backup gagal.');
      toast({ title: 'Backup dihapus', description: `${deleteTarget.key} sudah dihapus permanen dari R2.` });
      logActivityAsync('Hapus Backup Database', `Backup dihapus: ${deleteTarget.key}`);
      setDeleteTarget(null);
      setDeleteConfirmText('');
      await fetchBackups();
    } catch (error) {
      toast({ title: 'Hapus backup gagal', description: error.message, variant: 'destructive' });
    } finally {
      setBusy('');
    }
  };

  const handleRestore = async () => {
    if (!restoreTarget || confirmText !== 'RESTORE' || !understandImpact) return;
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
      closeRestore();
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
            Backup baru terenkripsi AES-256-GCM + HMAC dan tersimpan di Cloudflare R2.
            Bagian yang dibackup, jadwal auto-backup,
            retensi, dan batas jumlah file diatur di panel Pengaturan Backup di bawah.
          </p>
          <p className="text-xs text-slate-400 mt-1 flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            Auto-backup terakhir: {lastAutoBackup ? formatDate(lastAutoBackup.createdAt) : 'belum ada'}
          </p>
        </div>
        <Button
          onClick={openManualDialog}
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


      {encryption && !(encryption.configured && encryption.valid) && (
        <div className="flex items-start gap-3 p-4 bg-red-50 rounded-2xl border border-red-200">
          <AlertTriangle className="h-5 w-5 text-red-600 shrink-0" />
          <div className="text-xs text-red-800 leading-relaxed">
            <strong>Kunci enkripsi backup belum terpasang/tidak valid.</strong>{' '}
            Env <code>BACKUP_ENCRYPTION_KEY</code> wajib diset di Vercel
            (Production + Preview) lalu redeploy. Selama belum terpasang,
            backup baru <strong>gagal</strong> (tidak ada backup plaintext baru)
            dan restore backup terenkripsi tidak bisa berjalan. Simpan salinan
            kunci di password manager — kunci hilang = backup terenkripsi
            tidak bisa direstore.
          </div>
        </div>
      )}

      {settings && (
        <Card className="rounded-[2rem] border-slate-100 shadow-sm overflow-hidden">
          <CardHeader className="bg-slate-50/50">
            <CardTitle className="text-base flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-blue-500" /> Pengaturan Backup
            </CardTitle>
            <CardDescription>
              Berlaku untuk auto-backup dan sebagai pilihan awal dialog backup manual.
              Backup pengaman sebelum restore selalu lengkap, apa pun pengaturan ini.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="auto-backup-switch" className="font-semibold text-slate-800">
                  Auto backup
                </Label>
                <p className="text-xs text-slate-400 mt-0.5">
                  {settings.autoEnabled
                    ? `Aktif — berjalan harian pukul ${String(settings.autoHourWib).padStart(2, '0')}:00 WIB.`
                    : 'Nonaktif — backup hanya manual.'}
                </p>
              </div>
              <Switch
                id="auto-backup-switch"
                checked={settings.autoEnabled}
                disabled={busy !== ''}
                onCheckedChange={(checked) => setSettings({ ...settings, autoEnabled: checked })}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="auto-hour">Jam backup (WIB)</Label>
                <Input
                  id="auto-hour"
                  type="number" min="0" max="23" step="1"
                  value={settings.autoHourWib}
                  disabled={busy !== '' || !settings.autoEnabled}
                  onChange={(e) => setSettings({ ...settings, autoHourWib: Number(e.target.value) })}
                  className="rounded-xl border-slate-200"
                />
                <p className="text-[11px] text-slate-400">0-23, mis. 2 = 02:00 WIB.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="retention-days">Retensi auto-delete (hari)</Label>
                <Input
                  id="retention-days"
                  type="number" min="1" step="1"
                  value={settings.retentionDays}
                  disabled={busy !== ''}
                  onChange={(e) => setSettings({ ...settings, retentionDays: Number(e.target.value) })}
                  className="rounded-xl border-slate-200"
                />
                <p className="text-[11px] text-slate-400">File otomatis lebih tua dari ini dihapus.</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="max-auto-files">Maksimal file otomatis</Label>
                <Input
                  id="max-auto-files"
                  type="number" min="0" step="1"
                  value={settings.maxAutoFiles}
                  disabled={busy !== ''}
                  onChange={(e) => setSettings({ ...settings, maxAutoFiles: Number(e.target.value) })}
                  className="rounded-xl border-slate-200"
                />
                <p className="text-[11px] text-slate-400">0 = tanpa batas. Lewat batas, file paling lama dihapus.</p>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="font-semibold text-slate-800">Bagian yang dibackup</Label>
              <PartsPicker
                groups={groups}
                value={settings.parts}
                disabled={busy !== ''}
                onChange={(parts) => setSettings({ ...settings, parts })}
              />
              {partsEmpty(settings.parts) && (
                <p className="text-xs text-red-600">Pilih minimal satu bagian untuk dibackup.</p>
              )}
            </div>

            <div className="flex justify-end">
              <Button
                onClick={handleSaveSettings}
                disabled={busy !== '' || partsEmpty(settings.parts)}
                className="bg-blue-600 hover:bg-blue-700 text-white rounded-2xl px-6"
              >
                {busy === 'settings'
                  ? <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                  : <Save className="h-4 w-4 mr-2" />}
                Simpan Pengaturan
              </Button>
            </div>
          </CardContent>
        </Card>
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
          <Tabs value={listTab} onValueChange={setListTab} className="pt-2">
            <TabsList className="inline-flex w-auto p-1 bg-slate-100 rounded-2xl">
              <TabsTrigger value="semua" className="rounded-xl px-4 data-[state=active]:bg-white data-[state=active]:shadow-sm">
                Semua ({backups.length})
              </TabsTrigger>
              <TabsTrigger value="manual" className="rounded-xl px-4 data-[state=active]:bg-white data-[state=active]:shadow-sm">
                Manual ({backups.filter((b) => b.prefix === 'manual').length})
              </TabsTrigger>
              <TabsTrigger value="auto" className="rounded-xl px-4 data-[state=active]:bg-white data-[state=active]:shadow-sm">
                Otomatis ({backups.filter((b) => b.prefix === 'auto').length})
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </CardHeader>
        <CardContent className="p-0">
          {backups.filter((b) => listTab === 'semua' || b.prefix === listTab).length === 0 ? (
            <p className="p-8 text-center text-slate-400 text-sm italic">
              {configured === false
                ? 'R2 belum terkonfigurasi.'
                : backups.length === 0
                  ? 'Belum ada backup. Klik "Backup Sekarang" untuk membuat yang pertama.'
                  : 'Tidak ada backup pada tab ini.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-50">
              {backups.filter((b) => listTab === 'semua' || b.prefix === listTab).map((backup) => (
                <div key={backup.key} className="flex flex-wrap items-center gap-3 p-4">
                  <div className="flex-1 min-w-[220px]">
                    <p className="text-sm font-semibold text-slate-800 break-all">{backup.key}</p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {formatDate(backup.createdAt)} • {formatSize(backup.size)}
                    </p>
                  </div>
                  <Badge variant="secondary">{PREFIX_LABEL[backup.prefix] || backup.prefix}</Badge>
                  {scopeLabel(backup, groups) && (
                    <Badge variant="outline">{scopeLabel(backup, groups)}</Badge>
                  )}
                  <EncryptionBadge backup={backup} />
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
                    onClick={() => openRestore(backup)}
                    className="rounded-xl text-amber-700 border-amber-200 hover:bg-amber-50"
                  >
                    Restore
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== ''}
                    onClick={() => { setDeleteTarget(backup); setDeleteConfirmText(''); }}
                    className="rounded-xl text-red-700 border-red-200 hover:bg-red-50"
                    title="Hapus backup ini"
                  >
                    {busy === `delete:${backup.key}`
                      ? <RefreshCw className="h-4 w-4 animate-spin" />
                      : <Trash2 className="h-4 w-4" />}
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
            {restoreResult.legacy && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
                <strong>Backup legacy tidak terenkripsi/tidak bertanda tangan.</strong>{' '}
                Bagian identitas (akun login, user_roles, user_permissions)
                dilewati. {(restoreResult.warnings || []).join(' ')}
              </p>
            )}
            {restoreResult.encrypted && (
              <p className="text-xs text-emerald-800">
                Integritas HMAC + dekripsi AES-256-GCM terverifikasi sebelum restore.
              </p>
            )}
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


      <AlertDialog open={manualDialogOpen} onOpenChange={(open) => { if (!open && busy !== 'backup') setManualDialogOpen(false); }}>
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <HardDriveDownload className="h-5 w-5 text-blue-600" /> Backup manual — pilih bagian
            </AlertDialogTitle>
            <AlertDialogDescription>
              Pilihan awal mengikuti pengaturan tersimpan. Mengubah di sini hanya
              berlaku untuk backup kali ini, pengaturan tidak ikut berubah.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <PartsPicker
            groups={groups}
            value={manualParts || { tables: [], authUsers: false }}
            disabled={busy === 'backup'}
            onChange={setManualParts}
          />
          {partsEmpty(manualParts) && (
            <p className="text-xs text-red-600">Pilih minimal satu bagian untuk dibackup.</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'backup'}>Batal</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy === 'backup' || partsEmpty(manualParts)}
              onClick={(e) => { e.preventDefault(); handleBackupNow(); }}
              className="bg-blue-600 hover:bg-blue-700"
            >
              {busy === 'backup' ? 'Membackup...' : 'Mulai Backup'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!restoreTarget} onOpenChange={(open) => { if (!open && busy !== 'restore') closeRestore(); }}>
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              {restoreStep === 1 ? 'Restore database — pahami dulu dampaknya' : 'Konfirmasi terakhir restore'}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-left">
                <p>
                  File backup: <strong className="break-all">{restoreTarget?.key}</strong>
                  {restoreTarget && <> • {formatDate(restoreTarget.createdAt)} • {formatSize(restoreTarget.size)}</>}
                </p>
                {restoreStep === 1 ? (
                  <>
                    {restoreTarget?.encrypted !== true && (
                      <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
                        <strong>Backup legacy tidak terenkripsi dan tidak
                        bertanda tangan.</strong> Akun login, user_roles, dan
                        user_permissions dari file ini <strong>tidak</strong>{' '}
                        akan direstore; tabel lain tetap dipulihkan.
                      </p>
                    )}
                    <p>
                      <strong>Cakupan file ini:</strong>{' '}
                      {scopeLabel(restoreTarget, groups)
                        || 'tidak tercatat (backup lama) — diasumsikan lengkap; hanya bagian yang ada di file yang dipulihkan.'}
                      {restoreTarget?.scope && !restoreTarget.scope.full &&
                        ' Bagian yang tidak ikut backup tidak akan berubah.'}
                    </p>
                    <p><strong>Yang akan berubah:</strong></p>
                    <ul className="list-disc ml-5 space-y-1.5">
                      <li>Data saat ini <strong>ditulis ulang per baris</strong> mengikuti isi backup tanggal tersebut. Transaksi, pengeluaran, dan perubahan lain yang terjadi <strong>setelah</strong> tanggal backup bisa tertimpa versi lamanya.</li>
                      <li>Baris yang tidak ada di backup <strong>tidak dihapus</strong> — restore ini bukan mengosongkan database.</li>
                      <li>Akun login yang belum ada dibuat ulang dan <strong>wajib reset password</strong>; akun yang sudah ada tidak diubah passwordnya.</li>
                      <li>Sebelum restore berjalan, kondisi saat ini otomatis dibackup sebagai <strong>pengaman</strong> (label &quot;Pengaman sebelum restore&quot;), jadi masih ada jalan kembali.</li>
                      <li>Prosesnya <strong>tidak bisa dibatalkan di tengah jalan</strong>. Lakukan di luar jam operasional, karena data yang berubah selama restore bisa tertimpa.</li>
                    </ul>
                  </>
                ) : (
                  <p>
                    Ini langkah terakhir. Setelah tombol di bawah ditekan, restore langsung
                    berjalan dan data ditimpa sesuai penjelasan sebelumnya.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>

          {restoreStep === 2 && (
            <div className="space-y-3">
              <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={understandImpact}
                  onChange={(e) => setUnderstandImpact(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-amber-600"
                />
                <span>
                  Saya paham data saat ini akan ditimpa isi backup ini, prosesnya tidak
                  bisa dibatalkan di tengah jalan, dan backup pengaman kondisi saat ini
                  akan dibuat otomatis sebelum restore.
                </span>
              </label>
              <Input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="Ketik RESTORE untuk mengaktifkan tombol"
                className="rounded-xl border-slate-200"
              />
            </div>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'restore'}>Batal</AlertDialogCancel>
            {restoreStep === 1 ? (
              <AlertDialogAction
                onClick={(e) => { e.preventDefault(); setRestoreStep(2); }}
                className="bg-amber-600 hover:bg-amber-700"
              >
                Saya Paham, Lanjut
              </AlertDialogAction>
            ) : (
              <>
                <Button
                  variant="outline"
                  disabled={busy === 'restore'}
                  onClick={() => setRestoreStep(1)}
                  className="rounded-xl"
                >
                  Kembali
                </Button>
                <AlertDialogAction
                  disabled={confirmText !== 'RESTORE' || !understandImpact || busy === 'restore'}
                  onClick={(e) => { e.preventDefault(); handleRestore(); }}
                  className="bg-amber-600 hover:bg-amber-700"
                >
                  {busy === 'restore' ? 'Merestore...' : 'Restore Sekarang'}
                </AlertDialogAction>
              </>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) { setDeleteTarget(null); setDeleteConfirmText(''); } }}>
        <AlertDialogContent className="max-w-lg border-red-200">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-red-700">
              <AlertTriangle className="h-5 w-5" /> Hapus backup ini permanen?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-left">
                <p>
                  File: <strong className="break-all">{deleteTarget?.key}</strong>
                  {deleteTarget && <> • {formatDate(deleteTarget.createdAt)} • {formatSize(deleteTarget.size)}</>}
                </p>
                <div className="p-3 bg-red-50 rounded-xl border border-red-200 text-red-800">
                  File ini akan <strong>hilang permanen dari Cloudflare R2 dan tidak bisa
                  dikembalikan</strong>. Kalau suatu saat data perlu dipulihkan ke tanggal
                  backup ini, file-nya sudah tidak ada. Backup lain dan data yang sedang
                  berjalan <strong>tidak terpengaruh</strong>.
                </div>
                <p>Ketik <strong>HAPUS</strong> untuk mengaktifkan tombol hapus.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={deleteConfirmText}
            onChange={(e) => setDeleteConfirmText(e.target.value)}
            placeholder="Ketik HAPUS"
            className="rounded-xl border-red-200"
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy.startsWith('delete:')}>Batal</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteConfirmText !== 'HAPUS' || busy.startsWith('delete:')}
              onClick={(e) => { e.preventDefault(); handleDelete(); }}
              className="bg-red-600 hover:bg-red-700"
            >
              {busy.startsWith('delete:') ? 'Menghapus...' : 'Hapus Permanen'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default BackupRestore;
