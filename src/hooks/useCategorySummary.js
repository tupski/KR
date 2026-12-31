import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/customSupabaseClient';
import { useLatestRequest } from '@/hooks/useLatestRequest';

/**
 * Hook untuk mengambil ringkasan kategori pengeluaran via Supabase RPC.
 * Memanggil RPC `get_category_summary` dengan parameter filter.
 *
 * @param {Object} options
 * @param {string} [options.lokasi] - Filter lokasi apartemen
 * @param {string} [options.kamar] - Filter nomor kamar
 * @param {string} [options.startDate] - Filter tanggal mulai (format: YYYY-MM-DD)
 * @param {string} [options.endDate] - Filter tanggal akhir (format: YYYY-MM-DD)
 * @param {string} [options.search] - Kata kunci pencarian (nama/keterangan/kategori/lokasi/unit/nominal)
 * @param {boolean} [options.enabled=true] - Apakah hook aktif melakukan fetch
 * @returns {{ data: Array, isLoading: boolean, error: string|null, refresh: () => void }}
 */
export function useCategorySummary(options = {}) {
  const { lokasi, kamar, startDate, endDate, search, enabled = true } = options;

  const [data, setData] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  const latestRequest = useLatestRequest();

  const fetchCategorySummary = useCallback(async () => {
    if (!enabled) {
      latestRequest.invalidate();
      return;
    }
    const requestToken = latestRequest.begin();

    setIsLoading(true);
    setError(null);

    const params = {
      p_lokasi: lokasi || null,
      p_kamar: kamar || null,
      p_start_date: startDate || null,
      p_end_date: endDate || null,
      // p_search hanya dikirim saat ada kata kunci, supaya ringkasan tanpa
      // pencarian tetap jalan sebelum migration pencarian dijalankan.
      ...(search ? { p_search: search } : {}),
    };

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      'get_category_summary',
      params
    );

    if (!latestRequest.isLatest(requestToken)) return;

    if (rpcError) {
      setError('Gagal memuat ringkasan kategori. Silakan coba lagi.');
      // Retain previous data on error (no setData call)
    } else {
      setData(rpcData || []);
    }

    setIsLoading(false);
  }, [lokasi, kamar, startDate, endDate, search, enabled, latestRequest]);

  // Auto-refresh when filter parameters change
  useEffect(() => {
    fetchCategorySummary();
  }, [fetchCategorySummary]);

  const refresh = useCallback(() => {
    fetchCategorySummary();
  }, [fetchCategorySummary]);

  return { data, isLoading, error, refresh };
}

export default useCategorySummary;
