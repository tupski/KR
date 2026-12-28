import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Penjaga urutan request async.
 *
 * Setiap fetch memanggil `begin()` untuk mendapat token. Hanya token
 * terakhir yang boleh mengubah state; hasil request lama yang selesai
 * belakangan dibuang. Ini meniru pola flag `cancelled/active` yang sudah
 * dipakai RankingMarketing dan KalenderLibur, tanpa membatalkan request
 * di jaringan (AbortController adalah tahap terpisah).
 */
export function useLatestRequest() {
  const latestTokenRef = useRef(0);

  const begin = useCallback(() => {
    latestTokenRef.current += 1;
    return latestTokenRef.current;
  }, []);

  const isLatest = useCallback(
    (token) => token === latestTokenRef.current,
    []
  );

  const invalidate = useCallback(() => {
    latestTokenRef.current += 1;
  }, []);

  // Hasil request yang masih jalan saat komponen ditutup tidak boleh
  // mengubah state lagi.
  useEffect(() => invalidate, [invalidate]);

  // Identitas stabil: aman dipakai sebagai dependensi useCallback/useEffect.
  return useMemo(
    () => ({ begin, isLatest, invalidate }),
    [begin, isLatest, invalidate]
  );
}

/**
 * Nilai yang mengikuti `value` setelah jeda singkat. Dipakai untuk pemicu
 * tanggal supaya mengubah tanggal mulai lalu tanggal selesai tidak
 * menembakkan fetch untuk rentang antara yang belum final.
 */
export function useDebouncedValue(value, delayMs = 400) {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedValue(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debouncedValue;
}

export default useLatestRequest;
