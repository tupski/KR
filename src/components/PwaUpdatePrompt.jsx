import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  applyUpdate,
  dismissUpdate,
  getState,
  subscribe,
} from '@/lib/pwaUpdateManager';
import { checkAppUpdate, getAppUpdateState, isFormDirty } from '@/utils/checkAppUpdate';
import { APP_VERSION } from '@/lib/appVersion';
import {
  forceAppUpdate,
  hasForceUpdateBeenAttempted,
} from '@/lib/forceAppUpdate';

const AUTO_APPLY_DELAY_MS = 3000;
const DIRTY_POLL_MS = 4000;
// Jaring pengaman: versi server lebih baru tapi jalur service worker tidak
// kunjung menawarkan update (popup tidak muncul). Beri jalur normal
// kesempatan dulu, baru tampilkan banner persisten + jalur paksa.
const SAFETY_GRACE_MS = 20000;
const SAFETY_AUTO_DELAY_MS = 5000;
const VERSION_RECHECK_MS = 45 * 60 * 1000;
const RELOADED_FOR_KEY = 'kr:app-update-reloaded-for';

/**
 * Update tersedia:
 * - Form bersih  -> terapkan otomatis setelah pemberitahuan singkat
 *   (bisa dibatalkan dengan "Nanti"). Karyawan tidak perlu clear cache.
 * - Form dirty   -> dialog manual; tidak pernah reload paksa agar inputan
 *   tidak hilang. Begitu form bersih, jalur otomatis mengambil alih.
 * Reload otomatis maksimal sekali per versi (penjaga sessionStorage).
 *
 * Jaring pengaman (mitigasi popup tidak muncul): kalau /version.json lebih
 * baru dari bundle yang berjalan tetapi service worker tidak menawarkan
 * update dalam masa tenggang, banner persisten "Versi baru tersedia"
 * muncul dengan tombol "Perbarui sekarang" (hapus CacheStorage +
 * unregister SW + reload; sesi & draft selamat). Form bersih -> jalur
 * paksa jalan otomatis setelah pemberitahuan singkat, maksimal sekali
 * per versi target. Form dirty -> banner menunggu, tidak reload paksa.
 *
 * Kalau jalur service worker gagal (timeout aktivasi di Safari, worker
 * waiting hilang, dsb.) user tidak boleh jalan buntu di teks merah:
 * form bersih -> fallback jalur paksa otomatis, sekali per versi target;
 * form dirty -> dialog menawarkan tombol "Perbarui sekarang" dengan
 * konfirmasi eksplisit, tidak pernah reload paksa diam-diam.
 */
export default function PwaUpdatePrompt() {
  const [snapshot, setSnapshot] = useState(() => getState());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [formDirty, setFormDirty] = useState(() => isFormDirty());
  const [pendingVersion, setPendingVersion] = useState(
    () => getAppUpdateState().pendingVersion,
  );
  const [safetyVisible, setSafetyVisible] = useState(false);
  const [safetyAutoCancelled, setSafetyAutoCancelled] = useState(false);
  const [confirmDirtyForce, setConfirmDirtyForce] = useState(false);
  const [forcing, setForcing] = useState(false);
  const busyRef = useRef(false);
  const autoTimerRef = useRef(null);
  // Fallback otomatis maksimal sekali per mount, jaga-jaga reload jalur
  // paksa tidak kunjung terjadi (targetVersion bisa null di sebagian kasus).
  const fallbackAttemptedRef = useRef(false);

  useEffect(() => subscribe(setSnapshot), []);

  const state = snapshot?.state ?? 'idle';
  const isActivating = state === 'activating' || busy;
  const available = state === 'available';

  const handleApply = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(false);
    setConfirmDirtyForce(false);

    let ok = false;
    try {
      ok = await applyUpdate();
    } catch (err) {
      console.warn('[pwa-update] gagal', { reason: 'apply-error', error: err });
      ok = false;
    }

    if (!ok) {
      // Jalur biasa gagal: jangan berhenti di teks merah. Form bersih ->
      // fallback jalur paksa (hapus cache + unregister + reload; login &
      // draft selamat), sekali per versi target. Form dirty -> serahkan
      // ke dialog: tombol "Perbarui sekarang" + konfirmasi eksplisit.
      const dirtyNow = isFormDirty();
      setFormDirty(dirtyNow);
      const targetVersion =
        getAppUpdateState().pendingVersion || pendingVersion;
      if (
        !dirtyNow &&
        !fallbackAttemptedRef.current &&
        !hasForceUpdateBeenAttempted(targetVersion)
      ) {
        fallbackAttemptedRef.current = true;
        try {
          setForcing(true);
          await forceAppUpdate({ targetVersion });
          ok = true;
        } catch (err) {
          console.warn('[pwa-update] gagal', {
            reason: 'force-update-error',
            error: err,
          });
        } finally {
          setForcing(false);
        }
      }
    }

    busyRef.current = false;
    setBusy(false);
    if (!ok) setError(true);
  }, [pendingVersion]);

  // Pantau status dirty selama update menunggu: form yang selesai diisi
  // (tersimpan/dibersihkan) membuat update aman diterapkan otomatis.
  useEffect(() => {
    if (!available && !safetyVisible) return undefined;
    setFormDirty(isFormDirty());
    const timer = setInterval(() => setFormDirty(isFormDirty()), DIRTY_POLL_MS);
    return () => clearInterval(timer);
  }, [available, safetyVisible]);

  // Deteksi versi tertinggal: bandingkan bundle berjalan vs /version.json
  // saat dibuka, berkala, dan saat tab kembali terlihat.
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      if (!cancelled) setPendingVersion(getAppUpdateState().pendingVersion);
    };
    const runCheck = () => {
      void checkAppUpdate().then(refresh).catch(refresh);
    };
    runCheck();
    const timer = setInterval(runCheck, VERSION_RECHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') runCheck();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const versionBehind =
    Boolean(pendingVersion) && pendingVersion !== APP_VERSION;

  // Masa tenggang jalur normal: kalau SW menawarkan update, banner
  // jaring pengaman tidak perlu muncul sama sekali.
  useEffect(() => {
    if (!versionBehind || available || isActivating) {
      setSafetyVisible(false);
      return undefined;
    }
    const timer = setTimeout(() => setSafetyVisible(true), SAFETY_GRACE_MS);
    return () => clearTimeout(timer);
  }, [versionBehind, pendingVersion, available, isActivating]);

  const handleForce = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setForcing(true);
    try {
      await forceAppUpdate({ targetVersion: pendingVersion });
    } catch (err) {
      console.warn('[pwa-update] gagal', {
        reason: 'force-update-error',
        error: err,
      });
      busyRef.current = false;
      setForcing(false);
      setError(true);
    }
  }, [pendingVersion]);

  // Eskalasi otomatis jaring pengaman: form bersih + belum pernah dicoba
  // untuk versi target ini + user tidak membatalkan -> perbarui sendiri.
  useEffect(() => {
    if (
      !safetyVisible ||
      !versionBehind ||
      formDirty ||
      safetyAutoCancelled ||
      forcing ||
      hasForceUpdateBeenAttempted(pendingVersion)
    ) {
      return undefined;
    }
    const timer = setTimeout(() => {
      if (!isFormDirty()) void handleForce();
    }, SAFETY_AUTO_DELAY_MS);
    return () => clearTimeout(timer);
  }, [
    safetyVisible,
    versionBehind,
    formDirty,
    safetyAutoCancelled,
    forcing,
    pendingVersion,
    handleForce,
  ]);

  // Jalur otomatis: hanya saat form bersih dan belum pernah reload untuk
  // versi pending ini.
  useEffect(() => {
    // Setelah gagal sekali, jangan coba otomatis berulang-ulang: user yang
    // memutuskan lewat dialog (Muat Ulang lagi / Perbarui sekarang).
    if (!available || formDirty || isActivating || error) return undefined;
    const pendingVersion = getAppUpdateState().pendingVersion;
    try {
      if (
        pendingVersion &&
        sessionStorage.getItem(RELOADED_FOR_KEY) === pendingVersion
      ) {
        return undefined;
      }
    } catch (_err) {
      // sessionStorage tidak tersedia: tetap lanjut, reloadOnce di manager menjaga.
    }
    autoTimerRef.current = setTimeout(() => {
      try {
        if (pendingVersion) sessionStorage.setItem(RELOADED_FOR_KEY, pendingVersion);
      } catch (_err) {
        // abaikan
      }
      void handleApply();
    }, AUTO_APPLY_DELAY_MS);
    return () => {
      if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    };
  }, [available, formDirty, isActivating, error, handleApply]);

  const handleOpenChange = useCallback((nextOpen) => {
    if (!nextOpen) dismissUpdate();
  }, []);

  if (!available && !isActivating) {
    if (!safetyVisible || !versionBehind) return null;
    const autoWillRun =
      !formDirty &&
      !safetyAutoCancelled &&
      !hasForceUpdateBeenAttempted(pendingVersion);
    return (
      <div
        role="alert"
        className="fixed inset-x-3 bottom-3 z-[100] mx-auto max-w-md rounded-2xl border border-amber-300 bg-amber-50 p-3 shadow-lg sm:inset-x-auto sm:right-4"
      >
        <div className="flex items-start gap-3">
          {forcing ? (
            <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-amber-700" />
          ) : (
            <RefreshCw className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          )}
          <div className="flex-1 text-sm text-amber-900">
            <p className="font-semibold">Versi baru tersedia</p>
            <p>
              Aplikasi ini masih versi lama ({APP_VERSION}), versi terbaru{' '}
              {pendingVersion}.{' '}
              {formDirty
                ? 'Selesaikan dan simpan dulu isian form Anda, lalu perbarui.'
                : autoWillRun
                  ? 'Aplikasi akan diperbarui otomatis sebentar lagi.'
                  : 'Tekan Perbarui sekarang untuk memakai versi terbaru.'}
            </p>
            {error && (
              <p className="mt-1 font-medium text-destructive">
                Gagal memperbarui aplikasi. Coba lagi.
              </p>
            )}
            {confirmDirtyForce && formDirty ? (
              <div className="mt-2 flex flex-wrap gap-2">
                <span className="w-full text-xs">
                  Form belum tersimpan dan bisa hilang. Tetap perbarui?
                </span>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleForce()}
                  disabled={forcing}
                >
                  Tetap perbarui
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmDirtyForce(false)}
                  disabled={forcing}
                >
                  Batal
                </Button>
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() =>
                    formDirty ? setConfirmDirtyForce(true) : void handleForce()
                  }
                  disabled={forcing}
                >
                  {forcing ? 'Memperbarui…' : 'Perbarui sekarang'}
                </Button>
                {autoWillRun && !forcing && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setSafetyAutoCancelled(true)}
                  >
                    Nanti
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Form bersih: pemberitahuan singkat, update jalan sendiri.
  if (!formDirty && !error) {
    return (
      <div
        role="status"
        className="fixed inset-x-3 bottom-3 z-[100] mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-lg sm:inset-x-auto sm:right-4"
      >
        {isActivating ? (
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-indigo-600" />
        ) : (
          <RefreshCw className="h-5 w-5 shrink-0 text-indigo-600" />
        )}
        <p className="flex-1 text-sm text-slate-700">
          {isActivating
            ? 'Memuat ulang ke versi terbaru…'
            : 'Update baru tersedia, aplikasi akan dimuat ulang sebentar lagi.'}
        </p>
        {!isActivating && (
          <Button type="button" variant="outline" size="sm" onClick={() => dismissUpdate()}>
            Nanti
          </Button>
        )}
      </div>
    );
  }

  // Form dirty / gagal otomatis: keputusan di tangan user.
  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Update baru tersedia</DialogTitle>
          <DialogDescription>
            Versi terbaru Kakarama Room tersedia. Muat ulang aplikasi untuk
            menggunakan versi terbaru.
            {formDirty
              ? ' Selesaikan dan simpan dulu isian form Anda agar tidak hilang.'
              : ''}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p className="text-sm font-medium text-destructive" role="alert">
            Gagal memperbarui aplikasi. Coba lagi, atau tekan Perbarui
            sekarang untuk memperbarui lewat jalur paksa.
          </p>
        )}
        {error && confirmDirtyForce && formDirty && (
          <p className="text-sm text-slate-700">
            Form belum tersimpan dan bisa hilang. Tetap perbarui?
          </p>
        )}
        <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
          <Button
            type="button"
            variant="outline"
            onClick={() => dismissUpdate()}
            disabled={isActivating}
          >
            Nanti
          </Button>
          {error &&
            (confirmDirtyForce && formDirty ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConfirmDirtyForce(false)}
                  disabled={forcing}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  onClick={() => void handleForce()}
                  disabled={forcing}
                >
                  {forcing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {forcing ? 'Memperbarui…' : 'Tetap perbarui'}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" onClick={handleApply} disabled={isActivating}>
                  {isActivating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {isActivating ? 'Memuat ulang…' : 'Muat Ulang'}
                </Button>
                <Button
                  type="button"
                  onClick={() =>
                    formDirty ? setConfirmDirtyForce(true) : void handleForce()
                  }
                  disabled={isActivating || forcing}
                >
                  {forcing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {forcing ? 'Memperbarui…' : 'Perbarui sekarang'}
                </Button>
              </>
            ))}
          {!error && (
            <Button type="button" onClick={handleApply} disabled={isActivating}>
              {isActivating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isActivating ? 'Memuat ulang…' : 'Muat Ulang'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
