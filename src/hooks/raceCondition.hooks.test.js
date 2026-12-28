/**
 * Test race condition hook bersama: request baru selesai dulu, request
 * lama selesai belakangan — data/loading/error harus tetap punya
 * request baru.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePaginatedQuery } from './usePaginatedQuery';
import { useRpcQuery, clearRpcCache } from './useRpcQuery';
import { useCategorySummary } from './useCategorySummary';
import { useLatestRequest, useDebouncedValue } from './useLatestRequest';

vi.mock('@/lib/customSupabaseClient', () => ({
  supabase: {
    rpc: vi.fn(),
    from: vi.fn(),
  },
}));

import { supabase } from '@/lib/customSupabaseClient';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flush = async () => {
  await act(async () => {});
};

beforeEach(() => {
  vi.clearAllMocks();
  clearRpcCache();
});

describe('useLatestRequest', () => {
  it('hanya token terakhir yang latest; invalidate membatalkan token lama', () => {
    const { result } = renderHook(() => useLatestRequest());
    const first = result.current.begin();
    const second = result.current.begin();
    expect(result.current.isLatest(first)).toBe(false);
    expect(result.current.isLatest(second)).toBe(true);
    act(() => result.current.invalidate());
    expect(result.current.isLatest(second)).toBe(false);
  });

  it('useDebouncedValue mengikuti nilai setelah jeda', async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(
        ({ value }) => useDebouncedValue(value, 400),
        { initialProps: { value: '2026-11-01' } }
      );
      rerender({ value: '2026-11-02' });
      expect(result.current).toBe('2026-11-01');
      act(() => vi.advanceTimersByTime(399));
      expect(result.current).toBe('2026-11-01');
      act(() => vi.advanceTimersByTime(1));
      expect(result.current).toBe('2026-11-02');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('usePaginatedQuery — race filter', () => {
  it('hasil/error request lama tidak menimpa filter baru', async () => {
    const requests = [];
    supabase.from.mockImplementation(() => {
      const d = deferred();
      requests.push(d);
      const builder = {};
      ['select', 'order', 'eq', 'gte', 'lte', 'is', 'not', 'range'].forEach(
        (method) => {
          builder[method] = vi.fn(() => builder);
        }
      );
      builder.then = (onFulfilled, onRejected) =>
        d.promise.then(onFulfilled, onRejected);
      return builder;
    });

    const filtersA = { tanggal_from: { op: 'gte', value: '2026-11-01', column: 'tanggal' } };
    const filtersB = { tanggal_from: { op: 'gte', value: '2026-12-01', column: 'tanggal' } };
    const { result, rerender } = renderHook(
      ({ filters }) =>
        usePaginatedQuery({
          table: 'pengeluaran',
          orderBy: 'tanggal',
          filters,
        }),
      { initialProps: { filters: filtersA } }
    );
    expect(requests).toHaveLength(1);

    rerender({ filters: filtersB });
    // Reset halaman memicu fetch filter baru.
    expect(requests.length).toBeGreaterThanOrEqual(2);
    const latest = requests[requests.length - 1];

    await act(async () => {
      latest.resolve({ data: [{ id: 'baru' }], count: 1, error: null });
    });
    expect(result.current.data).toEqual([{ id: 'baru' }]);
    expect(result.current.isLoading).toBe(false);

    // Request lama selesai belakangan dengan error: tidak boleh menimpa.
    await act(async () => {
      requests[0].resolve({ data: null, count: null, error: { message: 'lama' } });
    });
    await flush();
    expect(result.current.data).toEqual([{ id: 'baru' }]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });
});

describe('useCategorySummary — race filter', () => {
  it('ringkasan lama tidak menimpa ringkasan filter baru', async () => {
    const requests = [];
    supabase.rpc.mockImplementation(() => {
      const d = deferred();
      requests.push(d);
      return d.promise;
    });

    const { result, rerender } = renderHook(
      ({ startDate }) => useCategorySummary({ startDate, endDate: '2026-11-30' }),
      { initialProps: { startDate: '2026-11-01' } }
    );
    rerender({ startDate: '2026-12-01' });
    expect(requests).toHaveLength(2);

    await act(async () => {
      requests[1].resolve({ data: [{ category: 'baru', total_amount: 2 }], error: null });
    });
    expect(result.current.data).toEqual([{ category: 'baru', total_amount: 2 }]);
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      requests[0].resolve({ data: [{ category: 'lama', total_amount: 1 }], error: null });
    });
    expect(result.current.data).toEqual([{ category: 'baru', total_amount: 2 }]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });
});

describe('useRpcQuery — race filter dan refetch cache', () => {
  it('hasil request lama tidak menimpa filter baru', async () => {
    const requests = [];
    supabase.rpc.mockImplementation(() => {
      const d = deferred();
      requests.push(d);
      return d.promise;
    });

    const { result, rerender } = renderHook(
      ({ params }) => useRpcQuery({ rpcName: 'test_rpc', params, paginated: false }),
      { initialProps: { params: { p_location: 'A' } } }
    );
    rerender({ params: { p_location: 'B' } });
    expect(requests).toHaveLength(2);

    await act(async () => {
      requests[1].resolve({ data: [{ id: 'baru', total_count: 1 }], error: null });
    });
    expect(result.current.data).toEqual([{ id: 'baru', total_count: 1 }]);

    await act(async () => {
      requests[0].resolve({ data: null, error: { message: 'lama' } });
    });
    expect(result.current.data).toEqual([{ id: 'baru', total_count: 1 }]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it('refetch latar cache lama tidak menimpa filter baru', async () => {
    const requests = [];
    supabase.rpc.mockImplementation(() => {
      const d = deferred();
      requests.push(d);
      return d.promise;
    });
    const options = { rpcName: 'test_rpc', paginated: false, staleTimeMs: 0, ttlMs: 60000 };

    // Isi cache untuk filter A.
    const first = renderHook(() => useRpcQuery({ ...options, params: { p_location: 'A' } }));
    await act(async () => {
      requests[0].resolve({ data: [{ id: 'A-cache', total_count: 1 }], error: null });
    });
    first.unmount();

    // Mount lagi filter A: cache tampil + refetch latar berjalan.
    const { result, rerender } = renderHook(
      ({ params }) => useRpcQuery({ ...options, params }),
      { initialProps: { params: { p_location: 'A' } } }
    );
    expect(result.current.data).toEqual([{ id: 'A-cache', total_count: 1 }]);
    expect(requests).toHaveLength(2);

    // User pindah ke filter B sebelum refetch latar A selesai.
    rerender({ params: { p_location: 'B' } });
    expect(requests).toHaveLength(3);
    await act(async () => {
      requests[2].resolve({ data: [{ id: 'B', total_count: 1 }], error: null });
    });
    expect(result.current.data).toEqual([{ id: 'B', total_count: 1 }]);

    await act(async () => {
      requests[1].resolve({ data: [{ id: 'A-refetch', total_count: 1 }], error: null });
    });
    expect(result.current.data).toEqual([{ id: 'B', total_count: 1 }]);
    expect(result.current.isRefetching).toBe(false);
  });
});
