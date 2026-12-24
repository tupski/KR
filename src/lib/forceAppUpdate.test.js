import { describe, expect, it, vi } from 'vitest';
import {
  FORCE_UPDATE_ATTEMPT_KEY,
  forceAppUpdate,
  hasForceUpdateBeenAttempted,
} from './forceAppUpdate';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

describe('forceAppUpdate', () => {
  it('menghapus CacheStorage, unregister SW, lalu reload — tanpa menyentuh storage sesi', async () => {
    const storage = fakeStorage();
    storage.setItem('sb-session', 'tetap');
    const cachesImpl = {
      keys: vi.fn().mockResolvedValue(['kr-pwa-lama', 'kr-pwa-baru']),
      delete: vi.fn().mockResolvedValue(true),
    };
    const unregister = vi.fn().mockResolvedValue(true);
    const serviceWorker = {
      getRegistrations: vi.fn().mockResolvedValue([{ unregister }]),
    };
    const reload = vi.fn();

    await forceAppUpdate({
      targetVersion: 'versi-baru',
      cachesImpl,
      serviceWorker,
      storage,
      reload,
    });

    expect(cachesImpl.delete).toHaveBeenCalledWith('kr-pwa-lama');
    expect(cachesImpl.delete).toHaveBeenCalledWith('kr-pwa-baru');
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    // Sesi/draft di localStorage tidak dihapus; hanya penanda percobaan.
    expect(storage.getItem('sb-session')).toBe('tetap');
    expect(storage.getItem(FORCE_UPDATE_ATTEMPT_KEY)).toBe('versi-baru');
  });

  it('penjaga anti-loop: percobaan tercatat per versi target', async () => {
    const storage = fakeStorage();
    expect(hasForceUpdateBeenAttempted('v2', storage)).toBe(false);
    await forceAppUpdate({
      targetVersion: 'v2',
      cachesImpl: null,
      serviceWorker: null,
      storage,
      reload: vi.fn(),
    });
    expect(hasForceUpdateBeenAttempted('v2', storage)).toBe(true);
    expect(hasForceUpdateBeenAttempted('v3', storage)).toBe(false);
  });

  it('tetap reload walau hapus cache/unregister gagal', async () => {
    const reload = vi.fn();
    await forceAppUpdate({
      targetVersion: 'v2',
      cachesImpl: { keys: vi.fn().mockRejectedValue(new Error('x')) },
      serviceWorker: {
        getRegistrations: vi.fn().mockRejectedValue(new Error('y')),
      },
      storage: fakeStorage(),
      reload,
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
