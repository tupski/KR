import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock Supabase: auth + user_roles, tanpa menyentuh production ──────────
const mockState = vi.hoisted(() => ({ role: 'super_admin', user: { id: 'u1' } }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: mockState.user }, error: mockState.user ? null : new Error('no') }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { role: mockState.role }, error: null }),
        }),
      }),
    }),
  }),
}));

// ── Mock lib backup: R2 tidak pernah disentuh ─────────────────────────────
const lib = vi.hoisted(() => ({
  deleteBackup: vi.fn(async () => {}),
  getR2Config: vi.fn(() => ({ configured: true, missing: [] })),
}));
vi.mock('./_lib/backup.js', () => ({
  createBackup: vi.fn(),
  deleteBackup: lib.deleteBackup,
  describeSupabaseKey: () => 'service_role_jwt',
  downloadBackup: vi.fn(),
  getR2Config: lib.getR2Config,
  isValidBackupKey: (key) => typeof key === 'string' &&
    /^(auto|manual|pre-restore)\/kr-backup-\d{8}-\d{6}Z\.json\.gz$/.test(key),
  listBackups: vi.fn(async () => []),
  restoreBackup: vi.fn(),
}));

import handler from './backup.js';

function mockRes() {
  const res = { statusCode: null, body: null, headers: {} };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  res.send = (body) => { res.body = body; return res; };
  return res;
}

const VALID_KEY = 'manual/kr-backup-20261228-104556Z.json.gz';
const req = (over = {}) => ({
  method: 'DELETE',
  headers: { authorization: 'Bearer token' },
  body: { key: VALID_KEY, confirm: 'HAPUS' },
  query: {},
  ...over,
});

beforeEach(() => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
  mockState.role = 'super_admin';
  mockState.user = { id: 'u1' };
  lib.deleteBackup.mockClear();
  lib.getR2Config.mockReturnValue({ configured: true, missing: [] });
});

describe('DELETE /api/backup', () => {
  it('super_admin + confirm HAPUS + key valid -> terhapus', async () => {
    const res = mockRes();
    await handler(req(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, deleted: VALID_KEY });
    expect(lib.deleteBackup).toHaveBeenCalledTimes(1);
    expect(lib.deleteBackup.mock.calls[0][1]).toBe(VALID_KEY);
  });

  it('tanpa token -> 401, tidak menghapus', async () => {
    const res = mockRes();
    await handler(req({ headers: {} }), res);
    expect(res.statusCode).toBe(401);
    expect(lib.deleteBackup).not.toHaveBeenCalled();
  });

  it('bukan super_admin -> 403, tidak menghapus', async () => {
    mockState.role = 'admin';
    const res = mockRes();
    await handler(req(), res);
    expect(res.statusCode).toBe(403);
    expect(lib.deleteBackup).not.toHaveBeenCalled();
  });

  it('confirm bukan HAPUS -> 400, tidak menghapus', async () => {
    const res = mockRes();
    await handler(req({ body: { key: VALID_KEY, confirm: 'hapus' } }), res);
    expect(res.statusCode).toBe(400);
    expect(lib.deleteBackup).not.toHaveBeenCalled();
  });

  it('key tidak valid / path traversal -> 400, tidak menghapus', async () => {
    for (const key of ['../secret', 'manual/../../etc/passwd', 'lainnya/kr-backup-20261228-104556Z.json.gz', '']) {
      const res = mockRes();
      await handler(req({ body: { key, confirm: 'HAPUS' } }), res);
      expect(res.statusCode).toBe(400);
    }
    expect(lib.deleteBackup).not.toHaveBeenCalled();
  });

  it('R2 belum terkonfigurasi -> 503, tidak menghapus', async () => {
    lib.getR2Config.mockReturnValue({ configured: false, missing: ['R2_BUCKET'] });
    const res = mockRes();
    await handler(req(), res);
    expect(res.statusCode).toBe(503);
    expect(lib.deleteBackup).not.toHaveBeenCalled();
  });
});
