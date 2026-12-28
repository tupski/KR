/* eslint-env node */
/* global process */
// ── Auth endpoint cron/internal ────────────────────────────────────────────
// Secret HANYA lewat header `Authorization: Bearer <secret>` (pola
// backup-cron). Query string `?secret=` sengaja TIDAK diterima: URL tercatat
// di log proxy/Vercel/GitHub Actions, header tidak.
// Perbandingan constant-time: kedua sisi di-hash SHA-256 dulu supaya
// timingSafeEqual selalu membandingkan buffer sama panjang (panjang secret
// asli tidak bocor lewat timing).
import crypto from 'node:crypto';

export function secretMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

export function bearerToken(req) {
  const authHeader = String(req?.headers?.authorization || '');
  return authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
}

// ── Rate limit kegagalan auth (best-effort) ────────────────────────────────
// In-memory per instance serverless: bukan pengganti rate limit platform,
// tapi memperlambat brute-force dari satu IP pada instance yang sama.
// Hanya kegagalan yang dihitung; auth sukses menghapus hitungan IP itu,
// jadi cron sah (secret benar) tidak pernah terblokir oleh hitungannya
// sendiri.
export function createFailureLimiter({ maxFailures = 10, windowMs = 5 * 60 * 1000 } = {}) {
  const failures = new Map(); // key -> number[] (timestamp kegagalan)

  function prune(key, now) {
    const list = (failures.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length) failures.set(key, list);
    else failures.delete(key);
    return list;
  }

  return {
    isBlocked(key, now = Date.now()) {
      return prune(key, now).length >= maxFailures;
    },
    recordFailure(key, now = Date.now()) {
      const list = prune(key, now);
      list.push(now);
      failures.set(key, list);
      return list.length;
    },
    recordSuccess(key) {
      failures.delete(key);
    },
  };
}

const sharedLimiter = createFailureLimiter();

function clientKey(req, route) {
  const forwarded = String(req?.headers?.['x-forwarded-for'] || '');
  const ip = forwarded.split(',')[0].trim() || req?.socket?.remoteAddress || 'unknown';
  return `${route}:${ip}`;
}

/**
 * Cek auth cron. Mengembalikan true bila lolos; bila tidak, response error
 * sudah dikirim (500 env belum diset / 429 terlalu banyak gagal / 401) dan
 * handler harus langsung return.
 *
 * `secrets`: daftar secret yang diterima (biasanya satu; lebih dari satu
 * hanya untuk masa transisi rotasi). Nilai kosong diabaikan.
 */
export function authorizeCron(req, res, { route, secrets, missingEnvMessage, limiter = sharedLimiter }) {
  const expected = (secrets || []).filter(Boolean);
  if (!expected.length) {
    res.status(500).json({ error: missingEnvMessage });
    return false;
  }

  const key = clientKey(req, route);
  if (limiter.isBlocked(key)) {
    res.setHeader?.('Retry-After', '300');
    res.status(429).json({ error: 'Terlalu banyak percobaan gagal. Coba lagi nanti.' });
    return false;
  }

  const provided = bearerToken(req);
  // Cek semua kandidat tanpa short-circuit supaya timing tidak membedakan
  // kandidat mana yang cocok.
  let ok = false;
  for (const candidate of expected) {
    if (secretMatches(provided, candidate)) ok = true;
  }

  if (!ok) {
    limiter.recordFailure(key);
    res.status(401).json({ error: 'Unauthorized.' });
    return false;
  }

  limiter.recordSuccess(key);
  return true;
}
