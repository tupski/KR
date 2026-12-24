-- =============================================================
-- MIGRATION: Log aktivitas per perangkat (fase 2)
-- Semua karyawan memakai satu akun bersama, jadi identitas di log
-- adalah perangkat: device_id persisten + nama perangkat manual +
-- info HP otomatis + IP address dari header request.
-- Idempotent: aman dijalankan lebih dari sekali.
-- Urutan aman: kode aplikasi boleh merge duluan (ada fallback ke
-- RPC lama); setelah SQL ini dijalankan, kolom perangkat + IP aktif
-- otomatis tanpa deploy ulang.
-- =============================================================

ALTER TABLE public.activity_logs
  ADD COLUMN IF NOT EXISTS device_id   text,
  ADD COLUMN IF NOT EXISTS device_name text,
  ADD COLUMN IF NOT EXISTS device_info jsonb,
  ADD COLUMN IF NOT EXISTS ip_address  text;

CREATE INDEX IF NOT EXISTS idx_activity_logs_device_created
  ON public.activity_logs (device_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_action_created
  ON public.activity_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_created_desc
  ON public.activity_logs (created_at DESC);

-- RPC versi baru. Versi lama 3 parameter sengaja dipertahankan sebagai
-- fallback untuk client lama; PostgREST membedakan dari nama parameter.
CREATE OR REPLACE FUNCTION public.log_activity(
    p_action      text,
    p_details     text DEFAULT NULL,
    p_metadata    jsonb DEFAULT '{}'::jsonb,
    p_device_id   text DEFAULT NULL,
    p_device_name text DEFAULT NULL,
    p_device_info jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user_name text;
    v_role text;
    v_ip text;
    v_headers jsonb;
BEGIN
    SELECT full_name, role
    INTO v_user_name, v_role
    FROM public.user_profiles
    WHERE id = auth.uid();

    -- IP dari header PostgREST (x-forwarded-for: "ip-client, ip-proxy, ...").
    -- Aman bila header tidak ada (mis. dipanggil dari SQL Editor).
    BEGIN
        v_headers := current_setting('request.headers', true)::jsonb;
        v_ip := split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1);
        v_ip := nullif(btrim(v_ip), '');
        IF v_ip IS NULL THEN
            v_ip := nullif(btrim(coalesce(v_headers ->> 'x-real-ip', '')), '');
        END IF;
    EXCEPTION WHEN OTHERS THEN
        v_ip := NULL;
    END;

    INSERT INTO public.activity_logs
        (user_id, user_name, role, action, details, metadata,
         device_id, device_name, device_info, ip_address)
    VALUES
        (auth.uid(), v_user_name, v_role, p_action, p_details,
         coalesce(p_metadata, '{}'::jsonb),
         p_device_id, p_device_name, p_device_info, v_ip);
END;
$$;

GRANT EXECUTE ON FUNCTION public.log_activity(text, text, jsonb, text, text, jsonb)
  TO authenticated;

-- RLS baca tetap seperti semula (admin/super_admin); tidak diubah di sini.
