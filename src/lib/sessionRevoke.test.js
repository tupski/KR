import { describe, it, expect, vi } from 'vitest';
import {
  shouldPromptLogoutAfterPasswordSave,
  shouldLogoutAllAfterOwnPasswordChange,
  revokeUserSessions,
  setUserPasswordAsAdmin,
  checkCurrentSessionActive,
} from './sessionRevoke';

describe('sessionRevoke — pilihan logout setelah ganti password', () => {
  it('muncul hanya edit + password diganti + simpan sukses', () => {
    expect(shouldPromptLogoutAfterPasswordSave({ isEdit: true, passwordChanged: true, saveSucceeded: true })).toBe(true);
    expect(shouldPromptLogoutAfterPasswordSave({ isEdit: true, passwordChanged: true, saveSucceeded: false })).toBe(false);
    expect(shouldPromptLogoutAfterPasswordSave({ isEdit: true, passwordChanged: false, saveSucceeded: true })).toBe(false);
    expect(shouldPromptLogoutAfterPasswordSave({ isEdit: false, passwordChanged: true, saveSucceeded: true })).toBe(false);
  });

  it('super admin ganti password sendiri -> logout semua; role lain tidak', () => {
    expect(shouldLogoutAllAfterOwnPasswordChange('super_admin')).toBe(true);
    expect(shouldLogoutAllAfterOwnPasswordChange('admin')).toBe(false);
    expect(shouldLogoutAllAfterOwnPasswordChange('karyawan')).toBe(false);
  });

  it('revoke memanggil RPC dengan user id yang benar', async () => {
    const rpc = vi.fn(async () => ({ error: null }));
    await revokeUserSessions({ rpc }, 'user-123');
    expect(rpc).toHaveBeenCalledWith('admin_sign_out_user', { p_target_user_id: 'user-123' });
  });

  it('set password memanggil RPC admin_set_user_password', async () => {
    const rpc = vi.fn(async () => ({ error: null }));
    await setUserPasswordAsAdmin({ rpc }, 'user-123', 'rahasia-baru');
    expect(rpc).toHaveBeenCalledWith('admin_set_user_password', {
      p_target_user_id: 'user-123',
      p_password: 'rahasia-baru',
    });
  });

  it('error RPC diteruskan (dialog tidak boleh mengklaim sukses)', async () => {
    const rpc = vi.fn(async () => ({ error: new Error('ditolak') }));
    await expect(revokeUserSessions({ rpc }, 'x')).rejects.toThrow('ditolak');
  });

  it('cek sesi: false hanya bila server bilang sesi sudah dicabut', async () => {
    expect(await checkCurrentSessionActive({ rpc: async () => ({ data: false, error: null }) })).toBe(false);
    expect(await checkCurrentSessionActive({ rpc: async () => ({ data: true, error: null }) })).toBe(true);
    // Migrasi belum jalan / jaringan gagal -> jangan logout palsu
    expect(await checkCurrentSessionActive({ rpc: async () => ({ data: null, error: new Error('no fn') }) })).toBe(true);
    expect(await checkCurrentSessionActive({ rpc: async () => { throw new Error('offline'); } })).toBe(true);
  });
});
