import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

// Mock supabase client + activity log: tes tidak menyentuh production.
vi.mock('../../lib/customSupabaseClient', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } },
}));
vi.mock('@/lib/activityLog', () => ({ logActivityAsync: vi.fn() }));

import BackupRestore from './BackupRestore';

const BACKUP = {
  key: 'manual/kr-backup-20261228-104556Z.json.gz',
  prefix: 'manual',
  size: 6911262,
  createdAt: '2026-12-28T10:45:56Z',
  scope: { tables: ['transactions'], authUsers: false, groups: [], partial: true, full: false },
};
const AUTO_BACKUP = {
  key: 'auto/kr-backup-20261228-190000Z.json.gz',
  prefix: 'auto',
  size: 1000,
  createdAt: '2026-12-28T19:00:00Z',
  scope: null,
};
const GROUPS = [
  { id: 'transaksi-keuangan', label: 'Transaksi & Keuangan', description: 'Transaksi.', tables: ['transactions', 'pengeluaran'] },
  { id: 'kamar-apartemen', label: 'Kamar & Apartemen', description: 'Kamar.', tables: ['lokasi_apartemen'] },
];
const SETTINGS = {
  autoEnabled: true, autoHourWib: 2, retentionDays: 30, maxAutoFiles: 0,
  parts: { tables: ['transactions', 'pengeluaran', 'lokasi_apartemen'], authUsers: true },
};

beforeEach(() => {
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    if (opts.method === 'DELETE') {
      return { ok: true, json: async () => ({ ok: true, deleted: BACKUP.key }) };
    }
    if (opts.method === 'PUT') {
      return { ok: true, json: async () => ({ ok: true, settings: JSON.parse(opts.body).settings }) };
    }
    if (opts.method === 'POST') {
      return {
        ok: true,
        json: async () => ({
          ok: true, key: BACKUP.key, size: 10, authUserCount: 0, warnings: [],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        configured: true, missing: [], backups: [BACKUP, AUTO_BACKUP],
        lastAutoBackup: AUTO_BACKUP, settings: SETTINGS, groups: GROUPS,
      }),
    };
  });
});

async function renderList() {
  render(<BackupRestore />);
  await screen.findByText(BACKUP.key);
}

describe('BackupRestore UI', () => {
  it('dialog hapus: warning dampak + tombol nonaktif sampai ketik HAPUS', async () => {
    await renderList();
    fireEvent.click(screen.getAllByTitle('Hapus backup ini')[0]);
    expect(await screen.findByText(/Hapus backup ini permanen/)).toBeTruthy();
    expect(screen.getByText(/hilang permanen dari Cloudflare R2/)).toBeTruthy();
    const btn = screen.getByRole('button', { name: /Hapus Permanen/ });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('Ketik HAPUS'), { target: { value: 'HAPUS' } });
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() => {
      const del = globalThis.fetch.mock.calls.find(([, o]) => o?.method === 'DELETE');
      expect(del).toBeTruthy();
      expect(JSON.parse(del[1].body)).toEqual({ key: BACKUP.key, confirm: 'HAPUS' });
    });
  });

  it('restore berlapis: tahap dampak dulu, lalu checkbox + ketik RESTORE', async () => {
    await renderList();
    fireEvent.click(screen.getAllByRole('button', { name: 'Restore' })[0]);
    // Tahap 1: penjelasan dampak, belum ada input konfirmasi
    expect(await screen.findByText(/pahami dulu dampaknya/)).toBeTruthy();
    expect(screen.getByText(/ditulis ulang per baris/)).toBeTruthy();
    expect(screen.getByText(/tidak dihapus/)).toBeTruthy();
    expect(screen.getByText(/Cakupan file ini/)).toBeTruthy();
    expect(screen.getAllByText(/wajib reset password/).length).toBeGreaterThan(0);
    expect(screen.queryByPlaceholderText(/Ketik RESTORE/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Saya Paham, Lanjut/ }));
    // Tahap 2: tombol nonaktif sampai checkbox + RESTORE
    const btn = await screen.findByRole('button', { name: /Restore Sekarang/ });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/Ketik RESTORE/), { target: { value: 'RESTORE' } });
    expect(btn.disabled).toBe(true); // checkbox belum dicentang
    fireEvent.click(screen.getByRole('checkbox'));
    expect(btn.disabled).toBe(false);
    // Tidak benar-benar mengeksekusi restore di tes ini.
  });
});


describe('Pengaturan backup + tab + dialog manual', () => {
  it('panel pengaturan tampil, switch/jam/retensi/maks file bisa disimpan', async () => {
    await renderList();
    expect(screen.getByText('Pengaturan Backup')).toBeTruthy();
    expect(screen.getByLabelText(/Jam backup/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Jam backup/), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/Retensi/), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText(/Maksimal file/), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /Simpan Pengaturan/ }));
    await waitFor(() => {
      const put = globalThis.fetch.mock.calls.find(([, o]) => o?.method === 'PUT');
      expect(put).toBeTruthy();
      const sent = JSON.parse(put[1].body).settings;
      expect(sent.autoHourWib).toBe(5);
      expect(sent.retentionDays).toBe(7);
      expect(sent.maxAutoFiles).toBe(3);
    });
  });

  it('tab Semua/Manual/Otomatis memfilter daftar', async () => {
    await renderList();
    expect(screen.getByText(AUTO_BACKUP.key)).toBeTruthy();
    // Radix Tabs aktif lewat mousedown, bukan click biasa di jsdom.
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Manual/ }));
    await waitFor(() => expect(screen.queryByText(AUTO_BACKUP.key)).toBeNull());
    expect(screen.getByText(BACKUP.key)).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Otomatis/ }));
    await waitFor(() => expect(screen.queryByText(BACKUP.key)).toBeNull());
    expect(screen.getByText(AUTO_BACKUP.key)).toBeTruthy();
  });

  it('dialog backup manual: pilihan bagian dari pengaturan, bisa diubah sekali jalan', async () => {
    await renderList();
    fireEvent.click(screen.getByRole('button', { name: /Backup Sekarang/ }));
    expect(await screen.findByText(/pilih bagian/)).toBeTruthy();
    // Matikan kelompok Kamar & Apartemen untuk backup kali ini saja.
    const dialog = screen.getByRole('alertdialog');
    const kamar = within(dialog).getByLabelText(/Kamar & Apartemen/);
    fireEvent.click(kamar);
    fireEvent.click(screen.getByRole('button', { name: /Mulai Backup/ }));
    await waitFor(() => {
      const post = globalThis.fetch.mock.calls.find(([, o]) => o?.method === 'POST');
      expect(post).toBeTruthy();
      const body = JSON.parse(post[1].body);
      expect(body.action).toBe('backup');
      expect(body.parts.tables).toEqual(expect.arrayContaining(['transactions', 'pengeluaran']));
      expect(body.parts.tables).not.toContain('lokasi_apartemen');
      expect(body.parts.authUsers).toBe(true);
    });
  });
});
