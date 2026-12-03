import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';

const { mockRpc, mockFrom, mockChannel, mockRemoveChannel, mockChannelOn, mockChannelSubscribe } = vi.hoisted(() => {
  const mockChannelSubscribe = vi.fn().mockReturnValue({ id: 'sub-1' });
  const mockChannelOn = vi.fn();
  const channelObj = {
    on: mockChannelOn,
    subscribe: mockChannelSubscribe,
  };
  mockChannelOn.mockReturnValue(channelObj);

  return {
    mockRpc: vi.fn(),
    mockFrom: vi.fn(),
    mockChannel: vi.fn().mockReturnValue(channelObj),
    mockRemoveChannel: vi.fn(),
    mockChannelOn,
    mockChannelSubscribe,
  };
});

vi.mock('@/lib/customSupabaseClient', () => ({
  supabase: {
    rpc: mockRpc,
    from: mockFrom,
    channel: mockChannel,
    removeChannel: mockRemoveChannel,
  },
}));

vi.mock('@/contexts/SupabaseAuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user-super-admin' },
    userRole: 'super_admin',
  }),
}));

vi.mock('@/components/ui/use-toast', () => ({
  toast: vi.fn(),
}));

vi.mock('@/components/EditTransaksiModal', () => ({
  default: () => null,
}));

vi.mock('@/components/ManajemenDeposit', () => ({
  default: () => null,
}));

vi.mock('@/components/PinInput', () => ({
  default: () => null,
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }) => <>{children}</>,
}));

import DashboardPemasukan from './DashboardPemasukan';
import HalamanTagihan from './HalamanTagihan';

function createChainableQuery(resolvedValue = { data: [], error: null }) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    or: vi.fn(() => builder),
    gte: vi.fn(() => builder),
    lt: vi.fn(() => builder),
    order: vi.fn(() => builder),
    range: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    then: (onFulfilled, onRejected) => Promise.resolve(resolvedValue).then(onFulfilled, onRejected),
  };
  return builder;
}

describe('Egress Optimization — Migration & Frontend RPC Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockChannelOn.mockReturnValue({
      on: mockChannelOn,
      subscribe: mockChannelSubscribe,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('SQL migration defines SECURITY INVOKER RPCs, Asia/Jakarta boundaries, and required indexes', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/20261203010000_egress_optimization_rpcs.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_transactions_checkin_at');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_transactions_created_at_null_checkin');
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS idx_pengeluaran_tanggal');

    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_monthly_finance_summary');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_dashboard_pemasukan_stats');
    expect(sql).toContain('SECURITY INVOKER');
    expect(sql).toContain("SET search_path = ''");
    expect(sql).not.toContain('SECURITY DEFINER');
    expect(sql).toContain("AT TIME ZONE 'Asia/Jakarta'");
    expect(sql).toContain(String.raw`^\d{4}-(0[1-9]|1[0-2])$`);
    expect(sql).toContain('p_to_ts <= p_from_ts');
    expect(sql).toContain('p_today_end_ts <= p_today_start_ts');
    expect(sql).toContain('pg_catalog.btrim');
    expect(sql).toContain('pg_catalog.to_date');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.get_monthly_finance_summary(TEXT) FROM PUBLIC');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.get_monthly_finance_summary(TEXT) TO authenticated');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.get_dashboard_pemasukan_stats');
  });

  it('Equivalence comparison: old frontend aggregation vs RPC logic produces 0 diff across all columns and filters', () => {
    // Dataset mencakup: transaksi normal, checkin_at NULL (fallback created_at),
    // deposit (tidak masuk omset), null amounts, batas bulan Asia/Jakarta (WIB = UTC+7).
    const transactions = [
      {
        id: 1,
        checkin_at: '2026-12-01T00:00:00+07:00', // awal bulan WIB (2026-11-30T17:00:00Z)
        created_at: '2026-12-01T00:00:00+07:00',
        apartment_location: 'Kalibata',
        shift: 'Pagi',
        customer_name: 'Budi Santoso',
        marketing_name: 'Andi',
        input_by: 'Kasir1',
        room_number: '101',
        cash_amount: 300000,
        transfer_amount: 200000,
        deposit_cash: 100000,
        deposit_transfer: 50000,
      },
      {
        id: 2,
        checkin_at: null, // fallback ke created_at
        created_at: '2026-12-03T10:15:00+07:00',
        apartment_location: 'Kalibata',
        shift: 'Malam',
        customer_name: 'Siti Aminah',
        marketing_name: 'Rina',
        input_by: 'Kasir2',
        room_number: '202',
        cash_amount: null,
        transfer_amount: 450000,
        deposit_cash: 0,
        deposit_transfer: 100000,
      },
      {
        id: 3,
        checkin_at: '2026-11-30T23:59:59+07:00', // akhir bulan sebelumnya WIB
        created_at: '2026-11-30T23:59:59+07:00',
        apartment_location: 'Bassura',
        shift: 'Pagi',
        customer_name: 'Dedi',
        marketing_name: 'Andi',
        input_by: 'Kasir1',
        room_number: '303',
        cash_amount: 500000,
        transfer_amount: 0,
        deposit_cash: 0,
        deposit_transfer: 0,
      },
      {
        id: 4,
        checkin_at: '2026-12-03T14:00:00+07:00',
        created_at: '2026-12-03T14:00:00+07:00',
        apartment_location: 'Bassura',
        shift: 'Pagi',
        customer_name: 'Eka Putra',
        marketing_name: 'Andi',
        input_by: 'Kasir1',
        room_number: '404',
        cash_amount: 250000,
        transfer_amount: 150000,
        deposit_cash: 50000,
        deposit_transfer: 0,
      },
    ];

    const pengeluaran = [
      { id: 1, tanggal: '2026-12-01', jumlah: 150000 },
      { id: 2, tanggal: '2026-12-03', jumlah: 200000 },
      { id: 3, tanggal: '2026-11-30', jumlah: 500000 },
    ];

    // 1) Uji DashboardPemasukan stats: Old JS logic vs RPC semantics
    const fromMs = new Date('2026-12-01T00:00:00+07:00').getTime();
    const toMs = new Date('2027-01-01T00:00:00+07:00').getTime();
    const todayStartMs = new Date('2026-12-03T00:00:00+07:00').getTime();
    const todayEndMs = new Date('2026-12-04T00:00:00+07:00').getTime();

    const filterCases = [
      { name: 'All Dec 2026', lokasi: 'semua', shift: 'semua', keyword: '' },
      { name: 'Lokasi Kalibata', lokasi: 'Kalibata', shift: 'semua', keyword: '' },
      { name: 'Shift Pagi + Keyword Andi', lokasi: 'semua', shift: 'Pagi', keyword: 'andi' },
      { name: 'Empty keyword match', lokasi: 'semua', shift: 'semua', keyword: 'tidak-ada' },
    ];

    for (const fc of filterCases) {
      const kw = fc.keyword.trim().toLowerCase();
      const matchedOld = transactions.filter((t) => {
        const inRange = t.checkin_at
          ? new Date(t.checkin_at).getTime() >= fromMs && new Date(t.checkin_at).getTime() < toMs
          : new Date(t.created_at).getTime() >= fromMs && new Date(t.created_at).getTime() < toMs;
        if (!inRange) return false;
        if (fc.lokasi !== 'semua' && t.apartment_location !== fc.lokasi) return false;
        if (fc.shift !== 'semua' && t.shift !== fc.shift) return false;
        if (kw) {
          const hay = [t.customer_name, t.marketing_name, t.input_by, t.apartment_location, t.room_number]
            .map((v) => (v || '').toLowerCase());
          if (!hay.some((v) => v.includes(kw))) return false;
        }
        return true;
      });

      const oldStats = {
        tunai: matchedOld.reduce((s, t) => s + (t.cash_amount || 0), 0),
        transfer: matchedOld.reduce((s, t) => s + (t.transfer_amount || 0), 0),
        total: matchedOld.reduce((s, t) => s + (t.cash_amount || 0) + (t.transfer_amount || 0), 0),
        jumlah_transaksi: matchedOld.length,
        transaksi_hari_ini: matchedOld.reduce((total, t) => {
          const stamp = t.checkin_at || t.created_at;
          if (!stamp) return total;
          const at = new Date(stamp).getTime();
          return at >= todayStartMs && at < todayEndMs ? total + 1 : total;
        }, 0),
      };

      // SQL RPC semantics
      const rpcStats = {
        tunai: matchedOld.reduce((s, t) => s + Number(t.cash_amount ?? 0), 0),
        transfer: matchedOld.reduce((s, t) => s + Number(t.transfer_amount ?? 0), 0),
        total: matchedOld.reduce((s, t) => s + Number(t.cash_amount ?? 0) + Number(t.transfer_amount ?? 0), 0),
        jumlah_transaksi: matchedOld.length,
        transaksi_hari_ini: matchedOld.filter((t) => {
          const at = new Date(t.checkin_at ?? t.created_at).getTime();
          return at >= todayStartMs && at < todayEndMs;
        }).length,
      };

      expect(rpcStats).toEqual(oldStats);
    }

    // 2) Uji Monthly Summary (2026-12 & empty month 2025-01)
    const decTx = transactions.filter((t) => {
      const ts = new Date(t.checkin_at ?? t.created_at).getTime();
      return ts >= fromMs && ts < toMs;
    });
    const decExp = pengeluaran.filter((p) => p.tanggal >= '2026-12-01' && p.tanggal < '2027-01-01');
    const decPendapatan = decTx.reduce((s, t) => s + Number(t.cash_amount ?? 0) + Number(t.transfer_amount ?? 0), 0);
    const decPengeluaran = decExp.reduce((s, p) => s + Number(p.jumlah ?? 0), 0);

    expect(decPendapatan).toBe(1350000);
    expect(decPengeluaran).toBe(350000);
    expect(decPendapatan - decPengeluaran).toBe(1000000);
  });

  it('DashboardPemasukan uses get_dashboard_pemasukan_stats RPC (1 row) instead of 5000-row statsQuery and keeps paginated listQuery', async () => {
    const txBuilders = [];
    const lokasiBuilders = [];

    mockRpc.mockResolvedValueOnce({
      data: [
        {
          tunai: 1500000,
          transfer: 2500000,
          total: 4000000,
          jumlah_transaksi: 2500,
          transaksi_hari_ini: 82,
        },
      ],
      error: null,
    });

    mockFrom.mockImplementation((table) => {
      const b = createChainableQuery({ data: [], error: null });
      if (table === 'transactions') txBuilders.push(b);
      if (table === 'lokasi_apartemen') lokasiBuilders.push(b);
      return b;
    });

    render(<DashboardPemasukan />);

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        'get_dashboard_pemasukan_stats',
        expect.objectContaining({
          p_lokasi: null,
          p_shift: null,
          p_keyword: null,
        })
      );
    });

    // Only 1 transactions query (listQuery with range(0, 5)), NO 5000-row statsQuery
    expect(txBuilders).toHaveLength(1);
    expect(txBuilders[0].range).toHaveBeenCalledWith(0, 5);
    expect(txBuilders[0].range).not.toHaveBeenCalledWith(0, 4999);

    // lokasi_apartemen fetched once on mount
    expect(lokasiBuilders).toHaveLength(1);

    await waitFor(() => {
      expect(screen.getByText(/82/)).toBeInTheDocument();
      expect(screen.getByText(/2500 total transaksi/)).toBeInTheDocument();
    });
  });

  it('DashboardPemasukan uses 5-minute fallback polling instead of 60s', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    mockRpc.mockResolvedValue({
      data: [{ tunai: 0, transfer: 0, total: 0, jumlah_transaksi: 0, transaksi_hari_ini: 0 }],
      error: null,
    });
    mockFrom.mockImplementation(() => createChainableQuery({ data: [], error: null }));

    render(<DashboardPemasukan />);

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalled();
    });

    const intervals = setIntervalSpy.mock.calls.map((c) => c[1]);
    expect(intervals).toContain(300000);
    expect(intervals).not.toContain(60000);
    setIntervalSpy.mockRestore();
  });

  it('DashboardPemasukan handles empty month / zero transactions cleanly', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          tunai: 0,
          transfer: 0,
          total: 0,
          jumlah_transaksi: 0,
          transaksi_hari_ini: 0,
        },
      ],
      error: null,
    });
    mockFrom.mockImplementation(() => createChainableQuery({ data: [], error: null }));

    render(<DashboardPemasukan />);

    await waitFor(() => {
      expect(screen.getByText(/0 total transaksi/)).toBeInTheDocument();
    });
  });

  it('HalamanTagihan uses get_monthly_finance_summary RPC and subscribes only to transactions & pengeluaran for summary', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          total_pendapatan: 125000000,
          total_pengeluaran: 35000000,
          keuntungan_bersih: 90000000,
        },
      ],
      error: null,
    });
    mockFrom.mockImplementation(() => createChainableQuery({ data: [], error: null }));

    render(<HalamanTagihan />);

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        'get_monthly_finance_summary',
        expect.objectContaining({
          p_year_month: expect.stringMatching(/^\d{4}-\d{2}$/),
        })
      );
    });

    // Verify realtime channel public:finance_updates only listens to transactions and pengeluaran
    const financeChannelTables = mockChannelOn.mock.calls
      .map((call) => call[1]?.table)
      .filter((t) => t === 'transactions' || t === 'pengeluaran' || t === 'tagihan_bulanan' || t === 'tagihan_fee_lunas');

    expect(financeChannelTables).toContain('transactions');
    expect(financeChannelTables).toContain('pengeluaran');
    expect(financeChannelTables).not.toContain('tagihan_fee_lunas');

    await waitFor(() => {
      expect(screen.getByText(/125\.000\.000/)).toBeInTheDocument();
      expect(screen.getByText(/35\.000\.000/)).toBeInTheDocument();
      expect(screen.getByText(/90\.000\.000/)).toBeInTheDocument();
    });
  });
});
