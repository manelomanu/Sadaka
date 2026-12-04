// ============================================================================
//  PASO A.1 — Verificación de firmas de guardianes en el CLIENTE + descubrimiento.
//
//  Cierra el agujero de CENSORSHIP.md §2: el cliente NO confía en el authorization
//  (a qué adjudicador hablar, geocerca, caps) hasta verificar por sí mismo las
//  firmas m-de-n de guardianes contra su raíz de confianza (VITE_GUARDIAN_PUBKEYS).
//
//  Matriz:
//   - firma manipulada            -> rechazado
//   - firmante NO guardián        -> rechazado
//   - solo umbral-1 válidas       -> rechazado
//   - umbral válidas              -> aceptado; http y geofence disponibles
//   - verificación fallida        -> certifyClaim NO cae a ADJ_URL (sin bypass)
//
//  No tocan red real: stubean global.fetch. El camino REAL del adjudicador se
//  fuerza con VITE_USE_MOCK_ADJUDICATOR=false. Las firmas son REALES (nostr-tools).
// ============================================================================
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { KIND_EVENT_AUTHORIZATION, makeGuardians, authContent, sign, wire } from './authfixtures.js';

// Neutraliza la raíz AUTOGENERADA: con precedencia generado>env, un
// guardians.generated.js real (sembrado en local) ganaría sobre el env que estos
// tests fijan. Lo forzamos a vacío → guardians.js cae al env stub. Interceptar el
// import que emite import.meta.glob con vi.mock está verificado (probe).
vi.mock('./guardians.generated.js', () => ({ GUARDIAN_PUBKEYS: [], GUARDIAN_THRESHOLD: 2, discoveryRelays: [] }));

function eventResponse(authorization_events, authorization = authContent()) {
  return { event_id: 'evt_test', revoked: false, authorization, authorization_events, adjudicator_pubkey: 'srv' };
}

// Carga adjudicator.js en modo REAL con una raíz de confianza y un fetch stubeado.
async function loadReal({ response, knownGuardians, threshold = 2, eventOk = true }) {
  vi.resetModules();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'false');
  // Fija el transporte HTTP explícitamente: estos tests stubean global.fetch y
  // asumen el camino HTTP al adjudicador. Sin esto heredaríamos el .env.local del
  // dev (p.ej. VITE_EVENT_SOURCE=relays), filtrando el ambiente a la suite y
  // volviéndola no-determinista. relays.test.js hace lo simétrico con 'relays'.
  vi.stubEnv('VITE_EVENT_SOURCE', 'http');
  // El EVENT_ID del cliente debe coincidir con el event_id del contenido firmado
  // ('evt_test') → si no, el binding (e) lo rechazaría como event_id_mismatch.
  vi.stubEnv('VITE_EVENT_ID', 'evt_test');
  vi.stubEnv('VITE_GUARDIAN_PUBKEYS', (knownGuardians || []).map((g) => g.pubkey).join(','));
  vi.stubEnv('VITE_GUARDIAN_THRESHOLD', String(threshold));

  const wired = wire(response); // tal y como llegaría por HTTP (sin símbolo verified)
  const calls = [];
  const fetchMock = vi.fn(async (url) => {
    const u = String(url);
    calls.push({ url: u });
    if (u.includes('/event/')) return { ok: eventOk, json: async () => wired };
    if (u.includes('/challenge')) return { ok: true, json: async () => ({ nonce: 'n', expiresAt: Date.now() + 60000 }) };
    if (u.includes('/claim')) return { ok: true, json: async () => ({ claim_id: 'c1', nullifier: 'nf1', certificate: {} }) };
    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
  });
  vi.stubGlobal('fetch', fetchMock);

  const mod = await import('./adjudicator.js');
  expect(mod.USE_MOCK_ADJUDICATOR).toBe(false);
  return { mod, calls, fetchMock };
}

beforeEach(() => { vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'false'); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('verifyAuthorization — la puerta de confianza del cliente', () => {
  it('firma manipulada → rechazado (AuthError)', async () => {
    const guardians = makeGuardians(3);
    const resp = wire(eventResponse(sign(authContent(), guardians.slice(0, 2))));
    const sig = resp.authorization_events[0].sig;
    resp.authorization_events[0].sig = sig.replace(/^./, (ch) => (ch === 'a' ? 'b' : 'a')); // corromper 1 firma
    const { mod } = await loadReal({ response: resp, knownGuardians: guardians, threshold: 2 });
    // Queda 1 firma válida de 2 requeridas → por debajo del umbral.
    await expect(mod.verifyAuthorization(resp)).rejects.toThrow('threshold_not_met');
  });

  it('firmante que NO es guardián → no cuenta → rechazado', async () => {
    const guardians = makeGuardians(3);
    const intruso = makeGuardians(1)[0]; // NO está en el set conocido
    // 1 guardián real + 1 intruso, umbral 2 → solo 1 cuenta → rechazado.
    const resp = wire(eventResponse(sign(authContent(), [guardians[0], intruso])));
    const { mod } = await loadReal({ response: resp, knownGuardians: guardians, threshold: 2 });
    await expect(mod.verifyAuthorization(resp)).rejects.toThrow('threshold_not_met');
  });

  it('solo umbral-1 firmas válidas → rechazado', async () => {
    const guardians = makeGuardians(3);
    const resp = wire(eventResponse(sign(authContent(), guardians.slice(0, 1)))); // 1 firma, umbral 2
    const { mod } = await loadReal({ response: resp, knownGuardians: guardians, threshold: 2 });
    await expect(mod.verifyAuthorization(resp)).rejects.toThrow('threshold_not_met');
  });

  it('sin raíz de confianza (0 guardianes conocidos) → falla en cerrado', async () => {
    const guardians = makeGuardians(3);
    const resp = wire(eventResponse(sign(authContent(), guardians.slice(0, 2))));
    const { mod } = await loadReal({ response: resp, knownGuardians: [], threshold: 2 });
    await expect(mod.verifyAuthorization(resp)).rejects.toThrow('no_guardians_configured');
  });

  it('umbral de firmas válidas → aceptado; adjudicator.http y geofence disponibles', async () => {
    const guardians = makeGuardians(3);
    const resp = wire(eventResponse(sign(authContent('http://adj.example:9999'), guardians.slice(0, 2)))); // 2 de 3
    const { mod } = await loadReal({ response: resp, knownGuardians: guardians, threshold: 2 });

    // (a) verifyAuthorization devuelve el authorization DERIVADO de las firmas.
    const auth = await mod.verifyAuthorization(resp, 'evt_test');
    expect(Array.isArray(auth.geofence.polygon)).toBe(true);
    expect(auth.adjudicator.http).toBe('http://adj.example:9999');

    // (b) la base del adjudicador sale del authorization verificado…
    expect(await mod.adjudicatorBase()).toBe('http://adj.example:9999');
    // (c) …y la geocerca queda disponible por la MISMA puerta (la que usa location.js).
    const gated = await mod.getVerifiedAuthorization();
    expect(gated.geofence.polygon.length).toBeGreaterThanOrEqual(4);
  });

  it('firmas válidas pero de OTRO evento → rechazado (binding event_id)', async () => {
    // Umbral correcto y firmas buenas, pero el contenido autoriza 'evt_test' y el
    // cliente pidió 'evt_distinto' → un bootstrap malicioso sirviendo un
    // authorization válido de otro evento NO debe colarse (CENSORSHIP.md §2).
    const guardians = makeGuardians(3);
    const resp = wire(eventResponse(sign(authContent(), guardians.slice(0, 2))));
    const { mod } = await loadReal({ response: resp, knownGuardians: guardians, threshold: 2 });
    await expect(mod.verifyAuthorization(resp, 'evt_distinto')).rejects.toThrow('event_id_mismatch');
  });
});

describe('certifyClaim — falla en cerrado, sin bypass a ADJ_URL', () => {
  it('authorization no verificado → ok:false y NUNCA llama a /challenge', async () => {
    const guardians = makeGuardians(3);
    const events = sign(authContent(), guardians.slice(0, 1)); // 1 firma, umbral 2 → no verifica
    const { mod, calls } = await loadReal({ response: eventResponse(events), knownGuardians: guardians, threshold: 2 });
    const recipient = await mod.newRecipient();

    const out = await mod.certifyClaim({ recipient, location: { insideGeofence: true, coarseCell: 'cell_1_1' } });
    expect(out.ok).toBe(false);
    expect(out.reason).toBe('authorization_unverified');
    // Sin bypass: no se tocó ningún /challenge ni /claim (ni en ADJ_URL ni en otro base).
    expect(calls.some((c) => /\/(challenge|claim)/.test(c.url))).toBe(false);
  });

  it('umbral válido → /challenge y /claim van a la base del authorization verificado', async () => {
    const guardians = makeGuardians(3);
    const events = sign(authContent('http://adj.example:9999'), guardians.slice(0, 2));
    const { mod, calls } = await loadReal({ response: eventResponse(events), knownGuardians: guardians, threshold: 2 });
    const recipient = await mod.newRecipient();

    const out = await mod.certifyClaim({ recipient, location: { insideGeofence: true, coarseCell: 'cell_1_1' } });
    expect(out.ok).toBe(true);
    expect(calls.find((c) => c.url.includes('/challenge')).url).toBe('http://adj.example:9999/challenge');
    expect(calls.find((c) => c.url.includes('/claim')).url).toBe('http://adj.example:9999/claim');
  });
});
