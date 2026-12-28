/**
 * PWA service worker update lifecycle manager.
 *
 * Single source of truth for:
 *  - registering /sw.js with a no-cache update check
 *  - detecting a *waiting* worker (i.e. an update, not a first install)
 *  - letting the UI dismiss or apply the update
 *
 * Deliberately dependency-free and injectable so it can be unit tested with
 * fake `navigator.serviceWorker` containers.
 *
 * This module never clears storage. It checks for updates periodically and
 * when the tab becomes visible again, so a deploy is picked up without the
 * user clearing cache. A reload only happens inside `applyUpdate()` after the
 * new worker takes over — signalled by `controllerchange`, or by the worker
 * reaching `activated` when that event never reaches the page (Safari pages
 * restored from the Back-Forward Cache). The prompt decides when applying is
 * safe, and owns the force-update fallback when activation fails.
 */

const SKIP_WAITING = { type: 'SKIP_WAITING' };
// Safari iOS bisa lambat menghapus cache lama saat worker baru aktivasi;
// 10 detik terbukti kurang di HP. Ini pelengkap saja — fallback jalur paksa
// di PwaUpdatePrompt yang menyelesaikan kegagalan, bukan timeout ini.
const ACTIVATION_TIMEOUT_MS = 20000;
const UPDATE_CHECK_INTERVAL_MS = 45 * 60 * 1000;

let initialized = false;
let boundContainer = null;
let registration = null;
let winRef = typeof window !== 'undefined' ? window : { location: { reload() {} } };

const listeners = new Set();

let currentState = { state: 'idle', registration: null };

let lastNotified = { sw: null, id: 0 };
let notifyCounter = 0;

let activatingPromise = null;
let pendingResolve = null;
let pendingTimeout = null;
let pendingWorker = null;
let pendingWorkerHandler = null;
let reloaded = false;
let updateTimer = null;
let visibilityHandler = null;

function setState(next) {
  currentState = next;
  for (const listener of Array.from(listeners)) {
    try {
      listener(currentState);
    } catch (_error) {
      // A broken subscriber must never break the update lifecycle.
    }
  }
}

function logUpdateFailure(reason, error) {
  // Alasan gagal dicatat terstruktur supaya kejadian berikutnya bisa
  // didiagnosis dari console, bukan ditebak dari teks merah di UI.
  try {
    console.warn('[pwa-update] gagal', { reason, error: error ?? null });
  } catch (_error) {
    // Console tidak tersedia: jangan sampai logging merusak lifecycle.
  }
}

function clearActivation() {
  if (pendingTimeout !== null) {
    clearTimeout(pendingTimeout);
    pendingTimeout = null;
  }
  if (pendingWorker && pendingWorkerHandler) {
    try {
      pendingWorker.removeEventListener?.('statechange', pendingWorkerHandler);
    } catch (_error) {
      // Abaikan: listener yatim tidak berbahaya, finishActivation menjaga.
    }
  }
  pendingWorker = null;
  pendingWorkerHandler = null;
  pendingResolve = null;
  activatingPromise = null;
}

function finishActivation(result, { error = false, errorReason = null } = {}) {
  const resolve = pendingResolve;
  if (!resolve) return;

  clearActivation();

  if (result) {
    setState({ state: 'idle', registration });
  } else {
    setState({ state: 'available', registration, error, errorReason });
  }

  resolve(result);
}

function failActivation(reason, error) {
  logUpdateFailure(reason, error);
  finishActivation(false, { error: true, errorReason: reason });
}

function reloadOnce() {
  if (reloaded) return;
  reloaded = true;
  try {
    winRef?.location?.reload?.();
  } catch (_error) {
    // Ignore environments where reload is not implemented.
  }
}

function onControllerChange() {
  // Only a user-initiated `applyUpdate()` may trigger a reload.
  if (!activatingPromise) return;
  reloadOnce();
  finishActivation(true);
}

function onWorkerStateChange(worker) {
  if (!activatingPromise) return;
  if (worker.state === 'activated') {
    // Tanda sukses kedua selain controllerchange: di Safari, halaman yang
    // dipulihkan dari Back-Forward Cache bisa tidak menerima
    // controllerchange walau worker baru sudah aktif.
    reloadOnce();
    finishActivation(true);
  } else if (worker.state === 'installed') {
    // Worker yang tadi masih installing sekarang waiting: kirim ulang
    // SKIP_WAITING, pesan saat installing belum tentu dihormati browser.
    try {
      worker.postMessage(SKIP_WAITING);
    } catch (error) {
      failActivation('postmessage-error', error);
    }
  } else if (worker.state === 'redundant') {
    failActivation('worker-redundant');
  }
}

function notifyWaiting(reg) {
  const sw = reg?.waiting || reg?.installing || null;
  if (!sw) return;
  // Same waiting worker already surfaced (or already dismissed) — do not nag.
  if (lastNotified.sw === sw) return;
  // Never interrupt an in-flight activation.
  if (currentState.state === 'activating') return;

  lastNotified = { sw, id: ++notifyCounter };
  setState({ state: 'available', registration: reg });
}

function watchInstalling(reg) {
  const installing = reg?.installing;
  if (!installing || typeof installing.addEventListener !== 'function') return;

  installing.addEventListener('statechange', () => {
    if (installing.state !== 'installed') return;
    // No controller means this is the very first install, not an update.
    if (!boundContainer?.controller) return;
    notifyWaiting(reg);
  });
}

/**
 * Ask the browser to re-fetch /sw.js now. Because the built sw.js changes
 * on every deploy, this is what surfaces a waiting worker (and the update
 * prompt / auto-apply) without anyone clearing cache.
 */
export function checkForUpdate() {
  try {
    const result = registration?.update?.();
    if (result && typeof result.catch === 'function') {
      result.catch((error) => logUpdateFailure('registration-update-error', error));
    }
    return result;
  } catch (error) {
    logUpdateFailure('registration-update-error', error);
    return undefined;
  }
}

function startPeriodicUpdateChecks() {
  stopPeriodicUpdateChecks();
  if (typeof setInterval === 'function') {
    updateTimer = setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    visibilityHandler = () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    };
    document.addEventListener('visibilitychange', visibilityHandler);
  }
}

function stopPeriodicUpdateChecks() {
  if (updateTimer !== null) {
    clearInterval(updateTimer);
    updateTimer = null;
  }
  if (visibilityHandler && typeof document !== 'undefined' && document.removeEventListener) {
    document.removeEventListener('visibilitychange', visibilityHandler);
  }
  visibilityHandler = null;
}

/**
 * Register the service worker (once) and wire update detection.
 *
 * @param {{ container?: object, win?: object }} [options]
 * @returns {Promise<void>}
 */
export function initServiceWorkerUpdates({ container = navigator.serviceWorker, win = window } = {}) {
  if (initialized) return Promise.resolve();
  initialized = true;

  boundContainer = container;
  winRef = win || winRef;

  if (!container || typeof container.register !== 'function') {
    return Promise.resolve();
  }

  return Promise.resolve(container.register('/sw.js', { updateViaCache: 'none' }))
    .then((reg) => {
      registration = reg;
      if (!reg) return;

      if (typeof container.addEventListener === 'function') {
        container.addEventListener('controllerchange', onControllerChange);
      }

      // Update was already waiting before this module initialized.
      if (reg.waiting) {
        notifyWaiting(reg);
      }

      // Cek update berkala + saat tab kembali terlihat, bukan hanya load.
      startPeriodicUpdateChecks();
      checkForUpdate();

      if (typeof reg.addEventListener === 'function') {
        reg.addEventListener('updatefound', () => watchInstalling(reg));
        // `installing` may already exist when init runs mid-update.
        watchInstalling(reg);
      }
    })
    .catch((error) => {
      // Allow a later retry after a failed registration.
      initialized = false;
      throw error;
    });
}

/**
 * Subscribe to lifecycle state changes. Fires synchronously with the current
 * state so React can hydrate its snapshot without a race.
 *
 * @param {(state: { state: string, registration: object|null, error?: boolean, errorReason?: string|null }) => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribe(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  listener(currentState);
  return () => listeners.delete(listener);
}

export function getState() {
  return currentState;
}

/**
 * Hide the prompt for the currently waiting worker. Never sends SKIP_WAITING,
 * never reloads. A genuinely new waiting worker will prompt again.
 */
export function dismissUpdate() {
  if (currentState.state !== 'available') return;
  setState({ state: 'dismissed', registration });
}

/**
 * Activate the waiting worker and reload once the new controller takes over.
 * Resolves false (with `errorReason` in state + a console warning) when
 * activation cannot complete; the caller owns the force-update fallback so
 * a failure is never a dead end.
 *
 * @returns {Promise<boolean>} true when the reload was triggered.
 */
export function applyUpdate() {
  if (activatingPromise) return activatingPromise;

  // Cek ulang saat tombol ditekan: worker bisa sudah pindah dari waiting ke
  // installing/active (tab lain, PWA home screen), atau hilang sama sekali.
  const worker = registration?.waiting || registration?.installing || null;
  if (!worker) {
    logUpdateFailure('no-waiting-worker');
    if (currentState.state === 'available') {
      setState({
        state: 'available',
        registration,
        error: true,
        errorReason: 'no-waiting-worker',
      });
    }
    return Promise.resolve(false);
  }

  if (worker.state === 'activated') {
    // Worker baru sudah aktif, halaman ini saja yang belum reload.
    reloadOnce();
    setState({ state: 'idle', registration });
    return Promise.resolve(true);
  }

  setState({ state: 'activating', registration });

  activatingPromise = new Promise((resolve) => {
    pendingResolve = resolve;
    pendingWorker = worker;
    pendingWorkerHandler = () => onWorkerStateChange(worker);
    try {
      worker.addEventListener?.('statechange', pendingWorkerHandler);
    } catch (_error) {
      // Tanpa listener statechange, controllerchange + timeout tetap menjaga.
      pendingWorkerHandler = null;
    }

    pendingTimeout = setTimeout(() => {
      failActivation('activation-timeout');
    }, ACTIVATION_TIMEOUT_MS);

    try {
      worker.postMessage(SKIP_WAITING);
    } catch (error) {
      failActivation('postmessage-error', error);
    }
  });

  return activatingPromise;
}

/** Test-only: reset every module-level field. */
export function __resetPwaUpdateManagerForTests() {
  initialized = false;
  boundContainer = null;
  registration = null;
  winRef = typeof window !== 'undefined' ? window : { location: { reload() {} } };
  listeners.clear();
  currentState = { state: 'idle', registration: null };
  lastNotified = { sw: null, id: 0 };
  notifyCounter = 0;
  reloaded = false;
  stopPeriodicUpdateChecks();
  clearActivation();
}
