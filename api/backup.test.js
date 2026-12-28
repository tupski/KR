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
  saveBackupSettings: vi.fn(async (_sb, settings) => settings),
  createBackup: vi.fn(async () => ({ key: 'manual/kr-backup-20261228-104556Z.json.gz' })),
}));
vi.mock('./_lib/backup.js', () => ({
  BACKUP_GROUPS: [{ id: 'g', label: 'Grup', description: '', tables: ['transactions'] }],
  createBackup: lib.createBackup,
  deleteBackup: lib.deleteBackup,
  describeSupabaseKey: () => 'service_role_jwt',
  downloadBackup: vi.fn(),
  getBackupSettings: vi.fn(async () => ({
    autoEnabled: true, autoHourWib: 2, retentionDays: 30, maxAutoFiles: 0,
    parts: { tables: ['transactions'], authUsers: true },
  })),
  getR2Config: lib.getR2Config,
  getBackupEncryptionStatus: () => ({ configured: true, valid: true, missing: [] }),
  isValidBackupKey: (key) => typeof key === 'string' &&
    /^(auto|manual|pre-restore)\/kr-backup-\d{8}-\d{6}Z\.json\.gz$/.test(key),
  listBackups: vi.fn(async () => []),
  restoreBackup: vi.fn(),
  saveBackupSettings: lib.saveBackupSettings,
  validateBackupParts: (parts) => (
    parts?.tables?.includes('ngawur')
      ? { error: 'Tabel tidak dikenal: ngawur' }
      : { parts }
  ),
  validateBackupSettings: (settings) => {
    if (!settings || typeof settings !== 'object') return { error: 'Pengaturan backup tidak valid.' };
    if (!Number.isInteger(settings.autoHourWib) || settings.autoHourWib < 0 || settings.autoHourWib > 23) {
      return { error: 'Jam auto backup harus bilangan bulat 0-23 (WIB).' };
    }
    return { settings };
  },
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
  lib.saveBackupSettings.mockClear();
  lib.createBackup.mockClear();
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


describe('PUT /api/backup (pengaturan)', () => {
  const settings = {
    autoEnabled: false, autoHourWib: 5, retentionDays: 7, maxAutoFiles: 3,
    parts: { tables: ['transactions'], authUsers: false },
  };
  it('super_admin + pengaturan valid -> tersimpan', async () => {
    const res = mockRes();
    await handler(req({ method: 'PUT', body: { settings } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.settings).toEqual(settings);
    expect(lib.saveBackupSettings).toHaveBeenCalledTimes(1);
  });

  it('pengaturan tidak valid -> 400, tidak menyimpan', async () => {
    const res = mockRes();
    await handler(req({ method: 'PUT', body: { settings: { ...settings, autoHourWib: 24 } } }), res);
    expect(res.statusCode).toBe(400);
    expect(lib.saveBackupSettings).not.toHaveBeenCalled();
  });

  it('bukan super_admin -> 403, tidak menyimpan', async () => {
    mockState.role = 'admin';
    const res = mockRes();
    await handler(req({ method: 'PUT', body: { settings } }), res);
    expect(res.statusCode).toBe(403);
    expect(lib.saveBackupSettings).not.toHaveBeenCalled();
  });
});

describe('POST /api/backup manual dengan parts', () => {
  it('parts dikirim -> diteruskan ke createBackup', async () => {
    const res = mockRes();
    const parts = { tables: ['transactions'], authUsers: false };
    await handler(req({ method: 'POST', body: { action: 'backup', parts } }), res);
    expect(res.statusCode).toBe(200);
    expect(lib.createBackup.mock.calls[0][3].parts).toEqual(parts);
  });

  it('parts tidak valid -> 400, backup tidak jalan', async () => {
    const res = mockRes();
    await handler(req({
      method: 'POST',
      body: { action: 'backup', parts: { tables: ['ngawur'], authUsers: true } },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(lib.createBackup).not.toHaveBeenCalled();
  });
});
