// ============================================================================
//  STEP B.2 — Event discovery over Nostr relays (client).
//
//  The relay transport delivers the SAME signed authorization_events to the
//  SAME gate (verifyAuthorization + binding + root). Here we test the MERGE
//  across relays (the union, not a particular relay), honest degradation and that the
//  binding still applies. FAKE pool injected with vi.doMock('nostr-tools/pool').
// ============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeGuardians, authContent, sign, wire } from './authfixtures.js';

// Loads adjudicator.js in REAL mode with transport=relays, a root of trust
// (env, because the generated file is mocked empty) and a FAKE SimplePool that
// returns, via querySync, the UNION of whatever each relay has (it ignores the filter on
// purpose: that way it also models a relay returning out-of-filter noise).
async function loadRelays({ storeByRelay, guardians, threshold = 2, relays = ['wss://relayA', 'wss://relayB'], timeoutMs, hang = false }) {
  vi.resetModules();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'false');
  vi.stubEnv('VITE_EVENT_ID', 'evt_test');
  vi.stubEnv('VITE_EVENT_SOURCE', 'relays');
  vi.stubEnv('VITE_GUARDIAN_PUBKEYS', guardians.map((g) => g.pubkey).join(','));
  vi.stubEnv('VITE_GUARDIAN_THRESHOLD', String(threshold));
  vi.stubEnv('VITE_DISCOVERY_RELAYS', relays.join(','));
  if (timeoutMs) vi.stubEnv('VITE_RELAY_TIMEOUT_MS', String(timeoutMs));

  // Root from env (generated empty) — same as discovery.test.js.
  vi.doMock('./guardians.generated.js', () => ({ GUARDIAN_PUBKEYS: [], GUARDIAN_THRESHOLD: 2, discoveryRelays: [] }));

  // Fake SimplePool. querySync returns the union (wire = over the wire, without the
  // "verified" symbol → verifyEvent does real crypto). `hang` simulates a hung relay.
  vi.doMock('nostr-tools/pool', () => ({
    SimplePool: class {
      async querySync(rs) {
        if (hang) return new Promise(() => {}); // never resolves → triggers the timeout
        const out = [];
        for (const r of rs) for (const e of (storeByRelay[r] || [])) out.push(wire(e));
        return out;
      }
      close() {}
    },
  }));

  return import('./adjudicator.js');
}

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('fetchEventFromRelays — fusión entre relays', () => {
  it('REDUNDANCIA: relayA tiene g1+g2, relayB tiene g3 → fusión=3 → verifica (umbral 3)', async () => {
    // Threshold 3 with 3 guardians: NO relay on its own reaches the threshold;
    // only the UNION does. This test proves the merge is what saves it.
    const gs = makeGuardians(3);
    const [g1, g2, g3] = sign(authContent('http://adj:1'), gs); // 3 signatures of the SAME content
    const mod = await loadRelays({
      storeByRelay: { 'wss://relayA': [g1, g2], 'wss://relayB': [g3] },
      guardians: gs, threshold: 3,
    });
    const auth = await mod.getVerifiedAuthorization();
    expect(auth.event_id).toBe('evt_test');
    expect(auth.adjudicator.http).toBe('http://adj:1');
  });

  it('los 3 en UN relay → verifica (umbral 2)', async () => {
    const gs = makeGuardians(3);
    const evs = sign(authContent('http://adj:2'), gs);
    const mod = await loadRelays({ storeByRelay: { 'wss://relayA': evs }, guardians: gs, threshold: 2 });
    const auth = await mod.getVerifiedAuthorization();
    expect(auth.adjudicator.http).toBe('http://adj:2');
  });

  it('tras la fusión < umbral → AuthError (threshold_not_met)', async () => {
    const gs = makeGuardians(3);
    const [g1] = sign(authContent(), gs); // just 1 signature, threshold 2
    const mod = await loadRelays({ storeByRelay: { 'wss://relayA': [g1] }, guardians: gs, threshold: 2 });
    await expect(mod.getVerifiedAuthorization()).rejects.toMatchObject({ code: 'threshold_not_met' });
  });
});

describe('fetchEventFromRelays — degradación honesta (no verificable)', () => {
  it('relays vacíos → AuthError (relays_unavailable), NO "inválido"', async () => {
    const gs = makeGuardians(3);
    const mod = await loadRelays({ storeByRelay: {}, guardians: gs, threshold: 2 });
    await expect(mod.getVerifiedAuthorization()).rejects.toMatchObject({ code: 'relays_unavailable' });
  });

  it('relay colgado (timeout) → AuthError (relays_unavailable)', async () => {
    const gs = makeGuardians(3);
    const mod = await loadRelays({ storeByRelay: {}, guardians: gs, threshold: 2, hang: true, timeoutMs: 50 });
    await expect(mod.getVerifiedAuthorization()).rejects.toMatchObject({ code: 'relays_unavailable' });
  });
});

describe('fetchEventFromRelays — binding y versiones', () => {
  it('evento de OTRO event_id mezclado → se descarta; el de ESTE evento verifica', async () => {
    const gs = makeGuardians(3);
    const good = sign(authContent('http://adj:ok'), gs);                 // d = evt_test
    const other = sign(authContent('http://adj:evil', 'evt_other'), gs); // d = evt_other (valid signatures)
    const mod = await loadRelays({
      storeByRelay: { 'wss://relayA': [...good, ...other] }, // malicious relay slips in noise
      guardians: gs, threshold: 2,
    });
    const auth = await mod.getVerifiedAuthorization();
    expect(auth.event_id).toBe('evt_test');
    expect(auth.adjudicator.http).toBe('http://adj:ok'); // never the one from the foreign event
  });

  it('versión vieja + nueva del mismo guardián → se queda con la NUEVA (created_at)', async () => {
    const gs = makeGuardians(3);
    const old = sign(authContent('http://adj:OLD'), gs, 1000); // old created_at
    const neu = sign(authContent('http://adj:NEW'), gs, 2000); // new created_at
    const mod = await loadRelays({
      storeByRelay: { 'wss://relayA': [old[0], neu[0]], 'wss://relayB': [old[1], neu[1]] },
      guardians: gs, threshold: 2,
    });
    const auth = await mod.getVerifiedAuthorization();
    expect(auth.adjudicator.http).toBe('http://adj:NEW'); // the merge picked the new version
  });
});
