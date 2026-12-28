# RLS Keuangan, Master Data, dan Guard RPC Analytics

Temuan audit keamanan 2026-12-29 **T1, T2, T3**. File SQL:
`supabase/migrations/20261229020000_rls_keuangan_master_analytics.sql`.

Bahasa bayinya: selama ini siapa pun yang sudah login bisa membaca data
keuangan dan mengubah daftar master lewat API langsung, walaupun menunya
disembunyikan di aplikasi. Migration ini memasang pagarnya di database,
bukan cuma di tampilan.

## Apa yang berubah

| Tabel / RPC | Sebelum | Sesudah |
|---|---|---|
| `pengeluaran` SELECT | semua login | pemilik baris atau admin/super_admin |
| `requests` SELECT | semua login | pemilik baris atau admin/super_admin |
| `tagihan_bulanan` SELECT | semua login | admin/super_admin |
| `tagihan_fee_lunas` + `tagihan_fee_lunas_items` SELECT | semua login | admin/super_admin |
| `karyawan_list`, `marketing_list`, `pengeluaran_categories`, `national_holidays` tulis | semua login | admin/super_admin (baca tetap semua login) |
| 21 RPC analytics + ranking (`SECURITY DEFINER`) | semua login | hanya super_admin, dicek di dalam fungsi |

Perubahan UI pendamping (sudah di PR yang sama, aman merge duluan):

- Tab Kamar: badge "fee sudah dibayar" hanya di-query untuk
  admin/super_admin; karyawan tidak lagi meminta data fee.
- Form transaksi mode karyawan: nama marketing dipilih dari daftar,
  tidak bisa menambah nama baru (minta admin menambahkan). Mode
  admin/super_admin tidak berubah.

Yang **sengaja belum** diubah: SELECT `transactions`. Tab Kamar dan
deteksi kamar terisi di form membaca transaksi aktif milik user lain;
mempersempitnya sekarang berisiko kamar terlihat kosong padahal terisi
(double-booking). Itu tahap berikutnya sesudah ada jalur okupansi
khusus berkolom minimal. Selama itu, karyawan yang login masih bisa
membaca transaksi lewat API langsung — batasan ini dicatat jujur, bukan
dianggap beres.

## Urutan menjalankan (manual, oleh user)

1. Merge PR ini (kode UI aman jalan sebelum SQL).
2. Buat backup **Lengkap** dari menu Backup & Restore, pastikan selesai.
3. Jalankan query verifikasi "sebelum" di bawah, simpan hasilnya.
4. Di jam sepi, jalankan isi file migration sekali di Supabase SQL
   Editor (project production Sydney). File idempotent, aman diulang.
5. Jalankan query verifikasi "sesudah".
6. Uji login tiga role:
   - **Karyawan**: Input transaksi, tab Kamar (status terisi/tersedia
     benar), buat + lihat request sendiri, kalender libur tampil.
     Nama marketing hanya bisa dipilih dari daftar.
   - **Admin**: tab Keuangan (pengeluaran, tagihan unit, tagihan fee),
     tambah/hapus nama marketing & karyawan, kategori pengeluaran.
   - **Super Admin**: analytics + ranking tampil normal.
7. Bila ada yang terkunci, jalankan rollback di bawah (tidak perlu
   restore backup).

## Query verifikasi sebelum (read-only)

```sql
-- Policy yang sekarang terpasang di tabel terkait
SELECT tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('pengeluaran','requests','tagihan_bulanan',
    'tagihan_fee_lunas','tagihan_fee_lunas_items','karyawan_list',
    'marketing_list','pengeluaran_categories','national_holidays')
ORDER BY tablename, cmd, policyname;

-- RPC analytics yang ada di live
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args,
       p.prosecdef AS security_definer
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname LIKE 'get\_%'
ORDER BY p.proname;
```

## Query verifikasi sesudah (read-only)

```sql
-- 1) Tidak boleh ada lagi policy SELECT longgar di tabel keuangan.
--    Hasil yang diharapkan: 0 baris.
SELECT tablename, policyname
FROM pg_policies
WHERE schemaname = 'public'
  AND policyname = 'Enable read access for authenticated users'
  AND tablename IN ('pengeluaran','requests','tagihan_bulanan',
    'tagihan_fee_lunas','tagihan_fee_lunas_items');

-- 2) Policy baru terpasang (diharapkan 5 SELECT keuangan +
--    12 tulis master = 17 baris).
SELECT tablename, policyname, cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND (policyname LIKE '%_select_owner_or_admin'
    OR policyname LIKE '%_select_admin'
    OR policyname LIKE '%_insert_admin'
    OR policyname LIKE '%_update_admin'
    OR policyname LIKE '%_delete_admin')
ORDER BY tablename, cmd;

-- 3) Guard analytics terpasang. Diharapkan: semua RPC analytics yang
--    ada di live bernilai true (maksimal 21).
SELECT p.proname,
       position('-- kr-guard-super-admin-v1' in pg_get_functiondef(p.oid)) > 0
         AS ada_guard
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('get_occupancy_per_unit','get_profit_per_location',
    'get_checkin_heatmap','get_guest_source_summary','get_repeat_guests',
    'get_location_fullness','get_stay_duration_summary',
    'get_daily_revenue_trend','get_occupancy_per_location',
    'get_net_profit_per_location','get_expense_breakdown_summary',
    'get_payment_method_summary','get_performance_by_shift',
    'get_performance_by_employee','get_marketing_performance',
    'get_underperforming_rooms','get_monthly_revenue_trend',
    'get_revenue_yoy_comparison','get_outstanding_bills_summary',
    'get_dashboard_kpis','get_marketing_ranking')
ORDER BY p.proname;
```

Uji negatif (opsional, dengan akun karyawan sungguhan lewat aplikasi/API):
membaca `tagihan_fee_lunas` harus menghasilkan 0 baris, menambah nama
`marketing_list` harus ditolak RLS, memanggil RPC analytics harus error
"Akses ditolak. Hanya Super Admin yang dapat melihat analytics."

## Rollback persis

Mengembalikan policy longgar lama dan melepas guard analytics. Jalankan
di SQL Editor; tidak menghapus data apa pun.

```sql
BEGIN;

-- SELECT keuangan kembali longgar
DROP POLICY IF EXISTS "pengeluaran_select_owner_or_admin" ON public.pengeluaran;
CREATE POLICY "Enable read access for authenticated users" ON public.pengeluaran
    FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "requests_select_owner_or_admin" ON public.requests;
CREATE POLICY "Enable read access for authenticated users" ON public.requests
    FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "tagihan_bulanan_select_admin" ON public.tagihan_bulanan;
CREATE POLICY "Enable read access for authenticated users" ON public.tagihan_bulanan
    FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "tagihan_fee_lunas_select_admin" ON public.tagihan_fee_lunas;
CREATE POLICY "Enable read access for authenticated users" ON public.tagihan_fee_lunas
    FOR SELECT USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "tagihan_fee_lunas_items_select_admin" ON public.tagihan_fee_lunas_items;
CREATE POLICY "Enable read access for authenticated users" ON public.tagihan_fee_lunas_items
    FOR SELECT USING (auth.role() = 'authenticated');

-- Tulis master kembali longgar
DROP POLICY IF EXISTS "karyawan_list_insert_admin" ON public.karyawan_list;
DROP POLICY IF EXISTS "karyawan_list_update_admin" ON public.karyawan_list;
DROP POLICY IF EXISTS "karyawan_list_delete_admin" ON public.karyawan_list;
CREATE POLICY "Enable insert for authenticated users" ON public.karyawan_list
    FOR INSERT WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Enable update for authenticated users" ON public.karyawan_list
    FOR UPDATE USING (auth.role() = 'authenticated');
CREATE POLICY "Enable delete for authenticated users" ON public.karyawan_list
    FOR DELETE USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "marketing_list_insert_admin" ON public.marketing_list;
DROP POLICY IF EXISTS "marketing_list_update_admin" ON public.marketing_list;
DROP POLICY IF EXISTS "marketing_list_delete_admin" ON public.marketing_list;
CREATE POLICY "Enable insert for authenticated users" ON public.marketing_list
    FOR INSERT WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Enable update for authenticated users" ON public.marketing_list
    FOR UPDATE USING (auth.role() = 'authenticated');
CREATE POLICY "Enable delete for authenticated users" ON public.marketing_list
    FOR DELETE USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "pengeluaran_categories_insert_admin" ON public.pengeluaran_categories;
DROP POLICY IF EXISTS "pengeluaran_categories_update_admin" ON public.pengeluaran_categories;
DROP POLICY IF EXISTS "pengeluaran_categories_delete_admin" ON public.pengeluaran_categories;
CREATE POLICY "pengeluaran_categories_insert_authenticated" ON public.pengeluaran_categories
    FOR INSERT WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "pengeluaran_categories_update_authenticated" ON public.pengeluaran_categories
    FOR UPDATE USING (auth.role() = 'authenticated');
CREATE POLICY "pengeluaran_categories_delete_authenticated" ON public.pengeluaran_categories
    FOR DELETE USING (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "national_holidays_insert_admin" ON public.national_holidays;
DROP POLICY IF EXISTS "national_holidays_update_admin" ON public.national_holidays;
DROP POLICY IF EXISTS "national_holidays_delete_admin" ON public.national_holidays;
CREATE POLICY "Enable insert for all authenticated users" ON public.national_holidays
    FOR INSERT WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Enable update for all authenticated users" ON public.national_holidays
    FOR UPDATE USING (auth.role() = 'authenticated')
    WITH CHECK (auth.role() = 'authenticated');

-- Lepas guard analytics (snippet yang persis disisipkan migration)
DO $rollback$
DECLARE
  v_sig text;
  v_oid oid;
  v_def text;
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
      CONTINUE;
    END IF;
    v_def := pg_get_functiondef(v_oid);
    IF position(v_snippet in v_def) > 0 THEN
      EXECUTE replace(v_def, v_snippet, '');
    END IF;
  END LOOP;
END
$rollback$;

COMMIT;
```

Helper `is_admin_or_super_admin()` boleh ditinggal setelah rollback
(tidak dipakai policy lama, tidak berbahaya).
