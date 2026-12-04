// ============================================================================
//  PASO C, etapa 2 — Store de transporte runtime + auto-degradación (§4).
//
//  Prueba la POLÍTICA (tryHttpThenRelays) a través del descubrimiento:
//   - toggle de bloqueo (auto + httpBlocked) → degrada a relays → verifica;
//   - 'auto' → intenta HTTP primero y cae a relays al fallar;
//   - SEGURIDAD: tras el toggle, la caché NO sirve un auth del transporte anterior;
//   - fail-closed: relays con firma inválida → no verifica (authorization_unverified).
//
//  Determinista con y sin VITE_EVENT_SOURCE en .env.local: NO hereda el ambiente,
//  fija los stores (transport/httpBlocked) tras importar. Pool y fetch falsos.
// ============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { makeGuardians, authContent, sign, wire } from './authfixtures.js';

function eventResponse(authorization_events, authorization = authContent()) {
  return { event_id: 'evt_test', revoked: false, authorization, authorization_events, adjudicator_pubkey: 'srv' };
}

// Carga adjudicator.js en modo REAL con fetch (HTTP) y SimplePool (relays) falsos,
// y DEVUELVE los stores de transporte para fijarlos a mano (no heredar el ambiente).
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
  // A propósito NO fijamos VITE_EVENT_SOURCE → el test controla el store.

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
  const stores = await import('./transport.js'); // MISMA instancia que importa adjudicator.js
  stores.transport.set(mode);
  stores.httpBlocked.set(blocked);
  return { mod, stores, calls };
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('transporte runtime + auto-degradación (§4)', () => {
  it('toggle de bloqueo activo (auto) → el descubrimiento degrada a relays → verifica', async () => {
    const gs = makeGuardians(3);
    const relayEvents = sign(authContent('http://RELAYS'), gs.slice(0, 2)); // 2 de 2, umbral 2
    const { mod, stores, calls } = await load({ mode: 'auto', blocked: true, relayStore: { 'wss://relayA': relayEvents }, guardians: gs });

    const auth = await mod.getVerifiedAuthorization();
    expect(auth.adjudicator.http).toBe('http://RELAYS');          // vino por relays
    expect(calls.some((u) => u.includes('/event/'))).toBe(false); // HTTP saltado ANTES de intentar (bloqueo determinista)
    expect(get(stores.degraded)).toBe(true);                      // rótulo encendido
    expect(get(stores.lastPath)).toBe('relays');
  });

  it("'auto' sin bloqueo → intenta HTTP primero y cae a relays al fallar", async () => {
    const gs = makeGuardians(3);
    const relayEvents = sign(authContent('http://RELAYS'), gs.slice(0, 2));
    const { mod, stores, calls } = await load({ mode: 'auto', blocked: false, httpOk: false, relayStore: { 'wss://relayA': relayEvents }, guardians: gs });

    const auth = await mod.getVerifiedAuthorization();
    expect(calls.some((u) => u.includes('/event/'))).toBe(true);  // HTTP SÍ se intentó primero
    expect(auth.adjudicator.http).toBe('http://RELAYS');          // y cayó a relays al fallar HTTP
    expect(get(stores.degraded)).toBe(true);
  });

  it('SEGURIDAD: tras el toggle, la caché NO sirve el auth del transporte anterior', async () => {
    const gs = makeGuardians(3);
    const httpResponse = eventResponse(sign(authContent('http://HTTP-WINS'), gs.slice(0, 2)));
    const relayEvents = sign(authContent('http://RELAYS'), gs.slice(0, 2));
    const { mod, stores } = await load({ mode: 'auto', blocked: false, httpResponse, relayStore: { 'wss://relayA': relayEvents }, guardians: gs });

    const a1 = await mod.getVerifiedAuthorization();
    expect(a1.adjudicator.http).toBe('http://HTTP-WINS');  // HTTP ganó primero (cacheado bajo auto:false)

    stores.httpBlocked.set(true);                          // toggle "simular bloqueo"
    const a2 = await mod.getVerifiedAuthorization();
    expect(a2.adjudicator.http).toBe('http://RELAYS');     // NO se sirve el auth HTTP cacheado → re-descubre por relays
  });

  it('HTTP directo (block-OFF, camino por defecto): certifyClaim → certificado', async () => {
    // Camino base del demo: sin bloqueo, challenge+claim por HTTP. Cubre la rama
    // claimViaHttp (etapa 3 la extrajo de certifyClaim) — el resto de los tests de
    // reclamo van por relays, así que sin esto el camino por defecto quedaría sin red.
    const gs = makeGuardians(3);
    const httpResponse = eventResponse(sign(authContent('http://HTTP-ADJ'), gs.slice(0, 2)));
    const { mod, stores, calls } = await load({ mode: 'http', blocked: false, httpResponse, guardians: gs });

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: { insideGeofence: true, coarseCell: 'cell_1_1' } });
    expect(out.ok).toBe(true);
    expect(out.claimId).toBe('c1');          // del mock de /claim
    expect(out.nullifier).toBe('nf1');
    expect(calls.some((u) => u.includes('/challenge'))).toBe(true); // fue por HTTP
    expect(calls.some((u) => u.includes('/claim'))).toBe(true);
    expect(get(stores.lastPath)).toBe('http');
  });

  it('fail-closed: relays con firma inválida → no verifica (authorization_unverified)', async () => {
    const gs = makeGuardians(3);
    const evs = sign(authContent('http://RELAYS'), gs.slice(0, 2));
    // Corrompe 1 firma → queda 1 válida de 2 requeridas → por debajo del umbral.
    evs[0].sig = evs[0].sig.replace(/^./, (ch) => (ch === 'a' ? 'b' : 'a'));
    const { mod } = await load({ mode: 'relays', relayStore: { 'wss://relayA': evs }, guardians: gs });

    await expect(mod.getVerifiedAuthorization()).rejects.toMatchObject({ code: 'threshold_not_met' });
    // Y el reclamo falla EN CERRADO (sin bypass a ADJ_URL).
    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: { insideGeofence: true, coarseCell: 'cell_1_1' } });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe('authorization_unverified');
  });
});
