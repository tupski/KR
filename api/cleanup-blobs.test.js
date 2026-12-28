import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import handler, { resolveCleanupDays, MIN_CLEANUP_DAYS } from './cleanup-blobs.js';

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

describe('resolveCleanupDays', () => {
  it('default 30 bila kosong', () => {
    expect(resolveCleanupDays(undefined)).toBe(30);
    expect(resolveCleanupDays(null)).toBe(30);
    expect(resolveCleanupDays('')).toBe(30);
  });
  it('menerima nilai >= minimum', () => {
    expect(resolveCleanupDays(30)).toBe(30);
    expect(resolveCleanupDays('45')).toBe(45);
    expect(resolveCleanupDays(365)).toBe(365);
  });
  it('menolak di bawah minimum dan nilai tidak valid', () => {
    expect(MIN_CLEANUP_DAYS).toBe(30);
    expect(resolveCleanupDays(1)).toBeNull();
    expect(resolveCleanupDays(29)).toBeNull();
    expect(resolveCleanupDays(0)).toBeNull();
    expect(resolveCleanupDays(-5)).toBeNull();
    expect(resolveCleanupDays(30.5)).toBeNull();
    expect(resolveCleanupDays('abc')).toBeNull();
  });
});

describe('cleanup-blobs handler (tanpa menyentuh Blob)', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.BLOB_CLEANUP_SECRET = 'secret-cleanup-test';
    process.env.BLOB_READ_WRITE_TOKEN = 'token-test';
  });
  afterEach(() => { process.env = { ...saved }; });

  it('GET ditolak 405 walau Bearer benar', async () => {
    const res = mockRes();
    await handler(
      { method: 'GET', headers: { authorization: 'Bearer secret-cleanup-test' }, query: {} },
      res,
    );
    expect(res.statusCode).toBe(405);
    expect(res.headers.Allow).toBe('POST');
  });

  it('POST dengan ?secret= ditolak 401 walau nilainya benar', async () => {
    const res = mockRes();
    await handler(
      { method: 'POST', headers: {}, query: { secret: 'secret-cleanup-test', days: '30' } },
      res,
    );
    expect(res.statusCode).toBe(401);
  });

  it('POST Bearer benar tapi days di bawah minimum ditolak 400', async () => {
    const res = mockRes();
    await handler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer secret-cleanup-test' },
        query: {},
        body: { days: 1 },
      },
      res,
    );
    expect(res.statusCode).toBe(400);
  });
});
