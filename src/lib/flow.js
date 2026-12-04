import { writable } from 'svelte/store';

// State machine of the recipient flow (3-4 screens).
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
  recipient: null,   // { pubkey, sk? } recipient's ephemeral identity (sk only in real mode)
  location: null,    // { insideGeofence, coarseCell } result of the location proof
  claimId: null,     // id of the claim certified by the adjudicator
  nullifier: null,
  payment: null,     // { sats, fiatUsd, preimage }
  failReason: null,
  verifyStage: null, // i18n key of the sub-step in progress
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
