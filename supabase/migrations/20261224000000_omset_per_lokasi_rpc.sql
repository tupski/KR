-- RPC agregasi omset per lokasi untuk OmsetChart.jsx (egress optimization).
-- SECURITY INVOKER agar tetap mengikuti RLS user pemanggil.
CREATE OR REPLACE FUNCTION public.get_omset_per_lokasi(
  p_from_ts TIMESTAMPTZ,
  p_to_ts   TIMESTAMPTZ
)
RETURNS TABLE (
  apartment_location TEXT,
  total_omset        NUMERIC
)
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    t.apartment_location,
    COALESCE(SUM(COALESCE(t.cash_amount, 0) + COALESCE(t.transfer_amount, 0)), 0)::NUMERIC
  FROM public.transactions t
  WHERE t.checkin_at >= p_from_ts
    AND t.checkin_at < p_to_ts
    AND t.apartment_location IS NOT NULL
  GROUP BY t.apartment_location;
$$;
