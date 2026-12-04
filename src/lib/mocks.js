// ============================================================================
//  MOCKS — componentes sensibles SIMULADOS para el demo.
//  Cada función aquí sustituye una pieza real del protocolo (ver PROTOCOL.md).
//  Están AISLADAS a propósito: para producción se reemplaza este archivo,
//  no el resto de la app. Cada mock avisa por consola.
//
//  NOTA: el PAGO Lightning por NWC ya NO es un mock — ver payViaNWC() abajo.
//  Usa @getalby/sdk contra una wallet real vía Nostr Wallet Connect.
// ============================================================================

import { LN, USD } from '@getalby/sdk';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
function warn(what) { console.warn(`[MOCK] ${what} — simulado, NO es real.`); }

// Monto por reclamo anclado a fiat (decisión #15). Configurable por entorno para
// poder probar pagos REALES gastando solo céntimos. Por defecto $0.10.
// Number('')→0 y Number(undefined)→NaN, ambos caen al defecto con `|| 0.10`.
const CAP_USD = Number(import.meta.env?.VITE_CAP_USD) || 0.10;

// --- Evento de desastre (en real: event_authorization firmado m-de-n por guardianes) ---
export const MOCK_EVENT = {
  id: 'evt_demo_venezuela_2026',
  name: { es: 'Terremoto de Venezuela (demo)', en: 'Venezuela earthquake (demo)' },
  // Geocerca: en real sería un polígono GeoJSON del daño satelital.
  geofence: { kind: 'demo-polygon', label: 'La Guaira / Caracas' },
  window: { opensAt: Date.now() - 864e5, closesAt: Date.now() + 6 * 864e5 },
  capFiatUsd: CAP_USD,     // monto por reclamo anclado a fiat (VITE_CAP_USD, def. $0.10)
  budgetFiatUsd: 50000,
  adjudicators: ['npub_demo_adjudicator_1'],
  // Descriptor del adjudicador NOMBRADO por los guardianes (coherente con el
  // event_authorization del backend real — ver adjudicator/src/seed.ts). En modo
  // mock nada de esto se consulta por red; está aquí para que la FORMA del evento
  // coincida con la del backend. `relays` inerte en PASO A (CENSORSHIP.md §3.1).
  adjudicator: {
    pubkey: 'npub_demo_adjudicator_1',           // DEMO: no es una pubkey real
    http: 'http://localhost:8787',
    relays: ['wss://relay.damus.io', 'wss://nos.lol'],
  },
};

// --- Liveness on-device — REAL (ya NO es un mock) ---
// Challenge-response con MediaPipe FaceLandmarker, 100% en el dispositivo.
// NADA de vídeo/imágenes/landmarks/biometría sale; devuelve SOLO un booleano.
// El motor (MediaPipe) se importa de forma PEREZOSA → no infla las demás
// pantallas en gama baja. La UI (cámara + reto) vive en Liveness.svelte.
export async function detectLiveness(video, { onPrompt, onProgress, signal } = {}) {
  const { runLiveness } = await import('./liveness.js');
  return runLiveness({ video, onPrompt, onProgress, signal });
}

// --- Proof of location: YA NO es un mock. Movido a src/lib/location.js (PASO 5):
//     Tier-A on-device (Geolocation API + punto-en-polígono + celda gruesa).

// --- Nullifier (en real: hash(ancla de dispositivo, event_id); set en el adjudicador) ---
const spent = new Set();
export async function mockNullifierCheck(recipientPubkey) {
  warn('Nullifier / doble solicitud');
  await delay(500);
  const nullifier = `nf_${MOCK_EVENT.id}_${recipientPubkey}`;
  if (spent.has(nullifier)) return { ok: false, reason: 'already_claimed' };
  return { ok: true, nullifier };
}
export function markSpent(nullifier) { spent.add(nullifier); } // se marca SOLO tras preimage

// --- Identidad del receptor (en real: keypair Nostr efímero por evento) ---
export function mockGenerateRecipientKey() {
  warn('Keypair Nostr del receptor');
  return 'npub_demo_' + Math.random().toString(36).slice(2, 10);
}

// ============================================================================
//  PAGO Lightning vía NWC — REAL (no es un mock).
//  La plataforma ordena un pago desde la wallet del DONANTE (conectada por NWC)
//  hacia el destino del receptor. No-custodial: nosotros nunca tocamos fondos.
//  Monto anclado a fiat (~$15) → convertido a sats EN VIVO por el SDK al pagar.
//  Devuelve el preimage = prueba criptográfica de que el pago se liquidó.
//
//  Config por variable de entorno (Vite, prefijo VITE_ para exponer al cliente):
//    VITE_NWC_URL                    cadena NWC de la wallet pagadora (secreto)
//    VITE_DEMO_RECIPIENT_LN_ADDRESS  destino de prueba (lightning address) para el demo,
//                                    ya que el receptor del demo es un npub no pagable
//
//  Si VITE_NWC_URL NO está configurada, cae a un pago SIMULADO (preimage falso)
//  para que el esqueleto siga arrancando con `npm run dev` sin wallet. Avisa fuerte.
// ============================================================================
const NWC_URL = import.meta.env?.VITE_NWC_URL;
const DEMO_LN_ADDRESS = import.meta.env?.VITE_DEMO_RECIPIENT_LN_ADDRESS;

// true = pago Lightning REAL (hay wallet NWC); false = pago simulado (sin wallet).
// La UI usa esto para marcar honestamente "real" vs "simulado" (ver CLAUDE.md).
export const PAYMENTS_LIVE = Boolean(NWC_URL);

// ¿El identificador recibido es algo que Lightning puede pagar?
// (lightning address "user@dominio" o factura BOLT11 "lnbc...").  El npub del
// receptor-demo no lo es → usamos el destino de prueba de la variable de entorno.
function resolvePayableDestination(recipient) {
  if (typeof recipient === 'string') {
    if (recipient.includes('@')) return recipient;                 // lightning address
    if (/^ln(bc|tb|bcrt)/i.test(recipient.trim())) return recipient; // factura BOLT11
  }
  return DEMO_LN_ADDRESS || null;
}

export async function payViaNWC(recipientInvoiceOrAddress, fiatUsd) {
  const destination = resolvePayableDestination(recipientInvoiceOrAddress);

  // --- Camino SIMULADO (solo si no hay wallet NWC configurada) ---
  if (!NWC_URL) {
    warn('Pago Lightning por NWC — SIN VITE_NWC_URL → pago SIMULADO (preimage falso)');
    await delay(1500);
    const btcUsd = 95000;
    const sats = Math.round((fiatUsd / btcUsd) * 1e8);
    const preimage = Array.from({ length: 64 }, () =>
      '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
    return { ok: true, sats, fiatUsd, preimage, simulated: true };
  }

  // --- Camino REAL ---
  if (!destination) {
    console.error('[PAGO] Hay VITE_NWC_URL pero no hay destino pagable ' +
      '(ni lightning address/factura en el receptor, ni VITE_DEMO_RECIPIENT_LN_ADDRESS).');
    return { ok: false, error: 'no_destination' };
  }

  const ln = new LN(NWC_URL); // conecta a la wallet pagadora vía NWC
  try {
    // USD(fiatUsd): el SDK obtiene el precio BTC/USD en vivo y calcula los sats.
    const res = await ln.pay(destination, USD(fiatUsd));
    // SIN preimage no hay prueba de liquidación → NO es un éxito. El validador
    // de pay_invoice del SDK solo exige que la respuesta sea "truthy", no que
    // traiga preimage; sin esta guarda un pago no liquidado podría colarse como
    // éxito (pantalla "Ayuda enviada" falsa). Tratarlo como fallo reintentable.
    if (!res?.preimage) {
      console.error('[PAGO] Pago NWC sin preimage — se trata como fallo:', res);
      return { ok: false, error: 'no_preimage' };
    }
    return {
      ok: true,
      sats: res.invoice.satoshi,     // sats realmente liquidados
      fiatUsd,
      preimage: res.preimage,        // prueba de pago
      feesPaidMsat: res.fees_paid,
      destination,
    };
  } catch (err) {
    console.error('[PAGO] Falló el pago NWC:', err);
    // Devolvemos ok:false → el flujo NO marca el nullifier gastado (reintentable).
    return { ok: false, error: String(err?.message || err) };
  } finally {
    ln.close();
  }
}

// --- Estado de transparencia del evento (en real: derivado de los payment_proof publicados) ---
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
