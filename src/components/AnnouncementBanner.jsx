import React, { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Megaphone, X } from 'lucide-react';
import { supabase } from '@/lib/customSupabaseClient';
import { ANNOUNCEMENTS_ENABLED } from '@/config/featureFlags';
import { fixMojibake } from '@/utils/fixMojibake';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * AnnouncementBanner
 * Menampilkan pengumuman aktif terbaru di bagian atas layar untuk semua role.
 * - Desain responsif (mobile-first reflow, tablet, desktop) tanpa mengganggu aktivitas
 * - Bisa di-dismiss dengan target sentuh >= 44x44px (state disimpan di sessionStorage)
 * - Teks panjang diringkas rapi & dapat dibuka penuh melalui modal saat di-tap
 */
const AnnouncementBanner = () => {
  const [announcement, setAnnouncement] = useState(null);
  const [dismissed, setDismissed] = useState(false);
  const [showFullModal, setShowFullModal] = useState(false);

  const fetchAnnouncement = useCallback(async () => {
    if (!ANNOUNCEMENTS_ENABLED) return;
    const { data, error } = await supabase
      .from('notifications')
      .select('id, title, body, created_at')
      .eq('type', 'announcement')
      .eq('audience_role', 'all')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !data) return;

    const dismissedId = sessionStorage.getItem('kr_dismissed_announcement');
    setDismissed(dismissedId === String(data.id));
    setAnnouncement(data);
  }, []);

  useEffect(() => {
    if (!ANNOUNCEMENTS_ENABLED) return undefined;
    fetchAnnouncement();

    const channel = supabase
      .channel('announcement-banner')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications' },
        (payload) => {
          if (payload.new?.type === 'announcement') {
            setAnnouncement(payload.new);
            setDismissed(false);
            sessionStorage.removeItem('kr_dismissed_announcement');
          }
        }
      )
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, [fetchAnnouncement]);

  const handleDismiss = (e) => {
    e.stopPropagation();
    if (announcement) {
      sessionStorage.setItem('kr_dismissed_announcement', String(announcement.id));
    }
    setDismissed(true);
  };

  if (!ANNOUNCEMENTS_ENABLED) return null;

  const show = Boolean(announcement && !dismissed);
  const titleText = fixMojibake(announcement?.title || '');
  const bodyText = fixMojibake(announcement?.body || '');
  const isLongText = bodyText.length > 90 || bodyText.includes('\n');

  return (
    <>
      <AnimatePresence>
        {show && (
          <motion.div
            key={announcement.id}
            initial={{ height: 0, opacity: 0, y: -6 }}
            animate={{ height: 'auto', opacity: 1, y: 0 }}
            exit={{ height: 0, opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="overflow-hidden px-3 pt-2 sm:px-4 md:px-6"
          >
            <div
              role="region"
              aria-label="Pengumuman"
              className="pointer-events-auto mx-auto flex w-full max-w-5xl items-center gap-2.5 rounded-2xl border border-amber-300/90 bg-amber-50/95 px-3 py-2 text-amber-950 shadow-md backdrop-blur-md sm:gap-3 sm:px-4 sm:py-2.5"
            >
              {/* Ikon */}
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-400/30 text-amber-900 sm:h-9 sm:w-9">
                <Megaphone className="h-4 w-4 sm:h-[18px] sm:w-[18px]" aria-hidden="true" />
              </div>

              {/* Konten — tap untuk baca detail jika panjang */}
              <button
                type="button"
                onClick={() => setShowFullModal(true)}
                className="min-w-0 flex-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded-lg py-0.5 active:opacity-80 transition-opacity"
              >
                <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2">
                  {titleText && (
                    <span className="shrink-0 text-xs font-bold tracking-tight text-amber-950 sm:text-sm">
                      {titleText}
                    </span>
                  )}
                  <p className="min-w-0 break-words text-xs leading-snug text-amber-900/90 line-clamp-2 sm:text-sm sm:line-clamp-2">
                    {bodyText}
                  </p>
                </div>
                {isLongText && (
                  <span className="mt-0.5 inline-block text-[11px] font-semibold text-amber-800 underline underline-offset-2 sm:text-xs">
                    Baca selengkapnya
                  </span>
                )}
              </button>

              {/* Tombol Dismiss >= 44x44px tap target */}
              <button
                type="button"
                onClick={handleDismiss}
                aria-label="Tutup pengumuman"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-amber-900/80 transition hover:bg-amber-200/70 hover:text-amber-950 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <X className="h-4 w-4 sm:h-[18px] sm:w-[18px]" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal detail pengumuman */}
      {announcement && (
        <Dialog open={showFullModal} onOpenChange={setShowFullModal}>
          <DialogContent className="w-[calc(100vw-2rem)] max-w-md rounded-2xl bg-white text-slate-900">
            <DialogHeader className="pr-8">
              <DialogTitle className="flex items-center gap-2 text-amber-950">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                  <Megaphone className="h-4 w-4" />
                </span>
                <span className="break-words text-left">{titleText || 'Pengumuman'}</span>
              </DialogTitle>
              <DialogDescription className="sr-only">
                Detail pengumuman lengkap
              </DialogDescription>
            </DialogHeader>
            <div className="max-h-[60vh] overflow-y-auto py-2">
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
                {bodyText}
              </p>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
};

export default AnnouncementBanner;
