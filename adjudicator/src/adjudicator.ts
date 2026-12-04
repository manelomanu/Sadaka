// ============================================================================
//  Núcleo del adjudicador. Implementa PROTOCOL.md §5 (challenge-response
//  anti-replay) y §6 (máquina de estados del reclamo + nullifiers).
//
//  INVARIANTES CLAVE (no romper):
//   1. Todo lo que el adjudicador confía viaja DENTRO del claim FIRMADO: nonce,
//      device_anchor, destino, liveness, ubicación, event_id, pubkey efímera.
//      Nada de eso llega como campo suelto sin firma (si no, es forjable).
//   2. El nullifier se calcula AQUÍ desde el device_anchor firmado. Se RESERVA
//      al certificar (bloquea doble-reclamo en paralelo) y se marca GASTADO solo
//      al recibir el preimage. Si el pago falla o el certificado caduca sin
//      liquidarse, la reserva se libera → el reclamo es reintentable.
//   3. Los caps (presupuesto, celda) cuentan reclamos 'pendiente' + 'pagado'.
//      La caducidad de la reserva (TTL) es lo que mantiene esa cuenta honesta.
//
//  Este servicio construye la CERTIFICACIÓN; NO paga. En el modelo no-custodial
//  (v1) el pago Lightning ocurre en el CLIENTE vía NWC (PWA: payViaNWC) y la PWA
//  reporta el preimage a /settlement para marcar el nullifier GASTADO. El
//  "adjudicador-que-paga" (PROTOCOL.md §4) queda parado a propósito. En el demo
//  sin NWC, /settlement acepta un preimage simulado para ejercitar la máquina de
//  estados de punta a punta.
// ============================================================================
import { db } from './db';
import { KIND, stableStringify, nullifierOf, newNonce, type ClaimState } from './protocol';
import { signAsAdjudicator, verify, nowSec, type Event } from './nostr';
import { guardianSet, GUARDIAN_THRESHOLD, CHALLENGE_TTL_MS, CERT_TTL_MS } from './config';

// --- Errores tipados ---------------------------------------------------------
export class HttpError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
export class RejectedError extends Error {
  constructor(public reason: string) { super(reason); } // → HTTP 422 claim_rejected
}
const httpErr = (s: number, c: string) => new HttpError(s, c);
const reject = (r: string) => new RejectedError(r);

export interface AuthContent {
  event_id: string;
  name: Record<string, string>;
  geofence: unknown;
  window: { opensAt: number; closesAt: number };
  capFiatUsd: number;
  maxClaimsPerCell: number;
  budgetFiatUsd: number;
  adjudicators: string[];
  // Descriptor del adjudicador nombrado por los guardianes (CENSORSHIP.md §3.3).
  // Opcional: un evento sembrado por una versión anterior puede no traerlo → el
  // cliente degrada a su URL de arranque (no se rompe nada). `relays` inerte en PASO A.
  adjudicator?: { pubkey: string; http: string; relays: string[] };
}

// --- Autorización de evento (m-de-n de guardianes) ---------------------------
// Verifica que m guardianes del conjunto configurado firmaron EXACTAMENTE el
// mismo contenido, y lo almacena canónicamente.
export function ingestAuthorization(events: Event[]): { event_id: string } {
  if (!Array.isArray(events) || events.length === 0) throw httpErr(400, 'no_events');
  const guardians = new Set(guardianSet());
  if (guardians.size === 0) throw httpErr(500, 'no_guardians_configured');

  const signers = new Set<string>();
  let canonical: string | null = null;
  for (const ev of events) {
    if (ev.kind !== KIND.EVENT_AUTHORIZATION) throw httpErr(400, 'bad_kind');
    if (!verify(ev)) throw httpErr(400, 'bad_signature');
    if (!guardians.has(ev.pubkey)) throw httpErr(400, 'not_a_guardian');
    let parsed: unknown;
    try { parsed = JSON.parse(ev.content); } catch { throw httpErr(400, 'bad_content'); }
    const c = stableStringify(parsed);
    if (canonical === null) canonical = c;
    else if (c !== canonical) throw httpErr(400, 'content_mismatch'); // firmaron cosas distintas
    signers.add(ev.pubkey);
  }
  if (signers.size < GUARDIAN_THRESHOLD) throw httpErr(400, 'threshold_not_met');

  const auth = JSON.parse(canonical!) as AuthContent;
  // Persistimos TAMBIÉN los eventos de guardianes firmados (verbatim) para que el
  // cliente pueda verificar las firmas m-de-n por sí mismo (no solo nosotros aquí).
  db.prepare(
    `INSERT INTO events(event_id, auth_json, auth_events, revoked, created_at) VALUES(?,?,?,0,?)
     ON CONFLICT(event_id) DO UPDATE SET auth_json=excluded.auth_json, auth_events=excluded.auth_events`
  ).run(auth.event_id, canonical, JSON.stringify(events), Date.now());
  return { event_id: auth.event_id };
}

export function getAuth(
  eventId: string
): { auth: AuthContent; authEvents: Event[]; revoked: boolean } | null {
  const row = db.prepare('SELECT auth_json, auth_events, revoked FROM events WHERE event_id=?').get(eventId) as
    | { auth_json: string; auth_events: string | null; revoked: number }
    | undefined;
  if (!row) return null;
  return {
    auth: JSON.parse(row.auth_json) as AuthContent,
    // Eventos firmados de guardianes (vacío si el evento se sembró con una versión
    // anterior a la migración → el cliente lo tratará como no verificable).
    authEvents: row.auth_events ? (JSON.parse(row.auth_events) as Event[]) : [],
    revoked: !!row.revoked,
  };
}

// --- Revocación de evento (m-de-n) -------------------------------------------
export function ingestRevocation(events: Event[]): { event_id: string; revoked: true } {
  if (!Array.isArray(events) || events.length === 0) throw httpErr(400, 'no_events');
  const guardians = new Set(guardianSet());
  const signers = new Set<string>();
  let canonical: string | null = null;
  let eventId: string | null = null;
  for (const ev of events) {
    if (ev.kind !== KIND.EVENT_REVOCATION) throw httpErr(400, 'bad_kind');
    if (!verify(ev)) throw httpErr(400, 'bad_signature');
    if (!guardians.has(ev.pubkey)) throw httpErr(400, 'not_a_guardian');
    const parsed = JSON.parse(ev.content) as { event_id: string };
    const c = stableStringify(parsed);
    if (canonical === null) { canonical = c; eventId = parsed.event_id; }
    else if (c !== canonical) throw httpErr(400, 'content_mismatch');
    signers.add(ev.pubkey);
  }
  if (signers.size < GUARDIAN_THRESHOLD) throw httpErr(400, 'threshold_not_met');
  const r = db.prepare('UPDATE events SET revoked=1 WHERE event_id=?').run(eventId!);
  if (r.changes === 0) throw httpErr(404, 'unknown_event');
  return { event_id: eventId!, revoked: true };
}

// --- Challenge (PROTOCOL.md §5) ----------------------------------------------
export function issueChallenge(eventId: string, recipientPubkey: string): Event {
  if (!eventId) throw httpErr(400, 'missing_event_id');
  if (!/^[0-9a-f]{64}$/i.test(recipientPubkey || '')) throw httpErr(400, 'bad_recipient_pubkey');
  const found = getAuth(eventId);
  if (!found) throw httpErr(404, 'unknown_event');
  if (found.revoked) throw httpErr(409, 'event_revoked');
  const now = Date.now();
  if (now < found.auth.window.opensAt || now > found.auth.window.closesAt) throw httpErr(409, 'window_closed');

  const nonce = newNonce();
  const expires = now + CHALLENGE_TTL_MS;
  db.prepare(
    'INSERT INTO challenges(nonce, event_id, recipient_pubkey, issued_at, expires_at, used) VALUES(?,?,?,?,?,0)'
  ).run(nonce, eventId, recipientPubkey, now, expires);

  return signAsAdjudicator({
    kind: KIND.CHALLENGE,
    created_at: nowSec(),
    tags: [['e_ref', eventId], ['p', recipientPubkey]],
    content: JSON.stringify({
      type: 'challenge', event_id: eventId, recipient_pubkey: recipientPubkey,
      nonce, issuedAt: now, expiresAt: expires,
    }),
  });
}

// Libera reservas de nullifier cuyo certificado caducó sin liquidarse → el
// reclamo pasa a 'fallido' (reintentable) y el nullifier queda libre.
function releaseExpired(): void {
  const now = Date.now();
  const rows = db.prepare(
    "SELECT nullifier, claim_id FROM nullifiers WHERE state='reserved' AND expires_at<=?"
  ).all(now) as { nullifier: string; claim_id: string }[];
  if (rows.length === 0) return;
  db.transaction(() => {
    for (const r of rows) {
      db.prepare("UPDATE claims SET state='fallido' WHERE claim_id=? AND state='pendiente'").run(r.claim_id);
      db.prepare('DELETE FROM nullifiers WHERE nullifier=?').run(r.nullifier);
    }
  })();
}

// --- Certificación del reclamo (PROTOCOL.md §5 + §6) -------------------------
export function certifyClaim(claimEv: Event): {
  certificate: Event; claim_id: string; nullifier: string; state: ClaimState;
} {
  if (!claimEv || typeof claimEv !== 'object') throw reject('bad_claim');
  if (claimEv.kind !== KIND.CLAIM) throw reject('bad_kind');
  if (!verify(claimEv)) throw reject('bad_signature');

  let c: any;
  try { c = JSON.parse(claimEv.content); } catch { throw reject('bad_content'); }
  // La clave que firma el evento ES la pubkey efímera del receptor.
  if (c.recipient_pubkey !== claimEv.pubkey) throw reject('pubkey_mismatch');

  const found = getAuth(c.event_id);
  if (!found) throw reject('unknown_event');
  if (found.revoked) throw reject('event_revoked');
  const auth = found.auth;
  const now = Date.now();
  if (now < auth.window.opensAt || now > auth.window.closesAt) throw reject('window_closed');

  releaseExpired();

  // Todo lo siguiente en una transacción: el nonce se quema (anti-replay) solo si
  // el reclamo certifica; si algo falla, el rollback deja el nonce reutilizable.
  return db.transaction(() => {
    const ch = db.prepare('SELECT * FROM challenges WHERE nonce=?').get(c.nonce) as any;
    if (!ch) throw reject('unknown_nonce');
    if (ch.event_id !== c.event_id) throw reject('nonce_event_mismatch');
    if (ch.recipient_pubkey !== claimEv.pubkey) throw reject('nonce_recipient_mismatch');
    if (ch.used) throw reject('nonce_replayed');
    if (now > ch.expires_at) throw reject('nonce_expired');

    if (c.liveness !== true) throw reject('liveness_failed');
    const loc = c.location;
    if (!loc || loc.insideGeofence !== true || !loc.coarseCell) throw reject('outside_geofence');
    if (typeof c.destination !== 'string' || !c.destination) throw reject('no_destination');
    if (typeof c.device_anchor !== 'string' || !c.device_anchor) throw reject('no_device_anchor');

    // Nullifier calculado AQUÍ desde el ancla firmada (nunca enviado por cliente).
    const nullifier = nullifierOf(c.device_anchor, c.event_id);
    const nf = db.prepare('SELECT state FROM nullifiers WHERE nullifier=?').get(nullifier) as
      | { state: string } | undefined;
    if (nf?.state === 'spent') throw reject('already_claimed');
    if (nf?.state === 'reserved') throw reject('already_pending');

    // Caps: por reclamo (plano) acotado por presupuesto total y por celda.
    const used = (db.prepare(
      "SELECT COALESCE(SUM(amount_fiat_usd),0) s FROM claims WHERE event_id=? AND state IN ('pendiente','pagado')"
    ).get(c.event_id) as { s: number }).s;
    if (used + auth.capFiatUsd > auth.budgetFiatUsd) throw reject('budget_exhausted');

    const cellCount = (db.prepare(
      "SELECT COUNT(*) n FROM claims WHERE event_id=? AND coarse_cell=? AND state IN ('pendiente','pagado')"
    ).get(c.event_id, loc.coarseCell) as { n: number }).n;
    if (cellCount + 1 > auth.maxClaimsPerCell) throw reject('cell_cap_reached');

    // Quemar el nonce (anti-replay) y reservar el nullifier (NO gastado todavía).
    db.prepare('UPDATE challenges SET used=1 WHERE nonce=?').run(c.nonce);
    const claimId = claimEv.id;
    const certExpires = now + CERT_TTL_MS;
    db.prepare(
      `INSERT INTO claims(claim_id, event_id, nullifier, destination, amount_fiat_usd, coarse_cell, state, created_at, cert_expires_at)
       VALUES(?,?,?,?,?,?,'pendiente',?,?)`
    ).run(claimId, c.event_id, nullifier, c.destination, auth.capFiatUsd, loc.coarseCell, now, certExpires);
    db.prepare(
      "INSERT INTO nullifiers(nullifier, event_id, state, claim_id, reserved_at, expires_at) VALUES(?,?,'reserved',?,?,?)"
    ).run(nullifier, c.event_id, claimId, now, certExpires);

    const certificate = signAsAdjudicator({
      kind: KIND.CLAIM_CERTIFICATE,
      created_at: nowSec(),
      tags: [['e_ref', c.event_id], ['claim', claimId]],
      content: JSON.stringify({
        type: 'claim_certificate', event_id: c.event_id, claim_id: claimId, nullifier,
        amountFiatUsd: auth.capFiatUsd, destination: c.destination,
        issuedAt: now, expiresAt: certExpires,
      }),
    });
    return { certificate, claim_id: claimId, nullifier, state: 'pendiente' as ClaimState };
  })();
}

// --- Liquidación (confirma o libera el pago; PROTOCOL.md §6) ------------------
export function settle(
  claimId: string, result: 'success' | 'failure', preimage?: string, sats?: number
): { state: ClaimState; payment_proof?: Event } {
  if (!claimId) throw httpErr(400, 'missing_claim_id');
  const claim = db.prepare('SELECT * FROM claims WHERE claim_id=?').get(claimId) as any;
  if (!claim) throw httpErr(404, 'unknown_claim');
  if (claim.state !== 'pendiente') throw httpErr(409, `claim_not_pending:${claim.state}`);
  const now = Date.now();

  if (result === 'success') {
    if (!preimage) throw httpErr(400, 'missing_preimage');
    db.transaction(() => {
      db.prepare("UPDATE claims SET state='pagado', preimage=?, sats=?, settled_at=? WHERE claim_id=?")
        .run(preimage, sats ?? null, now, claimId);
      // Ahora SÍ: nullifier gastado (pago Lightning confirmado).
      db.prepare("UPDATE nullifiers SET state='spent', spent_at=? WHERE nullifier=?").run(now, claim.nullifier);
    })();
    const payment_proof = signAsAdjudicator({
      kind: KIND.PAYMENT_PROOF,
      created_at: nowSec(),
      tags: [['e_ref', claim.event_id], ['claim', claimId]],
      content: JSON.stringify({
        type: 'payment_proof', event_id: claim.event_id, claim_id: claimId,
        nullifier: claim.nullifier, preimage, sats: sats ?? null, paidAt: now,
      }),
    });
    return { state: 'pagado', payment_proof };
  }

  // Fallo: liberar el nullifier → reclamo reintentable (no quemar a la víctima).
  db.transaction(() => {
    db.prepare("UPDATE claims SET state='fallido' WHERE claim_id=?").run(claimId);
    db.prepare('DELETE FROM nullifiers WHERE nullifier=?').run(claim.nullifier);
  })();
  return { state: 'fallido' };
}

// --- Dashboard de transparencia (derivado de reclamos pagados) ---------------
export function dashboard(eventId: string) {
  const found = getAuth(eventId);
  if (!found) throw httpErr(404, 'unknown_event');
  const paid = db.prepare(
    "SELECT COUNT(*) c, COALESCE(SUM(sats),0) s, COALESCE(SUM(amount_fiat_usd),0) u FROM claims WHERE event_id=? AND state='pagado'"
  ).get(eventId) as { c: number; s: number; u: number };
  const pending = db.prepare(
    "SELECT COUNT(*) c FROM claims WHERE event_id=? AND state='pendiente'"
  ).get(eventId) as { c: number };
  return {
    event_id: eventId,
    budgetFiatUsd: found.auth.budgetFiatUsd,
    paidClaims: paid.c,
    paidSats: paid.s,
    paidUsd: paid.u,
    pendingClaims: pending.c,
    remainingUsd: found.auth.budgetFiatUsd - paid.u,
  };
}
