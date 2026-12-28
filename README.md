# Kakarama Room (KR)

Aplikasi internal untuk operasional penyewaan apartemen Kakarama Room. Digunakan oleh karyawan dan admin untuk mencatat transaksi, memantau ketersediaan kamar, serta mengelola keuangan dan permintaan operasional.

Production: [admin.kakaramaroom.com](https://admin.kakaramaroom.com)

## Modul

- **Transaksi:** sewa transit dan per malam, check-in, pembayaran, deposit, fee marketing, serta pengunggahan KTP dan bukti transfer.
- **Kamar:** ketersediaan, riwayat sewa, laporan per unit dan pencegahan bentrok jadwal.
- **Keuangan:** tagihan unit, fee marketing, pengeluaran, pengembalian deposit, dan laba per unit.
- **Operasional:** permintaan karyawan, pengumuman, kalender libur, ranking marketing, dan analisis omzet.
- **Administrasi:** Supabase Auth, hak akses karyawan/admin/super admin, dan log aktivitas perangkat.

Aplikasi merupakan PWA yang dapat diinstal dari browser yang mendukungnya. Data operasional tetap terhubung ke server; transaksi offline tidak didukung.

## Stack

| Lapisan | Teknologi |
| --- | --- |
| Frontend | React 18, Vite, Tailwind CSS, Radix UI |
| Database & autentikasi | Supabase (PostgreSQL, Auth, Realtime, RLS) |
| Berkas | Vercel Blob, melalui API terautentikasi |
| API & deployment | Vercel Functions dan Vite |
| Pengujian | Vitest, Testing Library |

## Development

Gunakan Node.js sesuai [`.nvmrc`](.nvmrc) (20.19.1) dan npm.

```sh
git clone https://github.com/tupski/KR.git
cd KR
npm ci
cp .env.example .env
npm run dev
```

Di PowerShell, gunakan `Copy-Item .env.example .env`. Isi konfigurasi development sebelum menjalankan aplikasi. Alamat server lokal ditampilkan oleh Vite.

### Environment variables

Gunakan project Supabase dan Blob khusus development/staging untuk pengujian. Jangan menggunakan data tamu production.

| Variabel | Keterangan |
| --- | --- |
| `VITE_SUPABASE_URL` | URL project Supabase untuk frontend |
| `VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY` | Publishable/anon key untuk frontend |
| `SUPABASE_SERVICE_ROLE_KEY` | Legacy **service_role JWT** (Supabase Dashboard → Settings → API → service_role); hanya server. Bukan anon/publishable dan bukan `sb_secret_` — Auth Admin API (backup akun login) menolak key selain service_role JWT, walau ekspor tabel bisa jalan |
| `BLOB_READ_WRITE_TOKEN` | Token Vercel Blob; server-only |
| `VERCEL_BLOB_STORE_ID` / `VERCEL_BLOB_BASE_URL` | Konfigurasi store untuk proxy Blob |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET` | Cloudflare R2 untuk backup database; server-only |
| `CRON_SECRET` | Secret endpoint cron auto-backup; server-only |

Supabase URL dan publishable key juga dapat dikonfigurasi lewat alias server `SUPABASE_URL` dan `SUPABASE_ANON_KEY`. Lihat [`.env.example`](.env.example) sebagai titik awal; jangan commit file `.env`, token, atau kredensial akun. Semua variabel berprefix `VITE_` dapat terekspos dalam bundle frontend.

Vite dev server menjalankan frontend. Untuk menguji endpoint `/api/*` secara lokal, gunakan Vercel CLI dengan environment pengujian yang sesuai (`vercel dev`).

### Database

Schema awal dan perubahan database ada di [`supabase/`](supabase/).

- [`supabase-schema.sql`](supabase/supabase-schema.sql): schema dasar.
- [`migrations/`](supabase/migrations/): perubahan lanjutan, kebijakan akses, RPC dan indeks.

Untuk project baru, tinjau dan terapkan schema dasar serta migrasi yang relevan secara berurutan. Jangan menjalankan ulang schema atau migrasi sembarangan pada database production. Akun operasional harus dibuat oleh administrator yang berwenang.

### Backup & Restore Database (Cloudflare R2)

Menu **Pengaturan → Backup & Restore** (khusus Super Admin) untuk backup dan
restore database ke Cloudflare R2. Env yang dibutuhkan: `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `CRON_SECRET`, dan
`BACKUP_ENCRYPTION_KEY` (server-only, lihat tabel env di atas). Bila env R2
belum terpasang, menu menampilkan status "belum terkonfigurasi".

- **Enkripsi backup (format `kr-backup-v2`)**: backup baru dienkripsi
  AES-256-GCM + HMAC-SHA256 sisi aplikasi sebelum upload ke R2, memakai
  `BACKUP_ENCRYPTION_KEY` (32 byte base64/hex, mis. `openssl rand -base64 32`).
  **Set env ini di Vercel Production + Preview SEBELUM merge/deploy** dan
  simpan salinannya di password manager: kunci hilang/berubah = backup v2
  tidak bisa direstore. Tanpa kunci valid, backup baru **gagal**
  (fail-closed, tidak ada plaintext baru) dan menu menampilkan peringatan.
  Restore memverifikasi HMAC + dekripsi sebelum data diubah; file ditamper
  atau kunci salah ditolak. Backup lama `kr-backup-v1` (plaintext) tetap
  bisa direstore tapi ditandai **legacy tidak terenkripsi** di daftar, dan
  bagian identitasnya (akun login, `user_roles`, `user_permissions`)
  dilewati karena tidak bertanda tangan. File backup lama di R2 tidak
  diubah/dienkripsi ulang otomatis.

- **Pengaturan Backup** di menu yang sama: switch auto backup on/off, jam
  backup (WIB), retensi auto-delete (hari), maksimal jumlah file otomatis
  (0 = tanpa batas; lewat batas, file paling lama dihapus), dan bagian yang
  dibackup per kelompok (Transaksi & Keuangan, Kamar & Apartemen, Karyawan
  & Akun, Pengaturan & Lainnya, Akun Login). Tersimpan di `system_settings`
  key `backup_settings`; default on, 02:00 WIB, 30 hari, tanpa batas,
  semua bagian.
- **Backup Sekarang** membuka dialog pilihan bagian (awal mengikuti
  pengaturan, bisa diubah sekali jalan) lalu mengekspor tabel terpilih
  (daftar eksplisit di `api/_lib/backup.js`, paginasi 1000 baris per tabel)
  plus daftar akun login Supabase Auth bila dipilih (id, email, metadata —
  tanpa password/hash, memang tidak tersedia) menjadi
  `manual/kr-backup-<timestamp>Z.json.gz` di R2. Cakupan bagian tercatat di
  file backup dan sidecar kecil `.meta.json` untuk label daftar backup;
  restore file parsial hanya memulihkan bagian yang ada di file.
- **Auto-backup**: Vercel Hobby membatasi cron 1x/hari per job, jadi
  `vercel.json` mendaftarkan 24 entri harian (satu per jam UTC) ke
  `/api/backup-cron`; endpoint hanya benar-benar backup bila switch on dan
  jam WIB cocok dengan pengaturan, dan belum ada backup otomatis pada
  tanggal WIB yang sama. Hasilnya ke prefix `auto/`; retensi hari + batas
  jumlah file diterapkan sesudahnya, `manual/` dan `pre-restore/` tidak
  pernah dihapus otomatis. Daftar backup dipisah tab Semua/Manual/Otomatis
  (pengaman sebelum restore tampil di Semua).
- **Hapus backup** per file dari daftar, dengan dialog peringatan merah
  (nama file, tanggal, ukuran, dampak permanen) dan konfirmasi ketik `HAPUS`
  yang juga divalidasi di server. Hanya file backup di bucket sendiri.
- **Restore** berlapis: dialog penjelasan dampak dulu (data ditimpa per
  baris, baris di luar backup tidak dihapus, akun login dibuat ulang wajib
  reset password, backup pengaman otomatis, tidak bisa dibatalkan di tengah
  jalan), lalu konfirmasi centang paham dampak + ketik `RESTORE`. Server
  membuat backup pengaman kondisi saat
  ini ke `pre-restore/` terlebih dahulu, membuat ulang akun login yang belum
  ada dengan id yang sama (password sementara acak yang tidak ditampilkan;
  akun tersebut wajib reset password; akun yang sudah ada tidak diubah),
  lalu upsert per primary key tanpa truncate/delete massal (kolom
  di-allowlist, baris tanpa primary key ditolak, batas ukuran file/isi
  diterapkan). Hasil akun login dan per tabel ditampilkan setelah restore.
  Backup lama tanpa data akun login tetap bisa direstore.
- Batasan: backup berupa JSON tabel `public` + daftar akun login, bukan
  `pg_dump` — skema, RLS, RPC, password akun login, dan file storage/Blob
  tidak ikut.

## Scripts

| Perintah | Kegunaan |
| --- | --- |
| `npm run dev` | Frontend development |
| `npm run lint` | ESLint |
| `npm test` | Jalankan test suite |
| `npm run test:watch` | Jalankan tes dalam mode watch |
| `npm run build` | Build production ke `dist/` |
| `npm run preview` | Preview hasil build |

## Struktur proyek

```text
src/              UI React, auth, hooks, dan logika aplikasi
src/components/   Form, laporan, kamar, keuangan dan modul lainnya
src/lib/          Klien Supabase, helper, dan integrasi API
src/pwa/          Template service worker
api/              Vercel Functions untuk berkas dan pekerjaan server
supabase/         Schema, migrasi, RPC dan administrasi database
tests/            Pengujian aplikasi dan API
public/           Aset statis dan manifest PWA
```

## Deployment dan PWA

Konfigurasi deployment ada di [`vercel.json`](vercel.json): framework Vite, build `npm run build`, output `dist`. Atur environment variables di Vercel sesuai environment.

Versi aplikasi dibuat saat build menggunakan commit SHA Vercel atau timestamp lokal. `vite.config.js` menghasilkan `dist/version.json` dan service worker berversi. Update menunggu form yang belum selesai agar input transaksi tidak hilang. Tidak perlu menaikkan `public/version.json` secara manual atau menghapus seluruh penyimpanan browser.

Sebelum menggabungkan perubahan, jalankan lint, tes dan build. Uji login, hak akses, transaksi, laporan, dan upload berkas pada staging. Untuk laporan keuangan, gunakan pagination, filter tanggal, SQL aggregate atau RPC sebagaimana dijelaskan di [`AGENTS.md`](AGENTS.md).

## Catatan keamanan

Gunakan autentikasi dan otorisasi server, jangan mengandalkan visibilitas menu sebagai kontrol akses. KTP dan bukti pembayaran adalah berkas privat; jangan melewati proxy Blob atau menyalin data tamu ke environment pengujian. Notifikasi saat ini dinonaktifkan melalui feature flag; pengumuman tetap aktif.

## Changelog dan lisensi

Riwayat perubahan tersedia di [CHANGELOG.md](CHANGELOG.md).

Copyright © 2026 Kakarama Room. All rights reserved. Kode aplikasi bersifat proprietary; lihat [LICENSE](LICENSE).
