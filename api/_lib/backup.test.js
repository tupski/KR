import { describe, it, expect, vi } from 'vitest';
import {
  authExportHint, BACKUP_TABLES, describeSupabaseKey, exportAllTables,
  exportAuthUsers, getR2Config, isValidBackupKey,
  listBackups, makeBackupKey, mapWithConcurrency,
  parseBackupKeyDate, restoreAuthUsers, sanitizeAuthUser,
  selectExpiredAutoBackups, signSigV4,
} from './backup.js';

describe('signSigV4', () => {
  // Vektor uji resmi AWS Signature Version 4 (GET iam ListUsers).
  it('cocok dengan vektor uji AWS', () => {
    const headers = signSigV4({
      method: 'GET',
      url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
      region: 'us-east-1',
      service: 'iam',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
      date: new Date('2015-08-30T12:36:00Z'),
    });
    expect(headers.Authorization).toContain(
      'Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7',
    );
  });

  it('menandatangani request s3/R2 dengan header x-amz-*', () => {
    const headers = signSigV4({
      method: 'PUT',
      url: 'https://acc.r2.cloudflarestorage.com/bucket/auto/kr-backup-20261228-190000Z.json.gz',
      body: Buffer.from('isi'),
      region: 'auto',
      service: 's3',
      accessKeyId: 'AK',
      secretAccessKey: 'SK',
      date: new Date('2026-12-28T19:00:00Z'),
    });
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/20261228\/auto\/s3\/aws4_request/);
    expect(headers['x-amz-date']).toBe('20261228T190000Z');
    expect(headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('nama file backup', () => {
  it('membuat key yang valid untuk semua prefix', () => {
    const date = new Date('2026-12-28T19:05:09Z');
    expect(makeBackupKey('auto', date)).toBe('auto/kr-backup-20261228-190509Z.json.gz');
    expect(makeBackupKey('pre-restore', date)).toBe('pre-restore/kr-backup-20261228-190509Z.json.gz');
    expect(() => makeBackupKey('lainnya', date)).toThrow();
  });

  it('memparse tanggal dari key', () => {
    expect(parseBackupKeyDate('manual/kr-backup-20261228-190509Z.json.gz').toISOString())
      .toBe('2026-12-28T19:05:09.000Z');
    expect(parseBackupKeyDate('manual/bukan-backup.json')).toBeNull();
  });

  it('menolak path traversal dan nama di luar pola', () => {
    const invalid = [
      '../auto/kr-backup-20261228-190509Z.json.gz',
      'auto/../../etc/passwd',
      'auto/kr-backup-20261228-190509Z.json',
      'auto/kr-backup-20261228-190509.json.gz',
      'ktp-images/foto.jpg',
      '/auto/kr-backup-20261228-190509Z.json.gz',
      'auto//kr-backup-20261228-190509Z.json.gz',
      '',
      null,
      undefined,
    ];
    for (const key of invalid) expect(isValidBackupKey(key)).toBe(false);
    expect(isValidBackupKey('auto/kr-backup-20261228-190509Z.json.gz')).toBe(true);
  });
});

describe('retensi auto-backup', () => {
  it('hanya menghapus auto/ lebih tua dari 30 hari', () => {
    const now = new Date('2026-12-28T19:00:00Z');
    const keys = [
      'auto/kr-backup-20261101-190000Z.json.gz', // 57 hari -> hapus
      'auto/kr-backup-20261127-190000Z.json.gz', // 31 hari -> hapus
      'auto/kr-backup-20261201-190000Z.json.gz', // 27 hari -> simpan
      'manual/kr-backup-20260101-190000Z.json.gz', // manual lama -> simpan
      'pre-restore/kr-backup-20260101-190000Z.json.gz', // pengaman -> simpan
      'auto/bukan-backup.txt',
    ];
    expect(selectExpiredAutoBackups(keys, now)).toEqual([
      'auto/kr-backup-20261101-190000Z.json.gz',
      'auto/kr-backup-20261127-190000Z.json.gz',
    ]);
  });
});

describe('konfigurasi R2', () => {
  it('melaporkan env yang belum terpasang tanpa membocorkan nilai', () => {
    const empty = getR2Config({});
    expect(empty.configured).toBe(false);
    expect(empty.missing).toEqual([
      'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET',
    ]);
    const full = getR2Config({
      R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_BUCKET: 'd',
    });
    expect(full.configured).toBe(true);
    expect(full.missing).toEqual([]);
  });
});

describe('daftar tabel backup', () => {
  it('semua tabel punya primary key dan tidak ada duplikat', () => {
    const names = BACKUP_TABLES.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of BACKUP_TABLES) expect(t.pk).toBeTruthy();
    expect(names).toContain('transactions');
    expect(names).toContain('pengeluaran');
    expect(names).toContain('system_settings');
  });
});

describe('akun login (auth users)', () => {
  const backupUser = (over = {}) => ({
    id: '11111111-1111-1111-1111-111111111111',
    email: 'lama@kakaramaroom.com',
    phone: null,
    user_metadata: { nama: 'Lama' },
    app_metadata: { provider: 'email' },
    email_confirmed_at: '2026-01-01T00:00:00Z',
    phone_confirmed_at: null,
    created_at: '2026-01-01T00:00:00Z',
    ...over,
  });

  function mockSupabase({ existing = [], createError = null } = {}) {
    const createUser = vi.fn(async () => ({ data: { user: {} }, error: createError }));
    const updateUserById = vi.fn(async () => ({ data: {}, error: null }));
    return {
      createUser,
      updateUserById,
      client: {
        auth: {
          admin: {
            listUsers: vi.fn(async () => ({ data: { users: existing }, error: null })),
            createUser,
            updateUserById,
          },
        },
      },
    };
  }

  it('sanitize hanya menyimpan field aman, tanpa password/hash', () => {
    const clean = sanitizeAuthUser({
      ...backupUser(), encrypted_password: 'hash-rahasia', password: 'x', role: 'authenticated',
    });
    expect(clean).not.toHaveProperty('encrypted_password');
    expect(clean).not.toHaveProperty('password');
    expect(clean.email).toBe('lama@kakaramaroom.com');
    expect(sanitizeAuthUser(null)).toBeNull();
    expect(sanitizeAuthUser({ email: 'tanpa-id@x.com' })).toBeNull();
  });

  it('ekspor auth users terpaginasi dan tersanitasi', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => backupUser({ id: `id-${i}` }));
    const page2 = [backupUser({ id: 'id-terakhir', encrypted_password: 'hash' })];
    const listUsers = vi.fn()
      .mockResolvedValueOnce({ data: { users: page1 }, error: null })
      .mockResolvedValueOnce({ data: { users: page2 }, error: null });
    const { users, warning } = await exportAuthUsers({ auth: { admin: { listUsers } } });
    expect(warning).toBeNull();
    expect(users).toHaveLength(1001);
    expect(users[1000]).not.toHaveProperty('encrypted_password');
    expect(listUsers).toHaveBeenCalledTimes(2);
  });

  it('ekspor gagal menjadi warning, bukan menggagalkan backup', async () => {
    const client = {
      auth: { admin: { listUsers: vi.fn(async () => ({ data: null, error: { message: 'boom' } })) } },
    };
    const { users, warning } = await exportAuthUsers(client);
    expect(users).toEqual([]);
    expect(warning).toEqual({ table: 'auth_users', error: 'boom' });
  });

  it('ekspor 0 akun menjadi warning jelas, bukan diam-diam kosong', async () => {
    const client = {
      auth: { admin: { listUsers: vi.fn(async () => ({ data: { users: [] }, error: null })) } },
    };
    const { users, warning } = await exportAuthUsers(client, { keyKind: 'sb_secret' });
    expect(users).toEqual([]);
    expect(warning.table).toBe('auth_users');
    expect(warning.error).toContain('0 akun login');
    expect(warning.error).toContain('sb_secret');
    expect(warning.error).toContain('service_role');
  });

  it('ekspor ditolak Auth Admin API memberi hint periksa key', async () => {
    const client = {
      auth: {
        admin: {
          listUsers: vi.fn(async () => ({
            data: null, error: { message: 'User not allowed' },
          })),
        },
      },
    };
    const { warning } = await exportAuthUsers(client, { keyKind: 'service_role_jwt' });
    expect(warning.error).toContain('User not allowed');
    expect(warning.error).toContain('SUPABASE_SERVICE_ROLE_KEY');
  });

  it('describeSupabaseKey mengenali jenis key tanpa menampilkan nilai', () => {
    const jwt = (role) => [
      Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url'),
      Buffer.from(JSON.stringify({ role })).toString('base64url'),
      'tanda-tangan',
    ].join('.');
    expect(describeSupabaseKey(jwt('service_role'))).toBe('service_role_jwt');
    expect(describeSupabaseKey(jwt('anon'))).toBe('anon_jwt');
    expect(describeSupabaseKey('sb_secret_abc')).toBe('sb_secret');
    expect(describeSupabaseKey('sb_publishable_abc')).toBe('sb_publishable');
    expect(describeSupabaseKey('')).toBe('missing');
    expect(describeSupabaseKey('acak')).toBe('tidak_dikenal');
    expect(authExportHint('boom', 'service_role_jwt')).toBeNull();
  });

  it('restore membuat akun yang belum ada dengan id sama + password sementara', async () => {
    const { client, createUser } = mockSupabase({ existing: [] });
    const result = await restoreAuthUsers(client, [backupUser()]);
    expect(result.created).toEqual([{ id: backupUser().id, email: 'lama@kakaramaroom.com' }]);
    expect(result.existing).toEqual([]);
    expect(result.failed).toEqual([]);
    const attrs = createUser.mock.calls[0][0];
    expect(attrs.id).toBe(backupUser().id);
    expect(attrs.email).toBe('lama@kakaramaroom.com');
    expect(attrs.email_confirm).toBe(true);
    expect(attrs.user_metadata).toEqual({ nama: 'Lama' });
    expect(typeof attrs.password).toBe('string');
    expect(attrs.password.length).toBeGreaterThanOrEqual(32);
    // Password sementara tidak pernah ikut laporan.
    expect(JSON.stringify(result)).not.toContain(attrs.password);
  });

  it('akun yang sudah ada dilewati tanpa diubah apa pun', async () => {
    const { client, createUser, updateUserById } = mockSupabase({
      existing: [{ id: backupUser().id, email: 'lama@kakaramaroom.com' }],
    });
    const result = await restoreAuthUsers(client, [backupUser()]);
    expect(result.existing).toHaveLength(1);
    expect(result.created).toEqual([]);
    expect(createUser).not.toHaveBeenCalled();
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it('email dipakai akun ber-id lain dilaporkan gagal, tidak ditimpa', async () => {
    const { client, createUser } = mockSupabase({
      existing: [{ id: 'id-lain', email: 'LAMA@kakaramaroom.com' }],
    });
    const result = await restoreAuthUsers(client, [backupUser()]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].error).toContain('email sudah dipakai');
    expect(createUser).not.toHaveBeenCalled();
  });

  it('backup lama tanpa auth_users tetap bisa direstore (dilewati)', async () => {
    const { client, createUser } = mockSupabase();
    const result = await restoreAuthUsers(client, undefined);
    expect(result.skipped).toContain('backup lama');
    expect(result.total).toBe(0);
    expect(createUser).not.toHaveBeenCalled();
  });

  it('kegagalan createUser dilaporkan per akun', async () => {
    const { client } = mockSupabase({ createError: { message: 'invalid email' } });
    const result = await restoreAuthUsers(client, [backupUser()]);
    expect(result.failed).toEqual([
      { id: backupUser().id, email: 'lama@kakaramaroom.com', error: 'invalid email' },
    ]);
  });
});

describe('ekspor paralel (perbaikan timeout 504)', () => {
  it('mapWithConcurrency membatasi concurrency dan menjaga urutan hasil', async () => {
    let active = 0;
    let maxActive = 0;
    const items = Array.from({ length: 20 }, (_, i) => i);
    const results = await mapWithConcurrency(items, 4, async (i) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      // Item awal selesai paling akhir: urutan hasil harus tetap urutan input.
      await new Promise((r) => { setTimeout(r, (20 - i) * 2); });
      active -= 1;
      return i * 10;
    });
    expect(maxActive).toBeLessThanOrEqual(4);
    expect(maxActive).toBeGreaterThan(1);
    expect(results).toEqual(items.map((i) => i * 10));
  });

  it('exportAllTables: count dulu, halaman paralel, baris urut pk', async () => {
    const data = {
      besar: Array.from({ length: 2500 }, (_, i) => ({ id: i + 1 })),
      kecil: [{ id: 1 }, { id: 2 }],
    };
    let active = 0;
    let maxActive = 0;
    const supabase = {
      from: (name) => ({
        select: (_cols, opts) => {
          if (opts?.head) {
            return Promise.resolve({ count: data[name].length, error: null });
          }
          return {
            order: () => ({
              range: async (from, to) => {
                active += 1;
                maxActive = Math.max(maxActive, active);
                // Halaman pertama paling lambat: membuktikan penyusunan ulang.
                await new Promise((r) => { setTimeout(r, from === 0 ? 30 : 1); });
                active -= 1;
                return { data: data[name].slice(from, to + 1), error: null };
              },
            }),
          };
        },
      }),
    };
    const { tables, warnings } = await exportAllTables(supabase, {
      concurrency: 3,
      tables: [{ name: 'besar', pk: 'id' }, { name: 'kecil', pk: 'id' }],
    });
    expect(warnings).toEqual([]);
    expect(tables.besar).toHaveLength(2500);
    expect(tables.besar.map((r) => r.id)).toEqual(data.besar.map((r) => r.id));
    expect(tables.kecil).toHaveLength(2);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it('tabel yang count-nya error menjadi warning, tabel lain tetap jalan', async () => {
    const supabase = {
      from: (name) => ({
        select: (_cols, opts) => {
          if (opts?.head) {
            return name === 'rusak'
              ? Promise.resolve({ count: null, error: { message: 'boom' } })
              : Promise.resolve({ count: 1, error: null });
          }
          return { order: () => ({ range: async () => ({ data: [{ id: 1 }], error: null }) }) };
        },
      }),
    };
    const { tables, warnings } = await exportAllTables(supabase, {
      tables: [{ name: 'rusak', pk: 'id' }, { name: 'sehat', pk: 'id' }],
    });
    expect(tables.rusak).toEqual([]);
    expect(tables.sehat).toEqual([{ id: 1 }]);
    expect(warnings).toEqual([{ table: 'rusak', error: 'boom' }]);
  });

  it('request R2 yang macet gagal cepat dengan pesan timeout jelas', async () => {
    const config = {
      accountId: 'acc', accessKeyId: 'ak', secretAccessKey: 'sk',
      bucket: 'b', timeoutMs: 30,
    };
    vi.stubGlobal('fetch', (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const e = new Error('aborted');
        e.name = 'TimeoutError';
        reject(e);
      });
    }));
    try {
      await expect(listBackups(config)).rejects.toThrow(/R2 GET timeout/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
