import { describe, expect, it } from 'vitest';
import {
  buildEditedLabel,
  buildHistoryChangeRows,
  diffPengeluaran,
  formatPengeluaranFieldValue,
  normalizePengeluaranValue,
} from './pengeluaranEdit';

const base = {
  nama_pengeluaran: 'kuota robot sebulan',
  jumlah: 63500,
  tanggal: '2026-12-28',
  category: 'Operasional',
  apartment_location: 'Sky House BSD',
  room_number: '26Q',
  keterangan: null,
};

describe('normalizePengeluaranValue', () => {
  it('string kosong dan spasi jadi null, teks di-trim', () => {
    expect(normalizePengeluaranValue('keterangan', '')).toBeNull();
    expect(normalizePengeluaranValue('keterangan', '   ')).toBeNull();
    expect(normalizePengeluaranValue('keterangan', null)).toBeNull();
    expect(normalizePengeluaranValue('nama_pengeluaran', '  gaji kevin ')).toBe('gaji kevin');
  });

  it('jumlah dari form bertitik sama dengan numeric database', () => {
    expect(normalizePengeluaranValue('jumlah', '63.500')).toBe(63500);
    expect(normalizePengeluaranValue('jumlah', '63500')).toBe(63500);
    expect(normalizePengeluaranValue('jumlah', 63500)).toBe(63500);
  });

  it('tanggal timestamp ISO dipotong jadi yyyy-MM-dd', () => {
    expect(normalizePengeluaranValue('tanggal', '2026-12-28T00:00:00.000Z')).toBe('2026-12-28');
    expect(normalizePengeluaranValue('tanggal', '2026-12-28')).toBe('2026-12-28');
  });
});

describe('diffPengeluaran', () => {
  it('hanya field berubah yang masuk before/after', () => {
    const diff = diffPengeluaran(base, { ...base, jumlah: 70000, keterangan: 'naik harga' });
    expect(diff.hasChanges).toBe(true);
    expect(diff.changedFields).toEqual(['jumlah', 'keterangan']);
    expect(diff.before).toEqual({ jumlah: 63500, keterangan: null });
    expect(diff.after).toEqual({ jumlah: 70000, keterangan: 'naik harga' });
  });

  it('edit tanpa perubahan tidak dihitung', () => {
    const diff = diffPengeluaran(base, { ...base });
    expect(diff.hasChanges).toBe(false);
    expect(diff.changedFields).toEqual([]);
    expect(diff.before).toEqual({});
    expect(diff.after).toEqual({});
  });

  it('perbedaan representasi saja bukan perubahan', () => {
    const diff = diffPengeluaran(base, {
      ...base,
      jumlah: '63.500',
      nama_pengeluaran: ' kuota robot sebulan ',
      keterangan: '',
      tanggal: '2026-12-28T00:00:00.000Z',
    });
    expect(diff.hasChanges).toBe(false);
  });

  it('mengosongkan field terdeteksi sebagai perubahan ke null', () => {
    const diff = diffPengeluaran(base, { ...base, category: '', room_number: null });
    expect(diff.changedFields).toEqual(['category', 'room_number']);
    expect(diff.after).toEqual({ category: null, room_number: null });
  });
});

describe('buildEditedLabel', () => {
  it('belum pernah diedit menghasilkan null', () => {
    expect(buildEditedLabel({ edit_count: 0, edited_at: null })).toBeNull();
    expect(buildEditedLabel({})).toBeNull();
    expect(buildEditedLabel(null)).toBeNull();
  });

  it('pernah diedit menampilkan tanggal jam WIB dan jumlah edit', () => {
    // 06:20 UTC = 13:20 WIB
    expect(buildEditedLabel({ edit_count: 2, edited_at: '2026-12-31T06:20:00.000Z' }))
      .toBe('✎ Diedit 31 Des 2026, 13.20 WIB · 2× edit');
  });
});

describe('formatPengeluaranFieldValue', () => {
  it('jumlah jadi Rupiah, kosong jadi (kosong), tanggal jadi panjang', () => {
    expect(formatPengeluaranFieldValue('jumlah', 2000000)).toBe('Rp2.000.000');
    expect(formatPengeluaranFieldValue('keterangan', null)).toBe('(kosong)');
    expect(formatPengeluaranFieldValue('tanggal', '2026-12-28')).toBe('28 Desember 2026');
    expect(formatPengeluaranFieldValue('category', 'Operasional')).toBe('Operasional');
  });
});

describe('buildHistoryChangeRows', () => {
  it('memakai changed_fields dari database, nilai terformat', () => {
    const rows = buildHistoryChangeRows({
      before: { jumlah: 63500, nama_pengeluaran: 'kuota' },
      after: { jumlah: 70000, nama_pengeluaran: 'kuota' },
      changed_fields: ['jumlah'],
    });
    expect(rows).toEqual([
      { field: 'jumlah', label: 'Jumlah', before: 'Rp63.500', after: 'Rp70.000' },
    ]);
  });

  it('changed_fields kosong dihitung ulang dari before/after', () => {
    const rows = buildHistoryChangeRows({
      before: { category: null },
      after: { category: 'Operasional' },
      changed_fields: [],
    });
    expect(rows).toEqual([
      { field: 'category', label: 'Kategori', before: '(kosong)', after: 'Operasional' },
    ]);
  });
});
