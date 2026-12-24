import { beforeEach, describe, expect, it } from 'vitest';
import {
  getDeviceId,
  getDeviceName,
  setDeviceName,
  parseUserAgent,
} from './deviceIdentity';

describe('deviceIdentity', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('device_id dibuat sekali dan persisten', () => {
    const first = getDeviceId();
    expect(first).toBeTruthy();
    expect(getDeviceId()).toBe(first);
    expect(localStorage.getItem('kr_device_id')).toBe(first);
  });

  it('nama perangkat opsional: kosong secara default, bisa disimpan dan dikosongkan', () => {
    expect(getDeviceName()).toBeNull();
    setDeviceName('  HP Budi — Skyhouse  ');
    expect(getDeviceName()).toBe('HP Budi — Skyhouse');
    setDeviceName('');
    expect(getDeviceName()).toBeNull();
  });

  it('parse UA Android Samsung', () => {
    const ua = 'Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';
    const parsed = parseUserAgent(ua);
    expect(parsed.brand).toBe('Samsung');
    expect(parsed.model).toBe('SM-A546E');
    expect(parsed.os).toBe('Android');
    expect(parsed.browser).toBe('Chrome');
  });

  it('parse UA iPhone jujur soal model', () => {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Version/17.2 Mobile/15E148 Safari/604.1';
    const parsed = parseUserAgent(ua);
    expect(parsed.brand).toBe('Apple iPhone');
    expect(parsed.model).toContain('tidak terbaca');
    expect(parsed.os).toBe('iOS');
    expect(parsed.browser).toBe('Safari');
  });
});
