-- Migration: tambah parameter pencarian ke RPC get_category_summary
--
-- Dipakai fitur pencarian Pengeluaran: ringkasan kategori + total harus
-- ikut tersaring kata kunci yang sama dengan daftar pengeluaran, supaya
-- angka ringkasan konsisten dengan daftar yang tampil.
--
-- Kata kunci (p_search) dicocokkan ke nama_pengeluaran, keterangan,
-- category, apartment_location, dan room_number (substring, tidak peka
-- huruf besar/kecil). Kata kunci angka (mis. '63500' atau '63.500') juga
-- dicocokkan persis ke jumlah, titik pemisah ribuan diabaikan.
--
-- PENTING urutan deploy: jalankan SQL ini di Supabase SEBELUM merge/deploy
-- frontend pencarian. Frontend lama tetap jalan sesudah SQL ini karena
-- p_search punya DEFAULT NULL. Sebaliknya, frontend baru yang mengirim
-- p_search akan error di ringkasan bila SQL ini belum dijalankan
-- (daftar pengeluaran tetap bisa dicari, itu query tabel biasa).
--
-- Drop dulu versi 4 parameter supaya tidak ambigu dengan versi baru
-- (panggilan 4 parameter bernama cocok ke dua-duanya bila dua-duanya ada).

DROP FUNCTION IF EXISTS public.get_category_summary(text, text, date, date);

CREATE OR REPLACE FUNCTION public.get_category_summary(
  p_lokasi TEXT DEFAULT NULL,
  p_kamar TEXT DEFAULT NULL,
  p_start_date DATE DEFAULT NULL,
  p_end_date DATE DEFAULT NULL,
  p_search TEXT DEFAULT NULL
)
RETURNS TABLE (
  category TEXT,
  raw_category TEXT,
  total_amount NUMERIC,
  transaction_count BIGINT
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    COALESCE(NULLIF(TRIM(p.category), ''), 'Lainnya') AS category,
    p.category AS raw_category,
    SUM(p.jumlah) AS total_amount,
    COUNT(*) AS transaction_count
  FROM public.pengeluaran p
  WHERE
    (p_lokasi IS NULL OR p.apartment_location = p_lokasi)
    AND (p_kamar IS NULL OR p.room_number = p_kamar)
    AND (p_start_date IS NULL OR p.tanggal >= p_start_date)
    AND (p_end_date IS NULL OR p.tanggal <= p_end_date)
    AND (
      p_search IS NULL
      OR BTRIM(p_search) = ''
      OR POSITION(LOWER(BTRIM(p_search)) IN LOWER(COALESCE(p.nama_pengeluaran, ''))) > 0
      OR POSITION(LOWER(BTRIM(p_search)) IN LOWER(COALESCE(p.keterangan, ''))) > 0
      OR POSITION(LOWER(BTRIM(p_search)) IN LOWER(COALESCE(p.category, ''))) > 0
      OR POSITION(LOWER(BTRIM(p_search)) IN LOWER(COALESCE(p.apartment_location, ''))) > 0
      OR POSITION(LOWER(BTRIM(p_search)) IN LOWER(COALESCE(p.room_number, ''))) > 0
      OR (
        BTRIM(p_search) ~ '^[0-9][0-9. ]*$'
        AND p.jumlah = REPLACE(REPLACE(BTRIM(p_search), '.', ''), ' ', '')::NUMERIC
      )
    )
  GROUP BY COALESCE(NULLIF(TRIM(p.category), ''), 'Lainnya'), p.category
  ORDER BY total_amount DESC;
$$;

COMMENT ON FUNCTION public.get_category_summary(text, text, date, date, text) IS
  'Ringkasan kategori pengeluaran; p_search menyaring nama/keterangan/kategori/lokasi/unit/nominal sama seperti daftar Pengeluaran.';
