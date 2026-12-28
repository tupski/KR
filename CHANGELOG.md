# Changelog

Riwayat perubahan penting Kakarama Room. Versi rilis yang sudah tercatat dipertahankan; perubahan setelah 2.2.2 dikelompokkan berdasarkan tanggal/periode commit yang masuk ke `main`, tanpa menetapkan nomor versi baru.

## [Unreleased]

- Dokumentasi proyek diperbarui: setup lokal, arsitektur, deployment, PWA dan praktik penanganan data.
- Lisensi proyek ditetapkan sebagai proprietary dan metadata paket diselaraskan.

## 2026-12-28

### Fixed
- Laporan kamar mengambil data dengan pagination dan menggunakan tanggal berdasarkan zona waktu Asia/Jakarta.

## 2026-12-24

### Added
- Mode input transaksi mundur untuk seluruh lokasi dan unit.
- Pemeriksaan ulang bentrok booking sebelum menyimpan transaksi serta pengelompokan deposit berdasarkan umur.
- Identitas perangkat pada log aktivitas, dengan detail yang dapat dibuka tanpa popup nama perangkat wajib.
- Tombol tampil/sembunyikan password dan logo Kakarama Room pada halaman login.

### Changed
- Riwayat transaksi menggunakan pagination server-side, cache antar-tab dan lima data per halaman secara default. Ringkasan omzet per lokasi menggunakan RPC.
- Code splitting untuk modul sekunder, optimasi jam header, avatar, dan fee kamar, serta error boundary per tab.
- Build otomatis membuat versi PWA berdasarkan commit dan mengelola update service worker tanpa menghapus seluruh cache/data browser.

### Fixed
- Deposit diurutkan berdasarkan tanggal dengan pagination server-side.
- Login ulang setelah logout dan mekanisme update PWA yang tidak tampil; versi build terlihat di footer.
- Banner informasi hari tidak dirender ganda.

### Removed
- Komponen, plugin visual editor, helper dan dependensi yang tidak lagi digunakan.

## 2026-12-03

### Added
- Pengumuman untuk kebutuhan operasional dengan akses pengelolaan super admin, beserta integrasi informasi libur.
- RPC dan indeks pendukung untuk ringkasan keuangan bulanan serta statistik dashboard.

### Fixed
- Perbaikan karakter teks pengumuman yang rusak (mojibake), beserta tes.

## 2026-11

### Added
- Pratinjau KTP pada detail transaksi.

### Fixed
- Pencocokan kepemilikan berkas Blob, termasuk format path yang berbeda dan avatar.

## 2026-10

### Added
- Ekspor laporan, tampilan laporan kamar, ringkasan laba dan pengeluaran dengan filter/pagination.
- Tagihan unit bulanan ditautkan ke pengeluaran kamar, termasuk data historis.
- Ranking marketing dan grafik omzet dengan RPC.
- Mekanisme pemberitahuan update service worker.

### Changed
- Visibilitas menu berdasarkan role diperjelas; akses tagihan fee dibatasi. Notifikasi ditangani melalui feature flag.

## 2026-09-15

### Security
- Penguatan RLS role pengguna, proxy Blob privat dengan autentikasi dan otorisasi, validasi upload, otorisasi/replay transaksi pembayaran melalui RPC, penyimpanan berkas privat, serta penghapusan signup publik.
- Penambahan pengujian keamanan untuk akses API dan upload berkas.

## 2026-08

### Added
- Logout semua perangkat dengan konfirmasi.

### Changed
- Pagination dan filter riwayat transaksi, query dengan field yang relevan, serta debounce update Realtime untuk mengurangi egress.

## 2026-05

### Added
- Pencatatan pengeluaran dan ringkasan keuangan, operasional, marketing, serta okupansi per lokasi.
- Kalender libur nasional Indonesia, informasi hari/libur, dan tampilan tanggal/waktu aktif pada aplikasi.
- Peningkatan alur transaksi karyawan dan pengelolaan notifikasi.

### Fixed
- Filter pengeluaran per unit, rentang tanggal dan kategori, serta tampilan kalender.
- Refresh sesi tidak lagi memicu reload saat pindah tab; penanganan logout akibat sesi kedaluwarsa diperbaiki.

## 2026-04-30

### Added
- Laporan kamar dengan filter lokasi, pencarian kamar, dialog detail dan pagination.
- Penyimpanan dan pemulihan draft Form Transaksi.

### Fixed
- Data dinamis Supabase/API tidak disimpan oleh service worker untuk menghindari data dashboard yang kedaluwarsa.

## [2.2.2] - 2026-04-28
### Added
- Total tagihan fee belum dibayar kini tampil langsung di judul section: `Tagihan Fee (Rp...)`, mengikuti filter tanggal aktif.
- Tombol bagikan (ikon share) ditambahkan di pojok kanan atas setiap kartu tagihan fee marketing yang belum lunas.

### Changed
- Alur bagikan untuk tagihan fee belum lunas disamakan dengan pola riwayat lunas: salin pesan ke clipboard lalu buka WhatsApp.

### Fixed
- Penempatan total di dalam area tombol bayar pada kartu tagihan fee dikembalikan ke layout semula agar tidak duplikat.

## [2.2.1] - 2026-04-18
### Added
- Audit Integritas Data Keuangan: Pencegahan double-submit di semua form transaksi dan finance.
- Sinkronisasi Role yang lebih robust untuk mencegah error 403 Forbidden.
- Logging tambahan di `RoleBasedWrapper` untuk mempermudah debugging akses.

### Fixed
- Error `gen_salt` pada pembuatan user baru (aktivasi ekstensi `pgcrypto`).
- Bug `delete_transaction_cascade` yang kurang akurat saat menghapus riwayat fee.
- Pembersihan cache yang lebih selektif saat logout.

## [2.2.0] - 2026-04-18
### Added
- **Sistem Auto-Update Wajib**: Aplikasi sekarang otomatis mengecek versi baru melalui `version.json`.
- **Pembersihan Cache Otomatis**: Memaksa penghapusan PWA cache, storage, dan unregister service worker saat versi baru terdeteksi untuk menghindari masalah cache stuck.
- **Force Reload**: Memaksa refresh halaman setelah pembersihan cache untuk memuat aset terbaru.

## [2.0.0] - 2026-04-14
### Added
- PWA install prompt di layar login (muncul jika belum ter-install).
- Viewer gambar (rotate kiri/kanan, zoom in/out, unduh) untuk pratinjau KTP & bukti transfer.
- Kompresi gambar sebelum upload (KTP/bukti transfer) agar lebih ringan namun tetap jelas.
- Konfirmasi logout (warning sebelum keluar).
- Filter ranking marketing per bulan (hanya bulan yang ada datanya).

### Changed
- UI kartu ranking marketing dibuat lebih simpel dan lebih kecil.
- Statistik ranking memakai label periode (mis. **Bulan ini** atau **April 2026**).
- Pesan share WhatsApp transaksi dirapikan dan konsisten (tunai/transfer/split + tujuan transfer).
- Scroll otomatis ke atas saat ganti halaman pagination.
- Branding: logo header & loading pakai `logo-kr-transparent-square.png` dengan background kontras.
- Ikon PWA dibuat “safe zone” agar tidak kepotong saat di-install.
