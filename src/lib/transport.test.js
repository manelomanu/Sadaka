// ============================================================================
//  STEP C, stage 2 — Runtime transport store + auto-degradation (§4).
//
//  Tests the POLICY (tryHttpThenRelays) through discovery:
//   - blocking toggle (auto + httpBlocked) → degrades to relays → verifies;
//   - 'auto' → tries HTTP first and falls back to relays on failure;
//   - SECURITY: after the toggle, the cache does NOT serve an auth from the previous transport;
//   - fail-closed: relays with an invalid signature → does not verify (authorization_unverified).
//
//  Deterministic with and without VITE_EVENT_SOURCE in .env.local: it does NOT inherit the
//  environment, it sets the stores (transport/httpBlocked) after importing. Fake pool and fetch.
// ============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { makeGuardians, authContent, sign, wire } from './authfixtures.js';

function eventResponse(authorization_events, authorization = authContent()) {
  return { event_id: 'evt_test', revoked: false, authorization, authorization_events, adjudicator_pubkey: 'srv' };
}

// Loads adjudicator.js in REAL mode with fake fetch (HTTP) and SimplePool (relays),
// and RETURNS the transport stores to set them by hand (not inheriting the environment).
async function load({
  mode = 'auto', blocked = false, httpResponse = null, httpOk = true,
  relayStore = {}, guardians, threshold = 2, relays = ['wss://relayA', 'wss://relayB'],
}) {
  vi.resetModules();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'false');
  vi.stubEnv('VITE_EVENT_ID', 'evt_test');
  vi.stubEnv('VITE_GUARDIAN_PUBKEYS', guardians.map((g) => g.pubkey).join(','));
  vi.stubEnv('VITE_GUARDIAN_THRESHOLD', String(threshold));
  vi.stubEnv('VITE_DISCOVERY_RELAYS', relays.join(','));
  // On purpose we do NOT set VITE_EVENT_SOURCE → the test controls the store.

  vi.doMock('./guardians.generated.js', () => ({ GUARDIAN_PUBKEYS: [], GUARDIAN_THRESHOLD: 2, discoveryRelays: [] }));
  vi.doMock('nostr-tools/pool', () => ({
    SimplePool: class {
      async querySync(rs) { const out = []; for (const r of rs) for (const e of (relayStore[r] || [])) out.push(wire(e)); return out; }
      close() {}
    },
  }));

  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url); calls.push(u);
    if (u.includes('/event/')) return { ok: httpOk, json: async () => (httpResponse ? wire(httpResponse) : {}) };
    if (u.includes('/challenge')) return { ok: true, json: async () => ({ nonce: 'n', expiresAt: Date.now() + 60000 }) };
    if (u.includes('/claim')) return { ok: true, json: async () => ({ claim_id: 'c1', nullifier: 'nf1', certificate: {} }) };
    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
  }));

  const mod = await import('./adjudicator.js');
  const stores = await import('./transport.js'); // SAME instance adjudicator.js imports
  stores.transport.set(mode);
  stores.httpBlocked.set(blocked);
  return { mod, stores, calls };
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('runtime transport + auto-degradation (§4)', () => {
  it('blocking toggle active (auto) → discovery degrades to relays → verifies', async () => {
    const gs = makeGuardians(3);
    const relayEvents = sign(authContent('http://RELAYS'), gs.slice(0, 2)); // 2 of 2, threshold 2
    const { mod, stores, calls } = await load({ mode: 'auto', blocked: true, relayStore: { 'wss://relayA': relayEvents }, guardians: gs });

    const auth = await mod.getVerifiedAuthorization();
    expect(auth.adjudicator.http).toBe('http://RELAYS');          // came over relays
    expect(calls.some((u) => u.includes('/event/'))).toBe(false); // HTTP skipped BEFORE trying (deterministic blocking)
    expect(get(stores.degraded)).toBe(true);                      // label on
    expect(get(stores.lastPath)).toBe('relays');
  });

  it("'auto' without blocking → tries HTTP first and falls back to relays on failure", async () => {
    const gs = makeGuardians(3);
    const relayEvents = sign(authContent('http://RELAYS'), gs.slice(0, 2));
    const { mod, stores, calls } = await load({ mode: 'auto', blocked: false, httpOk: false, relayStore: { 'wss://relayA': relayEvents }, guardians: gs });

    const auth = await mod.getVerifiedAuthorization();
    expect(calls.some((u) => u.includes('/event/'))).toBe(true);  // HTTP WAS tried first
    expect(auth.adjudicator.http).toBe('http://RELAYS');          // and fell back to relays when HTTP failed
    expect(get(stores.degraded)).toBe(true);
  });

  it('SECURITY: after the toggle, the cache does NOT serve the auth of the previous transport', async () => {
    const gs = makeGuardians(3);
    const httpResponse = eventResponse(sign(authContent('http://HTTP-WINS'), gs.slice(0, 2)));
    const relayEvents = sign(authContent('http://RELAYS'), gs.slice(0, 2));
    const { mod, stores } = await load({ mode: 'auto', blocked: false, httpResponse, relayStore: { 'wss://relayA': relayEvents }, guardians: gs });

    const a1 = await mod.getVerifiedAuthorization();
    expect(a1.adjudicator.http).toBe('http://HTTP-WINS');  // HTTP won first (cached under auto:false)

    stores.httpBlocked.set(true);                          // "simulate blocking" toggle
    const a2 = await mod.getVerifiedAuthorization();
    expect(a2.adjudicator.http).toBe('http://RELAYS');     // the cached HTTP auth is NOT served → re-discovers over relays
  });

  it('direct HTTP (block-OFF, default path): certifyClaim → certificate', async () => {
    // The demo's base path: no blocking, challenge+claim over HTTP. It covers the
    // claimViaHttp branch (stage 3 extracted it from certifyClaim) — the rest of the claim
    // tests go over relays, so without this the default path would be left without a net.
    const gs = makeGuardians(3);
    const httpResponse = eventResponse(sign(authContent('http://HTTP-ADJ'), gs.slice(0, 2)));
    const { mod, stores, calls } = await load({ mode: 'http', blocked: false, httpResponse, guardians: gs });

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: { insideGeofence: true, coarseCell: 'cell_1_1' } });
    expect(out.ok).toBe(true);
    expect(out.claimId).toBe('c1');          // from the /claim mock
    expect(out.nullifier).toBe('nf1');
    expect(calls.some((u) => u.includes('/challenge'))).toBe(true); // went over HTTP
    expect(calls.some((u) => u.includes('/claim'))).toBe(true);
    expect(get(stores.lastPath)).toBe('http');
  });

  it('fail-closed: relays with an invalid signature → does not verify (authorization_unverified)', async () => {
    const gs = makeGuardians(3);
    const evs = sign(authContent('http://RELAYS'), gs.slice(0, 2));
    // Corrupts 1 signature → 1 valid left of 2 required → below the threshold.
    evs[0].sig = evs[0].sig.replace(/^./, (ch) => (ch === 'a' ? 'b' : 'a'));
    const { mod } = await load({ mode: 'relays', relayStore: { 'wss://relayA': evs }, guardians: gs });

    await expect(mod.getVerifiedAuthorization()).rejects.toMatchObject({ code: 'threshold_not_met' });
    // And the claim fails CLOSED (no bypass to ADJ_URL).
    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: { insideGeofence: true, coarseCell: 'cell_1_1' } });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe('authorization_unverified');
  });
});
