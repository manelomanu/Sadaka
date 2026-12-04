import { writable } from 'svelte/store';

// Máquina de estados del flujo del receptor (3-4 pantallas, decisión #24).
// welcome → liveness → location → verifying → success | failed ; + dashboard
export const STEP = {
  WELCOME: 'welcome',
  LIVENESS: 'liveness',
  LOCATION: 'location',
  VERIFYING: 'verifying',
  SUCCESS: 'success',
  FAILED: 'failed',
  DASHBOARD: 'dashboard',
};

const EMPTY = {
  step: STEP.WELCOME,
  recipient: null,   // { pubkey, sk? } identidad efímera del receptor (sk solo en modo real)
  location: null,    // { insideGeofence, coarseCell } resultado de la prueba de ubicación
  claimId: null,     // id del reclamo certificado por el adjudicador
  nullifier: null,
  payment: null,     // { sats, fiatUsd, preimage }
  failReason: null,
  verifyStage: null, // clave i18n del subpaso en curso
};

function createFlow() {
  const { subscribe, set, update } = writable({ ...EMPTY });
  return {
    subscribe,
    go: (step, patch = {}) => update((s) => ({ ...s, step, ...patch })),
    patch: (patch) => update((s) => ({ ...s, ...patch })),
    reset: () => set({ ...EMPTY }),
  };
}

export const flow = createFlow();
