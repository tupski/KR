-- =============================================================
-- MIGRATION: Egress Optimization RPCs & Supporting Indexes
-- 1. Index pada transactions(checkin_at), partial index created_at
--    untuk checkin_at IS NULL, dan pengeluaran(tanggal).
-- 2. RPC get_monthly_finance_summary(p_year_month) untuk 3 card
--    ringkasan bulanan di HalamanTagihan.jsx.
-- 3. RPC get_dashboard_pemasukan_stats(...) untuk 4 card ringkasan
--    filter di DashboardPemasukan.jsx (menggantikan statsQuery 5000 rows).
-- Keamanan: SECURITY INVOKER agar tetap mengikuti RLS user pemanggil.
-- =============================================================

-- 1. Indexes
CREATE INDEX IF NOT EXISTS idx_transactions_checkin_at
  ON public.transactions (checkin_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_created_at_null_checkin
  ON public.transactions (created_at DESC)
  WHERE checkin_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_pengeluaran_tanggal
  ON public.pengeluaran (tanggal);

-- 2. RPC: get_monthly_finance_summary
CREATE OR REPLACE FUNCTION public.get_monthly_finance_summary(
  p_year_month TEXT DEFAULT NULL
)
RETURNS TABLE (
  total_pendapatan  NUMERIC,
  total_pengeluaran NUMERIC,
  keuntungan_bersih NUMERIC
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_month_str          TEXT;
  v_start_date         DATE;
  v_end_date_exclusive DATE;
  v_start_ts           TIMESTAMPTZ;
  v_end_ts_exclusive   TIMESTAMPTZ;
  v_pendapatan         NUMERIC := 0;
  v_pengeluaran        NUMERIC := 0;
BEGIN
  v_month_str := NULLIF(pg_catalog.btrim(COALESCE(p_year_month, '')), '');
  IF v_month_str IS NULL THEN
    v_month_str := pg_catalog.to_char(pg_catalog.timezone('Asia/Jakarta', pg_catalog.now()), 'YYYY-MM');
  END IF;

  IF v_month_str !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'Format bulan harus YYYY-MM dengan bulan 01-12, diterima: %', v_month_str;
  END IF;

  v_start_date := pg_catalog.to_date(v_month_str || '-01', 'YYYY-MM-DD');
  IF v_start_date IS NULL OR pg_catalog.to_char(v_start_date, 'YYYY-MM') <> v_month_str THEN
    RAISE EXCEPTION 'Tanggal bulan tidak valid: %', v_month_str;
  END IF;

  v_end_date_exclusive := (v_start_date + INTERVAL '1 month')::DATE;
  v_start_ts := (v_start_date::TIMESTAMP AT TIME ZONE 'Asia/Jakarta');
  v_end_ts_exclusive := (v_end_date_exclusive::TIMESTAMP AT TIME ZONE 'Asia/Jakarta');

  SELECT
    COALESCE(SUM(COALESCE(t.cash_amount, 0) + COALESCE(t.transfer_amount, 0)), 0)::NUMERIC
  INTO v_pendapatan
  FROM public.transactions t
  WHERE (
    (t.checkin_at >= v_start_ts AND t.checkin_at < v_end_ts_exclusive)
    OR
    (t.checkin_at IS NULL AND t.created_at >= v_start_ts AND t.created_at < v_end_ts_exclusive)
  );

  SELECT
    COALESCE(SUM(COALESCE(p.jumlah, 0)), 0)::NUMERIC
  INTO v_pengeluaran
  FROM public.pengeluaran p
  WHERE p.tanggal >= v_start_date
    AND p.tanggal < v_end_date_exclusive;

  total_pendapatan := v_pendapatan;
  total_pengeluaran := v_pengeluaran;
  keuntungan_bersih := v_pendapatan - v_pengeluaran;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.get_monthly_finance_summary(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_monthly_finance_summary(TEXT) TO authenticated;

-- 3. RPC: get_dashboard_pemasukan_stats
CREATE OR REPLACE FUNCTION public.get_dashboard_pemasukan_stats(
  p_from_ts        TIMESTAMPTZ,
  p_to_ts          TIMESTAMPTZ,
  p_lokasi         TEXT DEFAULT NULL,
  p_shift          TEXT DEFAULT NULL,
  p_keyword        TEXT DEFAULT NULL,
  p_today_start_ts TIMESTAMPTZ DEFAULT NULL,
  p_today_end_ts   TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  tunai              NUMERIC,
  transfer           NUMERIC,
  total              NUMERIC,
  jumlah_transaksi   BIGINT,
  transaksi_hari_ini BIGINT
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_lokasi      TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_lokasi, '')), '');
  v_shift       TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_shift, '')), '');
  v_kw          TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_keyword, '')), '');
  v_today_start TIMESTAMPTZ;
  v_today_end   TIMESTAMPTZ;
BEGIN
  IF p_from_ts IS NULL OR p_to_ts IS NULL THEN
    RAISE EXCEPTION 'p_from_ts dan p_to_ts tidak boleh NULL';
  END IF;

  IF p_to_ts <= p_from_ts THEN
    RAISE EXCEPTION 'p_to_ts (%) harus lebih besar dari p_from_ts (%)', p_to_ts, p_from_ts;
  END IF;

  IF p_today_start_ts IS NOT NULL AND p_today_end_ts IS NOT NULL THEN
    IF p_today_end_ts <= p_today_start_ts THEN
      RAISE EXCEPTION 'p_today_end_ts (%) harus lebih besar dari p_today_start_ts (%)', p_today_end_ts, p_today_start_ts;
    END IF;
    v_today_start := p_today_start_ts;
    v_today_end := p_today_end_ts;
  ELSE
    v_today_start := pg_catalog.date_trunc('day', pg_catalog.timezone('Asia/Jakarta', pg_catalog.now())) AT TIME ZONE 'Asia/Jakarta';
    v_today_end := v_today_start + INTERVAL '1 day';
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(SUM(COALESCE(t.cash_amount, 0)), 0)::NUMERIC AS tunai,
    COALESCE(SUM(COALESCE(t.transfer_amount, 0)), 0)::NUMERIC AS transfer,
    COALESCE(SUM(COALESCE(t.cash_amount, 0) + COALESCE(t.transfer_amount, 0)), 0)::NUMERIC AS total,
    COUNT(*)::BIGINT AS jumlah_transaksi,
    COUNT(*) FILTER (
      WHERE COALESCE(t.checkin_at, t.created_at) >= v_today_start
        AND COALESCE(t.checkin_at, t.created_at) < v_today_end
    )::BIGINT AS transaksi_hari_ini
  FROM public.transactions t
  WHERE (
    (t.checkin_at >= p_from_ts AND t.checkin_at < p_to_ts)
    OR
    (t.checkin_at IS NULL AND t.created_at >= p_from_ts AND t.created_at < p_to_ts)
  )
    AND (v_lokasi IS NULL OR v_lokasi = 'semua' OR t.apartment_location = v_lokasi)
    AND (v_shift IS NULL OR v_shift = 'semua' OR t.shift = v_shift)
    AND (
      v_kw IS NULL
      OR t.customer_name ILIKE '%' || v_kw || '%'
      OR t.marketing_name ILIKE '%' || v_kw || '%'
      OR t.input_by ILIKE '%' || v_kw || '%'
      OR t.apartment_location ILIKE '%' || v_kw || '%'
      OR t.room_number ILIKE '%' || v_kw || '%'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_dashboard_pemasukan_stats(TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_dashboard_pemasukan_stats(TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;
