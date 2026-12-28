import { describe, it, expect, vi } from 'vitest';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {
  authExportHint, BACKUP_GROUPS, BACKUP_TABLES, createBackup, cronDecision,
  decodeBackupFile, DEFAULT_BACKUP_SETTINGS, describeSupabaseKey,
  encodeBackupPayload, exportAllTables, exportAuthUsers,
  getBackupEncryptionStatus, getBackupSettings, getR2Config, groupsForParts,
  isValidBackupKey, listBackups, makeBackupKey, mapWithConcurrency,
  parseBackupEncryptionKey, parseBackupKeyDate, restoreAuthUsers,
  restoreBackup, sanitizeAuthUser, sanitizeRestoreRows,
  selectAutoBackupsToPrune, selectExpiredAutoBackups, signSigV4,
  validateBackupParts, validateBackupSettings,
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


describe('pengaturan backup', () => {
  it('default = perilaku lama: on, 02:00 WIB, 30 hari, tanpa batas, lengkap', () => {
    const { settings, error } = validateBackupSettings({});
    expect(error).toBeUndefined();
    expect(settings.autoEnabled).toBe(true);
    expect(settings.autoHourWib).toBe(2);
    expect(settings.retentionDays).toBe(30);
    expect(settings.maxAutoFiles).toBe(0);
    expect(settings.parts.tables).toHaveLength(BACKUP_TABLES.length);
    expect(settings.parts.authUsers).toBe(true);
    expect(DEFAULT_BACKUP_SETTINGS.autoHourWib).toBe(2);
  });

  it('menolak jam/retensi/maks file di luar batas dan tipe salah', () => {
    expect(validateBackupSettings({ autoHourWib: 24 }).error).toContain('0-23');
    expect(validateBackupSettings({ autoHourWib: -1 }).error).toContain('0-23');
    expect(validateBackupSettings({ autoHourWib: 2.5 }).error).toContain('0-23');
    expect(validateBackupSettings({ retentionDays: 0 }).error).toContain('Retensi');
    expect(validateBackupSettings({ maxAutoFiles: -1 }).error).toContain('Maksimal file');
    expect(validateBackupSettings({ autoEnabled: 'ya' }).error).toContain('Switch');
    expect(validateBackupSettings(null).error).toBeTruthy();
  });

  it('bagian: tabel dikenal, tanpa duplikat, minimal satu bagian', () => {
    expect(validateBackupParts({ tables: ['transactions', 'transactions'], authUsers: false }).parts)
      .toEqual({ tables: ['transactions'], authUsers: false });
    expect(validateBackupParts({ tables: ['tabel_ngawur'], authUsers: true }).error)
      .toContain('tidak dikenal');
    expect(validateBackupParts({ tables: [], authUsers: false }).error)
      .toContain('minimal satu');
    expect(validateBackupParts({ tables: [], authUsers: true }).parts)
      .toEqual({ tables: [], authUsers: true });
  });

  it('setiap tabel masuk tepat satu kelompok', () => {
    const grouped = BACKUP_GROUPS.flatMap((g) => g.tables);
    expect(new Set(grouped).size).toBe(BACKUP_TABLES.length);
    expect([...grouped].sort()).toEqual(BACKUP_TABLES.map((t) => t.name).sort());
    const scope = groupsForParts({ tables: ['lokasi_apartemen', 'nomor_kamar'], authUsers: true });
    expect(scope.groups).toEqual(['kamar-apartemen']);
    expect(scope.partial).toBe(false);
    expect(groupsForParts({ tables: ['transactions'], authUsers: false }).partial).toBe(true);
  });

  it('getBackupSettings: belum ada / rusak -> default, tersimpan valid -> dipakai', async () => {
    const client = (value, error = null) => ({
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: value ? { value } : null, error }) }),
        }),
      }),
    });
    expect((await getBackupSettings(client(null))).autoHourWib).toBe(2);
    expect((await getBackupSettings(client({ autoHourWib: 99 }))).autoHourWib).toBe(2);
    const saved = await getBackupSettings(client({
      autoEnabled: false, autoHourWib: 5, retentionDays: 7, maxAutoFiles: 3,
      parts: { tables: ['transactions'], authUsers: false },
    }));
    expect(saved).toMatchObject({ autoEnabled: false, autoHourWib: 5, retentionDays: 7, maxAutoFiles: 3 });
    expect(saved.parts.tables).toEqual(['transactions']);
  });
});

describe('keputusan cron auto backup', () => {
  const settings = { ...DEFAULT_BACKUP_SETTINGS, autoHourWib: 2 };
  // 19:00 UTC = 02:00 WIB hari berikutnya.
  const at2Wib = new Date('2026-12-28T19:00:00Z');

  it('jalan saat on + jam cocok + belum ada backup hari ini', () => {
    expect(cronDecision(settings, at2Wib, []).run).toBe(true);
    expect(cronDecision(settings, at2Wib, ['manual/kr-backup-20261228-190000Z.json.gz']).run).toBe(true);
    // Backup auto kemarin (WIB) tidak menghalangi hari ini.
    expect(cronDecision(settings, at2Wib, ['auto/kr-backup-20261227-190000Z.json.gz']).run).toBe(true);
  });

  it('lewati saat off atau jam tidak cocok', () => {
    expect(cronDecision({ ...settings, autoEnabled: false }, at2Wib, []).run).toBe(false);
    expect(cronDecision(settings, new Date('2026-12-28T20:00:00Z'), []).run).toBe(false); // 03:00 WIB
    expect(cronDecision({ ...settings, autoHourWib: 23 }, new Date('2026-12-28T16:00:00Z'), []).run).toBe(true);
  });

  it('anti-dobel: backup auto tanggal WIB sama -> lewati', () => {
    // 18:30 UTC 28 Des = 01:30 WIB 29 Des, tanggal WIB sama dengan 02:00 WIB 29 Des.
    const existing = ['auto/kr-backup-20261228-183000Z.json.gz'];
    const decision = cronDecision(settings, at2Wib, existing);
    expect(decision.run).toBe(false);
    expect(decision.reason).toContain('sudah ada');
  });
});

describe('retensi gabungan hari + jumlah file', () => {
  const now = new Date('2026-12-28T19:00:00Z');
  const auto = (d) => `auto/kr-backup-202612${d}-190000Z.json.gz`;

  it('maks file menghapus paling lama sampai pas, manual tidak disentuh', () => {
    const keys = [auto('20'), auto('21'), auto('22'), auto('23'), auto('24'),
      'manual/kr-backup-20260101-190000Z.json.gz',
      'pre-restore/kr-backup-20260101-190000Z.json.gz'];
    expect(selectAutoBackupsToPrune(keys, now, { retentionDays: 30, maxAutoFiles: 3 }))
      .toEqual([auto('20'), auto('21')]);
    expect(selectAutoBackupsToPrune(keys, now, { retentionDays: 30, maxAutoFiles: 0 })).toEqual([]);
    expect(selectAutoBackupsToPrune(keys, now, { retentionDays: 30, maxAutoFiles: 99 })).toEqual([]);
  });

  it('gabungan: yang kedaluwarsa hari tidak dihitung ulang untuk batas jumlah', () => {
    const keys = ['auto/kr-backup-20261101-190000Z.json.gz', auto('20'), auto('21'), auto('22')];
    // 1 kedaluwarsa (>30 hari) + sisa 3 file, maks 2 -> tambah 1 paling lama.
    expect(selectAutoBackupsToPrune(keys, now, { retentionDays: 30, maxAutoFiles: 2 }))
      .toEqual(['auto/kr-backup-20261101-190000Z.json.gz', auto('20')]);
  });
});

describe('backup parsial', () => {
  it('hanya tabel terpilih yang diekspor, akun login dilewati, sidecar ditulis', async () => {
    const queried = [];
    const supabase = {
      from: (name) => ({
        select: (_cols, opts) => {
          queried.push(name);
          if (opts?.head) return Promise.resolve({ count: 1, error: null });
          return { order: () => ({ range: async () => ({ data: [{ id: 1 }], error: null }) }) };
        },
      }),
      auth: { admin: { listUsers: vi.fn(async () => ({ data: { users: [] }, error: null })) } },
    };
    const puts = [];
    vi.stubGlobal('fetch', async (url, opts) => {
      puts.push({ url: String(url), method: opts.method });
      return { ok: true, status: 200, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
    });
    try {
      const config = { accountId: 'acc', accessKeyId: 'ak', secretAccessKey: 'sk', bucket: 'b' };
      const result = await createBackup(supabase, config, 'manual', {
        parts: { tables: ['transactions'], authUsers: false },
        encryptionKey: crypto.randomBytes(32),
      });
      expect(new Set(queried)).toEqual(new Set(['transactions']));
      expect(supabase.auth.admin.listUsers).not.toHaveBeenCalled();
      expect(result.parts.tables).toEqual(['transactions']);
      expect(result.parts.full).toBe(false);
      expect(result.authUserCount).toBe(0);
      expect(puts).toHaveLength(2); // file backup + sidecar meta
      expect(puts[1].url).toContain('.meta.json');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('enkripsi & integritas backup v2', () => {
  const key = crypto.randomBytes(32);
  const payload = {
    format: 'kr-backup-v1', createdAt: '2026-12-29T00:00:00.000Z', prefix: 'manual',
    tables: { transactions: [{ id: 1, customer_name: 'Uji' }], user_roles: [{ id: 9, role: 'super_admin' }] },
    auth_users: [],
  };

  it('roundtrip: encode -> decode mengembalikan payload, ditandai terenkripsi', () => {
    const file = encodeBackupPayload(payload, key);
    // Ciphertext tidak memuat plaintext yang bisa dibaca.
    expect(file.toString('utf8')).not.toContain('customer_name');
    const decoded = decodeBackupFile(file, key);
    expect(decoded.encrypted).toBe(true);
    expect(decoded.legacy).toBe(false);
    expect(decoded.payload.tables.transactions).toEqual(payload.tables.transactions);
  });

  it('tamper ciphertext/HMAC ditolak', () => {
    const envelope = JSON.parse(zlib.gunzipSync(encodeBackupPayload(payload, key)).toString('utf8'));
    const tamperedCt = { ...envelope, ciphertext: Buffer.from('x'.repeat(64)).toString('base64') };
    expect(() => decodeBackupFile(
      zlib.gzipSync(Buffer.from(JSON.stringify(tamperedCt))), key,
    )).toThrow(/integritas.*GAGAL/i);
    const tamperedMac = { ...envelope, hmac: Buffer.alloc(32, 1).toString('base64') };
    expect(() => decodeBackupFile(
      zlib.gzipSync(Buffer.from(JSON.stringify(tamperedMac))), key,
    )).toThrow(/integritas.*GAGAL/i);
  });

  it('kunci salah ditolak; kunci env tidak valid fail-closed', () => {
    const file = encodeBackupPayload(payload, key);
    expect(() => decodeBackupFile(file, crypto.randomBytes(32))).toThrow(/GAGAL/);
    expect(parseBackupEncryptionKey('bukan-kunci')).toBeNull();
    expect(parseBackupEncryptionKey(key.toString('base64'))).toHaveLength(32);
    expect(parseBackupEncryptionKey(key.toString('hex'))).toHaveLength(32);
    expect(getBackupEncryptionStatus({})).toEqual({
      configured: false, valid: false, missing: ['BACKUP_ENCRYPTION_KEY'],
    });
    expect(() => encodeBackupPayload(payload, 'pendek')).toThrow(/BACKUP_ENCRYPTION_KEY/);
  });

  it('legacy plaintext terbaca dan ditandai legacy tidak terenkripsi', () => {
    const legacyFile = zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
    const decoded = decodeBackupFile(legacyFile, key);
    expect(decoded.legacy).toBe(true);
    expect(decoded.encrypted).toBe(false);
    expect(decoded.payload.tables.transactions).toHaveLength(1);
  });

  it('batas ukuran file restore diterapkan', () => {
    expect(() => decodeBackupFile(Buffer.alloc(65 * 1024 * 1024), key))
      .toThrow(/batas ukuran/);
  });

  it('allowlist kolom: kunci aneh dibuang, baris tanpa PK ditolak', () => {
    const { rows, rejected } = sanitizeRestoreRows([
      { id: 1, nama: 'a', 'id;drop': 2, 'Nama Kolom': 3 },
      { nama: 'tanpa pk' },
      'bukan objek',
    ], 'id');
    expect(rows).toEqual([{ id: 1, nama: 'a' }]);
    expect(rejected).toBe(2);
  });

  // Mock R2 + Supabase untuk restore end-to-end di level lib.
  function restoreHarness(fileBuffer) {
    const upserts = [];
    const supabase = {
      from: (name) => ({
        select: (_cols, opts) => (opts?.head
          ? Promise.resolve({ count: 0, error: null })
          : { order: () => ({ range: async () => ({ data: [], error: null }) }) }),
        upsert: async (rows) => { upserts.push({ name, rows }); return { error: null }; },
      }),
      auth: {
        admin: {
          listUsers: vi.fn(async () => ({ data: { users: [] }, error: null })),
          createUser: vi.fn(async () => ({ data: {}, error: null })),
        },
      },
    };
    vi.stubGlobal('fetch', async (_url, opts) => ({
      ok: true, status: 200,
      text: async () => '',
      arrayBuffer: async () => fileBuffer.buffer.slice(
        fileBuffer.byteOffset, fileBuffer.byteOffset + fileBuffer.byteLength,
      ),
      method: opts?.method,
    }));
    return { supabase, upserts };
  }
  const r2 = { accountId: 'acc', accessKeyId: 'ak', secretAccessKey: 'sk', bucket: 'b' };
  const restoreKey = 'manual/kr-backup-20261229-000000Z.json.gz';

  it('restore file ditamper/kunci salah gagal SEBELUM upsert & akun dibuat', async () => {
    const file = encodeBackupPayload(payload, key);
    const { supabase, upserts } = restoreHarness(file);
    try {
      await expect(restoreBackup(supabase, r2, restoreKey, {
        encryptionKey: crypto.randomBytes(32),
      })).rejects.toThrow(/GAGAL/);
      expect(upserts).toEqual([]);
      expect(supabase.auth.admin.createUser).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('restore legacy: tabel biasa jalan, user_roles & akun login dilewati + ditandai', async () => {
    const legacyPayload = {
      ...payload,
      auth_users: [{ id: 'u1', email: 'sisipan@example.com' }],
    };
    const file = zlib.gzipSync(Buffer.from(JSON.stringify(legacyPayload)));
    const { supabase, upserts } = restoreHarness(file);
    try {
      const result = await restoreBackup(supabase, r2, restoreKey, { encryptionKey: key });
      expect(result.legacy).toBe(true);
      expect(result.encrypted).toBe(false);
      expect(result.warnings.join(' ')).toMatch(/LEGACY tidak terenkripsi/);
      expect(result.authUsers.skipped).toMatch(/legacy/);
      expect(supabase.auth.admin.createUser).not.toHaveBeenCalled();
      const upsertedTables = upserts.map((u) => u.name);
      expect(upsertedTables).toContain('transactions');
      expect(upsertedTables).not.toContain('user_roles');
      const rolesResult = result.results.find((r) => r.table === 'user_roles');
      expect(rolesResult.skipped).toMatch(/identitas/);
    } finally { vi.unstubAllGlobals(); }
  });

  it('restore v2 terverifikasi: user_roles boleh direstore', async () => {
    const file = encodeBackupPayload(payload, key);
    const { supabase, upserts } = restoreHarness(file);
    try {
      const result = await restoreBackup(supabase, r2, restoreKey, { encryptionKey: key });
      expect(result.encrypted).toBe(true);
      expect(result.legacy).toBe(false);
      expect(upserts.map((u) => u.name)).toContain('user_roles');
    } finally { vi.unstubAllGlobals(); }
  });

  it('createBackup tanpa kunci valid gagal sebelum ekspor/upload (fail-closed)', async () => {
    const queried = [];
    const supabase = { from: (name) => { queried.push(name); return {}; } };
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('tidak boleh upload'); }));
    try {
      await expect(createBackup(supabase, r2, 'manual', { encryptionKey: '' }))
        .rejects.toThrow(/BACKUP_ENCRYPTION_KEY/);
      expect(queried).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });
});
