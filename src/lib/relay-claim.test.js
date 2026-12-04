// ============================================================================
//  STEP C, stage 3 — CLAIM over Nostr relays (CENSORSHIP.md §3.1).
//
//  Tests the CLIENT (challenge+claim over NIP-17 gift-wrap, folded into the §4
//  auto-degradation policy) against a FAKE POOL + a FAKE LISTENER that share an
//  in-memory bus. The CRYPTO is REAL (nostr-tools/nip17 + /pure): the signed claim
//  (kind 1111) travels wrapped and comes back correlated by request_id.
//
//  Honest SCOPE: here the SERVER is FAKED (its seen-set / idempotence are
//  implemented by the harness). The REAL listener (adjudicator/src/relay-listener.ts) +
//  real core (nonce burned, nullifier reserved in SQLite) are exercised in the
//  integration script `adjudicator/tools/relay-claim-roundtrip.mjs` (local relay).
//  These tests cover the FOLDING into the transport, the correlation, the responder
//  authentication and fail-closed — all on the client side.
// ============================================================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { get } from 'svelte/store';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { wrapEvent, unwrapEvent } from 'nostr-tools/nip17';
import { makeGuardians, authContent, sign, wire } from './authfixtures.js';

const KIND_GIFT_WRAP = 1059;

// --- In-memory bus shared by ALL the fake SimplePools (client + server).
// hoisted → available inside the vi.doMock factory. matches(): subset of
// NIP-01 filters we use (kinds, ids, #<tag>).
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
      if (filter.kinds?.includes(31111)) return bus.discoveryEvents; // event discovery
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

// --- FAKE listener (the test's "adjudicator"): unwrap with adjSk → dispatch with
// idempotence state (nonce burned + nullifier per device_anchor) + seen-set →
// wrap the reply to the client's ephemeral key. Same CONTRACT as the real one.
function startFakeAdjudicator({ adjSk, adjPk }, { evilResponder = false } = {}) {
  const pool = new H.FakePool();
  const challenges = new Map();   // nonce -> { used }
  const nullifiers = new Map();   // `${anchor}|${event}` -> 'reserved' | 'spent'
  const responses = [];           // for assertions (seen-set, types)
  const seen = new Set();         // gift-wrap ids already processed
  const respSk = evilResponder ? generateSecretKey() : adjSk; // impostor signs with ANOTHER key

  const sub = pool.subscribeMany([], { kinds: [KIND_GIFT_WRAP], '#p': [adjPk] }, {
    onevent(wrap) {
      if (seen.has(wrap.id)) return; // same envelope → do not reprocess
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

// Loads adjudicator.js in REAL mode with the fake pool + the event discoverable over
// relays. Returns the module, the transport stores and the fetch calls.
async function load({ mode = 'relays', blocked = false, guardians, adjPk, relayUrl = 'wss://relayA' }) {
  vi.resetModules();
  resetBus();
  vi.stubEnv('VITE_USE_MOCK_ADJUDICATOR', 'false');
  vi.stubEnv('VITE_EVENT_ID', 'evt_test');
  vi.stubEnv('VITE_GUARDIAN_PUBKEYS', guardians.map((g) => g.pubkey).join(','));
  vi.stubEnv('VITE_GUARDIAN_THRESHOLD', '2');
  vi.stubEnv('VITE_DISCOVERY_RELAYS', relayUrl);
  vi.stubEnv('VITE_RELAY_TIMEOUT_MS', '300'); // fast tests (fail-closed waits for this timeout)

  vi.doMock('./guardians.generated.js', () => ({ GUARDIAN_PUBKEYS: [], GUARDIAN_THRESHOLD: 2, discoveryRelays: [] }));
  vi.doMock('nostr-tools/pool', () => ({ SimplePool: H.FakePool }));

  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    calls.push(String(url));
    return { ok: false, status: 503, json: async () => ({ error: 'should_not_be_called' }) };
  }));

  // Signed event discoverable over relays: NAMED adjudicator = (adjPk, relayUrl).
  const content = authContentFor(adjPk, relayUrl);
  H.bus.discoveryEvents = sign(content, guardians.slice(0, 2)).map(wire);

  const mod = await import('./adjudicator.js');
  const stores = await import('./transport.js');
  stores.transport.set(mode);
  stores.httpBlocked.set(blocked);
  return { mod, stores, calls };
}

// authContent with the test's adjudicator (REAL pubkey + relays). Reuses the
// authfixtures base and overrides the descriptor.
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
    expect(calls.some((u) => u.includes('/claim'))).toBe(false); // NEVER touched HTTP
  });

  it('reintento idempotente → already_pending, sin doble gasto', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod } = await load({ mode: 'relays', guardians: gs, adjPk });
    const srv = startFakeAdjudicator({ adjSk, adjPk });

    const recipient = await mod.newRecipient();
    const first = await mod.certifyClaim({ recipient, location: LOC });
    expect(first.ok).toBe(true);

    // Retry from the SAME device (stable device_anchor) → the nullifier is already
    // reserved → the adjudicator rejects with already_pending (or nonce_replayed).
    const retry = await mod.certifyClaim({ recipient, location: LOC });
    expect(retry.ok).toBe(false);
    expect(['already_pending', 'nonce_replayed']).toContain(retry.reason);
    // No double spend: a single reserved nullifier (not two).
    expect(srv.nullifiers.size).toBe(1);
  });

  it('seen-set: un gift-wrap duplicado no se reprocesa', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    await load({ mode: 'relays', guardians: gs, adjPk });
    const srv = startFakeAdjudicator({ adjSk, adjPk });

    // An ephemeral client publishes the SAME envelope (same id) twice.
    const cliSk = generateSecretKey(); const cliPk = getPublicKey(cliSk);
    const req = { request_id: 'req_dup', type: 'challenge', event_id: 'evt_test' };
    const wrap = wrapEvent(cliSk, { publicKey: adjPk }, JSON.stringify(req));
    const pool = new H.FakePool();
    pool.publish([], wrap);
    pool.publish([], wrap); // duplicate (same id)

    const forReq = srv.responses.filter((r) => r.request_id === 'req_dup');
    expect(forReq.length).toBe(1); // processed ONCE despite the duplicate
    expect(srv.seen.has(wrap.id)).toBe(true);
  });

  it('responder-auth: un respondedor impostor es descartado → fail-closed', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod } = await load({ mode: 'relays', guardians: gs, adjPk });
    // The "adjudicator" replies signing with ANOTHER key (not adjSk) → rumor.pubkey
    // does not match the named adjudicator → the client discards it and times out.
    startFakeAdjudicator({ adjSk, adjPk }, { evilResponder: true });

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: LOC });

    expect(out.ok).toBe(false);
    expect(out.reason).toBe('adjudicator_unreachable'); // did NOT accept a fake certificate
  });

  it('bloqueo ON (auto): challenge+claim van por relays y completan', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod, stores, calls } = await load({ mode: 'auto', blocked: true, guardians: gs, adjPk });
    startFakeAdjudicator({ adjSk, adjPk });

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: LOC });

    expect(out.ok).toBe(true);                                   // WHOLE flow over relays
    expect(out.certificate).toBeTruthy();
    expect(calls.some((u) => u.includes('/challenge') || u.includes('/claim'))).toBe(false); // HTTP skipped
    expect(get(stores.lastPath)).toBe('relays');
    expect(get(stores.degraded)).toBe(true);
  });

  it('bloqueo ON + relays mudos → fail-closed honesto', async () => {
    const gs = makeGuardians(3);
    const adjSk = generateSecretKey(); const adjPk = getPublicKey(adjSk);
    const { mod } = await load({ mode: 'auto', blocked: true, guardians: gs, adjPk });
    // We do NOT start an adjudicator → nobody answers the gift-wraps.

    const recipient = await mod.newRecipient();
    const out = await mod.certifyClaim({ recipient, location: LOC });

    expect(out.ok).toBe(false);
    expect(out.reason).toBe('adjudicator_unreachable'); // no reply → fail-closed (no false success)
  });
});
