-- Migration: Edit Pengeluaran + tanda diedit + riwayat sebelum/sesudah
--
-- Fitur: tombol pensil di kartu menu Pengeluaran membuka form yang sama
-- seperti Catat Pengeluaran (terisi data lama); simpan meng-update record
-- yang sama per id (bukan hapus + catat ulang). Kartu yang pernah diedit
-- menampilkan label "✎ Diedit <tanggal jam> · N× edit" yang bisa diklik
-- untuk melihat popup Riwayat Edit (field berubah: sebelum → sesudah,
-- siapa, kapan). Edit tanpa perubahan tidak dihitung dan tidak dicatat.
--
-- Isi migration:
-- 1) Kolom penanda di public.pengeluaran: edited_at, edited_by,
--    edited_by_name, edit_count.
-- 2) Tabel public.pengeluaran_edit_history: satu baris per edit berisi
--    before/after (jsonb, hanya field yang berubah), changed_fields,
--    edited_by (user id + nama), created_at.
-- 3) RPC public.update_pengeluaran_with_history(...): update record +
--    insert riwayat + naikkan penanda dalam satu transaksi (atomik).
--    Diff dihitung di server dari data tersimpan, jadi riwayat tidak
--    bisa dimanipulasi dari frontend.
--
-- RLS mengikuti pola tabel keuangan (migration RLS keuangan
-- 20261229020000) dan activity_logs: riwayat hanya bisa dibaca pemilik
-- pengeluaran atau admin/super_admin (semua role yang bisa melihat menu
-- Pengeluaran), dan tidak ada policy INSERT/UPDATE/DELETE — satu-satunya
-- jalur menulis riwayat adalah RPC SECURITY DEFINER di bawah.
--
-- PENTING urutan deploy: jalankan SQL ini di Supabase SEBELUM merge/deploy
-- frontend edit pengeluaran (sama seperti PR pencarian pengeluaran).
-- Frontend baru memanggil RPC update_pengeluaran_with_history saat simpan
-- edit; tanpa SQL ini simpan edit akan error (daftar + label tetap aman:
-- kolom penanda yang belum ada hanya membuat label tidak tampil).
-- Sebaliknya frontend lama tetap jalan sesudah SQL ini: kolom/tabel/RPC
-- baru tidak mengubah perilaku query lama.
--
-- Idempotent: aman dijalankan ulang.

BEGIN;

-- ---------------------------------------------------------------
-- 0) Helper role admin/super_admin.
--    Definisi persis dari migration 20261229020000 (RLS keuangan).
--    Disertakan di sini supaya migration ini mandiri: helper itu
--    ternyata belum ada di production saat file ini pertama
--    dijalankan (ERROR 42883, transaksi rollback). CREATE OR REPLACE
--    idempotent — aman bila helper sudah ada, definisinya sama.
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin_or_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.role IN ('admin', 'super_admin')
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin_or_super_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin_or_super_admin() TO authenticated;

-- ---------------------------------------------------------------
-- 1) Kolom penanda edit di pengeluaran.
-- ---------------------------------------------------------------
ALTER TABLE public.pengeluaran
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS edited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS edited_by_name TEXT,
  ADD COLUMN IF NOT EXISTS edit_count INTEGER NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.pengeluaran.edited_at IS
  'Waktu edit terakhir lewat fitur Edit Pengeluaran; NULL bila belum pernah diedit.';
COMMENT ON COLUMN public.pengeluaran.edit_count IS
  'Jumlah edit tercatat di pengeluaran_edit_history; edit tanpa perubahan tidak dihitung.';

-- ---------------------------------------------------------------
-- 2) Tabel riwayat edit pengeluaran.
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pengeluaran_edit_history (
    id BIGSERIAL PRIMARY KEY,
    pengeluaran_id INTEGER NOT NULL REFERENCES public.pengeluaran(id) ON DELETE CASCADE,
    before JSONB NOT NULL,
    after JSONB NOT NULL,
    changed_fields TEXT[] NOT NULL,
    edited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    edited_by_name TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pengeluaran_edit_history_pengeluaran
  ON public.pengeluaran_edit_history (pengeluaran_id, created_at DESC);

COMMENT ON TABLE public.pengeluaran_edit_history IS
  'Riwayat Edit Pengeluaran: before/after hanya field yang berubah, ditulis RPC update_pengeluaran_with_history.';

ALTER TABLE public.pengeluaran_edit_history ENABLE ROW LEVEL SECURITY;

-- Baca: pemilik pengeluaran atau admin/super_admin — pola yang sama
-- dengan policy SELECT pengeluaran (pengeluaran_select_owner_or_admin).
DROP POLICY IF EXISTS "pengeluaran_edit_history_select_owner_or_admin"
  ON public.pengeluaran_edit_history;
CREATE POLICY "pengeluaran_edit_history_select_owner_or_admin"
  ON public.pengeluaran_edit_history
  FOR SELECT USING (
      auth.role() = 'authenticated'
      AND (
          public.is_admin_or_super_admin()
          OR EXISTS (
              SELECT 1 FROM public.pengeluaran p
              WHERE p.id = pengeluaran_id AND p.user_id = auth.uid()
          )
      )
  );

-- Tulis hanya lewat RPC SECURITY DEFINER; tidak ada policy tulis.
REVOKE ALL ON TABLE public.pengeluaran_edit_history FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.pengeluaran_edit_history TO authenticated;

-- ---------------------------------------------------------------
-- 3) RPC update atomik: update + riwayat + penanda satu transaksi.
--    Mengembalikan jsonb:
--    { changed, edit_count, edited_at, before, after, changed_fields }
--    changed=false berarti tidak ada field berubah: record, penanda,
--    dan riwayat tidak disentuh sama sekali.
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_pengeluaran_with_history(
  p_id INTEGER,
  p_nama_pengeluaran TEXT,
  p_jumlah NUMERIC,
  p_tanggal DATE,
  p_keterangan TEXT DEFAULT NULL,
  p_category TEXT DEFAULT NULL,
  p_apartment_location TEXT DEFAULT NULL,
  p_room_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.pengeluaran%ROWTYPE;
  v_nama TEXT := NULLIF(BTRIM(COALESCE(p_nama_pengeluaran, '')), '');
  v_keterangan TEXT := NULLIF(BTRIM(COALESCE(p_keterangan, '')), '');
  v_category TEXT := NULLIF(BTRIM(COALESCE(p_category, '')), '');
  v_lokasi TEXT := NULLIF(BTRIM(COALESCE(p_apartment_location, '')), '');
  v_kamar TEXT := NULLIF(BTRIM(COALESCE(p_room_number, '')), '');
  v_before JSONB := '{}'::jsonb;
  v_after JSONB := '{}'::jsonb;
  v_changed TEXT[] := ARRAY[]::TEXT[];
  v_editor_name TEXT;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Harus login untuk mengedit pengeluaran'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_nama IS NULL OR p_jumlah IS NULL OR p_tanggal IS NULL THEN
    RAISE EXCEPTION 'Nama pengeluaran, jumlah, dan tanggal wajib diisi'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_old FROM public.pengeluaran WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pengeluaran tidak ditemukan' USING ERRCODE = 'no_data_found';
  END IF;

  -- Yang boleh mengedit: pemilik record atau admin/super_admin
  -- (role yang bisa melihat menu Pengeluaran).
  IF v_old.user_id IS DISTINCT FROM auth.uid()
     AND NOT public.is_admin_or_super_admin() THEN
    RAISE EXCEPTION 'Tidak berhak mengedit pengeluaran ini'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Diff hanya field yang bisa diedit dari form; teks dibandingkan
  -- setelah trim dan string kosong dianggap NULL.
  IF v_old.nama_pengeluaran IS DISTINCT FROM v_nama THEN
    v_changed := array_append(v_changed, 'nama_pengeluaran');
    v_before := v_before || jsonb_build_object('nama_pengeluaran', v_old.nama_pengeluaran);
    v_after := v_after || jsonb_build_object('nama_pengeluaran', v_nama);
  END IF;
  IF v_old.jumlah IS DISTINCT FROM p_jumlah THEN
    v_changed := array_append(v_changed, 'jumlah');
    v_before := v_before || jsonb_build_object('jumlah', v_old.jumlah);
    v_after := v_after || jsonb_build_object('jumlah', p_jumlah);
  END IF;
  IF v_old.tanggal IS DISTINCT FROM p_tanggal THEN
    v_changed := array_append(v_changed, 'tanggal');
    v_before := v_before || jsonb_build_object('tanggal', v_old.tanggal);
    v_after := v_after || jsonb_build_object('tanggal', p_tanggal);
  END IF;
  IF NULLIF(BTRIM(COALESCE(v_old.category, '')), '') IS DISTINCT FROM v_category THEN
    v_changed := array_append(v_changed, 'category');
    v_before := v_before || jsonb_build_object('category', NULLIF(BTRIM(COALESCE(v_old.category, '')), ''));
    v_after := v_after || jsonb_build_object('category', v_category);
  END IF;
  IF NULLIF(BTRIM(COALESCE(v_old.apartment_location, '')), '') IS DISTINCT FROM v_lokasi THEN
    v_changed := array_append(v_changed, 'apartment_location');
    v_before := v_before || jsonb_build_object('apartment_location', NULLIF(BTRIM(COALESCE(v_old.apartment_location, '')), ''));
    v_after := v_after || jsonb_build_object('apartment_location', v_lokasi);
  END IF;
  IF NULLIF(BTRIM(COALESCE(v_old.room_number, '')), '') IS DISTINCT FROM v_kamar THEN
    v_changed := array_append(v_changed, 'room_number');
    v_before := v_before || jsonb_build_object('room_number', NULLIF(BTRIM(COALESCE(v_old.room_number, '')), ''));
    v_after := v_after || jsonb_build_object('room_number', v_kamar);
  END IF;
  IF NULLIF(BTRIM(COALESCE(v_old.keterangan, '')), '') IS DISTINCT FROM v_keterangan THEN
    v_changed := array_append(v_changed, 'keterangan');
    v_before := v_before || jsonb_build_object('keterangan', NULLIF(BTRIM(COALESCE(v_old.keterangan, '')), ''));
    v_after := v_after || jsonb_build_object('keterangan', v_keterangan);
  END IF;

  -- Edit tanpa perubahan: tidak dihitung, tidak dicatat.
  IF array_length(v_changed, 1) IS NULL THEN
    RETURN jsonb_build_object(
      'changed', false,
      'edit_count', v_old.edit_count,
      'edited_at', v_old.edited_at,
      'before', '{}'::jsonb,
      'after', '{}'::jsonb,
      'changed_fields', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(NULLIF(BTRIM(COALESCE(full_name, '')), ''), email)
    INTO v_editor_name
    FROM public.user_profiles
    WHERE id = auth.uid();

  UPDATE public.pengeluaran SET
    nama_pengeluaran = v_nama,
    jumlah = p_jumlah,
    tanggal = p_tanggal,
    keterangan = v_keterangan,
    category = v_category,
    apartment_location = v_lokasi,
    room_number = v_kamar,
    edited_at = v_now,
    edited_by = auth.uid(),
    edited_by_name = v_editor_name,
    edit_count = edit_count + 1
  WHERE id = p_id;

  INSERT INTO public.pengeluaran_edit_history
    (pengeluaran_id, before, after, changed_fields, edited_by, edited_by_name, created_at)
  VALUES
    (p_id, v_before, v_after, v_changed, auth.uid(), v_editor_name, v_now);

  RETURN jsonb_build_object(
    'changed', true,
    'edit_count', v_old.edit_count + 1,
    'edited_at', v_now,
    'before', v_before,
    'after', v_after,
    'changed_fields', to_jsonb(v_changed)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_pengeluaran_with_history(
  INTEGER, TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_pengeluaran_with_history(
  INTEGER, TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT) TO authenticated;

COMMENT ON FUNCTION public.update_pengeluaran_with_history(
  INTEGER, TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT) IS
  'Edit Pengeluaran atomik: update record + insert pengeluaran_edit_history + naikkan penanda; edit tanpa perubahan tidak dicatat.';

COMMIT;
