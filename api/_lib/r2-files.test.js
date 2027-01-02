/* eslint-env node */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getFilesR2Config,
  storageProvider,
  putFileToR2,
  getFileFromR2,
} from './r2-files.js';

const FULL_ENV = {
  R2_FILES_ACCOUNT_ID: 'acc123',
  R2_FILES_ACCESS_KEY_ID: 'key123',
  R2_FILES_SECRET_ACCESS_KEY: 'secret123',
};

describe('r2-files config', () => {
  it('env kosong -> belum terkonfigurasi, bucket default kr-files', () => {
    const config = getFilesR2Config({});
    expect(config.configured).toBe(false);
    expect(config.bucket).toBe('kr-files');
    expect(config.missing).toEqual([
      'R2_FILES_ACCOUNT_ID',
      'R2_FILES_ACCESS_KEY_ID',
      'R2_FILES_SECRET_ACCESS_KEY',
    ]);
  });

  it('env lengkap -> terkonfigurasi', () => {
    const config = getFilesR2Config(FULL_ENV);
    expect(config.configured).toBe(true);
    expect(config.missing).toEqual([]);
  });

  it('provider default vercel_blob, hanya "r2" yang memindah upload', () => {
    expect(storageProvider({})).toBe('vercel_blob');
    expect(storageProvider({ STORAGE_PROVIDER: 'vercel_blob' })).toBe('vercel_blob');
    expect(storageProvider({ STORAGE_PROVIDER: 'R2' })).toBe('r2');
  });
});

describe('r2-files request', () => {
  const config = getFilesR2Config(FULL_ENV);
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('PUT ke endpoint S3 R2 dengan key = pathname dan header SigV4', async () => {
    const body = Buffer.from([0xff, 0xd8, 0xff]);
    const result = await putFileToR2(config, 'ktp-images/123-abc.jpg', body, 'image/jpeg');
    expect(result.pathname).toBe('ktp-images/123-abc.jpg');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://acc123.r2.cloudflarestorage.com/kr-files/ktp-images/123-abc.jpg',
    );
    expect(init.method).toBe('PUT');
    expect(init.headers['Content-Type']).toBe('image/jpeg');
    expect(init.headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=key123\//);
    expect(init.headers.Authorization).not.toContain('secret123');
  });

  it('PUT ditolak R2 -> error hanya berisi status', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    await expect(
      putFileToR2(config, 'avatars/x.jpg', Buffer.from('x'), 'image/jpeg'),
    ).rejects.toThrow('R2 files PUT gagal (HTTP 403).');
  });

  it('GET 404 dikembalikan apa adanya untuk fallback dual-read', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    const res = await getFileFromR2(config, 'ktp-images/belum-ada.jpg');
    expect(res.status).toBe(404);
  });
});
