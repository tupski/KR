import { describe, it, expect } from 'vitest';
import {
  secretMatches, bearerToken, createFailureLimiter, authorizeCron,
} from './cron-auth.js';

function mockRes() {
  return {
    statusCode: null,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name] = value; },
  };
}

function reqWith(headers = {}, extra = {}) {
  return { headers, query: {}, socket: { remoteAddress: '203.0.113.7' }, ...extra };
}

describe('secretMatches', () => {
  it('menerima secret yang sama persis', () => {
    expect(secretMatches('s3cret-panjang', 's3cret-panjang')).toBe(true);
  });
  it('menolak secret berbeda, termasuk beda panjang', () => {
    expect(secretMatches('s3cret-panjanx', 's3cret-panjang')).toBe(false);
    expect(secretMatches('pendek', 's3cret-panjang')).toBe(false);
    expect(secretMatches('s3cret-panjang-sekali', 's3cret-panjang')).toBe(false);
  });
  it('menolak kosong/null di kedua sisi', () => {
    expect(secretMatches('', 'x')).toBe(false);
    expect(secretMatches('x', '')).toBe(false);
    expect(secretMatches(null, null)).toBe(false);
    expect(secretMatches(undefined, 'x')).toBe(false);
  });
});

describe('bearerToken', () => {
  it('mengambil token dari header Authorization: Bearer', () => {
    expect(bearerToken(reqWith({ authorization: 'Bearer abc123' }))).toBe('abc123');
    expect(bearerToken(reqWith({ authorization: 'bearer abc123 ' }))).toBe('abc123');
  });
  it('mengabaikan skema lain dan header kosong', () => {
    expect(bearerToken(reqWith({ authorization: 'Basic abc123' }))).toBe('');
    expect(bearerToken(reqWith({}))).toBe('');
    expect(bearerToken(null)).toBe('');
  });
});

describe('authorizeCron', () => {
  const opts = (limiter) => ({
    route: 'test-route',
    secrets: ['secret-benar'],
    missingEnvMessage: 'Env belum diset.',
    limiter,
  });

  it('lolos dengan Bearer yang benar', () => {
    const res = mockRes();
    const ok = authorizeCron(
      reqWith({ authorization: 'Bearer secret-benar' }), res, opts(createFailureLimiter()),
    );
    expect(ok).toBe(true);
    expect(res.statusCode).toBeNull();
  });

  it('menolak secret lewat query string walau nilainya benar', () => {
    const res = mockRes();
    const ok = authorizeCron(
      reqWith({}, { query: { secret: 'secret-benar' } }), res, opts(createFailureLimiter()),
    );
    expect(ok).toBe(false);
    expect(res.statusCode).toBe(401);
  });

  it('menolak Bearer salah dan tanpa header', () => {
    for (const headers of [{ authorization: 'Bearer salah' }, {}]) {
      const res = mockRes();
      expect(authorizeCron(reqWith(headers), res, opts(createFailureLimiter()))).toBe(false);
      expect(res.statusCode).toBe(401);
    }
  });

  it('500 bila tidak ada secret terkonfigurasi (fail-closed)', () => {
    const res = mockRes();
    const ok = authorizeCron(reqWith({ authorization: 'Bearer apa-pun' }), res, {
      route: 'test-route', secrets: [undefined, ''], missingEnvMessage: 'Env belum diset.',
      limiter: createFailureLimiter(),
    });
    expect(ok).toBe(false);
    expect(res.statusCode).toBe(500);
  });

  it('menerima salah satu kandidat selama transisi rotasi', () => {
    const res = mockRes();
    const ok = authorizeCron(reqWith({ authorization: 'Bearer secret-lama' }), res, {
      route: 'test-route', secrets: ['secret-baru', 'secret-lama'],
      missingEnvMessage: 'Env belum diset.', limiter: createFailureLimiter(),
    });
    expect(ok).toBe(true);
  });

  it('429 setelah kegagalan beruntun dari IP yang sama; sukses mereset', () => {
    const limiter = createFailureLimiter({ maxFailures: 3, windowMs: 60_000 });
    const bad = () => reqWith({ authorization: 'Bearer salah' });
    for (let i = 0; i < 3; i += 1) {
      const res = mockRes();
      expect(authorizeCron(bad(), res, opts(limiter))).toBe(false);
      expect(res.statusCode).toBe(401);
    }
    const blocked = mockRes();
    expect(authorizeCron(bad(), blocked, opts(limiter))).toBe(false);
    expect(blocked.statusCode).toBe(429);

    // IP lain tidak ikut terblokir.
    const other = mockRes();
    const otherReq = reqWith(
      { authorization: 'Bearer secret-benar', 'x-forwarded-for': '198.51.100.9' },
    );
    expect(authorizeCron(otherReq, other, opts(limiter))).toBe(true);
  });
});

describe('createFailureLimiter', () => {
  it('kegagalan kedaluwarsa setelah window lewat', () => {
    const limiter = createFailureLimiter({ maxFailures: 2, windowMs: 1000 });
    limiter.recordFailure('k', 0);
    limiter.recordFailure('k', 100);
    expect(limiter.isBlocked('k', 200)).toBe(true);
    expect(limiter.isBlocked('k', 1200)).toBe(false);
  });
  it('recordSuccess menghapus hitungan', () => {
    const limiter = createFailureLimiter({ maxFailures: 1, windowMs: 1000 });
    limiter.recordFailure('k', 0);
    limiter.recordSuccess('k');
    expect(limiter.isBlocked('k', 10)).toBe(false);
  });
});
