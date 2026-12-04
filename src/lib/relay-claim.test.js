// ============================================================================
//  PASO C, etapa 3 — RECLAMO por relays Nostr (CENSORSHIP.md §3.1).
//
//  Prueba el CLIENTE (challenge+claim por NIP-17 gift-wrap, plegado en la política
//  de auto-degradación §4) contra un POOL FALSO + un LISTENER FALSO que comparten un
//  bus en memoria. La CRIPTO es REAL (nostr-tools/nip17 + /pure): el claim firmado
//  (kind 1111) viaja envuelto y vuelve correlado por request_id.
//
//  ALCANCE honesto: aquí el SERVIDOR está FALSEADO (su seen-set / idempotencia los
//  implementa el harness). El listener REAL (adjudicator/src/relay-listener.ts) +
//  núcleo real (nonce quemado, nullifier reservado en SQLite) se ejercitan en el
//  script de integración `adjudicator/tools/relay-claim-roundtrip.mjs` (relay local).
//  Estos tests cubren el PLEGADO en el transporte, la correlación, la autenticación
//  del respondedor y el fail-closed — todo del lado cliente.
// ============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { wrapEvent, unwrapEvent } from 'nostr-tools/nip17';
import { makeGuardians, authContent, sign, wire } from './authfixtures.js';

const KIND_GIFT_WRAP = 1059;

// --- Bus en memoria compartido por TODOS los SimplePool falsos (cliente + server).
// hoisted → disponible dentro del factory de vi.doMock. matches(): subconjunto de
// filtros NIP-01 que usamos (kinds, ids, #<tag>).
const H = vi.hoisted(() => {
  const bus = { subs: [], store: [], discoveryEvents: [] };
  const matches = (ev, f) => {
    if (f.ids && !f.ids.includes(ev.id)) return false;
    if (f.kinds && !f.kinds.includes(ev.kind)) return false;
    for (const [k, vals] of Object.entries(f)) {
      if (k[0] !== '#') continue;
      const present = (ev.tags || []).filter((t) => t[0] === k.slice(1)).map((t) => t[1]);
      if (!present.some((v) => vals.includes(v))) return false;
    }
    return true;
  };
  class FakePool {
    async querySync(_relays, filter) {
      if (filter.kinds?.includes(31111)) return bus.discoveryEvents; // descubrimiento del evento
      return bus.store.filter((e) => matches(e, filter));
    }
    subscribeMany(_relays, filter, { onevent }) {
      const sub = { filter, onevent, closed: false };
      bus.subs.push(sub);
      for (const e of [...bus.store]) if (!sub.closed && matches(e, filter)) onevent(e); // backlog
      return { close: () => { sub.closed = true; } };
    }
    publish(_relays, event) {
      bus.store.push(event);
      for (const sub of [...bus.subs]) if (!sub.closed && matches(event, sub.filter)) sub.onevent(event);
      return [Promise.resolve()];
    }
    close() {}
  }
  return { bus, FakePool, matches };
});

function resetBus() { H.bus.subs = []; H.bus.store = []; H.bus.discoveryEvents = []; }

// --- Listener FALSO (el "adjudicador" del test): unwrap con adjSk → dispatch con
// estado de idempotencia (nonce quemado + nullifier por device_anchor) + seen-set →
// wrap de la respuesta a la efímera del cliente. Mismo CONTRATO que el real.
function startFakeAdjudicator({ adjSk, adjPk }, { evilResponder = false } = {}) {
  const pool = new H.FakePool();
  const challenges = new Map();   // nonce -> { used }
  const nullifiers = new Map();   // `${anchor}|${event}` -> 'reserved' | 'spent'
  const responses = [];           // para aserciones (seen-set, tipos)
  const seen = new Set();         // ids de gift-wrap ya procesados
  const respSk = evilResponder ? generateSecretKey() : adjSk; // impostor firma con OTRA clave

  const sub = pool.subscribeMany([], { kinds: [KIND_GIFT_WRAP], '#p': [adjPk] }, {
    onevent(wrap) {
      if (seen.has(wrap.id)) return; // mismo sobre → no reprocesar
      seen.add(wrap.id);
      let rumor;
      try { rumor = unwrapEvent(wrap, adjSk); } catch { return; }
      const req = JSON.parse(rumor.content);
      let resp = null;
      if (req.type === 'challenge') {
        const nonce = 'nonce_' + Math.random().toString(36).slice(2, 10);
        challenges.set(nonce, { used: false });
        resp = { request_id: req.request_id, ok: true, type: 'challenge', nonce, expiresAt: Date.now() + 60000 };
      } else if (req.type === 'claim') {
        const claim = req.claim;
        const c = JSON.parse(claim.content);
        const ch = challenges.get(c.nonce);
        const nk = `${c.device_anchor}|${c.event_id}`;
        const st = nullifiers.get(nk);
        if (!ch) resp = { request_id: req.request_id, ok: false, reason: 'unknown_nonce' };
        else if (ch.used) resp = { request_id: req.request_id, ok: false, reason: 'nonce_replayed' };
        else if (st === 'spent') resp = { request_id: req.request_id, ok: false, reason: 'already_claimed' };
        else if (st === 'reserved') resp = { request_id: req.request_id, ok: false, reason: 'already_pending' };
        else {
          ch.used = true; nullifiers.set(nk, 'reserved');
          resp = { request_id: req.request_id, ok: true, type: 'claim', claim_id: claim.id, nullifier: 'nf_' + claim.id.slice(0, 10), certificate: { id: 'cert_' + claim.id.slice(0, 8) } };
        }
      } else return;
      responses.push(resp);
      pool.publish([], wrapEvent(respSk, { publicKey: rumor.pubkey }, JSON.stringify(resp)));
    },
  });
  return { sub, responses, nullifiers, challenges, seen };
}

// Carga adjudicator.js en modo REAL con el pool falso + el evento descubrible por
// relays. Devuelve el módulo, los stores de transporte y los calls de fetch.
async function load({ mode = 'relays', blocked = false, guardians, adjPk, relayUrl = 'wss://relayA' }) {
  vi.resetModules();
  resetBus();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'false');
  vi.stubEnv('VITE_EVENT_ID', 'evt_test');
  vi.stubEnv('VITE_GUARDIAN_PUBKEYS', guardians.map((g) => g.pubkey).join(','));
  vi.stubEnv('VITE_GUARDIAN_THRESHOLD', '2');
  vi.stubEnv('VITE_DISCOVERY_RELAYS', relayUrl);
  vi.stubEnv('VITE_RELAY_TIMEOUT_MS', '300'); // tests rápidos (el fail-closed espera este timeout)

  vi.doMock('./guardians.generated.js', () => ({ GUARDIAN_PUBKEYS: [], GUARDIAN_THRESHOLD: 2, discoveryRelays: [] }));
  vi.doMock('nostr-tools/pool', () => ({ SimplePool: H.FakePool }));

  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    calls.push(String(url));
    return { ok: false, status: 503, json: async () => ({ error: 'should_not_be_called' }) };
  }));

  // Evento firmado descubrible por relays: adjudicador NOMBRADO = (adjPk, relayUrl).
  const content = authContentFor(adjPk, relayUrl);
  H.bus.discoveryEvents = sign(content, guardians.slice(0, 2)).map(wire);

  const mod = await import('./adjudicator.js');
  const stores = await import('./transport.js');
  stores.transport.set(mode);
  stores.httpBlocked.set(blocked);
  return { mod, stores, calls };
}

// authContent con el adjudicador del test (pubkey REAL + relays). Reusa la base de
// authfixtures y sobreescribe el descriptor.
function authContentFor(adjPk, relayUrl) {
  return { ...authContent('http://adj.example', 'evt_test'), adjudicator: { pubkey: adjPk, http: 'http://adj.example', relays: [relayUrl] } };
}

const LOC = { insideGeofence: true, coarseCell: 'cell_1_1' };

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('reclamo por relays Nostr (PASO C, etapa 3)', () => {
  it('challenge-por-relays → el adjudicador devuelve un nonce', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod } = await load({ mode: 'relays', guardians: gs, adjPk });
    const srv = startFakeAdjudicator({ adjSk, adjPk });

    const recipient = await mod.newRecipient();
    await mod.certifyClaim({ recipient, location: LOC });

    const chResp = srv.responses.find((r) => r.type === 'challenge');
    expect(chResp).toBeTruthy();
    expect(typeof chResp.nonce).toBe('string');
    expect(chResp.nonce.length).toBeGreaterThan(0);
  });

  it('claim-por-relays round-trip → devuelve certificado', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod, calls } = await load({ mode: 'relays', guardians: gs, adjPk });
    startFakeAdjudicator({ adjSk, adjPk });

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: LOC });

    expect(out.ok).toBe(true);
    expect(out.claimId).toBeTruthy();
    expect(out.certificate).toBeTruthy();
    expect(out.destination).toBeTruthy();
    expect(calls.some((u) => u.includes('/claim'))).toBe(false); // NUNCA tocó HTTP
  });

  it('reintento idempotente → already_pending, sin doble gasto', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod } = await load({ mode: 'relays', guardians: gs, adjPk });
    const srv = startFakeAdjudicator({ adjSk, adjPk });

    const recipient = await mod.newRecipient();
    const first = await mod.certifyClaim({ recipient, location: LOC });
    expect(first.ok).toBe(true);

    // Reintento del MISMO dispositivo (device_anchor estable) → el nullifier ya está
    // reservado → el adjudicador rechaza con already_pending (o nonce_replayed).
    const retry = await mod.certifyClaim({ recipient, location: LOC });
    expect(retry.ok).toBe(false);
    expect(['already_pending', 'nonce_replayed']).toContain(retry.reason);
    // Sin doble gasto: un único nullifier reservado (no dos).
    expect(srv.nullifiers.size).toBe(1);
  });

  it('seen-set: un gift-wrap duplicado no se reprocesa', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    await load({ mode: 'relays', guardians: gs, adjPk });
    const srv = startFakeAdjudicator({ adjSk, adjPk });

    // Un cliente efímero publica el MISMO sobre (mismo id) dos veces.
    const cliSk = generateSecretKey(); const cliPk = getPublicKey(cliSk);
    const req = { request_id: 'req_dup', type: 'challenge', event_id: 'evt_test' };
    const wrap = wrapEvent(cliSk, { publicKey: adjPk }, JSON.stringify(req));
    const pool = new H.FakePool();
    pool.publish([], wrap);
    pool.publish([], wrap); // duplicado (misma id)

    const forReq = srv.responses.filter((r) => r.request_id === 'req_dup');
    expect(forReq.length).toBe(1); // procesado UNA vez pese al duplicado
    expect(srv.seen.has(wrap.id)).toBe(true);
  });

  it('responder-auth: un respondedor impostor es descartado → fail-closed', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod } = await load({ mode: 'relays', guardians: gs, adjPk });
    // El "adjudicador" responde firmando con OTRA clave (no adjSk) → rumor.pubkey
    // no casa con el adjudicador nombrado → el cliente lo descarta y cae en timeout.
    startFakeAdjudicator({ adjSk, adjPk }, { evilResponder: true });

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: LOC });

    expect(out.ok).toBe(false);
    expect(out.reason).toBe('adjudicator_unreachable'); // NO aceptó un certificado falso
  });

  it('bloqueo ON (auto): challenge+claim van por relays y completan', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod, stores, calls } = await load({ mode: 'auto', blocked: true, guardians: gs, adjPk });
    startFakeAdjudicator({ adjSk, adjPk });

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: LOC });

    expect(out.ok).toBe(true);                                   // flujo ENTERO por relays
    expect(out.certificate).toBeTruthy();
    expect(calls.some((u) => u.includes('/challenge') || u.includes('/claim'))).toBe(false); // HTTP saltado
    expect(get(stores.lastPath)).toBe('relays');
    expect(get(stores.degraded)).toBe(true);
  });

  it('bloqueo ON + relays mudos → fail-closed honesto', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod } = await load({ mode: 'auto', blocked: true, guardians: gs, adjPk });
    // NO arrancamos adjudicador → nadie responde los gift-wraps.

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: LOC });

    expect(out.ok).toBe(false);
    expect(out.reason).toBe('adjudicator_unreachable'); // sin respuesta → fail-closed (no éxito falso)
  });
});
