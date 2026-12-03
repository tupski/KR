import { describe, it, expect } from 'vitest';
import { fixMojibake } from '@/utils/fixMojibake';

describe('fixMojibake', () => {
  it('memperbaiki emoji UTF-8 yang rusak menjadi CP1252', () => {
    expect(fixMojibake('Toilet Bersih & Kering âœ…')).toBe('Toilet Bersih & Kering ✅');
    expect(fixMojibake('Toilet Bersih & Kering âœ...')).toBe('Toilet Bersih & Kering ✅');
    expect(fixMojibake('PASTIKAN â—\u008fï¸\u008f')).toBe('PASTIKAN ●');
    expect(fixMojibake('PASTIKAN â—ï¸')).toBe('PASTIKAN ●');
  });

  it('tidak mengubah teks normal dan emoji yang sudah valid', () => {
    expect(fixMojibake('Halo semua 🎯 ✅')).toBe('Halo semua 🎯 ✅');
    expect(fixMojibake('Kamar 101 bersih & siap')).toBe('Kamar 101 bersih & siap');
  });
});
