-- =============================================================
-- MIGRATION: Logout sesi efektif + super admin ganti password user
-- Jalankan SEKALI di Supabase SQL Editor (project production Sydney).
-- Aman diulang (CREATE OR REPLACE).
--
-- Latar: menghapus auth.sessions mencabut refresh token, tetapi access
-- token JWT yang sudah terbit tetap valid sampai expiry (biasanya 1 jam)
-- dan aplikasi tidak pernah mengeceknya, sehingga perangkat terlihat
-- "tidak ke-logout". RPC is_current_session_active() memberi aplikasi
-- cara mengecek sesinya sendiri masih ada atau sudah dicabut, lalu
-- aplikasi logout lokal dalam <=30 detik (polling + saat tab fokus).
-- Batas jujur: JWT lama secara teknis masih diterima API sampai expiry;
-- yang diperbaiki adalah aplikasi resmi segera keluar. Penutupan total
-- di level API butuh RLS mengecek auth.sessions di semua tabel (di luar
-- scope migrasi ini).
-- =============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) Super Admin mengganti password karyawan/admin.
--    Sebelumnya field "Password Baru" di form Edit User tidak pernah
--    dikirim ke mana pun: admin_update_user tidak menerima password,
--    jadi password lama tetap berlaku diam-diam.
CREATE OR REPLACE FUNCTION public.admin_set_user_password(
  p_target_user_id uuid,
  p_password text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Akses ditolak. Hanya Super Admin yang dapat mengganti password user.';
  END IF;
  IF p_password IS NULL OR length(p_password) < 8 THEN
    RAISE EXCEPTION 'Password minimal 8 karakter.';
  END IF;

  UPDATE auth.users
  SET encrypted_password = crypt(p_password, gen_salt('bf')),
      updated_at = now()
  WHERE id = p_target_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User tidak ditemukan.';
  END IF;
  RETURN true;
END;
$$;

-- 2) Cek sesi pemanggil sendiri masih aktif di server.
--    session_id diambil dari klaim JWT; tanpa klaim (token lama) anggap
--    aktif agar tidak ada logout palsu.
CREATE OR REPLACE FUNCTION public.is_current_session_active()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_session_id text := auth.jwt() ->> 'session_id';
BEGIN
  IF auth.uid() IS NULL OR v_session_id IS NULL OR v_session_id = '' THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM auth.sessions
    WHERE id = v_session_id::uuid AND user_id = auth.uid()
  );
END;
$$;

-- 3) Tegaskan ulang RPC revoke (sama seperti 20260701) agar migrasi ini
--    cukup dijalankan sendiri bila yang lama belum pernah jalan.
CREATE OR REPLACE FUNCTION public.admin_sign_out_user(p_target_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Akses ditolak. Hanya Super Admin yang dapat logout user.';
  END IF;
  DELETE FROM auth.sessions WHERE user_id = p_target_user_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.sign_out_own_devices()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  DELETE FROM auth.sessions WHERE user_id = auth.uid();
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_user_password(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_user_password(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.is_current_session_active() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_current_session_active() TO authenticated;
REVOKE ALL ON FUNCTION public.admin_sign_out_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_sign_out_user(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.sign_out_own_devices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sign_out_own_devices() TO authenticated;
