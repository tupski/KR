import { describe, expect, it } from 'vitest';
import { fetchAllPages, getRoomReportRange } from './roomReport';

describe('getRoomReportRange', () => {
  it('rentang 2026-11-01..2026-12-01 memakai batas 00:00 Asia/Jakarta', () => {
    const range = getRoomReportRange({
      filterType: 'rentang',
      startDate: '2026-11-01',
      endDate: '2026-12-01',
    });
    // 00:00 WIB = 17:00 UTC hari sebelumnya; akhir eksklusif 2 Des 00:00 WIB.
    expect(range.fromIso).toBe('2026-10-31T17:00:00.000Z');
    expect(range.toIso).toBe('2026-12-01T17:00:00.000Z');
    // Tanggal pengeluaran persis tanggal lokal, tidak mundur sehari.
    expect(range.fromDateOnly).toBe('2026-11-01');
    expect(range.toDateOnly).toBe('2026-12-01');
  });

  it('harian satu hari tidak menarik pengeluaran hari sebelumnya', () => {
    const range = getRoomReportRange({
      filterType: 'rentang',
      startDate: '2026-11-03',
      endDate: '2026-11-03',
    });
    expect(range.fromDateOnly).toBe('2026-11-03');
    expect(range.toDateOnly).toBe('2026-11-03');
    expect(range.fromIso).toBe('2026-11-02T17:00:00.000Z');
    expect(range.toIso).toBe('2026-11-03T17:00:00.000Z');
  });

  it('per bulan 2026-11 dari 1 Nov s.d. 1 Des eksklusif', () => {
    const range = getRoomReportRange({ filterType: 'bulan', month: '2026-11' });
    expect(range.fromIso).toBe('2026-10-31T17:00:00.000Z');
    expect(range.toIso).toBe('2026-11-30T17:00:00.000Z');
    expect(range.fromDateOnly).toBe('2026-11-01');
    expect(range.toDateOnly).toBe('2026-11-30');
  });

  it('per bulan Desember menyeberang tahun dengan benar', () => {
    const range = getRoomReportRange({ filterType: 'bulan', month: '2026-12' });
    expect(range.fromDateOnly).toBe('2026-12-01');
    expect(range.toDateOnly).toBe('2026-12-31');
    expect(range.toIso).toBe('2026-12-31T17:00:00.000Z');
  });
});

describe('fetchAllPages', () => {
  it('mengumpulkan >1000 baris tanpa hilang atau dobel', async () => {
    const all = Array.from({ length: 2501 }, (_, i) => ({ id: i + 1 }));
    const calls = [];
    const buildQuery = async (offset, end) => {
      calls.push([offset, end]);
      return { data: all.slice(offset, end + 1), error: null };
    };

    const { data, error } = await fetchAllPages(buildQuery, 1000);

    expect(error).toBeNull();
    expect(data).toHaveLength(2501);
    expect(new Set(data.map((row) => row.id)).size).toBe(2501);
    expect(data[0].id).toBe(1);
    expect(data[2500].id).toBe(2501);
    expect(calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('berhenti di halaman pertama bila baris < pageSize', async () => {
    let calls = 0;
    const { data, error } = await fetchAllPages(async () => {
      calls += 1;
      return { data: [{ id: 1 }], error: null };
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(calls).toBe(1);
  });

  it('meneruskan error apa adanya', async () => {
    const failure = new Error('gagal');
    const { data, error } = await fetchAllPages(async () => ({ data: null, error: failure }));
    expect(data).toBeNull();
    expect(error).toBe(failure);
  });
});
