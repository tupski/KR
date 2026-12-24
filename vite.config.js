import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Versi build otomatis: berubah di setiap deploy tanpa edit manual.
// Di Vercel memakai commit SHA; di lokal memakai timestamp build.
// Versi ini masuk ke bundle (__APP_VERSION__), dist/version.json, dan
// dist/sw.js (nama cache) sekaligus — satu sumber kebenaran, sehingga
// browser selalu mendeteksi service worker baru setelah deploy.
const buildVersion =
  (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 12) ||
  `b${Date.now().toString(36)}`;

// Hasilkan sw.js + version.json saat build dari template, menggantikan
// file statis lama di public/ yang versinya tidak pernah berubah.
const pwaVersionPlugin = () => ({
  name: 'kr-pwa-version',
  apply: 'build',
  generateBundle() {
    const template = fs.readFileSync(
      path.resolve(__dirname, 'src/pwa/sw.template.txt'),
      'utf8',
    );
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: template.replaceAll('__BUILD_VERSION__', buildVersion),
    });
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify(
        { version: buildVersion, builtAt: new Date().toISOString() },
        null,
        2,
      ),
    });
  },
});

export default defineConfig(({ mode }) => ({
  define: {
    // Di test pakai 'dev' agar logika versi deterministik.
    __APP_VERSION__: JSON.stringify(mode === 'test' ? 'dev' : buildVersion),
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [],
  },
  plugins: [react(), pwaVersionPlugin()],
  server: {
    cors: true,
    headers: {
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    allowedHosts: true,
  },
  resolve: {
    extensions: ['.jsx', '.js', '.tsx', '.ts', '.json'],
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
}));
