import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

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
};

beforeEach(() => {
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    if (opts.method === 'DELETE') {
      return { ok: true, json: async () => ({ ok: true, deleted: BACKUP.key }) };
    }
    return {
      ok: true,
      json: async () => ({ configured: true, missing: [], backups: [BACKUP], lastAutoBackup: null }),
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
    fireEvent.click(screen.getByTitle('Hapus backup ini'));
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
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    // Tahap 1: penjelasan dampak, belum ada input konfirmasi
    expect(await screen.findByText(/pahami dulu dampaknya/)).toBeTruthy();
    expect(screen.getByText(/ditulis ulang per baris/)).toBeTruthy();
    expect(screen.getByText(/tidak dihapus/)).toBeTruthy();
    expect(screen.getByText(/wajib reset password/)).toBeTruthy();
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
