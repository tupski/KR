import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const applyUpdateMock = vi.fn();
const dismissUpdateMock = vi.fn();
const getStateMock = vi.fn();
const subscribeMock = vi.fn();

const isFormDirtyMock = vi.fn();
const checkAppUpdateMock = vi.fn();
const forceAppUpdateMock = vi.fn();
const hasForceAttemptedMock = vi.fn();
vi.mock('@/utils/checkAppUpdate', () => ({
  isFormDirty: () => isFormDirtyMock(),
  checkAppUpdate: (...args) => checkAppUpdateMock(...args),
  getAppUpdateState: () => ({ currentVersion: 'lama', pendingVersion: 'baru' }),
}));

vi.mock('@/lib/forceAppUpdate', () => ({
  forceAppUpdate: (...args) => forceAppUpdateMock(...args),
  hasForceUpdateBeenAttempted: (...args) => hasForceAttemptedMock(...args),
}));

vi.mock('@/lib/pwaUpdateManager', () => ({
  applyUpdate: (...args) => applyUpdateMock(...args),
  dismissUpdate: (...args) => dismissUpdateMock(...args),
  getState: () => getStateMock(),
  subscribe: (listener) => subscribeMock(listener),
}));

async function loadComponent() {
  const mod = await import('./PwaUpdatePrompt');
  return mod.default;
}

const available = { state: 'available', registration: {} };

function renderPrompt(Component) {
  return render(<Component />);
}

describe('PwaUpdatePrompt', () => {
  let PwaUpdatePrompt;

  beforeEach(async () => {
    sessionStorage.clear();
    applyUpdateMock.mockReset().mockResolvedValue(true);
    dismissUpdateMock.mockReset();
    subscribeMock.mockReset().mockImplementation(() => () => {});
    getStateMock.mockReset();
    isFormDirtyMock.mockReset().mockReturnValue(true);
    checkAppUpdateMock.mockReset().mockResolvedValue({ status: 'pending' });
    forceAppUpdateMock.mockReset().mockResolvedValue(true);
    hasForceAttemptedMock.mockReset().mockReturnValue(false);
    PwaUpdatePrompt = await loadComponent();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when there is no update', () => {
    getStateMock.mockReturnValue({ state: 'idle', registration: null });

    renderPrompt(PwaUpdatePrompt);

    expect(screen.queryByText('Update baru tersedia')).toBeNull();
  });

  it('auto-applies with a brief notice when the form is clean', async () => {
    vi.useFakeTimers();
    isFormDirtyMock.mockReturnValue(false);
    getStateMock.mockReturnValue(available);
    renderPrompt(PwaUpdatePrompt);

    expect(screen.getByText(/aplikasi akan dimuat ulang/)).toBeTruthy();
    expect(screen.queryByText('Update baru tersedia')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(applyUpdateMock).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('renders title, description and both buttons when an update is available', () => {
    getStateMock.mockReturnValue(available);

    renderPrompt(PwaUpdatePrompt);

    expect(screen.getByText('Update baru tersedia')).toBeTruthy();
    expect(
      screen.getByText(/Versi terbaru Kakarama Room tersedia/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Muat Ulang' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nanti' })).toBeTruthy();
  });

  it('calls dismissUpdate when Nanti is pressed', async () => {
    getStateMock.mockReturnValue(available);

    renderPrompt(PwaUpdatePrompt);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Nanti' }));
    });

    expect(dismissUpdateMock).toHaveBeenCalledTimes(1);
    expect(applyUpdateMock).not.toHaveBeenCalled();
  });

  it('banner jaring pengaman muncul kalau popup SW tidak kunjung datang, lalu jalur paksa otomatis saat form bersih', async () => {
    vi.useFakeTimers();
    isFormDirtyMock.mockReturnValue(false);
    getStateMock.mockReturnValue({ state: 'idle', registration: null });
    renderPrompt(PwaUpdatePrompt);

    // Masa tenggang jalur normal: belum ada banner.
    expect(screen.queryByText('Versi baru tersedia')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(20000);
    });
    expect(screen.getByText('Versi baru tersedia')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Perbarui sekarang' })).toBeTruthy();
    expect(forceAppUpdateMock).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(forceAppUpdateMock).toHaveBeenCalledWith({ targetVersion: 'baru' });
    vi.useRealTimers();
  });

  it('banner jaring pengaman tidak reload paksa saat form dirty', async () => {
    vi.useFakeTimers();
    isFormDirtyMock.mockReturnValue(true);
    getStateMock.mockReturnValue({ state: 'idle', registration: null });
    renderPrompt(PwaUpdatePrompt);

    await act(async () => {
      vi.advanceTimersByTime(60000);
    });
    expect(screen.getByText('Versi baru tersedia')).toBeTruthy();
    expect(forceAppUpdateMock).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('calls applyUpdate only once on a double click and shows the busy state', async () => {
    getStateMock.mockReturnValue(available);
    let resolveApply;
    applyUpdateMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveApply = resolve;
        }),
    );

    renderPrompt(PwaUpdatePrompt);

    const reloadButton = screen.getByRole('button', { name: 'Muat Ulang' });
    await act(async () => {
      fireEvent.click(reloadButton);
      fireEvent.click(reloadButton);
    });

    expect(applyUpdateMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Memuat ulang/ }).disabled).toBe(true);

    await act(async () => {
      resolveApply(false);
    });

    await waitFor(() => {
      expect(screen.getByText(/Gagal memperbarui aplikasi/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Muat Ulang' }).disabled).toBe(false);
    });
    // Form dirty: fallback tidak jalan diam-diam, tapi tombolnya tersedia.
    expect(forceAppUpdateMock).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Perbarui sekarang' })).toBeTruthy();
  });

  it('gagal + form dirty: Perbarui sekarang minta konfirmasi dulu, lalu jalur paksa', async () => {
    getStateMock.mockReturnValue(available);
    applyUpdateMock.mockResolvedValue(false);
    renderPrompt(PwaUpdatePrompt);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Muat Ulang' }));
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Perbarui sekarang' })).toBeTruthy();
    });
    expect(forceAppUpdateMock).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Perbarui sekarang' }));
    });
    expect(screen.getByText(/Form belum tersimpan dan bisa hilang/)).toBeTruthy();
    expect(forceAppUpdateMock).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Tetap perbarui' }));
    });
    expect(forceAppUpdateMock).toHaveBeenCalledWith({ targetVersion: 'baru' });
  });

  it('gagal otomatis + form bersih: fallback jalur paksa jalan sendiri sekali', async () => {
    vi.useFakeTimers();
    isFormDirtyMock.mockReturnValue(false);
    getStateMock.mockReturnValue(available);
    applyUpdateMock.mockResolvedValue(false);
    renderPrompt(PwaUpdatePrompt);

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    await act(async () => {});

    expect(applyUpdateMock).toHaveBeenCalledTimes(1);
    expect(forceAppUpdateMock).toHaveBeenCalledTimes(1);
    expect(forceAppUpdateMock).toHaveBeenCalledWith({ targetVersion: 'baru' });
    expect(screen.queryByText(/Gagal memperbarui aplikasi/)).toBeNull();
    vi.useRealTimers();
  });
});
