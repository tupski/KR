import { describe, expect, it } from 'vitest';
import {
  buildPengeluaranSearchOrFilter,
  normalizePengeluaranSearch,
  parsePengeluaranSearchAmount,
  sanitizePengeluaranSearchTerm,
} from './pengeluaranSearch';

describe('normalizePengeluaranSearch', () => {
  it('trim dan buang awalan Rp', () => {
    expect(normalizePengeluaranSearch('  kevin ')).toBe('kevin');
    expect(normalizePengeluaranSearch('Rp63.500')).toBe('63.500');
    expect(normalizePengeluaranSearch('rp 63500')).toBe('63500');
    expect(normalizePengeluaranSearch('')).toBe('');
    expect(normalizePengeluaranSearch(null)).toBe('');
  });
});

describe('parsePengeluaranSearchAmount', () => {
  it('nominal polos dan bertitik sama', () => {
    expect(parsePengeluaranSearchAmount('63500')).toBe(63500);
    expect(parsePengeluaranSearchAmount('63.500')).toBe(63500);
    expect(parsePengeluaranSearchAmount('Rp2.000.000')).toBe(2000000);
  });

  it('kata kunci bukan angka menghasilkan null', () => {
    expect(parsePengeluaranSearchAmount('kevin')).toBeNull();
    expect(parsePengeluaranSearchAmount('sky 26q')).toBeNull();
    expect(parsePengeluaranSearchAmount('')).toBeNull();
  });
});

describe('sanitizePengeluaranSearchTerm', () => {
  it('buang karakter pemisah sintaks or() PostgREST', () => {
    expect(sanitizePengeluaranSearchTerm('a,b(c)d"e\'f*g')).toBe('a b c d e f g');
    expect(sanitizePengeluaranSearchTerm('x),jumlah.gt.0--')).toBe('x jumlah.gt.0--');
  });

  it('escape wildcard LIKE supaya dicari apa adanya', () => {
    expect(sanitizePengeluaranSearchTerm('50%')).toBe('50\\%');
    expect(sanitizePengeluaranSearchTerm('a_b')).toBe('a\\_b');
    expect(sanitizePengeluaranSearchTerm('a\\b')).toBe('a\\\\b');
  });
});

describe('buildPengeluaranSearchOrFilter', () => {
  it('kata kunci teks mencari ke nama, keterangan, kategori, lokasi, unit', () => {
    expect(buildPengeluaranSearchOrFilter('kevin')).toBe(
      'nama_pengeluaran.ilike.%kevin%,' +
        'keterangan.ilike.%kevin%,' +
        'category.ilike.%kevin%,' +
        'apartment_location.ilike.%kevin%,' +
        'room_number.ilike.%kevin%'
    );
  });

  it('nominal bertitik dan polos sama-sama cocok persis ke jumlah', () => {
    expect(buildPengeluaranSearchOrFilter('63.500')).toContain('jumlah.eq.63500');
    expect(buildPengeluaranSearchOrFilter('63500')).toContain('jumlah.eq.63500');
    expect(buildPengeluaranSearchOrFilter('Rp63.500')).toContain('jumlah.eq.63500');
  });

  it('kata kunci kosong menghasilkan null (tanpa filter)', () => {
    expect(buildPengeluaranSearchOrFilter('')).toBeNull();
    expect(buildPengeluaranSearchOrFilter('   ')).toBeNull();
    expect(buildPengeluaranSearchOrFilter(null)).toBeNull();
  });

  it('suntikan filter lewat koma/kurung tidak lolos', () => {
    const filter = buildPengeluaranSearchOrFilter('x),jumlah.gt.0');
    // Koma dan kurung dari kata kunci sudah dibuang, jadi satu-satunya
    // kondisi jumlah adalah tidak ada (kata kunci bukan angka murni).
    expect(filter).not.toMatch(/,jumlah\.gt\./);
    expect(filter.split(',')).toHaveLength(5);
  });
});
