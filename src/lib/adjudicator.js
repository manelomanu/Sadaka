// ============================================================================
//  ADJUDICATOR client — the single layer the UI uses to certify claims.
//  Two backends selectable via VITE_USE_MOCK_ADJUDICATOR:
//    - mock  (default): the simulated adjudicator in mocks.js. The demo starts
//            without a backend (`npm run dev` keeps working as is).
//    - real  (VITE_USE_MOCK_ADJUDICATOR=false): the adjudicator/ backend over
//            HTTP — challenge→signature→/claim handshake (see PROTOCOL.md §5, §6).
//
//  nostr-tools is imported LAZILY (only on the real path) so as not to
//  bloat the demo bundle on low-end devices (same pattern as liveness.js).
// ============================================================================
import { get } from 'svelte/store';
import { MOCK_EVENT, mockNullifierCheck, markSpent, recordPayment, getDashboard } from './mocks.js';
import { GUARDIAN_PUBKEYS, GUARDIAN_THRESHOLD, KIND_EVENT_AUTHORIZATION, DISCOVERY_RELAYS } from './guardians.js';
import { transport, httpBlocked, degraded, lastPath } from './transport.js';

// Flag: MOCK by default (no flag or empty). Only 'false' enables the real backend.
const _flag = import.meta.env?.VITE_USE_MOCK_ADJUDICATOR;
export const USE_MOCK_ADJUDICATOR = _flag === undefined || _flag === '' ? true : _flag !== 'false';

// BOOT URL (bootstrap): it only serves to fetch the event the first time.
// It is NOT where /challenge and /claim are sent — that comes from the event itself (below).
export const ADJ_URL = (import.meta.env?.VITE_ADJUDICATOR_URL || 'http://localhost:8787').replace(/\/+$/, '');
export const EVENT_ID = import.meta.env?.VITE_EVENT_ID || MOCK_EVENT.id;

// Transport to DISCOVER the event_authorization: it is now RUNTIME (STEP C,
// stage 2) — it lives in transport.js (stores: transport 'http'|'relays'|'auto',
// httpBlocked). Both paths deliver the same signed authorization_events to
// the SAME gate (verifyAuthorization). The §4 degradation policy is below
// (tryHttpThenRelays); the visual "simulate blocking" toggle exercises it via probeTransport.
const RELAY_TIMEOUT_MS = Number(import.meta.env?.VITE_RELAY_TIMEOUT_MS) || 6000;

// --- Authorization verification + adjudicator discovery -----------------------
// SINGLE GATE (STEP A.1, CENSORSHIP.md §2): NOTHING from the authorization (which
// adjudicator to talk to, geofence, caps) is used until the client verifies by
// itself the guardians' m-of-n signatures against its root of trust (./guardians.js).
// The transport is still HTTP from the boot URL; in production the event
// is discovered signed over Nostr relays (CENSORSHIP.md §3.2, §3.3).

// Verification error: the authorization is NOT backed by the threshold of
// known guardians. The flow MUST fail closed on seeing it (no bypass).
export class AuthError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Canonical serialization (sorted keys, recursive). EXACT MIRROR of
// stableStringify in adjudicator/src/protocol.ts: that way "same signed content" is
// decided identically on client and backend, independent of serialization order.
function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

// Verifies the m-of-n signatures and RETURNS the authorization derived from the SIGNED
// CONTENT (the source of truth), not from the field the server sends. Throws AuthError
// if the threshold is not reached. Steps:
//   (a) verifyEvent (valid signature) on each guardian event;
//   (b) the signer's pubkey is in the client's known guardian set;
//   (c) it is an event_authorization (correct kind);
//   (d) they are grouped by canonical content and >= threshold DISTINCT signers
//       who signed EXACTLY the same content are required;
//   (e) BINDING: the signed content authorizes THIS event (auth.event_id ===
//       expectedEventId). Without this, a malicious bootstrap could serve a
//       VALIDLY signed authorization for ANOTHER event (another geofence/another
//       adjudicator) and the client would accept it. expectedEventId=null skips it (used
//       in low-level tests); the real flow ALWAYS passes it (EVENT_ID).
export async function verifyAuthorization(eventResponse, expectedEventId = null) {
  const { verifyEvent } = await import('nostr-tools/pure');
  const events = eventResponse?.authorization_events;
  if (!Array.isArray(events) || events.length === 0) throw new AuthError('no_authorization_events');
  const known = new Set(GUARDIAN_PUBKEYS);
  if (known.size === 0) throw new AuthError('no_guardians_configured'); // no root → closed

  // canonical content -> set of distinct guardian pubkeys that signed it
  const byContent = new Map();
  for (const e of events) {
    if (!e || e.kind !== KIND_EVENT_AUTHORIZATION) continue;
    const pk = typeof e.pubkey === 'string' ? e.pubkey.toLowerCase() : '';
    if (!known.has(pk)) continue;        // non-guardian signer → does not count
    let ok = false;
    try { ok = verifyEvent(e); } catch { ok = false; }
    if (!ok) continue;                   // bad signature / malformed event → does not count
    let parsed;
    try { parsed = JSON.parse(e.content); } catch { continue; }
    const c = stableStringify(parsed);
    if (!byContent.has(c)) byContent.set(c, new Set());
    byContent.get(c).add(pk);
  }
  for (const [c, signers] of byContent) {
    if (signers.size < GUARDIAN_THRESHOLD) continue;
    const auth = JSON.parse(c); // verified authorization (signatures ≥ threshold)
    // (e) it must authorize THIS event, not another validly signed one.
    if (expectedEventId != null && auth.event_id !== expectedEventId) {
      throw new AuthError('event_id_mismatch');
    }
    return auth;
  }
  throw new AuthError('threshold_not_met');
}

const withTimeout = (p, ms, fallback) =>
  Promise.race([p, new Promise((res) => setTimeout(() => res(fallback), ms))]);

// MERGE across relays: from the union of events (possible duplicates/versions from
// several relays) it keeps ONE per (kind, pubkey, d) → the one with the newest created_at
// (kind 31111 is parameterized-replaceable). Goal: the UNION of all the
// relays, not whatever a particular one has; so even if no relay has all 3, if
// together they add up to the threshold, it verifies. Pure and exported to test the logic.
//   Transport sanity: it discards anything that is not the right kind or lacks d ===
//   eventId. It is NOT verification (that is verifyAuthorization): it prevents a malicious
//   relay from injecting events of ANOTHER event and muddying the binding.
export function mergeReplaceableEvents(events, eventId = null) {
  const newest = new Map();
  for (const e of events || []) {
    if (!e || e.kind !== KIND_EVENT_AUTHORIZATION || typeof e.pubkey !== 'string') continue;
    const d = Array.isArray(e.tags) ? (e.tags.find((t) => t?.[0] === 'd')?.[1] ?? '') : '';
    if (eventId != null && d !== eventId) continue; // THIS event only
    const key = `${e.kind}:${e.pubkey.toLowerCase()}:${d}`;
    const prev = newest.get(key);
    if (!prev || (e.created_at ?? 0) > (prev.created_at ?? 0)) newest.set(key, e);
  }
  return [...newest.values()];
}

// Discovers the event_authorization over Nostr relays (STEP B, CENSORSHIP.md §3.2).
// It asks ALL the DISCOVERY_RELAYS (not one) and MERGES the union. Pool by
// lazy import (does not bloat the initial bundle). Explicit timeout → degradation.
// Returns { authorization_events } to go through the SAME gate as HTTP.
export async function fetchEventFromRelays(eventId) {
  const relays = DISCOVERY_RELAYS;
  if (!Array.isArray(relays) || relays.length === 0) {
    console.warn('[relays] sin relays de descubrimiento configurados → NO VERIFICABLE');
    return { authorization_events: [] };
  }
  const { SimplePool } = await import('nostr-tools/pool'); // lazy
  const filter = { kinds: [KIND_EVENT_AUTHORIZATION], '#d': [eventId], authors: GUARDIAN_PUBKEYS };
  const pool = new SimplePool();
  let raw = [];
  try {
    raw = await withTimeout(pool.querySync(relays, filter), RELAY_TIMEOUT_MS, []);
  } catch (e) {
    console.warn('[relays] querySync falló:', e?.message || e);
    raw = [];
  } finally {
    try { pool.close(relays); } catch { /* noop */ }
  }
  const merged = mergeReplaceableEvents(raw, eventId);
  console.log(`[relays] descubrimiento: ${raw.length} crudos de ${relays.length} relays → ${merged.length} fusionados`);
  return { authorization_events: merged };
}

// --- Event discovery: one source per transport -------------------------------
// HTTP: from the boot URL. Throws AuthError if it is unavailable.
async function fetchEventHttp() {
  const res = await fetch(`${ADJ_URL}/event/${EVENT_ID}`);
  if (!res.ok) throw new AuthError('event_unavailable');
  return res.json();
}
// Relays: merges the union; nothing after the merge = "unverifiable" (relays
// down/insufficient), NOT "invalid" (bad signatures). Tell them apart honestly.
async function fetchEventRelays() {
  const ev = await fetchEventFromRelays(EVENT_ID);
  if (!ev.authorization_events || ev.authorization_events.length === 0) {
    console.warn('[relays] 0 eventos tras la fusión → NO VERIFICABLE (relays caídos o sin el evento)');
    throw new AuthError('relays_unavailable');
  }
  return ev;
}

// --- Transport policy with AUTO-DEGRADATION (§4) ------------------------------
// GENERIC on purpose: DISCOVERY is its first client; in STAGE 3 the
// CLAIM plugs in here by passing ITS two functions (http/relays), without rewriting
// this layer. Depending on the `transport` store:
//   'relays' → relays only (transport chosen by hand; ignores httpBlocked).
//   'http'   → HTTP only (if httpBlocked → throws, does NOT fall back: explicit choice).
//   'auto'   → HTTP first; if it throws (real failure or 'blocked' forced by the
//              toggle) → marks `degraded` and falls back to relays. Fail-closed is
//              guaranteed by the downstream verifier, not by this transport layer.
async function tryHttpThenRelays(httpFn, relaysFn) {
  const mode = get(transport);
  const blocked = get(httpBlocked);
  if (mode === 'relays') { lastPath.set('relays'); return relaysFn(); }
  if (mode === 'http') {
    if (blocked) throw new AuthError('http_blocked');
    const r = await httpFn(); lastPath.set('http'); degraded.set(false); return r;
  }
  // 'auto'
  try {
    if (blocked) throw new Error('blocked'); // skips BEFORE trying HTTP (deterministic)
    const r = await httpFn();
    lastPath.set('http'); degraded.set(false);
    return r;
  } catch {
    degraded.set(true); lastPath.set('relays'); // § "domain blocked → relays" label
    return relaysFn();
  }
}

// VERIFIED authorization, cached PER transport KEY (mode:blocked). Throws
// AuthError if it does not verify (fails closed). CRITICAL (security): the key
// INCLUDES the toggle state → after switching, an auth discovered through the
// previous transport (e.g. HTTP) is NEVER served when the new state says "blocked".
// If it rejects, it clears that entry so a retry asks for it again.
let _authPromise = null;
let _authKey = null;
export function invalidateAuthCache() { _authPromise = null; _authKey = null; }

export function getVerifiedAuthorization() {
  const key = `${get(transport)}:${get(httpBlocked)}`;
  if (_authPromise && _authKey === key) return _authPromise;
  _authKey = key;
  _authPromise = (async () => {
    const ev = await tryHttpThenRelays(fetchEventHttp, fetchEventRelays);
    // Passes EVENT_ID → the verified authorization MUST be for THIS event (binding).
    try {
      return await verifyAuthorization(ev, EVENT_ID); // throws AuthError if it does not verify
    } catch (e) {
      // Honest distinction when the path was relays: insufficient or bad signatures?
      if (get(transport) !== 'http' && e instanceof AuthError && e.code === 'threshold_not_met') {
        const n = ev.authorization_events?.length ?? 0;
        console.warn(n < GUARDIAN_THRESHOLD
          ? `[relays] ${n} eventos fusionados < umbral ${GUARDIAN_THRESHOLD} → NO VERIFICABLE (insuficientes)`
          : `[relays] ${n} eventos pero no alcanzan el umbral → INVÁLIDO (firmas/contenido)`);
      }
      throw e;
    }
  })();
  _authPromise.catch(() => { if (_authKey === key) invalidateAuthCache(); });
  return _authPromise;
}

// Exercises the discovery policy NOW (the demo toggle calls it so that
// the degradation/label shows instantly, without walking the whole flow).
// Invalidates the cache → each press re-discovers with the toggle's current state.
export function probeTransport() {
  invalidateAuthCache();
  return getVerifiedAuthorization().then(() => true).catch(() => false);
}

// HTTP base of the adjudicator NAMED in the VERIFIED authorization. If
// verification fails, it PROPAGATES AuthError (it does NOT fall back to ADJ_URL: the
// fallback cannot be a bypass of verification). The fallback to ADJ_URL remains ONLY
// for an already verified authorization that carries no descriptor (old format) — a
// development convenience, not a security one.
export async function adjudicatorBase() {
  const auth = await getVerifiedAuthorization(); // throws AuthError if it does not verify
  const http = auth?.adjudicator?.http;
  if (typeof http === 'string' && http) return http.replace(/\/+$/, '');
  return ADJ_URL;
}

// Payable destination (lightning address) of the demo recipient. In production it would
// be the ephemeral address the app creates for the victim; here, a test one.
const DEMO_DESTINATION = import.meta.env?.VITE_DEMO_RECIPIENT_LN_ADDRESS || 'demo-recipient@example.com';

// Must match KIND.CLAIM in adjudicator/src/protocol.ts (provisional kind).
const KIND_CLAIM = 1111;

// Device anchor (demo): persistent so that 'already_claimed' makes
// sense across retries/reloads. localStorage can fail in low-end
// webviews → volatile per-session fallback. In production the real
// anchor is device attestation (Play Integrity), not this.
function deviceAnchor() {
  const KEY = 'sadaka_device_anchor';
  try {
    let a = localStorage.getItem(KEY);
    if (!a) { a = crypto.randomUUID(); localStorage.setItem(KEY, a); }
    return a;
  } catch {
    globalThis.__sadaka_anchor ||= crypto.randomUUID();
    return globalThis.__sadaka_anchor;
  }
}

async function reasonFrom(res) {
  const b = await res.json().catch(() => ({}));
  return b?.reason || b?.error || `http_${res.status}`;
}

// --- Claim transport over Nostr relays (STEP C, stage 3) ---------------------
// Helper "wrap → publish → subscribe by #p to the ephemeral key → unwrap", correlated by
// request_id + timeout. MIRROR of the HTTP channel: only the envelope changes (NIP-17
// gift-wrap), the SIGNED claim (kind 1111) travels identical. Pool + RELAY_TIMEOUT_MS
// as in discovery. SimplePool/nip17 by lazy import (they do not bloat the bundle).
//
// SECURITY (responder authentication): on relays, ANYONE can publish
// a gift-wrap to our ephemeral pubkey. unwrapEvent authenticates the sender of the
// seal (rumor.pubkey). We only accept the reply if rumor.pubkey === the pubkey
// of the adjudicator NAMED in the verified authorization — otherwise a hostile relay
// would inject {ok:true, certificate} and force a false SUCCESS. Foreign wraps are
// DISCARDED without resolving (we keep waiting until the timeout).
const KIND_GIFT_WRAP = 1059; // NIP-59
const reqId = () => 'req_' + Math.random().toString(36).slice(2, 10);

async function sendAndAwaitReply({ reqObj, recipient, adjPubkey, relays }) {
  if (!adjPubkey || !Array.isArray(relays) || relays.length === 0) return null; // no destination → fail-closed
  const { SimplePool } = await import('nostr-tools/pool');
  const { wrapEvent, unwrapEvent } = await import('nostr-tools/nip17');
  const sk = Uint8Array.from(recipient.sk);
  const pool = new SimplePool();

  const body = await new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { sub.close(); } catch { /* noop */ }
      resolve(v);
    };
    // Subscribe BEFORE publishing. NO `since` (NIP-59 randomizes created_at into the past).
    const sub = pool.subscribeMany(relays, { kinds: [KIND_GIFT_WRAP], '#p': [recipient.pubkey] }, {
      onevent(wrap) {
        let rumor;
        try { rumor = unwrapEvent(wrap, sk); } catch { return; } // not for us / corrupt
        if (rumor.pubkey !== adjPubkey) return;                   // responder-auth: only the named adjudicator
        let parsed;
        try { parsed = JSON.parse(rumor.content); } catch { return; }
        if (parsed.request_id !== reqObj.request_id) return;      // correlation
        finish(parsed);
      },
    });
    timer = setTimeout(() => finish(null), RELAY_TIMEOUT_MS);
    // Publishes the envelope to the adjudicator's pubkey.
    (async () => {
      try {
        const wrap = wrapEvent(sk, { publicKey: adjPubkey }, JSON.stringify(reqObj));
        await Promise.any(pool.publish(relays, wrap));
      } catch (e) {
        console.warn('[relays] publicación del reclamo falló en todos los relays:', e?.message || e);
      }
    })();
  });

  try { pool.close(relays); } catch { /* noop */ }
  return body;
}

// RELAYS branch of challenge+claim — MIRRORS claimViaHttp. Returns {ok,...} (never
// throws for expected failures): a timeout/relay down → honest fail-closed.
async function claimViaRelays({ recipient, location, destination, adjPubkey, relays }) {
  try {
    const { finalizeEvent } = await import('nostr-tools/pure');

    // 1) challenge-request (nonce). recipient_pubkey is derived by the adjudicator from
    //    the seal (authenticated sender), not from a field in the body.
    const ch = await sendAndAwaitReply({
      reqObj: { request_id: reqId(), type: 'challenge', event_id: EVENT_ID },
      recipient, adjPubkey, relays,
    });
    if (!ch) return { ok: false, reason: 'adjudicator_unreachable' }; // no reply → fail-closed
    if (!ch.ok) return { ok: false, reason: ch.reason };

    // 2) Sign the claim — IDENTICAL to the HTTP channel (only the envelope changes).
    const sk = Uint8Array.from(recipient.sk);
    const content = {
      type: 'claim', event_id: EVENT_ID, nonce: ch.nonce, liveness: true,
      location: { insideGeofence: location.insideGeofence, coarseCell: location.coarseCell },
      device_anchor: deviceAnchor(), destination, recipient_pubkey: recipient.pubkey,
    };
    const claim = finalizeEvent(
      { kind: KIND_CLAIM, created_at: Math.floor(Date.now() / 1000), tags: [['e_ref', EVENT_ID]], content: JSON.stringify(content) },
      sk
    );

    // 3) claim-request. request_id = claim.id (deterministic from the signed event).
    const cl = await sendAndAwaitReply({
      reqObj: { request_id: claim.id, type: 'claim', claim },
      recipient, adjPubkey, relays,
    });
    if (!cl) return { ok: false, reason: 'adjudicator_unreachable' };
    if (!cl.ok) return { ok: false, reason: cl.reason };
    return { ok: true, claimId: cl.claim_id, nullifier: cl.nullifier, certificate: cl.certificate, destination };
  } catch (e) {
    console.error('[relays] certify por relays falló:', e);
    return { ok: false, reason: 'adjudicator_unreachable' };
  }
}

// HTTP branch of challenge+claim. KEY for the §4 auto-degradation: it THROWS on a
// TRANSPORT failure (fetch rejects: network down/blocked) → 'auto' falls back to relays; it
// RETURNS {ok:false, reason} on a BUSINESS rejection (already_claimed, window_closed…) → that
// is a legitimate ANSWER, no degradation (do not retry a rejection over another channel).
async function claimViaHttp({ recipient, location, destination, base }) {
  const { finalizeEvent } = await import('nostr-tools/pure');

  // 1) challenge (an HTTP response, even 4xx/5xx, is a response → no degradation).
  const chRes = await fetch(`${base}/challenge`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event_id: EVENT_ID, recipient_pubkey: recipient.pubkey }),
  });
  if (!chRes.ok) return { ok: false, reason: await reasonFrom(chRes) };
  const ch = await chRes.json();

  // 2) Sign the claim (identical to the relays branch).
  const sk = Uint8Array.from(recipient.sk);
  const content = {
    type: 'claim', event_id: EVENT_ID, nonce: ch.nonce, liveness: true,
    location: { insideGeofence: location.insideGeofence, coarseCell: location.coarseCell },
    device_anchor: deviceAnchor(), destination, recipient_pubkey: recipient.pubkey,
  };
  const claim = finalizeEvent(
    { kind: KIND_CLAIM, created_at: Math.floor(Date.now() / 1000), tags: [['e_ref', EVENT_ID]], content: JSON.stringify(content) },
    sk
  );

  // 3) claim → certificate (200) or rejection (422 with reason).
  const clRes = await fetch(`${base}/claim`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claim),
  });
  const bodyJson = await clRes.json().catch(() => ({}));
  if (!clRes.ok) return { ok: false, reason: bodyJson?.reason || bodyJson?.error || 'adjudicator_error' };
  return { ok: true, claimId: bodyJson.claim_id, nullifier: bodyJson.nullifier, certificate: bodyJson.certificate, destination };
}

// --- Recipient's ephemeral identity (PROTOCOL.md §7: one per event) ----------
export async function newRecipient() {
  if (USE_MOCK_ADJUDICATOR) {
    return { pubkey: 'npub_demo_' + Math.random().toString(36).slice(2, 10) };
  }
  const { generateSecretKey, getPublicKey } = await import('nostr-tools/pure');
  const sk = generateSecretKey();
  // sk as a byte array → serializable in the Svelte store.
  return { pubkey: getPublicKey(sk), sk: Array.from(sk) };
}

// --- Claim certification -----------------------------------------------------
// Verifies uniqueness (nullifier) + caps + anti-replay. Returns:
//   { ok:true, claimId, nullifier, destination, certificate? }
//   { ok:false, reason }   reason ∈ already_claimed | nonce_replayed |
//                          budget_exhausted | cell_cap_reached | bad_signature |
//                          window_closed | event_revoked | adjudicator_unreachable | ...
export async function certifyClaim({ recipient, location }) {
  const destination = DEMO_DESTINATION;

  if (USE_MOCK_ADJUDICATOR) {
    const nf = await mockNullifierCheck(recipient.pubkey);
    if (!nf.ok) return { ok: false, reason: nf.reason }; // 'already_claimed'
    return { ok: true, claimId: 'mock_' + nf.nullifier.slice(-8), nullifier: nf.nullifier, destination };
  }

  // GATE: the authorization must pass the guardians' m-of-n verification BEFORE
  // anything from it is used. Fails CLOSED: if it does not verify, it stops here — no
  // bypass to ADJ_URL (CENSORSHIP.md §2). From here come the named adjudicator's
  // HTTP and (stage 3) its pubkey + relays for the Nostr channel.
  let auth;
  try {
    auth = await getVerifiedAuthorization();
  } catch (e) {
    if (e instanceof AuthError) {
      console.error('[adjudicator] authorization NO verificado:', e.code);
      return { ok: false, reason: 'authorization_unverified' };
    }
    console.error('[adjudicator] no se pudo obtener el authorization:', e);
    return { ok: false, reason: 'adjudicator_unreachable' };
  }
  const descr = auth?.adjudicator || {};
  const base = typeof descr.http === 'string' && descr.http ? descr.http.replace(/\/+$/, '') : ADJ_URL;
  const adjPubkey = descr.pubkey;
  const relays = Array.isArray(descr.relays) && descr.relays.length ? descr.relays : DISCOVERY_RELAYS;

  // Challenge+claim FOLDED into the SAME §4 auto-degradation policy as
  // discovery (stage 2): the "simulate blocking" toggle now covers the WHOLE
  // FLOW. In 'auto', if HTTP is blocked/goes down → it degrades and sends over relays
  // (NIP-17). claimViaHttp THROWS only on a transport failure (so that 'auto'
  // degrades); a business rejection is RETURNED (not retried over another channel).
  try {
    return await tryHttpThenRelays(
      () => claimViaHttp({ recipient, location, destination, base }),
      () => claimViaRelays({ recipient, location, destination, adjPubkey, relays }),
    );
  } catch (e) {
    // pure 'http' + blocked throws AuthError('http_blocked') (explicit choice,
    // no fallback); any other throw = transport with no way out → fail-closed.
    if (!(e instanceof AuthError)) console.error('[adjudicator] certify falló:', e);
    return { ok: false, reason: 'adjudicator_unreachable' };
  }
}

// --- Settlement: marks the nullifier SPENT (success) or releases it (failure) --
// PROTOCOL.md §6: the nullifier is marked spent ONLY after the preimage. Without this
// call, in real mode the nullifier would stay 'reserved' and, after the certificate
// expires, the same device could collect TWICE. It is not cosmetic.
export async function settleClaim(ctx, { success, preimage, sats }) {
  if (USE_MOCK_ADJUDICATOR) {
    if (success) { markSpent(ctx.nullifier); recordPayment(sats); }
    return { ok: true };
  }
  try {
    // STEP A: /settlement and /dashboard stay on the boot URL (ADJ_URL) on
    // purpose — this step only moves /challenge and /claim to discovery from
    // the event (and settlement is adjacent to payment, out of scope here).
    // Unifying them with adjudicatorBase() is a trivial follow-up (same endpoint).
    const res = await fetch(`${ADJ_URL}/settlement`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ claim_id: ctx.claimId, result: success ? 'success' : 'failure', preimage, sats }),
    });
    return { ok: res.ok };
  } catch (e) {
    console.error('[adjudicator] settle falló:', e);
    return { ok: false };
  }
}

// --- Transparency dashboard (normalized) -------------------------------------
export async function fetchDashboard(eventId = EVENT_ID) {
  if (USE_MOCK_ADJUDICATOR) {
    const d = getDashboard();
    return { fundedUsd: d.fundedUsd, paidUsd: d.paidUsd, paidClaims: d.paidClaims, remainingUsd: d.remainingUsd, paidSats: d.paidSats };
  }
  try {
    const res = await fetch(`${ADJ_URL}/dashboard/${eventId}`);
    if (!res.ok) throw new Error('dashboard http ' + res.status);
    const d = await res.json();
    return { fundedUsd: d.budgetFiatUsd, paidUsd: d.paidUsd, paidClaims: d.paidClaims, remainingUsd: d.remainingUsd, paidSats: d.paidSats };
  } catch (e) {
    console.error('[adjudicator] dashboard falló:', e);
    return null;
  }
}
