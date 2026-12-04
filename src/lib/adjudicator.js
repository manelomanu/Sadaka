// ============================================================================
//  Cliente del ADJUDICADOR — capa única que la UI usa para certificar reclamos.
//  Dos backends seleccionables por VITE_USE_MOCK_ADJUDICATOR:
//    - mock  (por defecto): el adjudicador simulado de mocks.js. El demo arranca
//            sin backend (`npm run dev` sigue funcionando tal cual).
//    - real  (VITE_USE_MOCK_ADJUDICATOR=false): el backend de adjudicator/ por
//            HTTP — handshake challenge→firma→/claim (ver PROTOCOL.md §5, §6).
//
//  nostr-tools se importa de forma PEREZOSA (solo en el camino real) para no
//  inflar el bundle del demo en gama baja (mismo patrón que liveness.js).
// ============================================================================
import { get } from 'svelte/store';
import { MOCK_EVENT, mockNullifierCheck, markSpent, recordPayment, getDashboard } from './mocks.js';
import { GUARDIAN_PUBKEYS, GUARDIAN_THRESHOLD, KIND_EVENT_AUTHORIZATION, DISCOVERY_RELAYS } from './guardians.js';
import { transport, httpBlocked, degraded, lastPath } from './transport.js';

// Flag: por defecto MOCK (sin flag o vacío). Solo 'false' activa el backend real.
const _flag = import.meta.env?.VITE_USE_MOCK_ADJUDICATOR;
export const USE_MOCK_ADJUDICATOR = _flag === undefined || _flag === '' ? true : _flag !== 'false';

// URL de ARRANQUE (bootstrap): solo sirve para traerse el evento la primera vez.
// NO es a dónde se mandan /challenge y /claim — eso sale del propio evento (abajo).
export const ADJ_URL = (import.meta.env?.VITE_ADJUDICATOR_URL || 'http://localhost:8787').replace(/\/+$/, '');
export const EVENT_ID = import.meta.env?.VITE_EVENT_ID || MOCK_EVENT.id;

// Transporte para DESCUBRIR el event_authorization: ahora es RUNTIME (PASO C,
// etapa 2) — vive en transport.js (stores: transport 'http'|'relays'|'auto',
// httpBlocked). Ambos caminos entregan los mismos authorization_events firmados a
// la MISMA puerta (verifyAuthorization). La política de degradación §4 está abajo
// (tryHttpThenRelays); el toggle visual "simular bloqueo" la ejercita via probeTransport.
const RELAY_TIMEOUT_MS = Number(import.meta.env?.VITE_RELAY_TIMEOUT_MS) || 6000;

// --- Verificación del authorization + descubrimiento del adjudicador ----------
// PUERTA ÚNICA (PASO A.1, CENSORSHIP.md §2): NADA del authorization (a qué
// adjudicador hablar, geocerca, caps) se usa hasta que el cliente verifica por sí
// mismo las firmas m-de-n de guardianes contra su raíz de confianza (./guardians.js).
// El transporte sigue siendo HTTP desde la URL de arranque; en producción el evento
// se descubre firmado por relays Nostr (CENSORSHIP.md §3.2, §3.3).

// Error de verificación: el authorization NO está respaldado por el umbral de
// guardianes conocidos. El flujo DEBE fallar en cerrado al verlo (sin bypass).
export class AuthError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Serialización canónica (claves ordenadas, recursiva). ESPEJO EXACTO de
// stableStringify en adjudicator/src/protocol.ts: así "mismo contenido firmado" se
// decide igual en cliente y backend, sin depender del orden de serialización.
function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
}

// Verifica las firmas m-de-n y DEVUELVE el authorization derivado del CONTENIDO
// FIRMADO (la fuente de verdad), no del campo que envía el servidor. Lanza AuthError
// si no se alcanza el umbral. Pasos:
//   (a) verifyEvent (firma válida) sobre cada evento de guardián;
//   (b) la pubkey del firmante está en el set de guardianes conocido del cliente;
//   (c) es un event_authorization (kind correcto);
//   (d) se agrupan por contenido canónico y se exige >= umbral firmantes DISTINTOS
//       que firmaron EXACTAMENTE el mismo contenido;
//   (e) BINDING: el contenido firmado autoriza ESTE evento (auth.event_id ===
//       expectedEventId). Sin esto, un bootstrap malicioso podría servir un
//       authorization VÁLIDAMENTE firmado pero de OTRO evento (otra geocerca/otro
//       adjudicador) y el cliente lo aceptaría. expectedEventId=null lo omite (uso
//       en tests de bajo nivel); el flujo real SIEMPRE lo pasa (EVENT_ID).
export async function verifyAuthorization(eventResponse, expectedEventId = null) {
  const { verifyEvent } = await import('nostr-tools/pure');
  const events = eventResponse?.authorization_events;
  if (!Array.isArray(events) || events.length === 0) throw new AuthError('no_authorization_events');
  const known = new Set(GUARDIAN_PUBKEYS);
  if (known.size === 0) throw new AuthError('no_guardians_configured'); // sin raíz → cerrado

  // contenido canónico -> set de pubkeys de guardianes distintas que lo firmaron
  const byContent = new Map();
  for (const e of events) {
    if (!e || e.kind !== KIND_EVENT_AUTHORIZATION) continue;
    const pk = typeof e.pubkey === 'string' ? e.pubkey.toLowerCase() : '';
    if (!known.has(pk)) continue;        // firmante no-guardián → no cuenta
    let ok = false;
    try { ok = verifyEvent(e); } catch { ok = false; }
    if (!ok) continue;                   // firma mala / evento mal formado → no cuenta
    let parsed;
    try { parsed = JSON.parse(e.content); } catch { continue; }
    const c = stableStringify(parsed);
    if (!byContent.has(c)) byContent.set(c, new Set());
    byContent.get(c).add(pk);
  }
  for (const [c, signers] of byContent) {
    if (signers.size < GUARDIAN_THRESHOLD) continue;
    const auth = JSON.parse(c); // authorization verificado (firmas ≥ umbral)
    // (e) debe autorizar ESTE evento, no otro válidamente firmado.
    if (expectedEventId != null && auth.event_id !== expectedEventId) {
      throw new AuthError('event_id_mismatch');
    }
    return auth;
  }
  throw new AuthError('threshold_not_met');
}

const withTimeout = (p, ms, fallback) =>
  Promise.race([p, new Promise((res) => setTimeout(() => res(fallback), ms))]);

// FUSIÓN entre relays: de la unión de eventos (posibles duplicados/versiones de
// varios relays) deja UNA por (kind, pubkey, d) → la de created_at más nuevo
// (kind 31111 es reemplazable-parametrizado). Objetivo: la UNIÓN de todos los
// relays, no lo que tenga uno concreto; así, aunque ningún relay tenga los 3, si
// entre todos suman el umbral, verifica. Pura y exportada para testear la lógica.
//   Sanidad de transporte: descarta lo que no sea kind correcto o no lleve d ===
//   eventId. NO es verificación (eso es verifyAuthorization): impide que un relay
//   malicioso inyecte eventos de OTRO evento y enturbie el binding.
export function mergeReplaceableEvents(events, eventId = null) {
  const newest = new Map();
  for (const e of events || []) {
    if (!e || e.kind !== KIND_EVENT_AUTHORIZATION || typeof e.pubkey !== 'string') continue;
    const d = Array.isArray(e.tags) ? (e.tags.find((t) => t?.[0] === 'd')?.[1] ?? '') : '';
    if (eventId != null && d !== eventId) continue; // solo ESTE evento
    const key = `${e.kind}:${e.pubkey.toLowerCase()}:${d}`;
    const prev = newest.get(key);
    if (!prev || (e.created_at ?? 0) > (prev.created_at ?? 0)) newest.set(key, e);
  }
  return [...newest.values()];
}

// Descubre el event_authorization por relays Nostr (PASO B, CENSORSHIP.md §3.2).
// Pregunta a TODOS los DISCOVERY_RELAYS (no uno) y FUSIONA la unión. Pool por
// import perezoso (no infla el bundle inicial). Timeout explícito → degradación.
// Devuelve { authorization_events } para pasar por la MISMA puerta que HTTP.
export async function fetchEventFromRelays(eventId) {
  const relays = DISCOVERY_RELAYS;
  if (!Array.isArray(relays) || relays.length === 0) {
    console.warn('[relays] sin relays de descubrimiento configurados → NO VERIFICABLE');
    return { authorization_events: [] };
  }
  const { SimplePool } = await import('nostr-tools/pool'); // perezoso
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

// --- Descubrimiento del evento: una fuente por transporte --------------------
// HTTP: desde la URL de arranque. Lanza AuthError si no está disponible.
async function fetchEventHttp() {
  const res = await fetch(`${ADJ_URL}/event/${EVENT_ID}`);
  if (!res.ok) throw new AuthError('event_unavailable');
  return res.json();
}
// Relays: fusiona la unión; nada tras la fusión = "no verificable" (relays
// caídos/insuficientes), NO "inválido" (firmas malas). Distínguelo honestamente.
async function fetchEventRelays() {
  const ev = await fetchEventFromRelays(EVENT_ID);
  if (!ev.authorization_events || ev.authorization_events.length === 0) {
    console.warn('[relays] 0 eventos tras la fusión → NO VERIFICABLE (relays caídos o sin el evento)');
    throw new AuthError('relays_unavailable');
  }
  return ev;
}

// --- Política de transporte con AUTO-DEGRADACIÓN (§4) -------------------------
// GENÉRICA a propósito: el DESCUBRIMIENTO es su primer cliente; en la ETAPA 3 el
// RECLAMO se enchufa aquí pasando SUS dos funciones (http/relays), sin re-escribir
// esta capa. Según el store `transport`:
//   'relays' → solo relays (transporte elegido a mano; ignora httpBlocked).
//   'http'   → solo HTTP (si httpBlocked → lanza, NO cae: elección explícita).
//   'auto'   → HTTP primero; si lanza (fallo real o 'blocked' forzado por el
//              toggle) → marca `degraded` y cae a relays. El fail-closed lo
//              garantiza el verificador aguas abajo, no esta capa de transporte.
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
    if (blocked) throw new Error('blocked'); // salta ANTES de intentar HTTP (determinista)
    const r = await httpFn();
    lastPath.set('http'); degraded.set(false);
    return r;
  } catch {
    degraded.set(true); lastPath.set('relays'); // § rótulo "dominio bloqueado → relays"
    return relaysFn();
  }
}

// authorization VERIFICADO, cacheado POR-CLAVE de transporte (mode:blocked). Lanza
// AuthError si no verifica (falla en cerrado). CRÍTICO (seguridad): la clave
// INCLUYE el estado del toggle → tras conmutar NUNCA se sirve un auth descubierto
// por el transporte anterior (p.ej. HTTP) cuando el nuevo estado dice "bloqueado".
// Si rechaza, limpia esa entrada para que un reintento vuelva a pedirlo.
let _authPromise = null;
let _authKey = null;
export function invalidateAuthCache() { _authPromise = null; _authKey = null; }

export function getVerifiedAuthorization() {
  const key = `${get(transport)}:${get(httpBlocked)}`;
  if (_authPromise && _authKey === key) return _authPromise;
  _authKey = key;
  _authPromise = (async () => {
    const ev = await tryHttpThenRelays(fetchEventHttp, fetchEventRelays);
    // Pasa EVENT_ID → el authorization verificado DEBE ser de ESTE evento (binding).
    try {
      return await verifyAuthorization(ev, EVENT_ID); // lanza AuthError si no verifica
    } catch (e) {
      // Distinción honesta cuando el camino fue relays: ¿insuficiente o firmas malas?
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

// Ejercita la política de descubrimiento AHORA (lo llama el toggle de demo para que
// la degradación/el rótulo se vean al instante, sin recorrer todo el flujo).
// Invalida la caché → cada pulsación re-descubre con el estado actual del toggle.
export function probeTransport() {
  invalidateAuthCache();
  return getVerifiedAuthorization().then(() => true).catch(() => false);
}

// Base HTTP del adjudicador NOMBRADO en el authorization VERIFICADO. Si la
// verificación falla, PROPAGA AuthError (NO cae a ADJ_URL: el fallback no puede ser
// un bypass de la verificación). El fallback a ADJ_URL queda SOLO para un
// authorization ya verificado que no trae descriptor (formato viejo) — conveniencia
// de desarrollo, no de seguridad.
export async function adjudicatorBase() {
  const auth = await getVerifiedAuthorization(); // lanza AuthError si no verifica
  const http = auth?.adjudicator?.http;
  if (typeof http === 'string' && http) return http.replace(/\/+$/, '');
  return ADJ_URL;
}

// Destino pagable (lightning address) del receptor-demo. En producción sería la
// dirección efímera que la app crea para la víctima; aquí, una de prueba.
const DEMO_DESTINATION = import.meta.env?.VITE_DEMO_RECIPIENT_LN_ADDRESS || 'demo-recipient@example.com';

// Debe coincidir con KIND.CLAIM en adjudicator/src/protocol.ts (kind provisional).
const KIND_CLAIM = 1111;

// Ancla de dispositivo (demo): persistente para que 'already_claimed' tenga
// sentido entre reintentos/recargas. CLAUDE.md: localStorage puede fallar en
// webviews de gama baja → fallback volátil por sesión. En producción el ancla
// real es device attestation (Play Integrity), no esto.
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

// --- Transporte del reclamo por relays Nostr (PASO C, etapa 3) ---------------
// Helper "wrap → publish → suscribe por #p a la efímera → unwrap", correlado por
// request_id + timeout. ESPEJO del canal HTTP: solo cambia el sobre (NIP-17
// gift-wrap), el claim FIRMADO (kind 1111) viaja idéntico. Pool + RELAY_TIMEOUT_MS
// como el descubrimiento. SimplePool/nip17 por import perezoso (no inflan el bundle).
//
// SEGURIDAD (autenticación del respondedor): en relays, CUALQUIERA puede publicar
// un gift-wrap a nuestra pubkey efímera. unwrapEvent autentica al remitente del
// sello (rumor.pubkey). Solo aceptamos la respuesta si rumor.pubkey === la pubkey
// del adjudicador NOMBRADO en el authorization verificado — si no, un relay hostil
// inyectaría {ok:true, certificate} y forzaría un ÉXITO falso. Los wraps ajenos se
// DESCARTAN sin resolver (se sigue esperando hasta el timeout).
const KIND_GIFT_WRAP = 1059; // NIP-59
const reqId = () => 'req_' + Math.random().toString(36).slice(2, 10);

async function sendAndAwaitReply({ reqObj, recipient, adjPubkey, relays }) {
  if (!adjPubkey || !Array.isArray(relays) || relays.length === 0) return null; // sin destino → fail-closed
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
    // Suscribe ANTES de publicar. SIN `since` (NIP-59 aleatoriza created_at al pasado).
    const sub = pool.subscribeMany(relays, { kinds: [KIND_GIFT_WRAP], '#p': [recipient.pubkey] }, {
      onevent(wrap) {
        let rumor;
        try { rumor = unwrapEvent(wrap, sk); } catch { return; } // no es para nosotros / corrupto
        if (rumor.pubkey !== adjPubkey) return;                   // responder-auth: solo el adjudicador nombrado
        let parsed;
        try { parsed = JSON.parse(rumor.content); } catch { return; }
        if (parsed.request_id !== reqObj.request_id) return;      // correlación
        finish(parsed);
      },
    });
    timer = setTimeout(() => finish(null), RELAY_TIMEOUT_MS);
    // Publica el sobre hacia la pubkey del adjudicador.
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

// Rama RELAYS del challenge+claim — ESPEJA claimViaHttp. Devuelve {ok,...} (nunca
// lanza para fallos esperados): un timeout/relay caído → fail-closed honesto.
async function claimViaRelays({ recipient, location, destination, adjPubkey, relays }) {
  try {
    const { finalizeEvent } = await import('nostr-tools/pure');

    // 1) challenge-request (nonce). recipient_pubkey lo deriva el adjudicador del
    //    sello (remitente autenticado), no de un campo del cuerpo.
    const ch = await sendAndAwaitReply({
      reqObj: { request_id: reqId(), type: 'challenge', event_id: EVENT_ID },
      recipient, adjPubkey, relays,
    });
    if (!ch) return { ok: false, reason: 'adjudicator_unreachable' }; // sin respuesta → fail-closed
    if (!ch.ok) return { ok: false, reason: ch.reason };

    // 2) Firmar el reclamo — IDÉNTICO al canal HTTP (solo cambia el sobre).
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

    // 3) claim-request. request_id = claim.id (determinista desde el evento firmado).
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

// Rama HTTP del challenge+claim. CLAVE para la auto-degradación §4: LANZA en fallo
// de TRANSPORTE (fetch rechaza: red caída/bloqueada) → 'auto' cae a relays; DEVUELVE
// {ok:false, reason} en rechazo de NEGOCIO (already_claimed, window_closed…) → es
// una RESPUESTA legítima, no se degrada (no reintentar por otro canal un rechazo).
async function claimViaHttp({ recipient, location, destination, base }) {
  const { finalizeEvent } = await import('nostr-tools/pure');

  // 1) challenge (una respuesta HTTP, aun 4xx/5xx, es una respuesta → no degrada).
  const chRes = await fetch(`${base}/challenge`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event_id: EVENT_ID, recipient_pubkey: recipient.pubkey }),
  });
  if (!chRes.ok) return { ok: false, reason: await reasonFrom(chRes) };
  const ch = await chRes.json();

  // 2) Firmar el reclamo (idéntico a la rama relays).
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

  // 3) claim → certificado (200) o rechazo (422 con reason).
  const clRes = await fetch(`${base}/claim`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claim),
  });
  const bodyJson = await clRes.json().catch(() => ({}));
  if (!clRes.ok) return { ok: false, reason: bodyJson?.reason || bodyJson?.error || 'adjudicator_error' };
  return { ok: true, claimId: bodyJson.claim_id, nullifier: bodyJson.nullifier, certificate: bodyJson.certificate, destination };
}

// --- Identidad efímera del receptor (PROTOCOL.md §7: una por evento) ---------
export async function newRecipient() {
  if (USE_MOCK_ADJUDICATOR) {
    return { pubkey: 'npub_demo_' + Math.random().toString(36).slice(2, 10) };
  }
  const { generateSecretKey, getPublicKey } = await import('nostr-tools/pure');
  const sk = generateSecretKey();
  // sk como array de bytes → serializable en el store de Svelte.
  return { pubkey: getPublicKey(sk), sk: Array.from(sk) };
}

// --- Certificación del reclamo ----------------------------------------------
// Verifica unicidad (nullifier) + caps + anti-replay. Devuelve:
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

  // PUERTA: el authorization debe pasar la verificación m-de-n de guardianes ANTES
  // de usar nada de él. Falla EN CERRADO: si no verifica, se detiene aquí — sin
  // bypass a ADJ_URL (CENSORSHIP.md §2). De aquí salen el HTTP del adjudicador
  // nombrado y (etapa 3) su pubkey + relays para el canal Nostr.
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

  // Challenge+claim PLEGADOS en la MISMA política de auto-degradación §4 que el
  // descubrimiento (etapa 2): ahora el toggle "simular bloqueo" cubre el FLUJO
  // ENTERO. En 'auto', si HTTP está bloqueado/cae → degrada y envía por relays
  // (NIP-17). claimViaHttp LANZA solo en fallo de transporte (para que 'auto'
  // degrade); un rechazo de negocio lo DEVUELVE (no se reintenta por otro canal).
  try {
    return await tryHttpThenRelays(
      () => claimViaHttp({ recipient, location, destination, base }),
      () => claimViaRelays({ recipient, location, destination, adjPubkey, relays }),
    );
  } catch (e) {
    // 'http' puro + bloqueado lanza AuthError('http_blocked') (elección explícita,
    // sin caída); cualquier otro throw = transporte sin salida → fail-closed.
    if (!(e instanceof AuthError)) console.error('[adjudicator] certify falló:', e);
    return { ok: false, reason: 'adjudicator_unreachable' };
  }
}

// --- Liquidación: marca el nullifier GASTADO (éxito) o lo libera (fallo) ------
// PROTOCOL.md §6: el nullifier se marca gastado SOLO tras el preimage. Sin esta
// llamada, en modo real el nullifier quedaría 'reserved' y, tras caducar el
// certificado, el mismo dispositivo podría cobrar DOS veces. No es cosmético.
export async function settleClaim(ctx, { success, preimage, sats }) {
  if (USE_MOCK_ADJUDICATOR) {
    if (success) { markSpent(ctx.nullifier); recordPayment(sats); }
    return { ok: true };
  }
  try {
    // PASO A: /settlement y /dashboard siguen en la URL de arranque (ADJ_URL) a
    // propósito — este paso solo mueve /challenge y /claim al descubrimiento desde
    // el evento (y la liquidación es adyacente al pago, fuera de alcance aquí).
    // Unificarlos con adjudicatorBase() es un follow-up trivial (mismo endpoint).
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

// --- Dashboard de transparencia (normalizado) --------------------------------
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
