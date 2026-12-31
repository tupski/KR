import { describe, expect, it } from 'vitest';
import {
  buildEditDiff,
  findEditConflict,
  groupEditHistoryByTransaction,
  resolveEditCheckout,
  validateEditTransaksi,
} from './editTransaksi';

describe('resolveEditCheckout — checkout dipertahankan', () => {
  // Tamu transit 6 jam check-in 10:00, tapi checkout aktual 14:30
  // (keluar lebih awal, checkout_at ditimpa jam sebenarnya).
  const base = {
    originalCheckinAt: '2026-12-30T10:00:00+07:00',
    originalCheckoutAt: '2026-12-30T14:30:00+07:00',
    originalRentalDuration: 6,
    checkinAt: '2026-12-30T10:00:00+07:00',
    rentalType: 'TRANSIT',
    durationLabel: '6 JAM',
    customDuration: '6',
  };

  it('check-in & durasi tidak diubah → checkout awal dipertahankan, bukan dihitung ulang', () => {
    const result = resolveEditCheckout({ ...base, scheduleChanged: false });
    expect(result.preserved).toBe(true);
    expect(result.checkoutDate.toISOString()).toBe(new Date(base.originalCheckoutAt).toISOString());
    expect(result.rentalHours).toBe(6);
  });

  it('jadwal berubah → checkout dihitung ulang dari check-in + durasi', () => {
    const result = resolveEditCheckout({
      ...base,
      scheduleChanged: true,
      checkinAt: '2026-12-30T11:00:00+07:00',
    });
    expect(result.preserved).toBe(false);
    expect(result.checkoutDate.getTime()).toBe(new Date('2026-12-30T17:00:00+07:00').getTime());
    expect(result.rentalHours).toBe(6);
  });

  it('checkout manual menang atas hitungan durasi dan menentukan rental_duration', () => {
    const result = resolveEditCheckout({
      ...base,
      scheduleChanged: true,
      manualCheckoutAt: '2026-12-30T13:15:00+07:00',
    });
    expect(result.manual).toBe(true);
    expect(result.checkoutDate.getTime()).toBe(new Date('2026-12-30T13:15:00+07:00').getTime());
    expect(result.rentalHours).toBe(4); // 3 jam 15 menit dibulatkan ke atas
  });

  it('checkout awal null → dipertahankan dari check-in + rental_duration lama', () => {
    const result = resolveEditCheckout({ ...base, originalCheckoutAt: null, scheduleChanged: false });
    expect(result.checkoutDate.getTime()).toBe(new Date('2026-12-30T16:00:00+07:00').getTime());
  });
});

describe('findEditConflict — tabrakan jadwal saat edit', () => {
  const start = new Date('2026-12-30T10:00:00+07:00');
  const end = new Date('2026-12-30T16:00:00+07:00');
  const self = {
    id: 'tx-self',
    customer_name: 'Sendiri',
    checkin_at: '2026-12-30T10:00:00+07:00',
    checkout_at: '2026-12-30T16:00:00+07:00',
    rental_duration: 6,
  };
  const other = {
    id: 'tx-lain',
    customer_name: 'Tamu Lain',
    checkin_at: '2026-12-30T15:00:00+07:00',
    checkout_at: '2026-12-30T18:00:00+07:00',
    rental_duration: 3,
  };

  it('transaksi itu sendiri dikecualikan — edit tanpa pindah jadwal tidak bentrok', () => {
    expect(findEditConflict([self], start, end, 'tx-self')).toBeNull();
  });

  it('bentrok dengan transaksi lain di unit yang sama terdeteksi', () => {
    const conflict = findEditConflict([self, other], start, end, 'tx-self');
    expect(conflict?.id).toBe('tx-lain');
  });

  it('checkout lama == check-in baru tidak bentrok', () => {
    const before = {
      id: 'tx-sebelum',
      checkin_at: '2026-12-30T04:00:00+07:00',
      checkout_at: '2026-12-30T10:00:00+07:00',
      rental_duration: 6,
    };
    expect(findEditConflict([before], start, end, 'tx-self')).toBeNull();
  });

  it('baris lama tanpa checkout_at dihitung dari check-in + durasi', () => {
    const legacy = {
      id: 'tx-legacy',
      checkin_at: '2026-12-30T08:00:00+07:00',
      checkout_at: null,
      rental_duration: 6, // berakhir 14:00, tumpang tindih 10:00–16:00
    };
    expect(findEditConflict([legacy], start, end, 'tx-self')?.id).toBe('tx-legacy');
  });
});

describe('buildEditDiff / groupEditHistoryByTransaction — riwayat diedit', () => {
  const before = {
    customer_name: 'Budi Santoso',
    apartment_location: 'Sky House BSD',
    room_number: 'A101',
    marketing_name: 'Rina',
    checkin_at: '2026-12-30T10:00:45+07:00',
    checkout_at: '2026-12-30T16:00:00+07:00',
    rental_duration: 6,
    cash_amount: 200000,
    transfer_amount: 0,
    deposit_cash: 100000,
    ktp_image_url: 'https://contoh/ktp-lama.jpg',
  };

  it('hanya field yang berubah yang tampil, dengan label dan format Rupiah', () => {
    const after = { ...before, cash_amount: 250000, room_number: 'A102' };
    const diffs = buildEditDiff(before, after);
    expect(diffs.map((d) => d.field)).toEqual(['room_number', 'cash_amount']);
    expect(diffs[1]).toMatchObject({ label: 'Tunai', before: 'Rp200.000', after: 'Rp250.000' });
  });

  it('perbedaan detik pada check-in dan kapitalisasi nama bukan perubahan', () => {
    const after = {
      ...before,
      customer_name: 'budi santoso',
      checkin_at: '2026-12-30T10:00:00+07:00',
    };
    expect(buildEditDiff(before, after)).toEqual([]);
  });

  it('berkas berubah ditampilkan tanpa URL mentah; null vs kosong sama', () => {
    const after = { ...before, ktp_image_url: 'https://contoh/ktp-baru.jpg', transfer_to: '' };
    const diffs = buildEditDiff({ ...before, transfer_to: null }, after);
    expect(diffs).toEqual([
      { field: 'ktp_image_url', label: 'Berkas KTP', before: '(berkas terlampir)', after: '(berkas terlampir)' },
    ]);
  });

  it('log dikelompokkan per transaksi, terbaru dulu, log tanpa transaction_id diabaikan', () => {
    const logs = [
      {
        id: 1,
        created_at: '2026-12-30T12:00:00+07:00',
        user_name: 'Angga',
        details: 'Customer: Budi',
        metadata: { transaction_id: 'tx-1', before, after: { ...before, cash_amount: 250000 } },
      },
      {
        id: 2,
        created_at: '2026-12-30T13:00:00+07:00',
        user_name: null,
        role: 'admin',
        details: 'Customer: Budi',
        metadata: { transaction_id: 'tx-1', before, after: { ...before, room_number: 'A102' } },
      },
      {
        id: 3,
        created_at: '2026-12-30T14:00:00+07:00',
        user_name: 'Angga',
        metadata: { before, after: before },
      },
    ];
    const grouped = groupEditHistoryByTransaction(logs);
    expect(Object.keys(grouped)).toEqual(['tx-1']);
    expect(grouped['tx-1'].map((e) => e.id)).toEqual([2, 1]);
    expect(grouped['tx-1'][0].editedBy).toBe('admin');
    expect(grouped['tx-1'][1].diffs).toHaveLength(1);
  });
});

describe('validateEditTransaksi', () => {
  const valid = {
    customer_name: 'Budi',
    apartment_location: 'Sky House BSD',
    room_number: 'A101',
    cash_amount: 200000,
    transfer_amount: 0,
    marketing_fee: 0,
    deposit_cash: 0,
    deposit_transfer: 0,
    rentalType: 'TRANSIT',
    durationLabel: '6 JAM',
    customDuration: '6',
    checkin_at: '2026-12-30T10:00:00+07:00',
    checkout_at: '2026-12-30T16:00:00+07:00',
  };

  it('data valid lolos', () => {
    expect(validateEditTransaksi(valid)).toEqual({});
  });

  it('nama kosong, nominal negatif, durasi custom tidak valid, checkout sebelum check-in ditolak', () => {
    const errors = validateEditTransaksi({
      ...valid,
      customer_name: '  ',
      cash_amount: -1000,
      durationLabel: 'Custom',
      customDuration: '0',
      checkout_at: '2026-12-30T09:00:00+07:00',
    });
    expect(errors.customer_name).toBeTruthy();
    expect(errors.cash_amount).toBeTruthy();
    expect(errors.customDuration).toBeTruthy();
    expect(errors.checkout_at).toBeTruthy();
  });
});
