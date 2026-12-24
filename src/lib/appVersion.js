/**
 * Versi build aplikasi yang sedang berjalan.
 * Diisi vite.config.js saat build (commit SHA di Vercel) lewat define
 * __APP_VERSION__ — nilai yang sama dengan dist/version.json dan nama
 * cache service worker. Jangan hardcode versi di tempat lain.
 */
export const APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
