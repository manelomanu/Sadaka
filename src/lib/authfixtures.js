// ============================================================================
//  Fixtures compartidos de tests: guardianes y event_authorization FIRMADO.
//  Usados por discovery.test.js (transporte HTTP) y relays.test.js (transporte
//  Nostr). No es un .test.js → no lo ejecuta vitest como suite.
// ============================================================================
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';

export const KIND_EVENT_AUTHORIZATION = 31111; // = adjudicator/src/protocol.ts KIND

// Genera n guardianes efímeros { sk, pubkey }.
export function makeGuardians(n = 3) {
  return Array.from({ length: n }, () => {
    const sk = generateSecretKey();
    return { sk, pubkey: getPublicKey(sk) };
  });
}

// Contenido del authorization (lo que firman los guardianes). event_id parametrizable
// para poder fabricar un evento de OTRO evento (test de binding).
export function authContent(http = 'http://adj.example:9999', eventId = 'evt_test') {
  return {
    event_id: eventId,
    name: { es: 'Demo', en: 'Demo' },
    geofence: { kind: 'polygon', label: 'Zona', polygon: [[-67.1, 10.4], [-66.75, 10.4], [-66.75, 10.66], [-67.1, 10.66], [-67.1, 10.4]] },
    window: { opensAt: Date.now() - 1e5, closesAt: Date.now() + 1e8 },
    capFiatUsd: 0.1,
    maxClaimsPerCell: 100,
    budgetFiatUsd: 50000,
    adjudicators: [],
    adjudicator: { pubkey: 'deadbeef', http, relays: ['wss://relay.damus.io'] },
  };
}

// Firma el MISMO contenido con cada guardián (byte-idéntico, como el seed). El
// tag d = content.event_id lo hace direccionable como reemplazable-parametrizado.
// createdAt opcional para probar la fusión "la versión más nueva gana".
export function sign(content, guardians, createdAt = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(content);
  return guardians.map((g) => finalizeEvent(
    { kind: KIND_EVENT_AUTHORIZATION, created_at: createdAt, tags: [['d', content.event_id]], content: body },
    g.sk,
  ));
}

// Simula el paso por el cable (JSON): ELIMINA el símbolo "verified" que nostr-tools
// pone en los eventos de finalizeEvent. Sin esto, verifyEvent confiaría en ese flag
// cacheado en vez de comprobar la firma de verdad. Todo evento que entre a la puerta
// DEBE venir "por el cable".
export const wire = (x) => JSON.parse(JSON.stringify(x));
