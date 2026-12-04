// ============================================================================
//  Shared test fixtures: guardians and a SIGNED event_authorization.
//  Used by discovery.test.js (HTTP transport) and relays.test.js (Nostr
//  transport). Not a .test.js → vitest does not run it as a suite.
// ============================================================================
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';

export const KIND_EVENT_AUTHORIZATION = 31111; // = adjudicator/src/protocol.ts KIND

// Generates n ephemeral guardians { sk, pubkey }.
export function makeGuardians(n = 3) {
  return Array.from({ length: n }, () => {
    const sk = generateSecretKey();
    return { sk, pubkey: getPublicKey(sk) };
  });
}

// Authorization content (what the guardians sign). event_id is parameterizable
// so an authorization for ANOTHER event can be fabricated (binding test).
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

// Signs the SAME content with each guardian (byte-identical, like the seed). The
// tag d = content.event_id makes it addressable as parameterized-replaceable.
// createdAt optional to test the "newest version wins" merge.
export function sign(content, guardians, createdAt = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(content);
  return guardians.map((g) => finalizeEvent(
    { kind: KIND_EVENT_AUTHORIZATION, created_at: createdAt, tags: [['d', content.event_id]], content: body },
    g.sk,
  ));
}

// Simulates going over the wire (JSON): it REMOVES the "verified" symbol nostr-tools
// puts on finalizeEvent events. Without this, verifyEvent would trust that cached
// flag instead of really checking the signature. Every event entering the gate
// MUST come "over the wire".
export const wire = (x) => JSON.parse(JSON.stringify(x));
