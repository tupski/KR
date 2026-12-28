import React, { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';

import { supabase } from '@/lib/customSupabaseClient';
import { toast } from '@/components/ui/use-toast';
import { logActivity, logActivityAsync } from '@/lib/activityLog';
import { DEVICE_ID_KEY, DEVICE_NAME_KEY } from '@/lib/deviceIdentity';
import { checkCurrentSessionActive } from '@/lib/sessionRevoke';

const AuthContext = createContext(undefined);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState(null);
  const [isSyncingRole, setIsSyncingRole] = useState(false);

  // Ref untuk track apakah initial load sudah selesai — mencegah loading flash
  // saat TOKEN_REFRESHED atau SIGNED_IN ulang
  const initialLoadDone = useRef(false);

  // Ref user aktif — dipakai untuk membedakan same-user refresh vs ganti user
  const userRef = useRef(null);
  useEffect(() => { userRef.current = user?.id ?? null; }, [user]);

  // Generasi request role sync — mencegah response stale menimpa state terbaru
  const roleSyncGenRef = useRef(0);

  const checkUserRole = useCallback(async (userId) => {
    // Guard stale: role hanya di-apply jika user masih yang sama saat response tiba
    try {
      const { data, error } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', userId)
        .maybeSingle();

      if (userRef.current !== userId) return;

      if (error && error.code !== 'PGRST116') {
        console.error('Error checking user role:', error);
        setUserRole('karyawan');
      } else if (data) {
        setUserRole(data.role);
      } else {
        // Tidak ada role di tabel — default karyawan
        // (tidak perlu getUser() lagi, userId sudah valid dari session)
        setUserRole('karyawan');
      }
    } catch (error) {
      console.error('Error in checkUserRole:', error);
      if (userRef.current === userId) setUserRole('karyawan');
    }
  }, []);

  // handleSession: showLoading hanya untuk initial load, bukan token refresh.
  // Same-user refresh (SIGNED_IN/TOKEN_REFRESHED saat recovery) TIDAK restart
  // role sync — mencegah remount konten terautentikasi (form state hilang).
  const handleSession = useCallback(async (currentSession, showLoading = false) => {
    const incomingUserId = currentSession?.user?.id ?? null;
    const previousUserId = userRef.current;

    if (showLoading) setLoading(true);

    setSession(currentSession);
    setUser(currentSession?.user ?? null);
    userRef.current = incomingUserId;

    if (incomingUserId) {
      const isSameUser = previousUserId === incomingUserId;
      if (!isSameUser) {
        setIsSyncingRole(true);
        const gen = ++roleSyncGenRef.current;
        try {
          await checkUserRole(incomingUserId);
        } finally {
          // Hanya clear jika masih request terbaru (response lama tidak menimpa)
          if (gen === roleSyncGenRef.current) setIsSyncingRole(false);
        }
      }
      // Same user: jangan restart role sync, jangan sentuh isSyncingRole
    } else {
      setIsSyncingRole(false);
      setUserRole(null);
    }

    if (showLoading) setLoading(false);
  }, [checkUserRole]);

  const isSuperAdmin = useMemo(() => userRole === 'super_admin', [userRole]);
  const isAdmin = useMemo(() => userRole === 'admin' || userRole === 'super_admin', [userRole]);

  // ── Initial load ──────────────────────────────────────────────────────────
  useEffect(() => {
    let mounted = true;

    const init = async () => {
      setLoading(true);
      try {
        const { data: { session: initialSession } } = await supabase.auth.getSession();
        if (!mounted) return;

        setSession(initialSession);
        setUser(initialSession?.user ?? null);
        userRef.current = initialSession?.user?.id ?? null;

        if (initialSession?.user) {
          setIsSyncingRole(true);
          await checkUserRole(initialSession.user.id);
          if (mounted) setIsSyncingRole(false);
        } else {
          setUserRole(null);
        }
      } catch (err) {
        console.error('[Auth] Init error:', err);
      } finally {
        if (mounted) {
          setLoading(false);
          initialLoadDone.current = true;
        }
      }
    };

    init();
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // hanya sekali saat mount

  // ── Auth state changes (setelah initial load) ─────────────────────────────
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, currentSession) => {
        // TOKEN_REFRESHED: update session tanpa loading flash
        if (event === 'TOKEN_REFRESHED') {
          setSession(currentSession);
          setUser(currentSession?.user ?? null);
          return;
        }

        // SIGNED_OUT: reset state — bisa dipicu oleh session expired (403)
        // Jangan reload, cukup reset state agar app redirect ke login screen
        if (event === 'SIGNED_OUT') {
          setSession(null);
          setUser(null);
          setUserRole(null);
          // JANGAN reset initialLoadDone: flag itu hanya diset true di akhir
          // init, jadi meresetnya di sini membuat SIGNED_IN berikutnya
          // (login ulang setelah logout) ditelan diam-diam dan user terjebak
          // di halaman login sampai refresh manual.
          // Reset userRef supaya login ulang akun yang sama tidak dianggap
          // same-user refresh oleh handleSession — role harus disinkronkan
          // ulang karena userRole baru saja dikosongkan.
          userRef.current = null;
          // Invalidasi role sync yang mungkin masih in-flight dari sesi lama
          roleSyncGenRef.current += 1;
          setIsSyncingRole(false);
          setLoading(false);
          return;
        }

        // INITIAL_SESSION (supabase-js v2): sama seperti same-user no-op
        if (event === 'INITIAL_SESSION') {
          if (currentSession) {
            setSession(currentSession);
            setUser(currentSession.user ?? null);
          }
          return;
        }

        // SIGNED_IN / USER_UPDATED: handleSession kini no-op role sync untuk
        // same-user refresh; role sync hanya restart saat ganti user sungguhan
        if (initialLoadDone.current) {
          await handleSession(currentSession, false);
        }
      }
    );

    return () => subscription.unsubscribe();
  }, [handleSession]);

  // ── Realtime role sync (terpisah, tidak trigger re-subscribe saat session berubah) ──
  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;

    const roleChannel = supabase
      .channel(`role_sync_${userId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'user_roles',
        filter: `user_id=eq.${userId}`,
      }, () => checkUserRole(userId))
      .subscribe();

    return () => supabase.removeChannel(roleChannel);
  }, [user?.id, checkUserRole]);

  // ── Cek sesi dicabut server (logout semua perangkat) ─────────────────
  // JWT lama tetap valid sampai expiry, jadi tanpa cek ini perangkat yang
  // di-logout super admin terlihat tetap masuk sampai refresh gagal.
  // Polling 30 detik + saat tab kembali fokus; error/migrasi belum jalan
  // dianggap aktif (tidak ada logout palsu).
  const revokedHandledRef = useRef(false);
  useEffect(() => {
    const userId = user?.id;
    if (!userId) { revokedHandledRef.current = false; return; }
    let cancelled = false;
    const check = async () => {
      if (cancelled || revokedHandledRef.current) return;
      const active = await checkCurrentSessionActive(supabase);
      if (cancelled || active || revokedHandledRef.current) return;
      revokedHandledRef.current = true;
      toast({
        title: 'Sesi Anda telah diakhiri',
        description: 'Akun ini di-logout dari semua perangkat. Silakan login ulang.',
        variant: 'destructive',
      });
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    };
    const interval = setInterval(check, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
    };
  }, [user?.id]);

  // ── Sesi Blob (C-2): tukar JWT dengan cookie HttpOnly untuk <img src> ─────
  // /api/blob memvalidasi token di setiap request; cookie kadaluarsa aman.
  // Dedupe: hanya POST saat token benar-benar berubah (skip token refresh sama)
  const lastBlobTokenRef = useRef(null);
  useEffect(() => {
    const token = session?.access_token;
    if (!token) return;
    if (token === lastBlobTokenRef.current) return;
    lastBlobTokenRef.current = token;
    fetch('/api/blob-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: token }),
      credentials: 'same-origin',
    }).catch(() => {
      // Dev/preview tanpa API routes: diamkan, gambar via resolveStorageUrl
      // akan gagal 401 dan fallback direct URL tetap berlaku untuk public mode.
    });
  }, [session?.access_token]);

  // M-4: signUp publik DIHAPUS dari aplikasi.
  // Model: tanpa registrasi mandiri — akun dibuat super admin via
  // RPC admin_create_user. Pembukaan signup di dashboard Supabase
  // (Authentication -> Providers -> Email -> "Enable Signup") harus OFF;
  // pengaturan dashboard tidak dapat diubah dari repo ini.

  const signIn = useCallback(async (email, password) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (!error) {
      // Sekali per login eksplisit (bukan refresh/token) — identitas
      // perangkat menempel otomatis lewat helper.
      logActivityAsync('Login', `Login: ${email}`);
    }
    if (error) {
      toast({ variant: 'destructive', title: 'Sign in Failed', description: error.message || 'Something went wrong' });
    }
    return { error };
  }, []);

  const signOut = useCallback(async () => {
    try {
      setLoading(true);
      // Catat logout selagi sesi masih hidup (RPC butuh auth.uid()),
      // tapi jangan sampai menggantung proses logout.
      await Promise.race([
        logActivity('Logout', 'Logout dari aplikasi'),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]).catch(() => {});
      await supabase.auth.signOut();
    } catch (e) {
      console.error('Signout error:', e);
    } finally {
      // Jangan reload — biarkan onAuthStateChange('SIGNED_OUT') handle redirect
      // supaya form state tidak hilang dan tidak ada flash reload
      // Identitas perangkat dipertahankan melewati logout: HP yang sama
      // harus tetap dikenali sebagai perangkat yang sama di log.
      const itemsToKeep = ['app_version', DEVICE_ID_KEY, DEVICE_NAME_KEY];
      Object.keys(localStorage).forEach(key => {
        if (!itemsToKeep.includes(key)) localStorage.removeItem(key);
      });
      sessionStorage.clear();
      if ('caches' in window) {
        try {
          const cacheNames = await caches.keys();
          await Promise.all(cacheNames.map(name => caches.delete(name)));
        } catch (e) { }
      }
      // HAPUS window.location.reload() — auth context sudah handle SIGNED_OUT event
    }
  }, []);

  const refreshSession = useCallback(async () => {
    const { data: { session: s } } = await supabase.auth.getSession();
    await handleSession(s, false);
  }, [handleSession]);

  const value = useMemo(() => ({
    user,
    session,
    loading: loading || isSyncingRole,
    userRole,
    isSuperAdmin,
    isAdmin,
    signUp: null, // dihapus (M-4): tidak ada registrasi mandiri
    signIn,
    signOut,
    refreshSession,
  }), [user, session, loading, isSyncingRole, userRole, isSuperAdmin, isAdmin, signIn, signOut, refreshSession]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    return { loading: true, user: null, session: null, userRole: null, isSuperAdmin: false, isAdmin: false };
  }
  return context;
};
