// ============================================================================
//  PASO B.2 — Descubrimiento del evento por relays Nostr (cliente).
//
//  El transporte de relays entrega los MISMOS authorization_events firmados a la
//  MISMA puerta (verifyAuthorization + binding + raíz). Aquí se prueba la FUSIÓN
//  entre relays (la unión, no un relay concreto), la degradación honesta y que el
//  binding sigue aplicando. Pool FALSO inyectado con vi.doMock('nostr-tools/pool').
// ============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeGuardians, authContent, sign, wire } from './authfixtures.js';

// Carga adjudicator.js en modo REAL con transporte=relays, una raíz de confianza
// (env, porque el fichero generado se mockea vacío) y un SimplePool FALSO que
// devuelve, por querySync, la UNIÓN de lo que tenga cada relay (ignora el filtro a
// propósito: así modela también a un relay que devuelve ruido fuera de filtro).
async function loadRelays({ storeByRelay, guardians, threshold = 2, relays = ['wss://relayA', 'wss://relayB'], timeoutMs, hang = false }) {
  vi.resetModules();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'false');
  vi.stubEnv('VITE_EVENT_ID', 'evt_test');
  vi.stubEnv('VITE_EVENT_SOURCE', 'relays');
  vi.stubEnv('VITE_GUARDIAN_PUBKEYS', guardians.map((g) => g.pubkey).join(','));
  vi.stubEnv('VITE_GUARDIAN_THRESHOLD', String(threshold));
  vi.stubEnv('VITE_DISCOVERY_RELAYS', relays.join(','));
  if (timeoutMs) vi.stubEnv('VITE_RELAY_TIMEOUT_MS', String(timeoutMs));

  // Raíz desde env (generado vacío) — igual que discovery.test.js.
  vi.doMock('./guardians.generated.js', () => ({ GUARDIAN_PUBKEYS: [], GUARDIAN_THRESHOLD: 2, discoveryRelays: [] }));

  // SimplePool falso. querySync devuelve la unión (wire = por el cable, sin el
  // símbolo "verified" → verifyEvent hace cripto real). `hang` simula relay colgado.
  vi.doMock('nostr-tools/pool', () => ({
    SimplePool: class {
      async querySync(rs) {
        if (hang) return new Promise(() => {}); // nunca resuelve → dispara el timeout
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
    // Umbral 3 con 3 guardianes: NINGÚN relay por separado alcanza el umbral;
    // solo la UNIÓN lo hace. Este test prueba que el merge es lo que salva.
    const gs = makeGuardians(3);
    const [g1, g2, g3] = sign(authContent('http://adj:1'), gs); // 3 firmas del MISMO contenido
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
    const [g1] = sign(authContent(), gs); // 1 sola firma, umbral 2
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
    const other = sign(authContent('http://adj:evil', 'evt_other'), gs); // d = evt_other (firmas válidas)
    const mod = await loadRelays({
      storeByRelay: { 'wss://relayA': [...good, ...other] }, // relay malicioso cuela ruido
      guardians: gs, threshold: 2,
    });
    const auth = await mod.getVerifiedAuthorization();
    expect(auth.event_id).toBe('evt_test');
    expect(auth.adjudicator.http).toBe('http://adj:ok'); // nunca el del evento ajeno
  });

  it('versión vieja + nueva del mismo guardián → se queda con la NUEVA (created_at)', async () => {
    const gs = makeGuardians(3);
    const old = sign(authContent('http://adj:OLD'), gs, 1000); // created_at viejo
    const neu = sign(authContent('http://adj:NEW'), gs, 2000); // created_at nuevo
    const mod = await loadRelays({
      storeByRelay: { 'wss://relayA': [old[0], neu[0]], 'wss://relayB': [old[1], neu[1]] },
      guardians: gs, threshold: 2,
    });
    const auth = await mod.getVerifiedAuthorization();
    expect(auth.adjudicator.http).toBe('http://adj:NEW'); // la fusión eligió la versión nueva
  });
});
