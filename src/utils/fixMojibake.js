// Pemetaan balik karakter Windows-1252 (0x80–0x9F) ke byte aslinya
const CP1252_REVERSE = new Map([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

/**
 * Memperbaiki teks mojibake akibat byte UTF-8 yang sempat terbaca sebagai Windows-1252 / Latin-1
 * (misalnya `âœ…` -> `✅`, `ðŸŽ‰` -> `🎉`).
 * Aman dipanggil pada teks UTF-8 normal — teks normal tidak akan berubah.
 */
export function fixMojibake(text) {
  if (typeof text !== 'string' || !text) return text || '';

  // Ganti pola spesifik yang byte kontrolnya sempat berubah menjadi "..." atau karakter pengganti
  let normalized = text
    .replace(/âœ\.\.\./g, '✅')
    .replace(/â—[\u008f\ufffd]?ï¸[\u008f\ufffd]?/g, '●');

  // Cek cepat apakah masih ada pola mojibake umum
  if (!/[âðÃ]/.test(normalized)) {
    return normalized;
  }

  try {
    const bytes = new Uint8Array(normalized.length);
    for (let i = 0; i < normalized.length; i += 1) {
      const code = normalized.charCodeAt(i);
      if (code <= 0xff) {
        bytes[i] = code;
      } else if (CP1252_REVERSE.has(code)) {
        bytes[i] = CP1252_REVERSE.get(code);
      } else {
        // Bukan string Latin-1/CP1252 murni — kembalikan hasil normalisasi saja
        return normalized;
      }
    }

    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return decoded;
  } catch {
    return normalized;
  }
}
