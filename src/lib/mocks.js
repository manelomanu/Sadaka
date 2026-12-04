// ============================================================================
//  MOCKS — SIMULATED sensitive components for the demo.
//  Each function here replaces a real piece of the protocol (see PROTOCOL.md).
//  They are ISOLATED on purpose: for production this file is replaced,
//  not the rest of the app. Each mock warns on the console.
//
//  NOTE: the Lightning PAYMENT over NWC is NO longer a mock — see payViaNWC() below.
//  It uses @getalby/sdk against a real wallet via Nostr Wallet Connect.
// ============================================================================

import { LN, USD } from '@getalby/sdk';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
function warn(what) { console.warn(`[MOCK] ${what} — simulated, NOT real.`); }

// Fiat-anchored amount per claim. Configurable by environment so that
// REAL payments can be tested spending only cents. Default $0.10.
// Number('')→0 and Number(undefined)→NaN, both fall to the default with `|| 0.10`.
const CAP_USD = Number(import.meta.env?.VITE_CAP_USD) || 0.10;

// --- Disaster event (in real: event_authorization signed m-of-n by guardians) ---
export const MOCK_EVENT = {
  id: 'evt_demo_venezuela_2026',
  name: { es: 'Terremoto de Venezuela (demo)', en: 'Venezuela earthquake (demo)' },
  // Geofence: in real it would be a GeoJSON polygon of the satellite damage.
  geofence: { kind: 'demo-polygon', label: 'La Guaira / Caracas' },
  window: { opensAt: Date.now() - 864e5, closesAt: Date.now() + 6 * 864e5 },
  capFiatUsd: CAP_USD,     // fiat-anchored amount per claim (VITE_CAP_USD, default $0.10)
  budgetFiatUsd: 50000,
  adjudicators: ['npub_demo_adjudicator_1'],
  // Descriptor of the adjudicator NAMED by the guardians (consistent with the
  // real backend's event_authorization — see adjudicator/src/seed.ts). In mock
  // mode none of this is queried over the network; it is here so that the SHAPE of the
  // event matches the backend's. `relays` inert in STEP A (CENSORSHIP.md §3.1).
  adjudicator: {
    pubkey: 'npub_demo_adjudicator_1',           // DEMO: not a real pubkey
    http: 'http://localhost:8787',
    relays: ['wss://relay.damus.io', 'wss://nos.lol'],
  },
};

// --- On-device liveness — REAL (NO longer a mock) ---
// Challenge-response with MediaPipe FaceLandmarker, 100% on the device.
// NO video/images/landmarks/biometrics leave; it returns ONLY a boolean.
// The engine (MediaPipe) is imported LAZILY → it does not bloat the other
// screens on low-end devices. The UI (camera + challenge) lives in Liveness.svelte.
export async function detectLiveness(video, { onPrompt, onProgress, signal } = {}) {
  const { runLiveness } = await import('./liveness.js');
  return runLiveness({ video, onPrompt, onProgress, signal });
}

// --- Proof of location: NO longer a mock. Moved to src/lib/location.js (STEP 5):
//     Tier-A on-device (Geolocation API + point-in-polygon + coarse cell).

// --- Nullifier (in real: hash(device anchor, event_id); set on the adjudicator) ---
const spent = new Set();
export async function mockNullifierCheck(recipientPubkey) {
  warn('Nullifier / double request');
  await delay(500);
  const nullifier = `nf_${MOCK_EVENT.id}_${recipientPubkey}`;
  if (spent.has(nullifier)) return { ok: false, reason: 'already_claimed' };
  return { ok: true, nullifier };
}
export function markSpent(nullifier) { spent.add(nullifier); } // marked ONLY after the preimage

// --- Recipient identity (in real: ephemeral Nostr keypair per event) ---
export function mockGenerateRecipientKey() {
  warn('Recipient Nostr keypair');
  return 'npub_demo_' + Math.random().toString(36).slice(2, 10);
}

// ============================================================================
//  Lightning PAYMENT via NWC — REAL (not a mock).
//  The platform orders a payment from the DONOR's wallet (connected via NWC)
//  to the recipient's destination. Non-custodial: we never touch funds.
//  Fiat-anchored amount (~$15) → converted to sats LIVE by the SDK when paying.
//  Returns the preimage = cryptographic proof that the payment settled.
//
//  Config by environment variable (Vite, VITE_ prefix to expose to the client):
//    VITE_NWC_URL                    NWC string of the paying wallet (secret)
//    VITE_DEMO_RECIPIENT_LN_ADDRESS  test destination (lightning address) for the demo,
//                                    since the demo recipient is a non-payable npub
//
//  If VITE_NWC_URL is NOT configured, it falls back to a SIMULATED payment (fake preimage)
//  so that the skeleton keeps starting with `npm run dev` without a wallet. It warns loudly.
// ============================================================================
const NWC_URL = import.meta.env?.VITE_NWC_URL;
const DEMO_LN_ADDRESS = import.meta.env?.VITE_DEMO_RECIPIENT_LN_ADDRESS;

// true = REAL Lightning payment (there is an NWC wallet); false = simulated payment (no wallet).
// The UI uses this to honestly label "real" vs "simulated".
export const PAYMENTS_LIVE = Boolean(NWC_URL);

// Is the identifier received something Lightning can pay?
// (lightning address "user@domain" or BOLT11 invoice "lnbc...").  The demo
// recipient's npub is not → we use the test destination from the environment variable.
function resolvePayableDestination(recipient) {
  if (typeof recipient === 'string') {
    if (recipient.includes('@')) return recipient;                 // lightning address
    if (/^ln(bc|tb|bcrt)/i.test(recipient.trim())) return recipient; // BOLT11 invoice
  }
  return DEMO_LN_ADDRESS || null;
}

export async function payViaNWC(recipientInvoiceOrAddress, fiatUsd) {
  const destination = resolvePayableDestination(recipientInvoiceOrAddress);

  // --- SIMULATED path (only if no NWC wallet is configured) ---
  if (!NWC_URL) {
    warn('Lightning payment over NWC — NO VITE_NWC_URL → SIMULATED payment (fake preimage)');
    await delay(1500);
    const btcUsd = 95000;
    const sats = Math.round((fiatUsd / btcUsd) * 1e8);
    const preimage = Array.from({ length: 64 }, () =>
      '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
    return { ok: true, sats, fiatUsd, preimage, simulated: true };
  }

  // --- REAL path ---
  if (!destination) {
    console.error('[PAYMENT] VITE_NWC_URL is set but there is no payable destination ' +
      '(neither a lightning address/invoice on the recipient, nor VITE_DEMO_RECIPIENT_LN_ADDRESS).');
    return { ok: false, error: 'no_destination' };
  }

  const ln = new LN(NWC_URL); // connects to the paying wallet via NWC
  try {
    // USD(fiatUsd): the SDK fetches the live BTC/USD price and computes the sats.
    const res = await ln.pay(destination, USD(fiatUsd));
    // WITHOUT a preimage there is no proof of settlement → it is NOT a success. The SDK's
    // pay_invoice validator only requires the response to be "truthy", not that it
    // carries a preimage; without this guard an unsettled payment could slip through as a
    // success (false "Aid sent" screen). Treat it as a retriable failure.
    if (!res?.preimage) {
      console.error('[PAYMENT] NWC payment without preimage — treated as a failure:', res);
      return { ok: false, error: 'no_preimage' };
    }
    return {
      ok: true,
      sats: res.invoice.satoshi,     // sats actually settled
      fiatUsd,
      preimage: res.preimage,        // proof of payment
      feesPaidMsat: res.fees_paid,
      destination,
    };
  } catch (err) {
    console.error('[PAYMENT] NWC payment failed:', err);
    // We return ok:false → the flow does NOT mark the nullifier spent (retriable).
    return { ok: false, error: String(err?.message || err) };
  } finally {
    ln.close();
  }
}

// --- Event transparency state (in real: derived from the published payment_proofs) ---
let paidClaims = 0;
let paidSats = 0;
export function recordPayment(sats) { paidClaims += 1; paidSats += sats; }
export function getDashboard() {
  return {
    fundedUsd: MOCK_EVENT.budgetFiatUsd,
    paidClaims,
    paidSats,
    paidUsd: paidClaims * MOCK_EVENT.capFiatUsd,
    remainingUsd: MOCK_EVENT.budgetFiatUsd - paidClaims * MOCK_EVENT.capFiatUsd,
  };
}
