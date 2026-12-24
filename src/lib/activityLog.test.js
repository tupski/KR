import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpcMock = vi.fn();
vi.mock('@/lib/customSupabaseClient', () => ({
  supabase: { rpc: (...args) => rpcMock(...args) },
}));

import { logActivity, __resetActivityLogForTests } from './activityLog';
import { setDeviceName } from './deviceIdentity';

describe('activityLog', () => {
  beforeEach(() => {
    localStorage.clear();
    rpcMock.mockReset();
    __resetActivityLogForTests();
    setDeviceName('HP Budi — Skyhouse');
  });

  it('jalur baru: RPC menerima parameter perangkat', async () => {
    rpcMock.mockResolvedValue({ error: null });
    const { error } = await logActivity('Input Transaksi', 'detail', { transaction_id: 1 });
    expect(error).toBeNull();
    expect(rpcMock).toHaveBeenCalledTimes(1);
    const [fn, params] = rpcMock.mock.calls[0];
    expect(fn).toBe('log_activity');
    expect(params.p_device_id).toBeTruthy();
    expect(params.p_device_name).toBe('HP Budi — Skyhouse');
    expect(params.p_device_info.app_version).toBeTruthy();
  });

  it('fallback sebelum SQL: RPC lama dengan perangkat di metadata', async () => {
    rpcMock
      .mockResolvedValueOnce({ error: { code: 'PGRST202', message: 'Could not find the function' } })
      .mockResolvedValueOnce({ error: null });
    const { error } = await logActivity('Login', 'detail');
    expect(error).toBeNull();
    expect(rpcMock).toHaveBeenCalledTimes(2);
    const fallbackParams = rpcMock.mock.calls[1][1];
    expect(fallbackParams.p_device_id).toBeUndefined();
    expect(fallbackParams.p_metadata.device.device_name).toBe('HP Budi — Skyhouse');
    expect(fallbackParams.p_metadata.device.device_id).toBeTruthy();

    // Log berikutnya langsung fallback tanpa mencoba jalur baru lagi.
    rpcMock.mockResolvedValue({ error: null });
    await logActivity('Logout', 'detail');
    expect(rpcMock).toHaveBeenCalledTimes(3);
    expect(rpcMock.mock.calls[2][1].p_metadata.device).toBeTruthy();
  });

  it('error lain tidak melempar dan tidak fallback', async () => {
    rpcMock.mockResolvedValue({ error: { code: '42501', message: 'permission denied' } });
    const { error } = await logActivity('Login', 'detail');
    expect(error).toBeTruthy();
    expect(rpcMock).toHaveBeenCalledTimes(1);
  });
});
