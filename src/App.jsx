import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useDisableAutoReload } from '@/hooks/usePageVisibility';
import { motion, AnimatePresence } from 'framer-motion';
import { Bell, Camera, CalendarDays, Megaphone, TrendingUp, Trophy, PieChart, DoorOpen, FileText, Send, MoreHorizontal, Settings, LogOut } from 'lucide-react';
import FormTransaksi from '@/components/FormTransaksiModern';
import KaryawanTransaksi from '@/components/KaryawanTransaksi';
import LiveClock from '@/components/LiveClock';
import TabErrorBoundary from '@/components/TabErrorBoundary';
import { resolveStorageUrl } from '@/lib/storageUrl';
import { APP_VERSION } from '@/lib/appVersion';

// Code splitting: tab selain form/input dimuat saat pertama dibuka,
// supaya bundle awal (yang dipakai karyawan untuk Input) tetap ringan.
const DashboardPemasukan = lazy(() => import('@/components/DashboardPemasukan'));
const RankingMarketing = lazy(() => import('@/components/RankingMarketing'));
const OmsetChart = lazy(() => import('@/components/OmsetChart'));
const KetersediaanKamar = lazy(() => import('@/components/KetersediaanKamar'));
const HalamanTagihan = lazy(() => import('@/components/HalamanTagihan'));
const HalamanRequest = lazy(() => import('@/components/HalamanRequest'));
const SuperAdminDashboard = lazy(() => import('@/components/SuperAdminDashboard'));
import { useAuth } from '@/contexts/SupabaseAuthContext';
import Auth from '@/components/Auth';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import NotificationsInbox from '@/components/NotificationsInbox';
import AllNotifications from '@/components/AllNotifications';
import AnnouncementBanner from '@/components/AnnouncementBanner';
import ComposeAnnouncement from '@/components/ComposeAnnouncement';
import { supabase } from '@/lib/customSupabaseClient';
import { ANNOUNCEMENTS_ENABLED, NOTIFICATIONS_ENABLED } from '@/config/featureFlags';
import { isFormDirty } from '@/utils/checkAppUpdate';
import AccountSettings from '@/components/AccountSettings';
import DeviceNamePrompt from '@/components/DeviceNamePrompt';
import KalenderLibur from '@/components/KalenderLibur';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

// Static constants — di-hoist ke module scope supaya bisa dipakai sebagai
// dependency useMemo yang stabil (reference tidak berubah tiap render)
const allTabs = [
  { id: 'form', label: 'Input', icon: Camera },
  { id: 'dashboard', label: 'Laporan', icon: TrendingUp },
  { id: 'request', label: 'Permintaan', icon: Send },
  { id: 'kamar', label: 'Kamar', icon: DoorOpen },
  { id: 'finance', label: 'Keuangan', icon: FileText },
  { id: 'ranking', label: 'Ranking', icon: Trophy },
  { id: 'chart', label: 'Grafik', icon: PieChart },
  { id: 'pengaturan', label: 'Pengaturan', icon: Settings },
];

const allowedTabsByRole = {
  karyawan: ['form', 'kamar', 'request'],
  admin: allTabs
    .filter((tab) => !['pengaturan', 'ranking', 'chart'].includes(tab.id))
    .map((tab) => tab.id),
  super_admin: allTabs.map((tab) => tab.id),
};

function App() {
  // Integrate page visibility hook — prevents reload on tab switch
  useDisableAutoReload();

  // FIX: Gunakan useRef untuk track mount status, bukan console.log di function body
  // console.log di function body fire setiap render (termasuk clock tick 1 detik)
  // yang menciptakan illusion "remount terus-menerus"
  const isMountedRef = useRef(false);

  const currentYear = new Date().getFullYear();
  const [activeTab, setActiveTab] = useState('form');
  // HAPUS refreshKey — tidak lagi digunakan karena menyebabkan form remount saat data update
  const { session, loading, signOut, userRole, isSuperAdmin } = useAuth();

  // Refs for notification fetch throttling/debouncing
  const notifFetchTimerRef = useRef(null);
  const lastNotifFetchRef = useRef(0);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showInbox, setShowInbox] = useState(false);
  const [showAllNotifications, setShowAllNotifications] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showAccountSettings, setShowAccountSettings] = useState(false);
  const [showMoreMenus, setShowMoreMenus] = useState(false);
  const [showCompose, setShowCompose] = useState(false);
  const [showKalender, setShowKalender] = useState(false);
  const [isMaintenance, setIsMaintenance] = useState(false);
  const [appName, setAppName] = useState('Kakarama Room');

  // Foto profil header. Sumber kebenaran: user_profiles.avatar_url
  // (diisi AccountSettings saat upload), fallback user_metadata.avatar_url.
  // Sebelumnya header hanya membaca user_metadata mentah tanpa
  // resolveStorageUrl, jadi foto yang hanya tersimpan di user_profiles —
  // atau URL blob privat yang harus lewat proxy /api/blob — tampil
  // kosong/putih sampai Pengaturan dibuka (di sana profil dimuat dari
  // user_profiles). Sekarang profil dimuat sejak login, dan cookie
  // blob-session dipastikan terpasang dulu sebelum <img> meminta
  // /api/blob, supaya request pertama tidak kena 401 lalu tidak di-retry.
  const [headerAvatar, setHeaderAvatar] = useState(null);
  const sessionUserId = session?.user?.id;
  const sessionAccessToken = session?.access_token;
  const metadataAvatar = session?.user?.user_metadata?.avatar_url;
  useEffect(() => {
    if (!sessionUserId) {
      setHeaderAvatar(null);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      if (sessionAccessToken) {
        try {
          await fetch('/api/blob-session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ access_token: sessionAccessToken }),
            credentials: 'same-origin',
          });
        } catch (_e) {
          // Preview/dev tanpa API routes: abaikan, fallback tetap tampil.
        }
      }
      let profileAvatar = null;
      try {
        const { data } = await supabase
          .from('user_profiles')
          .select('avatar_url')
          .eq('id', sessionUserId)
          .maybeSingle();
        profileAvatar = data?.avatar_url || null;
      } catch (_e) {
        // Gagal ambil profil: pakai metadata saja.
      }
      if (!cancelled) {
        setHeaderAvatar(resolveStorageUrl(profileAvatar || metadataAvatar || null));
      }
    })();
    return () => { cancelled = true; };
  }, [sessionUserId, sessionAccessToken, metadataAvatar]);

  useEffect(() => {
    const fetchSettings = async () => {
      const { data } = await supabase.from('system_settings').select('key,value');
      if (data) {
        const m = data.find(s => s.key === 'maintenance_mode');
        const n = data.find(s => s.key === 'app_name');
        if (m) setIsMaintenance(m.value === true);
        if (n) {
          setAppName(n.value);
          document.title = n.value;
        }
      }
    };
    fetchSettings();

    // Realtime settings
    const channel = supabase
      .channel('system_settings_changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'system_settings' }, fetchSettings)
      .subscribe();

    return () => supabase.removeChannel(channel);
  }, []);

  const audienceFilter = useMemo(() => {
    const userId = session?.user?.id;
    if (!userId) return null;
    if (userRole === 'super_admin') return `audience_user_id.eq.${userId},audience_role.eq.super_admin,audience_role.eq.admin,audience_role.eq.all`;
    if (userRole === 'admin') return `audience_user_id.eq.${userId},audience_role.eq.admin,audience_role.eq.all`;
    return `audience_user_id.eq.${userId},audience_role.eq.all`;
  }, [session?.user?.id, userRole]);

  /**
   * Helper: chunk array into pieces of max `size` elements.
   */
  const chunkArray = (arr, size) => {
    const chunks = [];
    for (let i = 0; i < arr.length; i += size) {
      chunks.push(arr.slice(i, i + size));
    }
    return chunks;
  };

  /**
   * Fetch reads/hidden for a set of notification IDs using chunked requests.
   * Returns { reads: Set<string>, hidden: Set<string> }.
   * Uses Promise.allSettled so partial failure doesn't break everything.
   */
  const fetchReadsAndHidden = async (userId, ids, chunkSize = 20) => {
    const readSet = new Set();
    const hiddenSet = new Set();

    const readChunks = chunkArray(ids, chunkSize);
    const hiddenChunks = chunkArray(ids, chunkSize);

    // Deduplicate IDs
    const uniqueIds = [...new Set(ids)];

    // Fetch reads in chunks
    const readResults = await Promise.allSettled(
      readChunks.map((chunk) =>
        supabase
          .from('notification_reads')
          .select('notification_id')
          .eq('user_id', userId)
          .in('notification_id', chunk.length ? chunk : ['00000000-0000-0000-0000-000000000000'])
      )
    );

    for (const result of readResults) {
      if (result.status === 'fulfilled' && result.value?.data) {
        for (const r of result.value.data) {
          readSet.add(r.notification_id);
        }
      } else if (result.status === 'rejected') {
        console.warn('[App.jsx] notification_reads fetch chunk failed:', result.reason?.message || result.reason);
      }
    }

    // Fetch hidden in chunks
    const hiddenResults = await Promise.allSettled(
      hiddenChunks.map((chunk) =>
        supabase
          .from('notification_hidden')
          .select('notification_id')
          .eq('user_id', userId)
          .in('notification_id', chunk.length ? chunk : ['00000000-0000-0000-0000-000000000000'])
      )
    );

    for (const result of hiddenResults) {
      if (result.status === 'fulfilled' && result.value?.data) {
        for (const h of result.value.data) {
          hiddenSet.add(h.notification_id);
        }
      } else if (result.status === 'rejected') {
        console.warn('[App.jsx] notification_hidden fetch chunk failed:', result.reason?.message || result.reason);
      }
    }

    return { readSet, hiddenSet };
  };

  /**
   * Refresh unread badge — debounced & throttled.
   * Does NOT throw; errors are logged as warnings.
   * Skips refetch if document is not visible.
   */
  const refreshUnread = async () => {
    if (!NOTIFICATIONS_ENABLED) return;
    const userId = session?.user?.id;
    if (!userId || !audienceFilter) return;

    // Skip if document is not visible
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      console.log('[App.jsx] refreshUnread skipped — document not visible');
      return;
    }

    // Skip if form is dirty (cek semua key kr:form-dirty:*, termasuk legacy key)
    const isFormDirtyNow = isFormDirty();
    if (isFormDirtyNow) {
      console.log('[App.jsx] refreshUnread skipped — form is dirty');
      return;
    }

    // Throttle: max once per 60 seconds
    const now = Date.now();
    const elapsed = now - lastNotifFetchRef.current;
    if (elapsed < 60_000) {
      console.log('[App.jsx] refreshUnread throttled — last fetch', Math.round(elapsed / 1000), 's ago');
      return;
    }

    // Clear any pending debounce timer
    if (notifFetchTimerRef.current) {
      clearTimeout(notifFetchTimerRef.current);
    }

    console.log('[App.jsx] fetchNotifications — starting fetch for badge');

    try {
      // Ambil notifikasi (limit 200 max untuk mencegah URL terlalu panjang)
      const { data: notif, error: nErr } = await supabase
        .from('notifications')
        .select('id')
        .or(audienceFilter)
        .order('created_at', { ascending: false })
        .limit(200);

      if (nErr) {
        console.warn('[App.jsx] notification fetch failed:', nErr.message);
        return; // Don't throw, don't set unreadCount to 0 on network error
      }

      const ids = (notif || []).map((n) => n.id);
      if (!ids.length) {
        setUnreadCount(0);
        lastNotifFetchRef.current = Date.now();
        return;
      }

      // Fetch reads & hidden using chunked requests
      const { readSet, hiddenSet } = await fetchReadsAndHidden(userId, ids, 20);

      const visibleIds = ids.filter((id) => !hiddenSet.has(id));
      setUnreadCount(visibleIds.filter((id) => !readSet.has(id)).length);
      lastNotifFetchRef.current = Date.now();
    } catch (error) {
      console.warn('[App.jsx] refreshUnread unexpected error:', error?.message || error);
      // Don't throw to error boundary — silently fail
    }
  };

  useEffect(() => {
    if (!NOTIFICATIONS_ENABLED) return;
    console.log('[App.jsx] useEffect — notification badge setup for user:', session?.user?.id);
    if (!session?.user?.id) return;
    refreshUnread();

    const channel = supabase
      .channel(`notif_badge_${session.user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, () => {
        console.log('[App.jsx] postgres_changes — notifications table changed');
        refreshUnread();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notification_reads' }, () => {
        console.log('[App.jsx] postgres_changes — notification_reads table changed');
        refreshUnread();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notification_hidden' }, () => {
        console.log('[App.jsx] postgres_changes — notification_hidden table changed');
        refreshUnread();
      })
      .subscribe();

    return () => {
      console.log('[App.jsx] cleanup — removing notification badge channel');
      supabase.removeChannel(channel);
    };
  }, [session?.user?.id, audienceFilter]);

  // FIX: Proper mount/unmount detection — only fires once on real mount/unmount
  useEffect(() => {
    if (!isMountedRef.current) {
      console.log('[App.jsx] MOUNT — App component mounted (real mount, bukan re-render)');
      isMountedRef.current = true;
    }
    return () => {
      // Hanya log jika benar-benar unmount (bukan re-render)
      if (isMountedRef.current) {
        console.log('[App.jsx] UNMOUNT — App component unmounting');
        isMountedRef.current = false;
      }
      if (notifFetchTimerRef.current) {
        clearTimeout(notifFetchTimerRef.current);
      }
    };
  }, []);

  // HAPUS: refreshKey yang menyebabkan form remount saat data update.
  // Sebagai gantinya, data update cukup trigger refetch di child component,
  // bukan memaksa remount seluruh halaman.
  // const handleDataUpdate = () => setRefreshKey((prevKey) => prevKey + 1);

  const handleTabClick = (tabId) => {
    setShowMoreMenus(false);
    setActiveTab(tabId);
  };

  const visibleTabIds = useMemo(
    () => allowedTabsByRole[userRole] || allTabs.map((tab) => tab.id),
    [userRole]
  );
  const visibleTabs = useMemo(
    () => allTabs.filter((tab) => visibleTabIds.includes(tab.id)),
    [visibleTabIds]
  );
  const activeTabStorageKey = useMemo(() => {
    const userId = session?.user?.id;
    return userId ? `kr_active_tab_${userId}` : 'kr_active_tab_guest';
  }, [session?.user?.id]);

  const primaryTabs = useMemo(() => {
    if (userRole === 'karyawan') {
      return ['kamar', 'request']
        .map((id) => visibleTabs.find((tab) => tab.id === id))
        .filter(Boolean);
    }
    // Admin: Permintaan menggantikan tombol "Lainnya" (titik tiga) di pojok kanan.
    // Super admin tetap memakai layout lama dengan menu "Lainnya".
    const preferred = userRole === 'admin'
      ? ['dashboard', 'kamar', 'finance', 'request']
      : ['dashboard', 'kamar', 'finance'];
    return preferred
      .map((id) => visibleTabs.find((tab) => tab.id === id))
      .filter(Boolean);
  }, [userRole, visibleTabs]);

  const secondaryTabs = useMemo(() => {
    if (userRole === 'karyawan') return [];
    const hiddenFromPrimary = new Set([...primaryTabs.map((tab) => tab.id), 'form']);
    return visibleTabs.filter((tab) => !hiddenFromPrimary.has(tab.id));
  }, [userRole, visibleTabs, primaryTabs]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const storedTab = localStorage.getItem(activeTabStorageKey);
    if (storedTab) {
      setActiveTab(storedTab);
      return;
    }
    setActiveTab('form');
  }, [activeTabStorageKey]);

  useEffect(() => {
    console.log('[App.jsx] activeTab changed to:', activeTab);
    // Proteksi: jangan reset tab jika form dirty dan tab berubah karena focus/visibility
    if (!visibleTabIds.includes(activeTab)) {
      // Jika form dirty, jangan paksa pindah tab (cek semua key kr:form-dirty:*)
      const isFormDirtyNow = isFormDirty();
      if (isFormDirtyNow) {
        console.log('[App.jsx] activeTab blocked — form is dirty, keeping current tab');
        return;
      }
      setActiveTab('form');
    }
  }, [activeTab, visibleTabIds]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem(activeTabStorageKey, activeTab);
    }
  }, [activeTab, activeTabStorageKey]);

  const renderContent = () => {
    // HAPUS key={key} dari semua component — key dengan refreshKey memaksa
    // React unmount+remount seluruh component, yang menyebabkan:
    // - Form input hilang
    // - Foto yang dipilih hilang
    // - State lokal component hilang
    // Sebagai gantinya, gunakan activeTab sebagai key supaya component hanya
    // remount saat benar-benar pindah tab, bukan saat data update.
    switch (activeTab) {
      case 'form':
        return userRole === 'karyawan'
          ? <KaryawanTransaksi key={activeTab} onRequestNavigate={() => setActiveTab('request')} />
          : <FormTransaksi key={activeTab} onDataUpdate={() => { }} />;
      case 'dashboard':
        return <DashboardPemasukan key={activeTab} />;
      case 'request':
        return <HalamanRequest key={activeTab} />;
      case 'kamar':
        return <KetersediaanKamar key={activeTab} />;
      case 'finance':
        return userRole === 'admin' || userRole === 'super_admin'
          ? <HalamanTagihan key={activeTab} />
          : null;
      case 'ranking':
        return <RankingMarketing key={activeTab} />;
      case 'chart':
        return <OmsetChart key={activeTab} />;
      case 'pengaturan':
        return isSuperAdmin ? <SuperAdminDashboard key={activeTab} /> : <FormTransaksi key={activeTab} onDataUpdate={() => { }} />;
      default:
        return <FormTransaksi key={activeTab} onDataUpdate={() => { }} />;
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-cyan-200 to-blue-300">
        <div className="flex flex-col items-center gap-4 text-blue-900">
          <motion.div
            initial={{ scale: 0.9, opacity: 0.75 }}
            animate={{ scale: [0.9, 1.05, 0.9], opacity: [0.75, 1, 0.75] }}
            transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut' }}
            className="flex h-20 w-20 items-center justify-center rounded-2xl bg-white shadow-lg ring-1 ring-blue-200"
          >
            <img src="/logo-kr-transparent-square.png" alt="KR" className="h-14 w-14 object-contain" />
          </motion.div>
          <motion.div
            initial={{ opacity: 0.5 }}
            animate={{ opacity: [0.5, 1, 0.5] }}
            transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }}
            className="text-base font-semibold sm:text-lg"
          >
            Memuat...
          </motion.div>
        </div>
      </div>
    );
  }

  if (!session) return <Auth />;

  if (isMaintenance && !isSuperAdmin) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900 p-6">
        <div className="text-center space-y-4 max-w-sm">
          <div className="bg-amber-500/20 text-amber-500 p-4 rounded-3xl inline-block mb-2">
            <Settings className="h-12 w-12 animate-spin-slow" />
          </div>
          <h1 className="text-2xl font-bold text-white">Sedang Pemeliharaan</h1>
          <p className="text-slate-400 text-sm">Aplikasi sedang dalam proses update rutin untuk meningkatkan performa. Silakan coba lagi beberapa saat lagi.</p>
          <Button variant="outline" className="text-white border-slate-700 hover:bg-slate-800" onClick={() => signOut()}>
            <LogOut className="mr-2 h-4 w-4" /> Keluar
          </Button>
        </div>
      </div>
    );
  }

  const displayRole = userRole === 'super_admin' ? 'Super Admin' : userRole === 'admin' ? 'Admin' : 'Karyawan';

  return (
    <>
      <header className="sticky top-0 z-50 bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-4 text-white shadow-lg">
        <div className="mx-auto flex max-w-7xl items-center justify-between">
          {/* Logo + App Name (always visible) */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/90 p-1 shadow-sm ring-1 ring-white/40">
              <img src="/logo-kr-transparent-square.png" alt="KR" className="h-full w-full object-contain" />
            </span>
            <div className="flex flex-col leading-tight">
              <span className="text-sm font-bold tracking-wide text-white sm:text-base">{appName}</span>
              {/* Mobile: tanggal & jam di bawah nama app */}
              <LiveClock className="text-[10px] font-medium text-white/80 sm:hidden" />
            </div>
          </div>

          {/* Desktop: tanggal & jam di tengah */}
          <div className="hidden sm:flex absolute left-1/2 -translate-x-1/2 items-center">
            <LiveClock className="text-sm font-semibold text-white/90 whitespace-nowrap tracking-wide" />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Megaphone: hanya super_admin yang dapat membuat pengumuman */}
            {ANNOUNCEMENTS_ENABLED && isSuperAdmin && (
              <button
                type="button"
                onClick={() => setShowCompose(true)}
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-full bg-amber-400/20 ring-offset-2 transition hover:bg-amber-400/30 focus:outline-none focus:ring-2 focus:ring-amber-400"
                aria-label="Buat Pengumuman"
              >
                <Megaphone className="h-4 w-4 text-amber-300" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowKalender(true)}
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/10 ring-offset-2 transition hover:bg-white/15 focus:outline-none focus:ring-2 focus:ring-cyan-500"
              aria-label="Kalender Libur"
            >
              <CalendarDays className="h-5 w-5 text-white" />
            </button>
            {NOTIFICATIONS_ENABLED && (
              <button
                type="button"
                onClick={() => setShowInbox(true)}
                className="relative inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/10 ring-offset-2 transition hover:bg-white/15 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                aria-label="Notifikasi"
              >
                <Bell className="h-5 w-5 text-white" />
                {unreadCount > 0 && (
                  <span className="absolute -right-1 -top-1 inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                )}
              </button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="rounded-full ring-offset-2 focus:outline-none focus:ring-2 focus:ring-cyan-500">
                  <Avatar className="h-9 w-9">
                    <AvatarImage src={headerAvatar || undefined} alt={session?.user?.email} />
                    <AvatarFallback>{session?.user?.email?.charAt(0)?.toUpperCase() || 'U'}</AvatarFallback>
                  </Avatar>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel className="space-y-1">
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {session?.user?.user_metadata?.full_name || session?.user?.email}
                  </p>
                  <p className="pt-0.5 text-xs text-slate-500">{displayRole}</p>
                    <p className="pt-0.5 text-[11px] text-slate-400">Versi aplikasi: {APP_VERSION}</p>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={(e) => {
                    e.preventDefault();
                    setShowAccountSettings(true);
                  }}
                >
                  <Settings className="mr-2 h-4 w-4" />
                  Pengaturan
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={(e) => {
                    e.preventDefault();
                    setShowLogoutConfirm(true);
                  }}
                  className="text-red-600 focus:text-red-600"
                >
                  <LogOut className="mr-2 h-4 w-4" />
                  Keluar
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Announcement banner — below sticky header, visible to all roles */}
      {ANNOUNCEMENTS_ENABLED && (
        <div className="sticky top-[57px] z-40 pointer-events-none">
          <AnnouncementBanner />
        </div>
      )}

      {/* Fitur notifikasi dinonaktifkan via NOTIFICATIONS_ENABLED = false (tidak dihapus) */}

      {NOTIFICATIONS_ENABLED && (
        <NotificationsInbox
          open={showInbox}
          onOpenChange={setShowInbox}
          onOpenAll={() => setShowAllNotifications(true)}
        />
      )}
      {NOTIFICATIONS_ENABLED && (
        <AllNotifications open={showAllNotifications} onOpenChange={setShowAllNotifications} />
      )}
      <AccountSettings open={showAccountSettings} onOpenChange={setShowAccountSettings} />
      <DeviceNamePrompt />
      {ANNOUNCEMENTS_ENABLED && isSuperAdmin && <ComposeAnnouncement open={showCompose} onOpenChange={setShowCompose} />}
      <KalenderLibur open={showKalender} onOpenChange={setShowKalender} showTagihan={userRole === 'admin' || userRole === 'super_admin'} />

      <AlertDialog open={showLogoutConfirm} onOpenChange={setShowLogoutConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Keluar dari akun?</AlertDialogTitle>
            <AlertDialogDescription>
              Anda perlu login lagi untuk mengakses aplikasi. Lanjutkan keluar?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700 focus:ring-red-600"
              onClick={() => signOut()}
            >
              Keluar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <div className="min-h-screen pb-28 sm:pb-32">
        {/* FIX: Ganti AnimatePresence mode="popLayout" dengan mode="sync" untuk mencegah
            unmount saat tab switch. Sebelumnya key={activeTab} memaksa React unmount+remount
            seluruh component saat pindah tab, yang menyebabkan form & foto hilang. */}
        <AnimatePresence mode="sync">
          <motion.div key={activeTab} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.97 }} transition={{ duration: 0.15 }}>
            <TabErrorBoundary key={activeTab}>
              <Suspense fallback={<div className="flex min-h-[40vh] items-center justify-center text-sm font-medium text-slate-500">Memuat halaman…</div>}>
                {renderContent()}
              </Suspense>
            </TabErrorBoundary>
          </motion.div>
        </AnimatePresence>

        <div className="fixed bottom-0 left-0 right-0 z-50 px-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] pt-2">
          <div className="mx-auto w-full max-w-md rounded-3xl border-2 border-slate-300 bg-white/95 shadow-xl backdrop-blur">
            <div className="relative flex items-end justify-between gap-1 px-2 py-2">
              {primaryTabs.slice(0, userRole === 'karyawan' ? 1 : 2).map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => handleTabClick(tab.id)}
                    className={`flex h-12 w-14 flex-col items-center justify-center rounded-xl border ${isActive ? 'border-cyan-600 bg-cyan-600 text-white' : 'border-slate-300 text-slate-700'}`}
                  >
                    <Icon className="h-4 w-4" />
                    <span className="mt-1 text-[10px]">{tab.label}</span>
                  </button>
                );
              })}

              <button
                onClick={() => handleTabClick('form')}
                className={`-mt-7 flex h-16 w-16 flex-col items-center justify-center rounded-2xl border-4 border-white text-white shadow-lg ${activeTab === 'form' ? 'bg-blue-600' : 'bg-cyan-500'
                  }`}
              >
                <Camera className="h-6 w-6" />
                <span className="mt-0.5 text-[9px] font-semibold">Input</span>
              </button>

              {primaryTabs.slice(userRole === 'karyawan' ? 1 : 2, userRole === 'karyawan' ? 2 : 4).map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => handleTabClick(tab.id)}
                    className={`flex h-12 w-14 flex-col items-center justify-center rounded-xl border ${isActive ? 'border-cyan-600 bg-cyan-600 text-white' : 'border-slate-300 text-slate-700'}`}
                  >
                    <Icon className="h-4 w-4" />
                    <span className="mt-1 text-[10px]">{tab.label}</span>
                  </button>
                );
              })}

              {secondaryTabs.length > 0 && (
                <button
                  onClick={() => setShowMoreMenus((prev) => !prev)}
                  className="flex h-12 w-10 items-center justify-center rounded-xl text-slate-700"
                  aria-label="Menu lainnya"
                >
                  <MoreHorizontal className="h-5 w-5" />
                </button>
              )}
            </div>
            {showMoreMenus && secondaryTabs.length > 0 && (
              <div className="border-t border-slate-200 p-2">
                <div className="grid grid-cols-3 gap-1">
                  {secondaryTabs.map((tab) => {
                    const Icon = tab.icon;
                    const isActive = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        onClick={() => handleTabClick(tab.id)}
                        className={`flex h-12 flex-col items-center justify-center rounded-lg text-[10px] font-semibold ${isActive ? 'bg-cyan-600 text-white' : 'bg-slate-100 text-slate-700'
                          }`}
                      >
                        <Icon className="mb-1 h-3.5 w-3.5" />
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          <div className="mx-auto mt-2 w-full max-w-md px-2 text-center text-[11px] text-slate-600">
            © {currentYear} Kakarama Room • Versi {APP_VERSION}
          </div>
        </div>
      </div>
    </>
  );
}

export default App;
