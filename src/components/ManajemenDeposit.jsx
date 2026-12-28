import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle, Clock, Upload, Search, X, Banknote, Landmark, Wallet, ArrowUpDown } from 'lucide-react';
import { toast } from '@/components/ui/use-toast';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { supabase } from '@/lib/customSupabaseClient';
import { logActivityAsync } from '@/lib/activityLog';
import { resolveStorageUrl } from '@/lib/storageUrl';
import Select from 'react-select';
import PaginationControls from '@/components/PaginationControls';
import { Image as ImageIcon } from 'lucide-react';
import { useLatestRequest, useDebouncedValue } from '@/hooks/useLatestRequest';

// Format date to local date string (YYYY-MM-DD)
const formatDate = (d) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getLocalDate = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

const DATE_TODAY = formatDate(getLocalDate());
const YESTERDAY = formatDate(new Date(getLocalDate().getTime() - 86400000));
const SEVEN_DAYS_AGO = formatDate(new Date(getLocalDate().getTime() - 7 * 86400000));
const THIRTY_DAYS_AGO = formatDate(new Date(getLocalDate().getTime() - 30 * 86400000));

// Ringkasan dihitung dari query ringan terpisah (3 kolom) yang diambil
// per batch 1000 baris (batas default PostgREST) sampai habis, supaya
// total tertahan tetap benar walau daftarnya dipaginasi di server.
const SUMMARY_BATCH_SIZE = 1000;
const DAY_MS = 86400000;

// Umur deposit sejak transaksi dibuat (created_at, sama dengan tanggal
// "Masuk" yang ditampilkan kartu dan urutan server tab belum-kembali).
const getDepositAge = (createdAt) => {
  const ageMs = Date.now() - new Date(createdAt).getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0) return { label: 'baru', overdue: false };
  const overdue = ageMs > DAY_MS;
  if (ageMs < 3600000) return { label: `${Math.max(Math.floor(ageMs / 60000), 1)} menit`, overdue };
  if (ageMs < DAY_MS) return { label: `${Math.floor(ageMs / 3600000)} jam`, overdue };
  return { label: `${Math.floor(ageMs / DAY_MS)} hari`, overdue };
};

const ManajemenDeposit = () => {
  const [tabDeposit, setTabDeposit] = useState('belum');
  const [deposits, setDeposits] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedTx, setSelectedTx] = useState(null);
  const [fileBukti, setFileBukti] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [rooms, setRooms] = useState([]);

  // Filter states
  const [searchName, setSearchName] = useState('');
  const [depositType, setDepositType] = useState('ALL');
  const [selectedLocations, setSelectedLocations] = useState([]);
  const [selectedRooms, setSelectedRooms] = useState([]);
  // Tab belum-kembali (tab awal) default TANPA batas tanggal agar deposit
  // tertua yang paling berisiko tidak tersembunyi di balik filter 30 hari.
  // Tab sudah-kembali tetap default 30 hari; lihat handleTabChange.
  const [quickDateFilter, setQuickDateFilter] = useState('semua');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  // true setelah user memilih filter tanggal sendiri; selama false, pindah
  // tab menerapkan default tanggal tab tujuan.
  const [dateFilterTouched, setDateFilterTouched] = useState(false);
  // Urutan: 'terlama' | 'terbaru'. Default per tab selama belum dipilih
  // sendiri: belum-kembali = terlama (aging), sudah-kembali = terbaru.
  const [sortOrder, setSortOrder] = useState('terlama');
  const [sortTouched, setSortTouched] = useState(false);
  // Search di-debounce supaya tidak query server tiap ketikan.
  const [debouncedSearch, setDebouncedSearch] = useState('');
  // Total baris hasil filter di server (count exact query halaman).
  const [totalCount, setTotalCount] = useState(0);
  // Ringkasan seluruh hasil filter (bukan cuma halaman aktif).
  const [summary, setSummary] = useState({ totalCash: 0, totalTransfer: 0, totalAll: 0, count: 0, overdueCount: 0, truncated: false });
  const [allLocations, setAllLocations] = useState([]);
  const [showDateFilter, setShowDateFilter] = useState(false);
  const [showLocationRoomFilter, setShowLocationRoomFilter] = useState(false);

  // Pagination states
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);

  // Reset pagination when filters or tab change
  useEffect(() => {
    setCurrentPage(1);
  }, [tabDeposit, searchName, depositType, selectedLocations, selectedRooms, dateFrom, dateTo, sortOrder]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchName.trim()), 400);
    return () => clearTimeout(t);
  }, [searchName]);

  // Debounce tanggal custom; daftar + ringkasan memakai nilai debounced
  // yang sama supaya selalu sefilter. Guard terpisah per pasangan fetch.
  const debouncedDateFrom = useDebouncedValue(dateFrom, 400);
  const debouncedDateTo = useDebouncedValue(dateTo, 400);
  const latestDepositsRequest = useLatestRequest();
  const latestSummaryRequest = useLatestRequest();
  const latestRoomsRequest = useLatestRequest();

  // Default tanggal per tab selama user belum memilih filter sendiri:
  // belum-kembali = semua (tanpa batas), sudah-kembali = 30 hari.
  const applyTabDateDefault = (tab) => {
    if (tab === 'belum') {
      setQuickDateFilter('semua');
      setDateFrom('');
      setDateTo('');
    } else {
      setQuickDateFilter('30hari');
      setDateFrom(THIRTY_DAYS_AGO);
      setDateTo(DATE_TODAY);
    }
  };

  const handleTabChange = (tab) => {
    setTabDeposit(tab);
    if (!dateFilterTouched) applyTabDateDefault(tab);
    if (!sortTouched) setSortOrder(tab === 'belum' ? 'terlama' : 'terbaru');
  };

  const handleSortChange = (order) => {
    setSortTouched(true);
    setSortOrder(order);
  };

  // Quick date filter button click
  const handleQuickDateFilter = (filter) => {
    setDateFilterTouched(true);
    setQuickDateFilter(filter);
    // Selalu hitung tanggal saat tombol diklik, bukan dari state
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    
    switch (filter) {
      case 'semua': {
        setDateFrom('');
        setDateTo('');
        break;
      }
      case 'hariini': {
        const todayStr = formatDate(today);
        setDateFrom(todayStr);
        setDateTo(todayStr);
        break;
      }
      case 'kemarin': {
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayStr = formatDate(yesterday);
        setDateFrom(yesterdayStr);
        setDateTo(yesterdayStr);
        break;
      }
      case '7hari': {
        const sevenDaysAgo = new Date(today);
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6); // 7 hari termasuk hari ini
        setDateFrom(formatDate(sevenDaysAgo));
        setDateTo(formatDate(today));
        break;
      }
      case '30hari': {
        const thirtyDaysAgo = new Date(today);
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 29); // 30 hari termasuk hari ini
        setDateFrom(formatDate(thirtyDaysAgo));
        setDateTo(formatDate(today));
        break;
      }
      case 'custom':
        // Keep current dateFrom/dateTo values
        break;
      default:
        break;
    }
  };

  // Semua filter + urutan + paginasi didorong ke server (.range + count
  // exact), bukan fetch 500 baris lalu potong di client — deposit di
  // tengah tidak lagi hilang dan totalnya jujur.
  // Kolom tanggal acuan: tab belum = created_at ("Masuk" + umur deposit),
  // tab sudah = deposit_returned_at ("Dikembalikan"), konsisten dengan
  // tanggal yang ditampilkan kartu dan filter rentang tanggal.
  const buildDepositQuery = useCallback((selectCols, withCount = false) => {
    let query = supabase
      .from('transactions')
      .select(selectCols, withCount ? { count: 'exact' } : undefined)
      .or('deposit_cash.gt.0,deposit_transfer.gt.0');
    const dateCol = tabDeposit === 'belum' ? 'created_at' : 'deposit_returned_at';
    if (tabDeposit === 'belum') query = query.is('deposit_returned_at', null);
    else query = query.not('deposit_returned_at', 'is', null);
    if (debouncedDateFrom) query = query.gte(dateCol, new Date(debouncedDateFrom + 'T00:00:00').toISOString());
    if (debouncedDateTo) query = query.lte(dateCol, new Date(debouncedDateTo + 'T23:59:59').toISOString());
    if (debouncedSearch) {
      // Sanitasi karakter khusus PostgREST/ILIKE dari input user.
      const term = debouncedSearch.replace(/[%_,()\\]/g, ' ').trim();
      if (term) query = query.or(`customer_name.ilike.%${term}%,marketing_name.ilike.%${term}%`);
    }
    // Deposit campuran (tunai+transfer) muncul di kedua filter, sama
    // seperti perilaku client-side sebelumnya.
    if (depositType === 'TUNAI') query = query.gt('deposit_cash', 0);
    if (depositType === 'TRANSFER') query = query.gt('deposit_transfer', 0);
    if (selectedLocations.length > 0) query = query.in('apartment_location', selectedLocations);
    if (selectedRooms.length > 0) query = query.in('room_number', selectedRooms);
    return query;
  }, [tabDeposit, debouncedDateFrom, debouncedDateTo, debouncedSearch, depositType, selectedLocations, selectedRooms]);

  const loadDeposits = useCallback(async () => {
    const requestToken = latestDepositsRequest.begin();
    setLoading(true);
    const sortCol = tabDeposit === 'belum' ? 'created_at' : 'deposit_returned_at';
    const from = (currentPage - 1) * itemsPerPage;
    const { data, error, count } = await buildDepositQuery(
      'id, customer_name, room_number, apartment_location, deposit_cash, deposit_transfer, created_at, deposit_returned_at, deposit_refund_proof_url, marketing_name, input_by',
      true
    )
      .order(sortCol, { ascending: sortOrder === 'terlama' })
      .order('id', { ascending: sortOrder === 'terlama' })
      .range(from, from + itemsPerPage - 1);
    if (!latestDepositsRequest.isLatest(requestToken)) return;
    if (error) {
      toast({ title: 'Gagal memuat deposit', description: error.message, variant: 'destructive' });
    } else {
      setDeposits(data || []);
      setTotalCount(typeof count === 'number' ? count : 0);
    }
    setLoading(false);
  }, [buildDepositQuery, tabDeposit, sortOrder, currentPage, itemsPerPage, latestDepositsRequest]);

  useEffect(() => {
    loadDeposits();
  }, [loadDeposits]);

  // Ringkasan seluruh hasil filter: query ringan 3 kolom, diambil per
  // batch sampai habis. Tidak ikut berubah saat ganti halaman/urutan.
  const loadSummary = useCallback(async () => {
    const requestToken = latestSummaryRequest.begin();
    let totalCash = 0;
    let totalTransfer = 0;
    let overdueCount = 0;
    let fetched = 0;
    let total = null;
    let truncated = false;
    for (let offset = 0; ; offset += SUMMARY_BATCH_SIZE) {
      const { data, error, count } = await buildDepositQuery(
        'deposit_cash, deposit_transfer, created_at',
        offset === 0
      ).range(offset, offset + SUMMARY_BATCH_SIZE - 1);
      if (!latestSummaryRequest.isLatest(requestToken)) return;
      if (error) { truncated = true; break; }
      if (offset === 0 && typeof count === 'number') total = count;
      const rows = data || [];
      rows.forEach((t) => {
        totalCash += t.deposit_cash || 0;
        totalTransfer += t.deposit_transfer || 0;
        if (tabDeposit === 'belum' && getDepositAge(t.created_at).overdue) overdueCount += 1;
      });
      fetched += rows.length;
      if (rows.length < SUMMARY_BATCH_SIZE) break;
      if (total !== null && fetched >= total) break;
    }
    if (total !== null && fetched < total) truncated = true;
    setSummary({
      totalCash,
      totalTransfer,
      totalAll: totalCash + totalTransfer,
      count: total !== null ? total : fetched,
      overdueCount,
      truncated,
    });
  }, [buildDepositQuery, tabDeposit, latestSummaryRequest]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  // Opsi lokasi dari tabel master, bukan dari baris yang sedang tampil.
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('lokasi_apartemen').select('name').order('name');
      setAllLocations((data || []).map((l) => l.name).filter(Boolean));
    })();
  }, []);

  // Load rooms when locations change
  useEffect(() => {
    if (selectedLocations.length === 0) {
      latestRoomsRequest.invalidate();
      setRooms([]);
      setSelectedRooms([]);
      return;
    }
    const requestToken = latestRoomsRequest.begin();
    const loaded = async () => {
      let query = supabase.from('nomor_kamar').select('name, lokasi');
      if (selectedLocations.length > 0) {
        query = query.in('lokasi', selectedLocations);
      }
      const { data } = await query.order('name');
      if (!latestRoomsRequest.isLatest(requestToken)) return;
      setRooms(data || []);
    };
    loaded();
  }, [selectedLocations, latestRoomsRequest]);

  // Available locations for multi-select
  const locationOptions = useMemo(() => {
    return [{ value: '', label: 'Semua Lokasi' }, ...allLocations.map((l) => ({ value: l, label: l }))];
  }, [allLocations]);

  // Room options for multi-select (filter by selected locations)
  const roomOptions = useMemo(() => {
    return [...new Set(rooms.map((r) => r.name))].sort().map((r) => ({ value: r, label: r }));
  }, [rooms]);

  // React-select custom styles
  const selectStyles = {
    control: (base) => ({
      ...base,
      minHeight: '36px',
      fontSize: '12px',
      borderRadius: '0.5rem',
    }),
    menu: (base) => ({
      ...base,
      fontSize: '12px',
    }),
    multiValue: (base) => ({
      ...base,
      borderRadius: '0.375rem',
    }),
    placeholder: (base) => ({
      ...base,
      fontSize: '12px',
      color: '#94a3b8',
    }),
  };

  // Handle location change
  const handleLocationChange = (selected) => {
    if (!selected || selected.length === 0) {
      setSelectedLocations([]);
      setSelectedRooms([]);
    } else {
      setSelectedLocations(selected.map((s) => s.value));
      setSelectedRooms([]);
    }
  };

  // Handle room change
  const handleRoomChange = (selected) => {
    setSelectedRooms(selected ? selected.map((s) => s.value) : []);
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / itemsPerPage));

  // Kalau halaman aktif melewati total (mis. setelah deposit dikembalikan),
  // mundur ke halaman terakhir.
  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  // Format tanggal untuk ditampilkan
  const formatDateDisplay = (dateStr) => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const options = { day: 'numeric', month: 'long', year: 'numeric' };
    return new Intl.DateTimeFormat('id-ID', options).format(date);
  };

  // Quick date label
  const quickDateLabel = {
    semua: 'Semua',
    hariini: 'Hari Ini',
    kemarin: 'Kemarin',
    '7hari': '7 Hari Terakhir',
    '30hari': '30 Hari Terakhir',
    custom: 'Custom',
  };

  // Judul ringkasan dinamis
  const summaryTitle = useMemo(() => {
    if (quickDateFilter === 'semua' || (!dateFrom && !dateTo)) {
      return tabDeposit === 'belum'
        ? `Semua deposit belum kembali (tanpa batas tanggal), ${sortOrder} dulu`
        : 'Semua deposit dikembalikan (tanpa batas tanggal)';
    }
    const fromFormatted = formatDateDisplay(dateFrom);
    const toFormatted = formatDateDisplay(dateTo);
    if (dateFrom === dateTo) {
      return `Tanggal: ${fromFormatted}`;
    }
    return `Tanggal: ${fromFormatted} - ${toFormatted}`;
  }, [dateFrom, dateTo, quickDateFilter, tabDeposit, sortOrder]);

  const formatRupiah = (val) =>
    new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(val || 0);

  const formatTime = (iso) => new Date(iso).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const handleReturnDeposit = async () => {
    if (!selectedTx) return;
    setUploading(true);
    let proofUrl = null;

    try {
      if (fileBukti) {
        const fileExt = fileBukti.name.split('.').pop();
        const fileName = `refund-${selectedTx.id}-${Date.now()}.${fileExt}`;
        const filePath = `refund_proofs/${fileName}`;
        const { error: uploadError } = await supabase.storage.from('transaction_receipts').upload(filePath, fileBukti);
        if (uploadError) throw uploadError;
        proofUrl = filePath;
      }

      const { error } = await supabase
        .from('transactions')
        .update({
          deposit_returned_at: new Date().toISOString(),
          deposit_refund_proof_url: proofUrl,
        })
        .eq('id', selectedTx.id);

      if (error) throw error;

      toast({ title: 'Deposit berhasil dikembalikan ✅' });
      logActivityAsync('Deposit Dikembalikan',
        `Customer: ${selectedTx.customer_name}, Lokasi: ${selectedTx.apartment_location} - ${selectedTx.room_number}`,
        { transaction_id: selectedTx.id, deposit_cash: selectedTx.deposit_cash, deposit_transfer: selectedTx.deposit_transfer });
      setSelectedTx(null);
      setFileBukti(null);
      loadDeposits();
      loadSummary();
    } catch (err) {
      toast({ title: 'Gagal mengembalikan deposit', description: err.message, variant: 'destructive' });
    } finally {
      setUploading(false);
    }
  };

  const clearFilters = () => {
    setSearchName('');
    setDepositType('ALL');
    setSelectedLocations([]);
    setSelectedRooms([]);
    setDateFilterTouched(false);
    applyTabDateDefault(tabDeposit);
    setSortTouched(false);
    setSortOrder(tabDeposit === 'belum' ? 'terlama' : 'terbaru');
  };

  const defaultQuickDateFilter = tabDeposit === 'belum' ? 'semua' : '30hari';
  const hasActiveFilters = searchName || depositType !== 'ALL' || selectedLocations.length > 0 || selectedRooms.length > 0 || quickDateFilter !== defaultQuickDateFilter || sortTouched;

  return (
    <div className="space-y-4">
      {/* Tab */}
      <div className="flex gap-2">
        <button
          onClick={() => handleTabChange('belum')}
          className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-bold transition-all ${
            tabDeposit === 'belum' ? 'bg-amber-500 text-white shadow-md' : 'bg-white text-amber-700 hover:bg-amber-50'
          }`}
        >
          <Clock className="mb-1 inline h-4 w-4" /> Belum Dikembalikan
        </button>
        <button
          onClick={() => handleTabChange('sudah')}
          className={`flex-1 rounded-xl px-4 py-2.5 text-sm font-bold transition-all ${
            tabDeposit === 'sudah' ? 'bg-green-600 text-white shadow-md' : 'bg-white text-green-700 hover:bg-green-50'
          }`}
        >
          <CheckCircle className="mb-1 inline h-4 w-4" /> Dikembalikan
        </button>
      </div>

      {/* Filter Section */}
      <div className="rounded-2xl border bg-white p-4 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
            <Search className="h-4 w-4" /> Filter
          </h3>
          {hasActiveFilters && (
            <button onClick={clearFilters} className="text-xs text-red-500 hover:text-red-700 flex items-center gap-1">
              <X className="h-3 w-3" /> Reset
            </button>
          )}
        </div>

        {/* Row 1: Nama + Jenis Deposit (50:50) */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">Nama / Marketing</label>
            <input
              type="text"
              value={searchName}
              onChange={(e) => setSearchName(e.target.value)}
              placeholder="Cari nama tamu atau marketing..."
              className="w-full rounded-lg border px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-slate-500">Jenis Deposit</label>
            <select
              value={depositType}
              onChange={(e) => setDepositType(e.target.value)}
              className="w-full rounded-lg border px-3 py-2 text-sm bg-white"
            >
              <option value="ALL">Semua</option>
              <option value="TUNAI">Tunai</option>
              <option value="TRANSFER">Transfer</option>
            </select>
          </div>
        </div>

        {/* Urutan */}
        <div>
          <label className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold text-slate-500">
            <ArrowUpDown className="h-3 w-3" /> Urutan {tabDeposit === 'belum' ? '(tanggal masuk)' : '(tanggal dikembalikan)'}
          </label>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            {[
              { key: 'terlama', label: 'Terlama dulu' },
              { key: 'terbaru', label: 'Terbaru dulu' },
            ].map((btn) => (
              <button
                key={btn.key}
                onClick={() => handleSortChange(btn.key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-all ${
                  sortOrder === btn.key ? 'bg-indigo-500 text-white shadow-sm' : 'text-slate-600 hover:bg-white'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        {/* Rentang Tanggal Filter */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="block text-[11px] font-semibold text-slate-500">Rentang Tanggal</label>
            <button
              onClick={() => setShowDateFilter(!showDateFilter)}
              className="text-[10px] text-slate-500 hover:text-slate-700"
            >
              {showDateFilter ? 'Sembunyikan' : 'Tampilkan'} ↑
            </button>
          </div>
          {showDateFilter && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { key: 'semua', label: 'Semua' },
                  { key: 'hariini', label: 'Hari Ini' },
                  { key: 'kemarin', label: 'Kemarin' },
                  { key: '7hari', label: '7 Hari' },
                  { key: '30hari', label: '30 Hari' },
                  { key: 'custom', label: 'Custom' },
                ].map((btn) => (
                  <button
                    key={btn.key}
                    onClick={() => handleQuickDateFilter(btn.key)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                      quickDateFilter === btn.key
                        ? 'bg-indigo-500 text-white shadow-sm'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
              {/* Custom date inputs (only show when Custom is selected) */}
              {quickDateFilter === 'custom' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] text-slate-400">Dari</label>
                    <input
                      type="date"
                      value={dateFrom}
                      onChange={(e) => { setDateFilterTouched(true); setDateFrom(e.target.value); }}
                      className="w-full rounded-lg border px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-slate-400">Sampai</label>
                    <input
                      type="date"
                      value={dateTo}
                      onChange={(e) => { setDateFilterTouched(true); setDateTo(e.target.value); }}
                      className="w-full rounded-lg border px-3 py-1.5 text-sm"
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Lokasi + Nomor Kamar Filter */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="block text-[11px] font-semibold text-slate-500">Lokasi & Nomor Kamar</label>
            <button
              onClick={() => setShowLocationRoomFilter(!showLocationRoomFilter)}
              className="text-[10px] text-slate-500 hover:text-slate-700"
            >
              {showLocationRoomFilter ? 'Sembunyikan' : 'Tampilkan'} ↑
            </button>
          </div>
          {showLocationRoomFilter && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">Lokasi Apartemen</label>
                <Select
                  isMulti
                  options={locationOptions.filter(o => o.value !== '')}
                  value={locationOptions.filter((o) => o.value !== '' && selectedLocations.includes(o.value))}
                  onChange={handleLocationChange}
                  styles={selectStyles}
                  placeholder="Semua Lokasi"
                  isSearchable
                  className="text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-500">Nomor Kamar</label>
                <Select
                  isMulti
                  options={roomOptions}
                  value={roomOptions.filter((o) => selectedRooms.includes(o.value))}
                  onChange={handleRoomChange}
                  styles={selectStyles}
                  placeholder="Pilih kamar..."
                  isSearchable
                  isDisabled={selectedLocations.length === 0}
                  className="text-sm"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Summary Card */}
      <div className={`rounded-2xl border overflow-hidden ${
        tabDeposit === 'belum' ? 'bg-amber-50 border-amber-200' : 'bg-green-50 border-green-200'
      }`}>
        <div className="p-4">
          <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1">
            {tabDeposit === 'belum' ? `Total Deposit Tertahan (${summary.count} cs)` : `Total Deposit Dikembalikan (${summary.count} cs)`}
          </h3>
          <p className="text-[10px] text-slate-500 mb-3">
            {summaryTitle}
            {tabDeposit === 'belum' && summary.overdueCount > 0 && (
              <span className="font-bold text-red-600"> • {summary.overdueCount} deposit &gt;24 jam</span>
            )}
            {summary.truncated && (
              <span className="block font-semibold text-amber-700">
                Total nominal mungkin belum mencakup semua data (query ringkasan terpotong).
              </span>
            )}
          </p>
          
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-white p-2 text-center border border-slate-200 overflow-hidden">
              <Wallet className="h-4 w-4 mx-auto mb-1 text-slate-500" />
              <p className="text-[10px] text-slate-400 truncate">Total</p>
              <p className={`text-xs font-extrabold leading-tight ${tabDeposit === 'belum' ? 'text-amber-700' : 'text-green-700'}`}>
                {formatRupiah(summary.totalAll)}
              </p>
            </div>
            <div className="rounded-xl bg-green-50 p-2 text-center border border-green-100 overflow-hidden">
              <Banknote className="h-4 w-4 mx-auto mb-1 text-green-500" />
              <p className="text-[10px] text-green-600 truncate">Tunai</p>
              <p className="text-xs font-extrabold text-green-700 leading-tight truncate">
                {formatRupiah(summary.totalCash)}
              </p>
            </div>
            <div className="rounded-xl bg-blue-50 p-2 text-center border border-blue-100 overflow-hidden">
              <Landmark className="h-4 w-4 mx-auto mb-1 text-blue-500" />
              <p className="text-[10px] text-blue-600 truncate">Transfer</p>
              <p className="text-xs font-extrabold text-blue-700 leading-tight truncate">
                {formatRupiah(summary.totalTransfer)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Deposit List */}
      <div className={`space-y-3 transition-opacity ${loading && deposits.length > 0 ? 'opacity-50 pointer-events-none' : ''}`}>
        {loading && deposits.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">Memuat data deposit...</p>
        ) : !loading && deposits.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">Tidak ada deposit di kategori ini.</p>
        ) : (
          deposits.map((tx) => {
            const totalDep = (tx.deposit_cash || 0) + (tx.deposit_transfer || 0);
            const hasCash = (tx.deposit_cash || 0) > 0;
            const hasTransfer = (tx.deposit_transfer || 0) > 0;
            const depositAge = tabDeposit === 'belum' ? getDepositAge(tx.created_at) : null;
            const ageBadge = depositAge && (
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                depositAge.overdue
                  ? 'bg-red-100 text-red-700 border-red-300'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}>
                {depositAge.label}
              </span>
            );

            // Determine card style based on deposit type
            let cardBorder = 'border-slate-200';
            let cardBg = 'bg-white';
            let typeBadge = null;
            if (hasCash && hasTransfer) {
              cardBorder = 'border-purple-200';
              cardBg = 'bg-purple-50';
              typeBadge = <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-bold text-purple-700 border border-purple-200">Tunai + Transfer</span>;
            } else if (hasCash) {
              cardBorder = 'border-green-200';
              cardBg = 'bg-green-50';
              typeBadge = <span className="rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold text-green-700 border border-green-200">💵 Tunai</span>;
            } else if (hasTransfer) {
              cardBorder = 'border-blue-200';
              cardBg = 'bg-blue-50';
              typeBadge = <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-700 border border-blue-200">🏦 Transfer</span>;
            }

            return (
              <motion.div
                key={tx.id}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className={`rounded-2xl border-2 ${cardBorder} ${cardBg} p-4 shadow-sm overflow-hidden`}
              >
                <div className="flex items-start justify-between">
                  <div className="overflow-hidden">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <h3 className="font-bold text-slate-900 truncate">{tx.customer_name}</h3>
                      {typeBadge}
                      {ageBadge}
                    </div>
                    <p className="text-xs text-slate-500 truncate">Kamar {tx.room_number} ({tx.apartment_location})</p>
                    <p className="text-xs text-slate-500">Masuk: {formatTime(tx.created_at)}</p>
                    {tx.marketing_name && (
                      <p className="text-xs text-slate-400 truncate">Marketing: {tx.marketing_name}</p>
                    )}
                  </div>
                  <div className="text-right min-w-0">
                    <p className={`text-lg font-extrabold ${tabDeposit === 'belum' ? 'text-amber-600' : 'text-green-600'} truncate`}>
                      {formatRupiah(totalDep)}
                    </p>
                  </div>
                </div>

                {tabDeposit === 'belum' && (
                  <Button
                    onClick={() => setSelectedTx(tx)}
                    className="mt-4 w-full bg-amber-500 text-white hover:bg-amber-600 font-bold"
                  >
                    Kembalikan Deposit
                  </Button>
                )}
                {tabDeposit === 'sudah' && (
                  <div className="mt-4 rounded-xl bg-green-50 px-3 py-2 text-xs text-green-800 border border-green-100 flex justify-between items-center overflow-hidden">
                    <span className="truncate">Dikembalikan: {formatTime(tx.deposit_returned_at)}</span>
                    {tx.deposit_refund_proof_url && (
                      <Dialog>
                        <DialogTrigger asChild>
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-green-700 hover:text-green-800 hover:bg-green-100 flex items-center gap-1">
                            <ImageIcon className="h-3 w-3" /> Lihat Bukti
                          </Button>
                        </DialogTrigger>
                        <DialogContent className="max-w-sm rounded-3xl bg-black/90">
                          <DialogHeader>
                            <DialogTitle className="text-white">Bukti Pengembalian</DialogTitle>
                            <DialogDescription className="text-slate-300">Bukti refund deposit customer {tx.customer_name}.</DialogDescription>
                          </DialogHeader>
                          <img
                            src={resolveStorageUrl(tx.deposit_refund_proof_url)}
                            alt="Bukti Refund"
                            className="w-full rounded-2xl border border-white/20"
                          />
                        </DialogContent>
                      </Dialog>
                    )}
                  </div>
                )}
              </motion.div>
            );
          })
        )}
      </div>

      {/* Pagination Controls */}
      {totalCount > 0 && (
        <div className="space-y-1.5">
          <PaginationControls
            currentPage={currentPage}
            totalPages={totalPages}
            onPageChange={setCurrentPage}
            itemsPerPage={itemsPerPage}
            totalItems={totalCount}
            onPageSizeChange={(size) => { setItemsPerPage(size); setCurrentPage(1); }}
          />
          <p className="text-center text-[11px] text-slate-500">
            Menampilkan {(currentPage - 1) * itemsPerPage + 1}–{Math.min(currentPage * itemsPerPage, totalCount)} dari {totalCount} data
            {' • '}Halaman {currentPage} dari {totalPages}
            {loading && ' • Memuat…'}
          </p>
        </div>
      )}

      {/* Modal Kembalikan Deposit */}
      <Dialog open={!!selectedTx} onOpenChange={(open) => !open && setSelectedTx(null)}>
        <DialogContent className="max-w-sm rounded-3xl bg-white">
          <DialogHeader>
            <DialogTitle>Kembalikan Deposit</DialogTitle>
            <DialogDescription>Customer: {selectedTx?.customer_name}</DialogDescription>
          </DialogHeader>

          <div className="py-4">
            <div className="mb-4 rounded-xl bg-amber-50 p-3 text-center border border-amber-200">
              <p className="text-xs font-semibold text-amber-700">Total Deposit</p>
              <p className="text-2xl font-extrabold text-amber-600">
                {formatRupiah((selectedTx?.deposit_cash || 0) + (selectedTx?.deposit_transfer || 0))}
              </p>
              <div className="flex justify-center gap-3 mt-1 text-xs">
                {(selectedTx?.deposit_cash || 0) > 0 && (
                  <span className="text-green-700 font-medium">💵 Tunai: {formatRupiah(selectedTx.deposit_cash)}</span>
                )}
                {(selectedTx?.deposit_transfer || 0) > 0 && (
                  <span className="text-blue-700 font-medium">🏦 Transfer: {formatRupiah(selectedTx.deposit_transfer)}</span>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-semibold text-slate-700">Bukti Transfer / Pengembalian (Opsional)</label>
              <div className="flex items-center justify-center rounded-xl border-2 border-dashed border-slate-300 p-4">
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => setFileBukti(e.target.files[0])}
                  className="w-full text-sm text-slate-500 file:mr-4 file:rounded-full file:border-0 file:bg-amber-50 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-amber-700 hover:file:bg-amber-100"
                />
              </div>
              {fileBukti && <p className="text-xs text-green-600 font-medium">File terpilih: {fileBukti.name}</p>}
            </div>
          </div>

          <DialogFooter className="flex gap-2 sm:justify-center flex-col sm:flex-row">
            <Button variant="outline" className="w-full" onClick={() => { setSelectedTx(null); setFileBukti(null); }} disabled={uploading}>
              Batal
            </Button>
            <Button className="w-full bg-amber-500 hover:bg-amber-600 font-bold text-white" onClick={handleReturnDeposit} disabled={uploading}>
              {uploading ? 'Memproses...' : 'Kembalikan Deposit'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ManajemenDeposit;