import React, { useEffect, useMemo, useRef, useState } from 'react';
import Select from 'react-select';
import CreatableSelect from 'react-select/creatable';
import { motion } from 'framer-motion';
import { Save, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/use-toast';
import { supabase } from '@/lib/customSupabaseClient';
import { calcEndAt } from '@/lib/roomUtils';
import { compressImageFile } from '@/lib/compressImage';
import { uploadToVercelBlob } from '@/lib/vercelBlobUpload';
import { resolveStorageUrl } from '@/lib/storageUrl';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { findEditConflict, resolveEditCheckout, validateEditTransaksi } from '@/lib/editTransaksi';

// Form edit transaksi check-in (menu Laporan). Komponennya disamakan
// dengan form input baru (FormTransaksiModern): dropdown lokasi → kamar
// berjenjang, marketing/diinput oleh dari daftar, upload berkas dengan
// preview. Bedanya khusus edit: checkout awal dipertahankan bila
// check-in/durasi tidak diubah, checkout bisa diedit manual, tabrakan
// jadwal dicek dengan mengecualikan transaksi itu sendiri, dan field
// yang berubah dari data asli diberi tanda visual.

const RENTAL_TYPE_OPTIONS = [
  { value: 'TRANSIT', label: 'Transit' },
  { value: 'PER_MALAM', label: 'Per malam' },
];
const TRANSIT_DURATION_OPTIONS = ['3 JAM', '6 JAM', '9 JAM', '12 JAM', '24 JAM', 'Custom'];
const OVERNIGHT_DURATION_OPTIONS = ['Promo Malam', 'Fullday', 'Custom'];
const SHIFT_OPTIONS = ['Pagi', 'Malam', 'Long Shift'];
const TRANSFER_TARGET_OPTIONS = ['Kakarama', 'Marketing'];

const formatRupiahInput = (value) => {
  const numeric = String(value ?? '').replace(/\D/g, '');
  return numeric ? new Intl.NumberFormat('id-ID').format(Number(numeric)) : '';
};
const parseRupiahInput = (value) => Number(String(value ?? '').replace(/\D/g, '')) || 0;
const formatRupiah = (value) =>
  new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(value || 0);

const toDateTimeLocalValue = (dateLike) => {
  const date = new Date(dateLike);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const formatDateTime = (dateLike) => {
  const date = new Date(dateLike);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('id-ID', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
};

// Sama seperti gaya react-select di FormTransaksiModern; border kuning
// bila nilai sudah berubah dari data asli.
const selectStyles = (changed) => ({
  control: (base, state) => ({
    ...base,
    minHeight: 46,
    borderRadius: 16,
    borderColor: changed ? '#f59e0b' : state.isFocused ? '#0f172a' : '#cbd5e1',
    borderWidth: changed ? 2 : 1,
    boxShadow: 'none',
    ':hover': { borderColor: changed ? '#f59e0b' : '#334155' },
  }),
  valueContainer: (base) => ({ ...base, paddingLeft: 12, paddingRight: 12 }),
  menu: (base) => ({ ...base, borderRadius: 12, overflow: 'hidden' }),
  menuPortal: (base) => ({ ...base, zIndex: 9999 }),
});

const inputClass = (changed) =>
  `w-full rounded-xl border-2 px-4 py-2.5 text-gray-900 outline-none focus:border-slate-700 ${changed ? 'border-amber-400 bg-amber-50' : 'border-slate-300'}`;

const FieldLabel = ({ children, changed }) => (
  <label className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-700">
    {children}
    {changed && (
      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-700">
        berubah
      </span>
    )}
  </label>
);

const FieldError = ({ message }) =>
  message ? <p className="mt-1.5 text-xs font-medium text-red-600">{message}</p> : null;

// Nilai awal form dari baris transaksi. Jenis/label durasi tidak tersimpan
// di database, jadi ditebak dari rental_duration + jam checkout seperti
// tampilan kartu Laporan; tebakan ini tidak mengubah data karena checkout
// & rental_duration awal dipertahankan selama jadwal tidak disentuh.
const buildInitialForm = (transaksi) => {
  const checkinAt = transaksi.checkin_at || transaksi.created_at;
  const checkoutAt = transaksi.checkout_at || calcEndAt(transaksi).toISOString();
  const durationHours = Number(transaksi.rental_duration || 0);
  const isPerMalam = durationHours >= 12
    && (new Date(checkoutAt).getHours() === 12 || durationHours > 24);
  const knownTransit = ['3 JAM', '6 JAM', '9 JAM', '12 JAM', '24 JAM'];
  let durationLabel;
  let customDuration;
  if (isPerMalam) {
    const nights = Math.max(Math.ceil(durationHours / 24), 1);
    durationLabel = durationHours > 24 ? 'Custom' : durationHours <= 15 ? 'Promo Malam' : 'Fullday';
    customDuration = String(nights);
  } else {
    durationLabel = knownTransit.includes(`${durationHours} JAM`) ? `${durationHours} JAM` : 'Custom';
    customDuration = String(durationHours || 1);
  }
  return {
    customer_name: transaksi.customer_name || '',
    apartment_location: transaksi.apartment_location || '',
    room_number: transaksi.room_number || '',
    marketing_name: transaksi.marketing_name || '',
    input_by: transaksi.input_by || '',
    shift: transaksi.shift || '',
    transfer_to: transaksi.transfer_to || '',
    checkin_at: toDateTimeLocalValue(checkinAt),
    rental_type: isPerMalam ? 'PER_MALAM' : 'TRANSIT',
    duration_label: durationLabel,
    custom_duration: customDuration,
    cash_amount: formatRupiahInput(transaksi.cash_amount),
    transfer_amount: formatRupiahInput(transaksi.transfer_amount),
    marketing_fee: formatRupiahInput(transaksi.marketing_fee),
    deposit_cash: formatRupiahInput(transaksi.deposit_cash),
    deposit_transfer: formatRupiahInput(transaksi.deposit_transfer),
    ktp_image_url: transaksi.ktp_image_url || '',
    transfer_proof_url: transaksi.transfer_proof_url || '',
    // Patokan checkout awal (bukan field form): dipertahankan apa adanya
    // selama check-in/durasi tidak diubah dan checkout tidak diedit manual.
    original_checkin_at: checkinAt,
    original_checkout_at: checkoutAt,
    original_rental_duration: durationHours,
  };
};

const EditTransaksiModal = ({ transaksi, onClose, onSave }) => {
  const { userRole } = useAuth();
  // Form input baru: marketing bisa ditambah baru oleh admin/super_admin,
  // karyawan hanya memilih dari daftar. Edit di Laporan hanya terbuka
  // untuk super_admin / admin ber-PIN, jadi ikuti aturan yang sama.
  const canCreateMarketing = userRole === 'admin' || userRole === 'super_admin';

  const [initialForm] = useState(() => buildInitialForm(transaksi));
  const [formData, setFormData] = useState(initialForm);
  const [manualCheckoutAt, setManualCheckoutAt] = useState('');
  const [refs, setRefs] = useState({ lokasi: [], kamar: [], marketing: [], karyawan: [] });
  const [ktpFile, setKtpFile] = useState(null);
  const [buktiTransferFile, setBuktiTransferFile] = useState(null);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const ktpInputRef = useRef(null);
  const transferInputRef = useRef(null);
  const selectPortalTarget = typeof document !== 'undefined' ? document.body : null;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [{ data: lokasi }, { data: kamar }, { data: marketing }, { data: karyawan }] = await Promise.all([
        supabase.from('lokasi_apartemen').select('name').order('name'),
        supabase.from('nomor_kamar').select('name, lokasi').order('name'),
        supabase.from('marketing_list').select('name').order('name'),
        supabase.from('karyawan_list').select('name').order('name'),
      ]);
      if (!cancelled) {
        setRefs({
          lokasi: lokasi || [],
          kamar: kamar || [],
          marketing: marketing || [],
          karyawan: karyawan || [],
        });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const set = (field, value) => setFormData((prev) => ({ ...prev, [field]: value }));

  // Opsi dropdown; nilai lama yang sudah tidak ada di daftar tetap
  // ditampilkan sebagai opsi agar tidak hilang diam-diam saat form dibuka.
  const withCurrentOption = (options, current) =>
    current && !options.some((o) => o.value === current)
      ? [{ value: current, label: current }, ...options]
      : options;
  const lokasiOptions = useMemo(
    () => withCurrentOption(refs.lokasi.map((x) => ({ value: x.name, label: x.name })), formData.apartment_location),
    [refs.lokasi, formData.apartment_location],
  );
  const kamarOptions = useMemo(
    () => withCurrentOption(
      refs.kamar
        .filter((x) => x.lokasi === formData.apartment_location)
        .map((x) => ({ value: x.name, label: x.name })),
      formData.room_number,
    ),
    [refs.kamar, formData.apartment_location, formData.room_number],
  );
  const marketingOptions = useMemo(
    () => withCurrentOption(refs.marketing.map((x) => ({ value: x.name, label: x.name })), formData.marketing_name),
    [refs.marketing, formData.marketing_name],
  );
  const karyawanOptions = useMemo(
    () => withCurrentOption(refs.karyawan.map((x) => ({ value: x.name, label: x.name })), formData.input_by),
    [refs.karyawan, formData.input_by],
  );

  const handleCreateMarketing = async (value) => {
    const trimmed = String(value || '').trim();
    if (!trimmed) return;
    try {
      const exists = refs.marketing.some((item) => item.name.toLowerCase() === trimmed.toLowerCase());
      if (!exists) {
        const { error } = await supabase.from('marketing_list').insert({ name: trimmed });
        if (error) throw error;
        setRefs((prev) => ({ ...prev, marketing: [...prev.marketing, { name: trimmed }] }));
        toast({ title: 'Marketing baru ditambahkan', description: trimmed });
      }
      set('marketing_name', trimmed);
    } catch (error) {
      toast({ title: 'Gagal menambahkan data', description: error.message, variant: 'destructive' });
    }
  };

  // Sama seperti form input baru: nama Input Oleh baru bisa ditambah
  // admin/super_admin (policy insert karyawan_list), nama yang sudah
  // ada beda kapitalisasi dipilih apa adanya, bukan diduplikat.
  const handleCreateKaryawan = async (value) => {
    const trimmed = String(value || '').trim();
    if (!trimmed) return;
    try {
      const existing = refs.karyawan.find(
        (item) => item.name.toLowerCase() === trimmed.toLowerCase()
      );
      if (existing) {
        set('input_by', existing.name);
        return;
      }
      const { error } = await supabase.from('karyawan_list').insert({ name: trimmed });
      if (error) throw error;
      setRefs((prev) => ({
        ...prev,
        karyawan: [...prev.karyawan, { name: trimmed }].sort((a, b) =>
          a.name.localeCompare(b.name)
        ),
      }));
      set('input_by', trimmed);
      toast({ title: 'Karyawan baru ditambahkan', description: trimmed });
    } catch (error) {
      toast({ title: 'Gagal menambahkan karyawan', description: error.message, variant: 'destructive' });
    }
  };

  // Jadwal dianggap berubah hanya bila check-in (presisi menit) atau
  // pilihan durasi berbeda dari awal; memilih ulang nilai yang sama
  // tidak memicu hitung ulang checkout.
  const scheduleChanged =
    formData.checkin_at !== initialForm.checkin_at
    || formData.rental_type !== initialForm.rental_type
    || formData.duration_label !== initialForm.duration_label
    || (formData.duration_label === 'Custom' && formData.custom_duration !== initialForm.custom_duration);

  const checkout = useMemo(() => resolveEditCheckout({
    originalCheckinAt: initialForm.original_checkin_at,
    originalCheckoutAt: initialForm.original_checkout_at,
    originalRentalDuration: initialForm.original_rental_duration,
    checkinAt: formData.checkin_at ? new Date(formData.checkin_at) : new Date(),
    rentalType: formData.rental_type,
    durationLabel: formData.duration_label,
    customDuration: formData.custom_duration,
    scheduleChanged,
    manualCheckoutAt: manualCheckoutAt ? new Date(manualCheckoutAt) : null,
  }), [initialForm, formData.checkin_at, formData.rental_type, formData.duration_label, formData.custom_duration, scheduleChanged, manualCheckoutAt]);

  const totalBayar = parseRupiahInput(formData.cash_amount) + parseRupiahInput(formData.transfer_amount);
  const totalDeposit = parseRupiahInput(formData.deposit_cash) + parseRupiahInput(formData.deposit_transfer);
  const depositReturnedAt = transaksi.deposit_returned_at || null;

  // Tanda visual field yang berubah dari data asli.
  const changed = useMemo(() => {
    const moneyChanged = (field) => parseRupiahInput(formData[field]) !== parseRupiahInput(initialForm[field]);
    return {
      customer_name: formData.customer_name.trim() !== initialForm.customer_name.trim(),
      apartment_location: formData.apartment_location !== initialForm.apartment_location,
      room_number: formData.room_number !== initialForm.room_number,
      marketing_name: formData.marketing_name !== initialForm.marketing_name,
      input_by: formData.input_by !== initialForm.input_by,
      shift: formData.shift !== initialForm.shift,
      transfer_to: formData.transfer_to !== initialForm.transfer_to,
      checkin_at: formData.checkin_at !== initialForm.checkin_at,
      checkout_at: Math.floor(checkout.checkoutDate.getTime() / 60000)
        !== Math.floor(new Date(initialForm.original_checkout_at).getTime() / 60000),
      duration: scheduleChanged && formData.checkin_at === initialForm.checkin_at,
      cash_amount: moneyChanged('cash_amount'),
      transfer_amount: moneyChanged('transfer_amount'),
      marketing_fee: moneyChanged('marketing_fee'),
      deposit_cash: moneyChanged('deposit_cash'),
      deposit_transfer: moneyChanged('deposit_transfer'),
      ktp_image_url: Boolean(ktpFile) || formData.ktp_image_url !== initialForm.ktp_image_url,
      transfer_proof_url: Boolean(buktiTransferFile) || formData.transfer_proof_url !== initialForm.transfer_proof_url,
    };
  }, [formData, initialForm, checkout, scheduleChanged, ktpFile, buktiTransferFile]);

  const [ktpPreviewUrl, setKtpPreviewUrl] = useState(null);
  const [buktiPreviewUrl, setBuktiPreviewUrl] = useState(null);
  useEffect(() => {
    if (!ktpFile) { setKtpPreviewUrl(null); return undefined; }
    const url = URL.createObjectURL(ktpFile);
    setKtpPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [ktpFile]);
  useEffect(() => {
    if (!buktiTransferFile) { setBuktiPreviewUrl(null); return undefined; }
    const url = URL.createObjectURL(buktiTransferFile);
    setBuktiPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [buktiTransferFile]);

  // Jalur upload yang sama dengan form input baru: kompres lalu
  // uploadToVercelBlob ke folder ktp-images / transfer-proofs.
  const handleImagePick = async (field, file) => {
    if (!file) return;
    try {
      const compressed = await compressImageFile(file);
      if (field === 'ktp') setKtpFile(compressed);
      if (field === 'bukti') setBuktiTransferFile(compressed);
    } catch (err) {
      toast({ title: 'Gagal memproses gambar', description: err?.message || 'Coba gambar lain.', variant: 'destructive' });
    }
  };

  const renderBerkas = ({ label, field, file, previewUrl, existingUrl, inputRef, urlField, changedFlag }) => {
    const displayUrl = previewUrl || (existingUrl ? resolveStorageUrl(existingUrl) : null);
    return (
      <div>
        <FieldLabel changed={changedFlag}>{label}</FieldLabel>
        {displayUrl && (
          <img src={displayUrl} alt={label} className="mb-2 max-h-40 w-full rounded-xl border object-contain bg-slate-50" />
        )}
        <div className="flex gap-2">
          <label className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5 text-sm font-medium text-slate-700">
            <Upload className="h-4 w-4 text-slate-500" />
            {file ? file.name : displayUrl ? 'Ganti berkas' : 'Upload berkas'}
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => handleImagePick(field, e.target.files?.[0] || null)}
            />
          </label>
          {(file || existingUrl) && (
            <Button
              type="button"
              variant="outline"
              className="rounded-xl text-red-600"
              onClick={() => {
                if (field === 'ktp') setKtpFile(null);
                if (field === 'bukti') setBuktiTransferFile(null);
                set(urlField, '');
                if (inputRef.current) inputRef.current.value = '';
              }}
            >
              Hapus
            </Button>
          )}
        </div>
      </div>
    );
  };

  // Anti-double-booking yang sama dengan form input baru, mengecualikan
  // transaksi yang sedang diedit. Fail-closed: ketersediaan tidak bisa
  // dipastikan → jangan simpan.
  const findRoomConflict = async (checkInDate, checkoutDate) => {
    const { data, error } = await supabase
      .from('transactions')
      .select('id, customer_name, checkin_at, checkout_at, rental_duration, created_at')
      .eq('apartment_location', formData.apartment_location)
      .eq('room_number', formData.room_number)
      .neq('id', transaksi.id)
      .or(`checkin_at.lt.${checkoutDate.toISOString()},checkin_at.is.null`)
      .or(`checkout_at.gt.${checkInDate.toISOString()},checkout_at.is.null`)
      .order('checkin_at', { ascending: false })
      .limit(10);
    if (error) {
      throw new Error('Gagal memeriksa ketersediaan kamar, perubahan belum disimpan. Coba lagi sebentar.');
    }
    return findEditConflict(data || [], checkInDate, checkoutDate, transaksi.id);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSaving) return;
    const checkInDate = formData.checkin_at ? new Date(formData.checkin_at) : new Date(NaN);
    const values = {
      customer_name: formData.customer_name,
      apartment_location: formData.apartment_location,
      room_number: formData.room_number,
      cash_amount: parseRupiahInput(formData.cash_amount),
      transfer_amount: parseRupiahInput(formData.transfer_amount),
      marketing_fee: parseRupiahInput(formData.marketing_fee),
      deposit_cash: parseRupiahInput(formData.deposit_cash),
      deposit_transfer: parseRupiahInput(formData.deposit_transfer),
      rentalType: formData.rental_type,
      durationLabel: formData.duration_label,
      customDuration: formData.custom_duration,
      checkin_at: checkInDate,
      checkout_at: checkout.checkoutDate,
    };
    const validationErrors = validateEditTransaksi(values);
    setErrors(validationErrors);
    if (Object.keys(validationErrors).length > 0) {
      setFormError('Ada isian yang belum valid, periksa field bertanda merah.');
      return;
    }

    setIsSaving(true);
    setFormError('');
    try {
      const conflictMessage = (conflict) =>
        `Kamar ${formData.room_number} di ${formData.apartment_location} bentrok dengan transaksi`
        + `${conflict.customer_name ? ` (${conflict.customer_name})` : ''} `
        + `${formatDateTime(conflict.checkin_at || conflict.created_at)} – ${formatDateTime(calcEndAt(conflict))}. `
        + 'Perubahan tidak disimpan; pilih kamar lain atau ubah jam check-in/checkout.';

      const earlyConflict = await findRoomConflict(checkInDate, checkout.checkoutDate);
      if (earlyConflict) {
        setFormError(conflictMessage(earlyConflict));
        return;
      }

      const [ktpUrl, transferProofUrl] = await Promise.all([
        ktpFile ? uploadToVercelBlob(ktpFile, 'ktp-images') : Promise.resolve(formData.ktp_image_url || null),
        buktiTransferFile
          ? uploadToVercelBlob(buktiTransferFile, 'transfer-proofs')
          : Promise.resolve(formData.transfer_proof_url || null),
      ]);

      // Cek ulang tepat sebelum simpan untuk mempersempit celah balapan.
      const conflict = await findRoomConflict(checkInDate, checkout.checkoutDate);
      if (conflict) {
        setFormError(conflictMessage(conflict));
        return;
      }

      const saved = await onSave({
        id: transaksi.id,
        customer_name: formData.customer_name.trim(),
        apartment_location: formData.apartment_location,
        room_number: formData.room_number,
        marketing_name: formData.marketing_name || null,
        checkin_at: checkInDate.toISOString(),
        checkout_at: checkout.checkoutDate.toISOString(),
        rental_duration: checkout.rentalHours,
        shift: formData.shift || null,
        input_by: formData.input_by || null,
        cash_amount: values.cash_amount,
        transfer_amount: values.transfer_amount,
        transfer_to: formData.transfer_to || null,
        marketing_fee: values.marketing_fee,
        deposit_cash: values.deposit_cash,
        deposit_transfer: values.deposit_transfer,
        ktp_image_url: ktpUrl,
        transfer_proof_url: transferProofUrl,
      });
      // onSave mengembalikan false bila simpan gagal (toast sudah tampil
      // di pemanggil); form tetap terbuka agar isian tidak hilang.
      if (saved === false) {
        setFormError('Gagal menyimpan, periksa pesan kesalahan lalu coba lagi.');
      }
    } catch (error) {
      setFormError(error?.message || 'Gagal menyimpan perubahan.');
    } finally {
      setIsSaving(false);
    }
  };

  const durationOptions = formData.rental_type === 'PER_MALAM' ? OVERNIGHT_DURATION_OPTIONS : TRANSIT_DURATION_OPTIONS;
  const MarketingSelect = canCreateMarketing ? CreatableSelect : Select;
  const KaryawanSelect = canCreateMarketing ? CreatableSelect : Select;

  const moneyField = (field, label) => (
    <div>
      <FieldLabel changed={changed[field]}>{label}</FieldLabel>
      <input
        type="text"
        inputMode="numeric"
        value={formData[field]}
        onChange={(e) => set(field, formatRupiahInput(e.target.value))}
        className={inputClass(changed[field])}
        placeholder="0"
      />
      <FieldError message={errors[field]} />
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 pb-24 pt-4">
      <motion.div
        initial={{ scale: 0.92, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        className="flex max-h-[92dvh] w-full max-w-lg flex-col rounded-3xl bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b p-4">
          <h2 className="text-lg font-bold text-gray-900">Edit Transaksi</h2>
          <Button variant="ghost" size="icon" onClick={onClose} disabled={isSaving}><X className="h-5 w-5" /></Button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <div>
              <FieldLabel changed={changed.customer_name}>Nama Customer *</FieldLabel>
              <input
                type="text"
                value={formData.customer_name}
                onChange={(e) => set('customer_name', e.target.value)}
                className={inputClass(changed.customer_name)}
              />
              <FieldError message={errors.customer_name} />
            </div>

            {/* Lokasi → kamar berjenjang, sama seperti form input baru */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <FieldLabel changed={changed.apartment_location}>Lokasi Apartemen *</FieldLabel>
                <Select
                  styles={selectStyles(changed.apartment_location)}
                  menuPortalTarget={selectPortalTarget}
                  options={lokasiOptions}
                  placeholder="Pilih lokasi..."
                  value={lokasiOptions.find((x) => x.value === formData.apartment_location) || null}
                  onChange={(opt) => {
                    set('apartment_location', opt?.value || '');
                    set('room_number', '');
                  }}
                  isClearable
                />
                <FieldError message={errors.apartment_location} />
              </div>
              <div>
                <FieldLabel changed={changed.room_number}>Nomor Kamar *</FieldLabel>
                <Select
                  styles={selectStyles(changed.room_number)}
                  menuPortalTarget={selectPortalTarget}
                  options={kamarOptions}
                  placeholder={formData.apartment_location ? 'Pilih nomor kamar...' : 'Pilih lokasi terlebih dahulu'}
                  value={kamarOptions.find((x) => x.value === formData.room_number) || null}
                  onChange={(opt) => set('room_number', opt?.value || '')}
                  isDisabled={!formData.apartment_location}
                  isClearable
                />
                <FieldError message={errors.room_number} />
              </div>
            </div>

            <div>
              <FieldLabel changed={changed.marketing_name}>Nama Marketing</FieldLabel>
              <MarketingSelect
                styles={selectStyles(changed.marketing_name)}
                menuPortalTarget={selectPortalTarget}
                options={marketingOptions}
                placeholder={canCreateMarketing ? 'Pilih marketing atau tambah baru...' : 'Pilih marketing...'}
                value={marketingOptions.find((x) => x.value === formData.marketing_name) || null}
                onChange={(opt) => set('marketing_name', opt?.value || '')}
                onCreateOption={canCreateMarketing ? handleCreateMarketing : undefined}
                formatCreateLabel={(inputValue) => `Tambah marketing: ${inputValue}`}
                isClearable
              />
            </div>

            <div>
              <FieldLabel changed={changed.checkin_at}>Waktu Check-in *</FieldLabel>
              <input
                type="datetime-local"
                value={formData.checkin_at}
                onChange={(e) => set('checkin_at', e.target.value)}
                className={inputClass(changed.checkin_at)}
              />
              <FieldError message={errors.checkin_at} />
            </div>

            <div>
              <FieldLabel changed={changed.duration}>Durasi Sewa *</FieldLabel>
              <div className="mb-2 grid grid-cols-2 gap-2">
                {RENTAL_TYPE_OPTIONS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => setFormData((prev) => ({ ...prev, rental_type: item.value, duration_label: '', custom_duration: '1' }))}
                    className={`rounded-xl px-2 py-2.5 text-xs font-semibold ${formData.rental_type === item.value ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-800'}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {durationOptions.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => set('duration_label', d)}
                    className={`rounded-xl px-2 py-2.5 text-xs font-semibold ${formData.duration_label === d ? 'bg-blue-500 text-white' : 'bg-gray-100 text-gray-800'}`}
                  >
                    {d}
                  </button>
                ))}
              </div>
              {formData.duration_label === 'Custom' && (
                <input
                  type="number"
                  min={1}
                  max={formData.rental_type === 'PER_MALAM' ? 30 : 168}
                  value={formData.custom_duration}
                  onChange={(e) => set('custom_duration', e.target.value)}
                  className={`mt-2 ${inputClass(false)}`}
                  placeholder={formData.rental_type === 'PER_MALAM' ? 'Jumlah malam' : 'Jumlah jam'}
                />
              )}
              <FieldError message={errors.durationLabel || errors.customDuration} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <FieldLabel changed={changed.shift}>Shift</FieldLabel>
                <div className="flex flex-col gap-1.5">
                  {SHIFT_OPTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => set('shift', formData.shift === s ? '' : s)}
                      className={`rounded-xl px-3 py-2 text-xs font-semibold ${formData.shift === s ? 'bg-pink-500 text-white' : 'bg-gray-100 text-gray-800'}`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <FieldLabel changed={changed.input_by}>Diinput oleh</FieldLabel>
                <KaryawanSelect
                  styles={selectStyles(changed.input_by)}
                  menuPortalTarget={selectPortalTarget}
                  options={karyawanOptions}
                  placeholder={canCreateMarketing ? 'Pilih karyawan atau tambah baru...' : 'Pilih karyawan...'}
                  value={karyawanOptions.find((x) => x.value === formData.input_by) || null}
                  onChange={(opt) => set('input_by', opt?.value || '')}
                  onCreateOption={canCreateMarketing ? handleCreateKaryawan : undefined}
                  isClearable
                  formatCreateLabel={(inputValue) => `Tambah karyawan: ${inputValue}`}
                />
              </div>
            </div>

            <div className="space-y-3 rounded-2xl bg-slate-50 p-4">
              <h3 className="text-sm font-bold text-gray-800">💳 Pembayaran Sewa</h3>
              {moneyField('cash_amount', 'Tunai (Rp)')}
              {moneyField('transfer_amount', 'Transfer (Rp)')}
              <div>
                <FieldLabel changed={changed.transfer_to}>Transfer Ke</FieldLabel>
                <div className="grid grid-cols-2 gap-2">
                  {TRANSFER_TARGET_OPTIONS.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => set('transfer_to', formData.transfer_to === item ? '' : item)}
                      className={`rounded-xl px-3 py-2.5 text-sm font-semibold ${formData.transfer_to === item ? 'bg-slate-900 text-white' : 'bg-gray-100 text-gray-800'}`}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </div>
              {moneyField('marketing_fee', 'Fee Marketing (Rp)')}
            </div>

            <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <h3 className="text-sm font-bold text-amber-800">💰 Deposit (opsional)</h3>
              <p className="text-xs text-amber-600">
                Kosongkan jika cs tidak deposit. Status pengembalian hanya ditampilkan di ringkasan,
                diubah lewat Manajemen Deposit.
              </p>
              {moneyField('deposit_cash', 'Deposit Tunai (Rp)')}
              {moneyField('deposit_transfer', 'Deposit Transfer (Rp)')}
            </div>

            <div className="space-y-4 rounded-2xl bg-slate-50 p-4">
              <h3 className="text-sm font-bold text-gray-800">📎 Berkas</h3>
              {renderBerkas({
                label: 'KTP',
                field: 'ktp',
                file: ktpFile,
                previewUrl: ktpPreviewUrl,
                existingUrl: formData.ktp_image_url,
                inputRef: ktpInputRef,
                urlField: 'ktp_image_url',
                changedFlag: changed.ktp_image_url,
              })}
              {renderBerkas({
                label: 'Bukti Transfer',
                field: 'bukti',
                file: buktiTransferFile,
                previewUrl: buktiPreviewUrl,
                existingUrl: formData.transfer_proof_url,
                inputRef: transferInputRef,
                urlField: 'transfer_proof_url',
                changedFlag: changed.transfer_proof_url,
              })}
            </div>
          </div>

          {/* Ringkasan selalu kelihatan, nempel di atas footer */}
          <div className="border-t bg-slate-50 px-5 py-3">
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-slate-700">
              <p>Check-in: <span className="font-semibold text-slate-900">{formData.checkin_at ? formatDateTime(formData.checkin_at) : '-'}</span></p>
              <p>Total bayar: <span className="font-semibold text-slate-900">{formatRupiah(totalBayar)}</span></p>
              <p>
                Deposit: <span className="font-semibold text-slate-900">{formatRupiah(totalDeposit)}</span>
                {' · '}
                {totalDeposit > 0
                  ? depositReturnedAt
                    ? `sudah dikembalikan (${formatDateTime(depositReturnedAt)})`
                    : 'belum dikembalikan'
                  : 'tidak ada deposit'}
              </p>
              <p>
                Checkout:{' '}
                <span className="font-semibold text-slate-900">{formatDateTime(checkout.checkoutDate)}</span>
                {' '}
                <span className="text-slate-500">
                  ({checkout.manual ? 'manual' : checkout.preserved ? 'dari data awal' : 'hasil hitungan'})
                </span>
              </p>
            </div>
            <div className="mt-2 flex items-end gap-2">
              <div className="flex-1">
                <FieldLabel changed={changed.checkout_at}>Checkout (bisa diedit manual)</FieldLabel>
                <input
                  type="datetime-local"
                  value={manualCheckoutAt || toDateTimeLocalValue(checkout.checkoutDate)}
                  onChange={(e) => setManualCheckoutAt(e.target.value)}
                  className={`${inputClass(changed.checkout_at)} bg-white py-2`}
                />
              </div>
              {manualCheckoutAt && (
                <Button type="button" variant="outline" className="rounded-xl" onClick={() => setManualCheckoutAt('')}>
                  Ikuti hitungan
                </Button>
              )}
            </div>
            <FieldError message={errors.checkout_at} />
            {formError && (
              <p className="mt-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700" role="alert">
                {formError}
              </p>
            )}
          </div>

          <div className="flex gap-2 border-t p-4">
            <Button type="button" variant="outline" className="flex-1 rounded-xl py-3 font-bold" onClick={onClose} disabled={isSaving}>
              Batal
            </Button>
            <Button type="submit" disabled={isSaving} className="flex-[2] rounded-xl bg-green-500 py-3 font-bold text-white hover:bg-green-600 disabled:opacity-60">
              <Save className="mr-2 h-5 w-5" /> {isSaving ? 'Menyimpan...' : 'Simpan Perubahan'}
            </Button>
          </div>
        </form>
      </motion.div>
    </div>
  );
};

export default EditTransaksiModal;
