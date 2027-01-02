/**
 * Mengompres gambar untuk upload secara "visually lossless": dimensi dibatasi
 * longgar (2560px) dan kualitas encode tinggi (0,92) supaya teks KTP/bukti
 * tetap tajam, tanpa file sebesar original kamera. Ini bukan lossless
 * bit-exact — lossless murni untuk foto justru memperbesar file dan
 * memperlambat upload. Metadata EXIF ikut terbuang saat encode ulang.
 *
 * Format: WebP bila browser mendukung encode-nya (lebih kecil di kualitas
 * setara), fallback JPEG. Bila hasil encode tidak lebih kecil dari file asli
 * dan tidak ada resize yang dibutuhkan, file asli dipakai apa adanya.
 */
const EXT_BY_TYPE = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

function encodeCanvas(canvas, type, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

export async function compressImageFile(file, options = {}) {
  const {
    maxWidth = 2560,
    maxHeight = 2560,
    quality = 0.92,
  } = options;

  if (!file || !file.type?.startsWith('image/')) {
    return file;
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
    };

    img.onload = async () => {
      try {
        const { width, height } = img;
        const ratio = Math.min(maxWidth / width, maxHeight / height, 1);
        const w = Math.max(1, Math.round(width * ratio));
        const h = Math.max(1, Math.round(height * ratio));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanup();
          resolve(file);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);

        // Kualitas tinggi (foto transaksi) -> coba WebP dulu.
        // Pemanggil dengan kualitas eksplisit lebih rendah (avatar) tetap JPEG.
        const preferredType = quality >= 0.9 ? 'image/webp' : 'image/jpeg';
        let blob = await encodeCanvas(canvas, preferredType, quality);
        if (!blob || blob.type !== preferredType) {
          // Browser tanpa WebP encode mengembalikan format lain: paksa JPEG.
          blob = await encodeCanvas(canvas, 'image/jpeg', quality);
        }
        cleanup();
        if (!blob) {
          resolve(file);
          return;
        }

        // Hasil encode tidak lebih kecil dan dimensi asli sudah dalam batas:
        // pakai file asli apa adanya (paling tajam, tanpa encode ulang).
        const originalUsable = ['image/jpeg', 'image/webp', 'image/png'].includes(file.type);
        if (ratio === 1 && originalUsable && blob.size >= file.size) {
          resolve(file);
          return;
        }

        const baseName = file.name.replace(/\.[^/.]+$/, '') || 'image';
        const ext = EXT_BY_TYPE[blob.type] || 'jpg';
        const out = new File([blob], `${baseName}.${ext}`, {
          type: blob.type,
          lastModified: Date.now(),
        });
        resolve(out);
      } catch (_e) {
        cleanup();
        resolve(file);
      }
    };

    img.onerror = () => {
      cleanup();
      reject(new Error('Gagal memuat gambar'));
    };

    img.src = objectUrl;
  });
}
