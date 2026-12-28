import { describe, it, expect } from 'vitest';
import {
  BACKUP_TABLES, getR2Config, isValidBackupKey, makeBackupKey,
  parseBackupKeyDate, selectExpiredAutoBackups, signSigV4,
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
