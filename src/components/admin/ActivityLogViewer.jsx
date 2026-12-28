import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/customSupabaseClient';
import { History, Search, RefreshCw, Smartphone, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import PaginationControls from '@/components/PaginationControls';
import { format } from 'date-fns';
import { id } from 'date-fns/locale';
import { useLatestRequest, useDebouncedValue } from '@/hooks/useLatestRequest';

const KNOWN_ACTIONS = [
  'Login', 'Logout', 'Input Transaksi', 'Edit Transaksi', 'Hapus Transaksi',
  'Checkout Manual', 'Deposit Dikembalikan', 'Kirim Request',
  'Update Status Request', 'Pembayaran Tagihan', 'Pembayaran Fee Marketing',
  'Tambah Pengeluaran', 'Hapus Pengeluaran', 'Tambah User', 'Ubah User',
  'Hapus User', 'Logout Semua Perangkat User', 'Ubah Assignment Lokasi',
  'Tambah Lokasi', 'Ubah Lokasi', 'Hapus Lokasi', 'Tambah Kamar',
  'Ubah Kamar', 'Hapus Kamar', 'Ubah Setting Global', 'Kirim Pengumuman',
  'Export Excel',
];

// Baris lama (sebelum SQL) menyimpan info perangkat di metadata.device;
// baris baru punya kolom device_* sendiri. Samakan bentuknya di sini.
export const normalizeLogDevice = (log) => {
  const meta = log?.metadata?.device || {};
  const info = log?.device_info || meta;
  return {
    device_id: log?.device_id || meta.device_id || null,
    device_name: log?.device_name || meta.device_name || null,
    info: info && typeof info === 'object' ? info : {},
  };
};

// Nama perangkat opsional dan biasanya kosong: label utama jatuh ke
// merk/model + ID pendek, sublabel ke browser/OS. Tidak pernah kosong.
const deviceLabel = (log) => {
  const d = normalizeLogDevice(log);
  if (d.device_name) return d.device_name;
  if (!d.device_id) return 'Perangkat tidak tercatat';
  const merkModel = [...new Set([d.info.brand, d.info.model].filter(Boolean))].join(' ');
  return merkModel ? `${merkModel} • ${d.device_id.slice(0, 8)}` : `Perangkat ${d.device_id.slice(0, 8)}`;
};

const deviceSubLabel = (log) => {
  const d = normalizeLogDevice(log);
  const parts = d.device_name
    ? [d.info.brand, d.info.model, d.info.browser]
    : [d.info.browser, [d.info.os, d.info.os_version].filter(Boolean).join(' ')];
  const clean = [...new Set(parts.filter(Boolean))];
  return clean.length ? clean.join(' • ') : (log.user_name || '');
};

const getActionColor = (action = '') => {
  const act = action.toLowerCase();
  if (act.includes('hapus') || act.includes('logout')) return 'text-red-600 bg-red-50';
  if (act.includes('edit') || act.includes('ubah') || act.includes('update')) return 'text-blue-600 bg-blue-50';
  if (act.includes('checkout') || act.includes('deposit')) return 'text-orange-600 bg-orange-50';
  if (act.includes('login') || act.includes('input') || act.includes('tambah') || act.includes('kirim')) return 'text-emerald-600 bg-emerald-50';
  if (act.includes('export') || act.includes('pembayaran')) return 'text-purple-600 bg-purple-50';
  return 'text-slate-600 bg-slate-50';
};

const DetailRow = ({ label, value }) => (
  value === null || value === undefined || value === '' ? null : (
    <div className="flex gap-3 py-1.5 border-b border-slate-50 last:border-0">
      <span className="w-36 shrink-0 text-xs font-bold text-slate-400">{label}</span>
      <span className="text-xs text-slate-700 break-all">{String(value)}</span>
    </div>
  )
);

export const ActivityLogDetail = ({ log, onClose }) => {
  if (!log) return null;
  const d = normalizeLogDevice(log);
  const info = d.info;
  const meta = { ...(log.metadata || {}) };
  delete meta.device;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={onClose}>
      <div
        className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${getActionColor(log.action)}`}>
              {log.action}
            </span>
            <p className="mt-2 text-sm font-bold text-slate-800">{log.details || '-'}</p>
            <p className="text-xs text-slate-400">
              {format(new Date(log.created_at), 'EEEE, dd MMMM yyyy HH:mm:ss', { locale: id })}
            </p>
          </div>
          <button onClick={onClose} className="rounded-full p-1.5 hover:bg-slate-100" aria-label="Tutup">
            <X className="h-5 w-5 text-slate-500" />
          </button>
        </div>

        <h4 className="mt-4 mb-1 flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-slate-500">
          <Smartphone className="h-4 w-4" /> Perangkat
        </h4>
        <DetailRow label="Nama perangkat" value={d.device_name || '(tidak diisi)'} />
        <DetailRow label="ID perangkat" value={d.device_id} />
        <DetailRow label="Merk" value={info.brand} />
        <DetailRow label="Model" value={info.model} />
        <DetailRow label="Sistem operasi" value={[info.os, info.os_version].filter(Boolean).join(' ')} />
        <DetailRow label="Browser" value={info.browser} />
        <DetailRow label="Mode" value={info.display_mode === 'pwa' ? 'Aplikasi (PWA)' : info.display_mode} />
        <DetailRow label="Ukuran layar" value={info.screen} />
        <DetailRow label="Zona waktu" value={info.timezone} />
        <DetailRow label="Bahasa" value={info.language} />
        <DetailRow label="Versi aplikasi" value={info.app_version} />
        <DetailRow label="IP address" value={log.ip_address || 'Belum tercatat (SQL belum dijalankan / log lama)'} />
        <DetailRow label="User-Agent" value={info.user_agent} />
        {!d.device_id && (
          <p className="mt-2 text-[11px] italic text-slate-400">
            Log lama sebelum identitas perangkat ada — perangkat tidak tercatat.
            Model iPhone memang tidak terbaca persis dari browser.
          </p>
        )}

        <h4 className="mt-4 mb-1 text-xs font-black uppercase tracking-wider text-slate-500">Akun</h4>
        <DetailRow label="Nama akun" value={log.user_name} />
        <DetailRow label="Role" value={log.role} />
        <DetailRow label="ID log" value={log.id} />

        {Object.keys(meta).length > 0 && (
          <>
            <h4 className="mt-4 mb-1 text-xs font-black uppercase tracking-wider text-slate-500">Data terkait</h4>
            {meta.transaction_id && <DetailRow label="ID transaksi" value={meta.transaction_id} />}
            <pre className="mt-1 max-h-56 overflow-auto rounded-xl bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
              {JSON.stringify(meta, null, 2)}
            </pre>
          </>
        )}
      </div>
    </div>
  );
};

const ActivityLogViewer = () => {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [schemaReady, setSchemaReady] = useState(null); // null=belum dicek
  const [devices, setDevices] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [deviceFilter, setDeviceFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  useEffect(() => {
    const t = setTimeout(() => { setDebouncedSearch(searchTerm.trim()); setPage(1); }, 400);
    return () => clearTimeout(t);
  }, [searchTerm]);

  const debouncedDateFrom = useDebouncedValue(dateFrom, 400);
  const debouncedDateTo = useDebouncedValue(dateTo, 400);
  const latestLogsRequest = useLatestRequest();

  // Cek apakah migration SQL sudah dijalankan (kolom device_id ada).
  useEffect(() => {
    (async () => {
      const { error } = await supabase.from('activity_logs').select('device_id').limit(1);
      setSchemaReady(!error);
    })();
  }, []);

  // Dropdown perangkat: ambil 1000 log terakhir, distinct di client
  // (tidak ada RPC distinct; egress kecil karena kolomnya sempit).
  useEffect(() => {
    if (schemaReady === null) return;
    (async () => {
      const cols = schemaReady ? 'device_id, device_name' : 'metadata';
      const { data } = await supabase
        .from('activity_logs').select(cols)
        .order('created_at', { ascending: false }).limit(1000);
      const map = new Map();
      (data || []).forEach((row) => {
        const d = normalizeLogDevice(row);
        if (d.device_id && !map.has(d.device_id)) {
          map.set(d.device_id, d.device_name || `Perangkat ${d.device_id.slice(0, 8)}`);
        }
      });
      setDevices([...map.entries()].map(([id, name]) => ({ id, name })));
    })();
  }, [schemaReady]);

  const fetchLogs = useCallback(async () => {
    if (schemaReady === null) return;
    const requestToken = latestLogsRequest.begin();
    setLoading(true);
    try {
      let query = supabase
        .from('activity_logs')
        .select('*', { count: 'exact' })
        .order('created_at', { ascending: false });
      if (actionFilter) query = query.eq('action', actionFilter);
      if (debouncedDateFrom) query = query.gte('created_at', new Date(`${debouncedDateFrom}T00:00:00`).toISOString());
      if (debouncedDateTo) query = query.lte('created_at', new Date(`${debouncedDateTo}T23:59:59`).toISOString());
      if (deviceFilter && schemaReady) query = query.eq('device_id', deviceFilter);
      if (debouncedSearch) {
        const term = debouncedSearch.replace(/[%_,()]/g, ' ').trim();
        if (term) {
          const cols = schemaReady
            ? `details.ilike.%${term}%,device_name.ilike.%${term}%,user_name.ilike.%${term}%,action.ilike.%${term}%`
            : `details.ilike.%${term}%,user_name.ilike.%${term}%,action.ilike.%${term}%`;
          query = query.or(cols);
        }
      }
      const from = (page - 1) * pageSize;
      const { data, error, count } = await query.range(from, from + pageSize - 1);
      if (!latestLogsRequest.isLatest(requestToken)) return;
      if (error) throw error;
      let rows = data || [];
      // Sebelum SQL: filter perangkat tidak bisa di server (info di metadata),
      // saring halaman ini saja dan beri tahu lewat banner di bawah.
      if (deviceFilter && !schemaReady) {
        rows = rows.filter((r) => normalizeLogDevice(r).device_id === deviceFilter);
      }
      setLogs(rows);
      setTotal(count || 0);
    } catch (error) {
      if (latestLogsRequest.isLatest(requestToken)) console.error(error);
    } finally {
      if (latestLogsRequest.isLatest(requestToken)) setLoading(false);
    }
  }, [schemaReady, actionFilter, deviceFilter, debouncedDateFrom, debouncedDateTo, debouncedSearch, page, pageSize, latestLogsRequest]);

  useEffect(() => { fetchLogs(); }, [fetchLogs]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const resetPage = (fn) => (v) => { fn(v); setPage(1); };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
          <History className="h-5 w-5 text-purple-600" /> Log Aktivitas
        </h2>
        <Button variant="outline" size="sm" onClick={fetchLogs} disabled={loading} className="rounded-xl border-slate-200">
          <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </Button>
      </div>

      {schemaReady === false && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          Migration log perangkat belum dijalankan di Supabase: log tetap tercatat
          (info perangkat dititipkan di metadata), tapi IP address belum terisi dan
          filter perangkat hanya menyaring halaman yang tampil. Jalankan SQL dari
          PR ini sekali di Supabase SQL Editor untuk mengaktifkan penuh.
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
        <div className="relative col-span-2 lg:col-span-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            placeholder="Cari detail / perangkat..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10 rounded-xl border-slate-200"
          />
        </div>
        <select value={deviceFilter} onChange={(e) => resetPage(setDeviceFilter)(e.target.value)}
          className="h-10 rounded-xl border border-slate-200 bg-white px-2 text-sm">
          <option value="">Semua perangkat</option>
          {devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select value={actionFilter} onChange={(e) => resetPage(setActionFilter)(e.target.value)}
          className="h-10 rounded-xl border border-slate-200 bg-white px-2 text-sm">
          <option value="">Semua aksi</option>
          {KNOWN_ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <input type="date" value={dateFrom} onChange={(e) => resetPage(setDateFrom)(e.target.value)}
          className="h-10 rounded-xl border border-slate-200 bg-white px-2 text-sm" aria-label="Dari tanggal" />
        <input type="date" value={dateTo} onChange={(e) => resetPage(setDateTo)(e.target.value)}
          className="h-10 rounded-xl border border-slate-200 bg-white px-2 text-sm" aria-label="Sampai tanggal" />
      </div>

      {/* Mobile: kartu per baris */}
      <div className="space-y-2 sm:hidden">
        {loading ? <p className="py-8 text-center text-sm text-slate-400">Memuat...</p>
          : logs.length === 0 ? <p className="py-8 text-center text-sm italic text-slate-400">Tidak ada log aktivitas.</p>
          : logs.map((log) => (
            <button key={log.id} onClick={() => setSelected(log)}
              className="w-full rounded-2xl border border-slate-100 bg-white p-3 text-left shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${getActionColor(log.action)}`}>{log.action}</span>
                <span className="text-[11px] text-slate-400">{format(new Date(log.created_at), 'dd MMM, HH:mm', { locale: id })}</span>
              </div>
              <p className="mt-1.5 text-sm font-bold text-slate-800">{deviceLabel(log)}</p>
              <p className="text-[11px] text-slate-400">{deviceSubLabel(log)}</p>
              <p className="mt-1 text-xs text-slate-600">{log.details || '-'}</p>
            </button>
          ))}
      </div>

      {/* Desktop: satu tabel, baris bisa diklik */}
      <div className="hidden sm:block bg-white border border-slate-100 rounded-3xl overflow-hidden shadow-sm">
        <table className="w-full text-left text-sm border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-100">
              <th className="px-4 py-3 font-bold text-slate-600">Waktu</th>
              <th className="px-4 py-3 font-bold text-slate-600">Perangkat</th>
              <th className="px-4 py-3 font-bold text-slate-600">Aksi</th>
              <th className="px-4 py-3 font-bold text-slate-600">Detail</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-50">
            {loading ? (
              <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-400">Memuat...</td></tr>
            ) : logs.length === 0 ? (
              <tr><td colSpan={4} className="px-4 py-12 text-center text-slate-400 italic">Tidak ada log aktivitas.</td></tr>
            ) : logs.map((log) => (
              <tr key={log.id} onClick={() => setSelected(log)} className="cursor-pointer hover:bg-slate-50 transition-colors">
                <td className="px-4 py-3 whitespace-nowrap text-slate-500 font-medium">
                  {format(new Date(log.created_at), 'dd MMM, HH:mm', { locale: id })}
                </td>
                <td className="px-4 py-3">
                  <p className="font-bold text-slate-800 leading-tight">{deviceLabel(log)}</p>
                  <p className="text-[11px] text-slate-400">{deviceSubLabel(log)}</p>
                </td>
                <td className="px-4 py-3">
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider whitespace-nowrap ${getActionColor(log.action)}`}>
                    {log.action}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-600 text-xs">{log.details || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <PaginationControls
        currentPage={page}
        totalPages={totalPages}
        onPageChange={setPage}
        itemsPerPage={pageSize}
        totalItems={total}
        onPageSizeChange={(s) => { setPageSize(s); setPage(1); }}
      />

      <ActivityLogDetail log={selected} onClose={() => setSelected(null)} />
    </div>
  );
};

export default ActivityLogViewer;
