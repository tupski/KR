import { describe, expect, it } from 'vitest';
import {
  BACKDATE_GRACE_MS,
  buildKamarOptions,
  buildLokasiOptions,
  findOverlappingTransaction,
  isBackdatedCheckIn,
} from './roomUtils';

const now = new Date('2026-12-24T22:44:00+07:00');
const lokasi = [{ name: 'Skyhouse BSD' }, { name: 'Altiz Bintaro' }];
const kamar = [
  { name: 'A101', lokasi: 'Skyhouse BSD' },
  { name: 'A102', lokasi: 'Skyhouse BSD' },
  { name: 'B201', lokasi: 'Altiz Bintaro' },
];
// Skyhouse penuh sekarang, B201 kosong.
const occupiedMap = { 'Skyhouse BSD__A101': true, 'Skyhouse BSD__A102': true };

describe('isBackdatedCheckIn', () => {
  it('check-in lama (kemarin) adalah mode mundur', () => {
    expect(isBackdatedCheckIn(new Date('2026-12-23T13:00:00+07:00'), now)).toBe(true);
  });

  it('check-in sekarang / masa depan bukan mode mundur', () => {
    expect(isBackdatedCheckIn(now, now)).toBe(false);
    expect(isBackdatedCheckIn(new Date(now.getTime() + 3600000), now)).toBe(false);
  });

  it('telat beberapa menit masih input normal (grace), bukan mode mundur', () => {
    expect(isBackdatedCheckIn(new Date(now.getTime() - 5 * 60000), now)).toBe(false);
    expect(isBackdatedCheckIn(new Date(now.getTime() - BACKDATE_GRACE_MS), now)).toBe(false);
    expect(isBackdatedCheckIn(new Date(now.getTime() - BACKDATE_GRACE_MS - 60000), now)).toBe(true);
  });

  it('tanggal tidak valid bukan mode mundur', () => {
    expect(isBackdatedCheckIn(new Date('bukan tanggal'), now)).toBe(false);
  });
});

describe('buildLokasiOptions / buildKamarOptions', () => {
  it('input normal: lokasi penuh dan kamar terisi tidak bisa dipilih', () => {
    const lokasiOptions = buildLokasiOptions(lokasi, kamar, occupiedMap, false);
    expect(lokasiOptions.find((o) => o.value === 'Skyhouse BSD')).toMatchObject({ isDisabled: true });
    expect(lokasiOptions.find((o) => o.value === 'Altiz Bintaro')).toMatchObject({ isDisabled: false });

    const kamarOptions = buildKamarOptions(kamar, 'Skyhouse BSD', occupiedMap, false);
    expect(kamarOptions.every((o) => o.isDisabled)).toBe(true);
  });

  it('mode mundur: semua lokasi dan unit terbuka, status sekarang tetap dilabeli', () => {
    const lokasiOptions = buildLokasiOptions(lokasi, kamar, occupiedMap, true);
    expect(lokasiOptions.every((o) => !o.isDisabled)).toBe(true);
    expect(lokasiOptions.find((o) => o.value === 'Skyhouse BSD').label).toContain('Penuh sekarang');

    const kamarOptions = buildKamarOptions(kamar, 'Skyhouse BSD', occupiedMap, true);
    expect(kamarOptions.map((o) => o.value)).toEqual(['A101', 'A102']);
    expect(kamarOptions.every((o) => !o.isDisabled)).toBe(true);
    expect(kamarOptions[0].label).toContain('Terisi sekarang');
  });
});

describe('findOverlappingTransaction (anti-double-booking tetap jalan di mode mundur)', () => {
  const tercatat = [
    {
      id: 1,
      customer_name: 'Tamu Sekarang',
      checkin_at: '2026-12-24T20:00:00+07:00',
      checkout_at: '2026-12-25T12:00:00+07:00',
      rental_duration: 16,
    },
  ];

  it('data lama yang tidak bentrok dengan transaksi tercatat lolos', () => {
    const start = new Date('2026-12-23T13:00:00+07:00');
    const end = new Date('2026-12-24T12:00:00+07:00');
    expect(findOverlappingTransaction(tercatat, start, end)).toBeNull();
  });

  it('overlap nyata dengan transaksi tercatat tetap tertolak', () => {
    const start = new Date('2026-12-24T21:00:00+07:00');
    const end = new Date('2026-12-25T00:00:00+07:00');
    expect(findOverlappingTransaction(tercatat, start, end)?.id).toBe(1);
  });

  it('checkout lama persis sama dengan check-in baru tidak bentrok', () => {
    const start = new Date('2026-12-25T12:00:00+07:00');
    const end = new Date('2026-12-25T15:00:00+07:00');
    expect(findOverlappingTransaction(tercatat, start, end)).toBeNull();
  });

  it('baris lama tanpa checkout_at dihitung dari check-in + durasi', () => {
    const tanpaCheckout = [
      { id: 2, checkin_at: '2026-12-24T10:00:00+07:00', checkout_at: null, rental_duration: 3 },
    ];
    expect(
      findOverlappingTransaction(tanpaCheckout, new Date('2026-12-24T12:00:00+07:00'), new Date('2026-12-24T15:00:00+07:00'))?.id
    ).toBe(2);
    expect(
      findOverlappingTransaction(tanpaCheckout, new Date('2026-12-24T13:00:00+07:00'), new Date('2026-12-24T16:00:00+07:00'))
    ).toBeNull();
  });
});
