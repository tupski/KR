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
import { getAppUpdateState, isFormDirty } from '@/utils/checkAppUpdate';

const AUTO_APPLY_DELAY_MS = 3000;
const DIRTY_POLL_MS = 4000;
const RELOADED_FOR_KEY = 'kr:app-update-reloaded-for';

/**
 * Update tersedia:
 * - Form bersih  -> terapkan otomatis setelah pemberitahuan singkat
 *   (bisa dibatalkan dengan "Nanti"). Karyawan tidak perlu clear cache.
 * - Form dirty   -> dialog manual; tidak pernah reload paksa agar inputan
 *   tidak hilang. Begitu form bersih, jalur otomatis mengambil alih.
 * Reload otomatis maksimal sekali per versi (penjaga sessionStorage).
 */
export default function PwaUpdatePrompt() {
  const [snapshot, setSnapshot] = useState(() => getState());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [formDirty, setFormDirty] = useState(() => isFormDirty());
  const busyRef = useRef(false);
  const autoTimerRef = useRef(null);

  useEffect(() => subscribe(setSnapshot), []);

  const state = snapshot?.state ?? 'idle';
  const isActivating = state === 'activating' || busy;
  const available = state === 'available';

  const handleApply = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(false);

    let ok = false;
    try {
      ok = await applyUpdate();
    } catch (_err) {
      ok = false;
    }

    busyRef.current = false;
    setBusy(false);
    if (!ok) setError(true);
  }, []);

  // Pantau status dirty selama update menunggu: form yang selesai diisi
  // (tersimpan/dibersihkan) membuat update aman diterapkan otomatis.
  useEffect(() => {
    if (!available) return undefined;
    setFormDirty(isFormDirty());
    const timer = setInterval(() => setFormDirty(isFormDirty()), DIRTY_POLL_MS);
    return () => clearInterval(timer);
  }, [available]);

  // Jalur otomatis: hanya saat form bersih dan belum pernah reload untuk
  // versi pending ini.
  useEffect(() => {
    if (!available || formDirty || isActivating) return undefined;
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
  }, [available, formDirty, isActivating, handleApply]);

  const handleOpenChange = useCallback((nextOpen) => {
    if (!nextOpen) dismissUpdate();
  }, []);

  if (!available && !isActivating) return null;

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
            Gagal memperbarui aplikasi. Coba lagi.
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
          <Button type="button" onClick={handleApply} disabled={isActivating}>
            {isActivating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {isActivating ? 'Memuat ulang…' : 'Muat Ulang'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
