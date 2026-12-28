-- =============================================================
-- MIGRATION: Persempit RLS keuangan + master data + guard RPC analytics
-- Temuan audit keamanan 2026-12-29: T1 (SELECT keuangan longgar),
-- T2 (RPC analytics SECURITY DEFINER tanpa guard role),
-- T3 (master data CRUD semua authenticated).
--
-- PENTING — baca supabase/manual/rls-keuangan-master-analytics.md dulu:
-- - File ini TIDAK dijalankan otomatis oleh merge PR. User menjalankan
--   manual sekali di Supabase SQL Editor (project production Sydney),
--   setelah backup Lengkap, di jam sepi.
-- - Idempotent: aman dijalankan ulang.
-- - Yang SENGAJA tidak diubah di sini: SELECT public.transactions.
--   Tab Kamar + deteksi kamar terisi membaca transaksi aktif milik
--   user lain; mempersempitnya sekarang berisiko double-booking.
--   Itu tahap berikutnya, sesudah ada jalur okupansi khusus.
-- =============================================================

BEGIN;

-- -------------------------------------------------------------
-- 0) Helper role. SECURITY DEFINER + search_path dipatok, pola yang
--    sama dengan is_super_admin() di sprint1 hardening, supaya policy
--    tidak rekursi dan tetap bekerja bila RLS user_roles dinyalakan.
-- -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_super_admin()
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
      AND ur.role = 'super_admin'
  );
$$;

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

REVOKE ALL ON FUNCTION public.is_super_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin_or_super_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_or_super_admin() TO authenticated;

-- Pastikan RLS menyala di semua tabel yang disentuh file ini.
ALTER TABLE public.pengeluaran ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tagihan_bulanan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tagihan_fee_lunas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tagihan_fee_lunas_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.karyawan_list ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_list ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pengeluaran_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.national_holidays ENABLE ROW LEVEL SECURITY;

-- -------------------------------------------------------------
-- 1) T1 — SELECT keuangan dipersempit.
--    Policy longgar lama (supabase-schema.sql) di-drop persis namanya.
--    Policy INSERT/UPDATE/DELETE pemilik yang sudah ada tidak diubah.
-- -------------------------------------------------------------

-- pengeluaran: pemilik atau admin/super_admin.
-- UI pengeluaran hanya ada di tab Keuangan (admin/super_admin) dan
-- laporan kamar (super_admin); baris milik sendiri tetap terbaca.
DROP POLICY IF EXISTS "Enable read access for authenticated users" ON public.pengeluaran;
DROP POLICY IF EXISTS "pengeluaran_select_owner_or_admin" ON public.pengeluaran;
CREATE POLICY "pengeluaran_select_owner_or_admin" ON public.pengeluaran
    FOR SELECT USING (
        auth.role() = 'authenticated'
        AND (auth.uid() = user_id OR public.is_admin_or_super_admin())
    );

-- requests: pemilik atau admin/super_admin.
-- UI karyawan memang hanya menampilkan request miliknya.
DROP POLICY IF EXISTS "Enable read access for authenticated users" ON public.requests;
DROP POLICY IF EXISTS "requests_select_owner_or_admin" ON public.requests;
CREATE POLICY "requests_select_owner_or_admin" ON public.requests
    FOR SELECT USING (
        auth.role() = 'authenticated'
        AND (auth.uid() = user_id OR public.is_admin_or_super_admin())
    );

-- tagihan_bulanan: admin/super_admin saja.
-- Karyawan tidak memakai tabel ini di UI (kalender libur hanya
-- menampilkan tagihan untuk admin, laporan kamar super_admin).
DROP POLICY IF EXISTS "Enable read access for authenticated users" ON public.tagihan_bulanan;
DROP POLICY IF EXISTS "tagihan_bulanan_select_admin" ON public.tagihan_bulanan;
CREATE POLICY "tagihan_bulanan_select_admin" ON public.tagihan_bulanan
    FOR SELECT USING (
        auth.role() = 'authenticated'
        AND public.is_admin_or_super_admin()
    );

-- tagihan_fee_lunas: admin/super_admin saja.
-- Badge "fee sudah dibayar" di tab Kamar sekarang hanya di-query
-- untuk admin/super_admin (lihat KetersediaanKamar.jsx).
DROP POLICY IF EXISTS "Enable read access for authenticated users" ON public.tagihan_fee_lunas;
DROP POLICY IF EXISTS "tagihan_fee_lunas_select_admin" ON public.tagihan_fee_lunas;
CREATE POLICY "tagihan_fee_lunas_select_admin" ON public.tagihan_fee_lunas
    FOR SELECT USING (
        auth.role() = 'authenticated'
        AND public.is_admin_or_super_admin()
    );

-- tagihan_fee_lunas_items: admin/super_admin saja (isi fee per transaksi).
DROP POLICY IF EXISTS "Enable read access for authenticated users" ON public.tagihan_fee_lunas_items;
DROP POLICY IF EXISTS "tagihan_fee_lunas_items_select_admin" ON public.tagihan_fee_lunas_items;
CREATE POLICY "tagihan_fee_lunas_items_select_admin" ON public.tagihan_fee_lunas_items
    FOR SELECT USING (
        auth.role() = 'authenticated'
        AND public.is_admin_or_super_admin()
    );

-- -------------------------------------------------------------
-- 2) T3 — Master data: baca authenticated, tulis admin/super_admin.
--    Policy SELECT yang sudah benar tidak diubah.
-- -------------------------------------------------------------

-- karyawan_list
DROP POLICY IF EXISTS "Enable insert for authenticated users" ON public.karyawan_list;
DROP POLICY IF EXISTS "Enable update for authenticated users" ON public.karyawan_list;
DROP POLICY IF EXISTS "Enable delete for authenticated users" ON public.karyawan_list;
DROP POLICY IF EXISTS "karyawan_list_insert_admin" ON public.karyawan_list;
DROP POLICY IF EXISTS "karyawan_list_update_admin" ON public.karyawan_list;
DROP POLICY IF EXISTS "karyawan_list_delete_admin" ON public.karyawan_list;
CREATE POLICY "karyawan_list_insert_admin" ON public.karyawan_list
    FOR INSERT WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "karyawan_list_update_admin" ON public.karyawan_list
    FOR UPDATE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    ) WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "karyawan_list_delete_admin" ON public.karyawan_list
    FOR DELETE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );

-- marketing_list
-- Catatan UI: karyawan tidak lagi bisa menambah nama marketing baru
-- dari form (FormTransaksiModern mode karyawan jadi pilih-dari-daftar);
-- admin/super_admin tetap bisa tambah/hapus seperti sebelumnya.
DROP POLICY IF EXISTS "Enable insert for authenticated users" ON public.marketing_list;
DROP POLICY IF EXISTS "Enable update for authenticated users" ON public.marketing_list;
DROP POLICY IF EXISTS "Enable delete for authenticated users" ON public.marketing_list;
DROP POLICY IF EXISTS "marketing_list_insert_admin" ON public.marketing_list;
DROP POLICY IF EXISTS "marketing_list_update_admin" ON public.marketing_list;
DROP POLICY IF EXISTS "marketing_list_delete_admin" ON public.marketing_list;
CREATE POLICY "marketing_list_insert_admin" ON public.marketing_list
    FOR INSERT WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "marketing_list_update_admin" ON public.marketing_list
    FOR UPDATE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    ) WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "marketing_list_delete_admin" ON public.marketing_list
    FOR DELETE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );

-- pengeluaran_categories
DROP POLICY IF EXISTS "pengeluaran_categories_insert_authenticated" ON public.pengeluaran_categories;
DROP POLICY IF EXISTS "pengeluaran_categories_update_authenticated" ON public.pengeluaran_categories;
DROP POLICY IF EXISTS "pengeluaran_categories_delete_authenticated" ON public.pengeluaran_categories;
DROP POLICY IF EXISTS "pengeluaran_categories_insert_admin" ON public.pengeluaran_categories;
DROP POLICY IF EXISTS "pengeluaran_categories_update_admin" ON public.pengeluaran_categories;
DROP POLICY IF EXISTS "pengeluaran_categories_delete_admin" ON public.pengeluaran_categories;
CREATE POLICY "pengeluaran_categories_insert_admin" ON public.pengeluaran_categories
    FOR INSERT WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "pengeluaran_categories_update_admin" ON public.pengeluaran_categories
    FOR UPDATE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    ) WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "pengeluaran_categories_delete_admin" ON public.pengeluaran_categories
    FOR DELETE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );

-- national_holidays
-- Sinkronisasi libur dari browser karyawan menjadi best-effort:
-- upsert-nya ditolak RLS dan diabaikan aplikasi (kalender tetap
-- tampil dari API eksternal/localStorage). Admin/super_admin yang
-- membuka kalender tetap bisa menyinkronkan ke database.
DROP POLICY IF EXISTS "Enable insert for all authenticated users" ON public.national_holidays;
DROP POLICY IF EXISTS "Enable update for all authenticated users" ON public.national_holidays;
DROP POLICY IF EXISTS "national_holidays_insert_admin" ON public.national_holidays;
DROP POLICY IF EXISTS "national_holidays_update_admin" ON public.national_holidays;
DROP POLICY IF EXISTS "national_holidays_delete_admin" ON public.national_holidays;
CREATE POLICY "national_holidays_insert_admin" ON public.national_holidays
    FOR INSERT WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "national_holidays_update_admin" ON public.national_holidays
    FOR UPDATE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    ) WITH CHECK (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );
CREATE POLICY "national_holidays_delete_admin" ON public.national_holidays
    FOR DELETE USING (
        auth.role() = 'authenticated' AND public.is_admin_or_super_admin()
    );

-- -------------------------------------------------------------
-- 3) T2 — Guard super_admin di RPC analytics SECURITY DEFINER.
--    UI analytics + ranking khusus super_admin, jadi guard-nya
--    super_admin (bukan admin).
--
--    Badan fungsi TIDAK disalin ulang dari repo (bisa drift dari
--    live): definisi live diambil dari pg_get_functiondef, lalu
--    guard bermarker disisipkan tepat sesudah BEGIN pertama.
--    Idempotent: fungsi yang sudah bermarker dilewati.
--    Fungsi yang tidak ada di live: WARNING dan dilewati, bukan gagal.
--    Rollback persis ada di supabase/manual/rls-keuangan-master-analytics.md.
-- -------------------------------------------------------------
DO $guard$
DECLARE
  v_sig text;
  v_oid oid;
  v_def text;
  v_pos int;
  v_marker constant text := '-- kr-guard-super-admin-v1';
  v_snippet constant text :=
    '  -- kr-guard-super-admin-v1' || E'\n' ||
    '  IF NOT public.is_super_admin() THEN' || E'\n' ||
    '    RAISE EXCEPTION ''Akses ditolak. Hanya Super Admin yang dapat melihat analytics.'';' || E'\n' ||
    '  END IF;' || E'\n';
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.get_occupancy_per_unit(date, date, text, integer, integer)',
    'public.get_profit_per_location(date, date, text)',
    'public.get_checkin_heatmap(date, date, text)',
    'public.get_guest_source_summary(date, date, text, integer, integer)',
    'public.get_repeat_guests(date, date, text, integer, integer)',
    'public.get_location_fullness(date, date, text)',
    'public.get_stay_duration_summary(date, date, text)',
    'public.get_daily_revenue_trend(date, date, text, integer, integer)',
    'public.get_occupancy_per_location(date, date, text)',
    'public.get_net_profit_per_location(date, date, text)',
    'public.get_expense_breakdown_summary(date, date, text)',
    'public.get_payment_method_summary(date, date, text)',
    'public.get_performance_by_shift(date, date, text)',
    'public.get_performance_by_employee(date, date, text, integer, integer)',
    'public.get_marketing_performance(date, date, text, integer, integer)',
    'public.get_underperforming_rooms(date, date, text, numeric, integer, integer)',
    'public.get_monthly_revenue_trend(date, date, text)',
    'public.get_revenue_yoy_comparison(date, date, text)',
    'public.get_outstanding_bills_summary(text)',
    'public.get_dashboard_kpis(date, date, text)',
    'public.get_marketing_ranking(date, date, integer, integer)'
  ]
  LOOP
    v_oid := to_regprocedure(v_sig);
    IF v_oid IS NULL THEN
      RAISE WARNING 'RPC % tidak ditemukan di database, dilewati.', v_sig;
      CONTINUE;
    END IF;

    v_def := pg_get_functiondef(v_oid);
    IF position(v_marker in v_def) > 0 THEN
      CONTINUE;
    END IF;

    v_pos := position(E'\nBEGIN\n' in v_def);
    IF v_pos = 0 THEN
      RAISE EXCEPTION 'Tidak menemukan BEGIN utama di %, migration dibatalkan.', v_sig;
    END IF;

    -- substr(..., 1, v_pos + 6) = sampai newline sesudah BEGIN.
    EXECUTE substr(v_def, 1, v_pos + 6) || v_snippet || substr(v_def, v_pos + 7);
  END LOOP;
END
$guard$;

COMMIT;
