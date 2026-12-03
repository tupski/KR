-- Tabel cache libur nasional Indonesia (disinkronkan maksimal 2 tahun, update per 1 tahun)
CREATE TABLE IF NOT EXISTS public.national_holidays (
    year INTEGER PRIMARY KEY,
    holidays JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.national_holidays ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable read for all authenticated users" ON public.national_holidays;
DROP POLICY IF EXISTS "Enable insert for all authenticated users" ON public.national_holidays;
DROP POLICY IF EXISTS "Enable update for all authenticated users" ON public.national_holidays;

CREATE POLICY "Enable read for all authenticated users"
    ON public.national_holidays
    FOR SELECT
    USING (auth.role() = 'authenticated');

CREATE POLICY "Enable insert for all authenticated users"
    ON public.national_holidays
    FOR INSERT
    WITH CHECK (auth.role() = 'authenticated');

CREATE POLICY "Enable update for all authenticated users"
    ON public.national_holidays
    FOR UPDATE
    USING (auth.role() = 'authenticated')
    WITH CHECK (auth.role() = 'authenticated');
