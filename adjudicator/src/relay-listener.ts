// ============================================================================
//  Listener del RECLAMO por relays Nostr — PASO C, etapa 3 (CENSORSHIP.md §3.1).
//
//  Convierte el endpoint HTTP más bloqueable (/challenge + /claim) en una PUBKEY
//  que escucha en relays: el adjudicador se suscribe a gift-wraps NIP-17 (kind
//  1059) dirigidos a ÉL (#p = ADJ_PK), los desenvuelve con ADJ_SK, despacha a la
//  MISMA lógica transporte-agnóstica (issueChallenge / certifyClaim) y devuelve la
//  respuesta envuelta a la pubkey EFÍMERA del cliente. Con esto, el toggle "simular
//  bloqueo" del demo cubre el FLUJO ENTERO (descubrimiento + challenge + claim).
//
//  HALLAZGOS DEL SPIKE reutilizados (tools/spike-giftwrap-roundtrip.mjs):
//   - NO filtrar por `since`: NIP-59 aleatoriza created_at al pasado → un since=now
//     pierde el evento. Suscribimos ancho por #p + kind.
//   - SEEN-SET por id de gift-wrap: el relay re-entrega los mismos sobres en cada
//     REQ/EOSE/reconexión → sin dedup se reprocesaría (idempotencia honesta abajo).
//   - CORRELACIÓN por request_id dentro del rumor + rumor.pubkey (el REMITENTE,
//     autenticado por el sello NIP-59: unwrapEvent exige seal.pubkey === rumor.pubkey).
//
//  La IDEMPOTENCIA real NO se reimplementa aquí: issueChallenge/certifyClaim ya
//  queman el nonce y reservan el nullifier en SQLite; un reintento devuelve
//  already_pending / nonce_replayed SIN doble gasto. El listener solo SERIALIZA esa
//  respuesta a {ok, reason} (sin códigos HTTP) y evita re-procesar el MISMO sobre.
// ============================================================================
import { wrapEvent, unwrapEvent } from 'nostr-tools/nip17';
import type { SimplePool } from 'nostr-tools/pool';
import type { Event } from './nostr';
import { HttpError, RejectedError } from './adjudicator';

const KIND_GIFT_WRAP = 1059; // NIP-59

// Dependencias inyectadas → handleRequestRumor es PURA y testeable sin red/DB.
export interface Dispatchers {
  issueChallenge: (eventId: string, recipientPubkey: string) => Event;
  certifyClaim: (claimEv: Event) => { certificate: Event; claim_id: string; nullifier: string; state: string };
}

// Respuesta serializada SIN códigos HTTP (el canal relays no los tiene). El cliente
// correla por request_id y distingue ok:true de {ok:false, reason}.
export type Response =
  | { request_id: string; ok: true; type: 'challenge'; nonce: string; expiresAt: number }
  | { request_id: string; ok: true; type: 'claim'; claim_id: string; nullifier: string; certificate: Event }
  | { request_id: string; ok: false; reason: string };

// Mapea los errores tipados del núcleo a un `reason` plano (lo que el cliente
// mostraría). RejectedError → reason de negocio; HttpError → su code.
function reasonOf(e: unknown): string {
  if (e instanceof RejectedError) return e.reason;
  if (e instanceof HttpError) return e.code;
  return 'internal';
}

// --- DISPATCH PURO -----------------------------------------------------------
// Recibe el rumor YA desenvuelto (su `pubkey` es el remitente autenticado por el
// sello) y devuelve la respuesta a enviar, o null si el rumor no es enrutable
// (sin request_id / tipo desconocido → nada que responder). NO toca la red.
export function handleRequestRumor(
  rumor: { pubkey: string; content: string },
  deps: Dispatchers
): Response | null {
  let body: any;
  try { body = JSON.parse(rumor.content); } catch { return null; }
  const requestId: unknown = body?.request_id;
  if (typeof requestId !== 'string' || !requestId) return null; // sin correlación → no responder

  // recipient_pubkey = el REMITENTE autenticado por el sello (no un campo forjable
  // del cuerpo). issueChallenge valida que sea hex de 64.
  if (body.type === 'challenge') {
    try {
      const ch = deps.issueChallenge(body.event_id, rumor.pubkey);
      const content = JSON.parse(ch.content);
      return { request_id: requestId, ok: true, type: 'challenge', nonce: content.nonce, expiresAt: content.expiresAt };
    } catch (e) {
      return { request_id: requestId, ok: false, reason: reasonOf(e) };
    }
  }

  if (body.type === 'claim') {
    // El claim FIRMADO (kind 1111) viaja idéntico al de HTTP; solo cambió el sobre.
    // certifyClaim verifica su firma y que recipient_pubkey === claim.pubkey.
    try {
      const out = deps.certifyClaim(body.claim as Event);
      return { request_id: requestId, ok: true, type: 'claim', claim_id: out.claim_id, nullifier: out.nullifier, certificate: out.certificate };
    } catch (e) {
      return { request_id: requestId, ok: false, reason: reasonOf(e) };
    }
  }

  return null; // tipo desconocido
}

// --- WIRING (suscripción de larga vida + seen-set + ciclo de vida) -----------
export interface ListenerHandle { close: () => void; }

export function startRelayListener(opts: {
  pool: SimplePool;
  relays: string[];
  adjSk: Uint8Array;
  adjPk: string;
  deps: Dispatchers;
  log?: (msg: string) => void;
}): ListenerHandle {
  const { pool, relays, adjSk, adjPk, deps } = opts;
  const log = opts.log || ((m: string) => console.log(m));
  // ids de gift-wrap ya procesados (anti-reproceso). En memoria → dedup DENTRO de una
  // ejecución; tras reiniciar, los públicos re-sirven los viejos (NIP-59 no deja
  // filtrar por since). Seguro por idempotencia del núcleo; producción: persistirlo o
  // acotar por ventana temporal (ver config.ts LISTEN_RELAYS).
  const seen = new Set<string>();

  // SIN `since` (ver cabecera). Ancho por #p = adjPk + kind 1059.
  const sub = pool.subscribeMany(relays, { kinds: [KIND_GIFT_WRAP], '#p': [adjPk] }, {
    onevent(wrap: Event) {
      if (seen.has(wrap.id)) return; // mismo sobre re-entregado → ignorar
      seen.add(wrap.id);
      let rumor: { pubkey: string; content: string };
      try { rumor = unwrapEvent(wrap, adjSk); } catch { return; } // sobre ajeno/corrupto
      const resp = handleRequestRumor(rumor, deps);
      if (!resp) return;
      try {
        const out = wrapEvent(adjSk, { publicKey: rumor.pubkey }, JSON.stringify(resp));
        pool.publish(relays, out);
        log(`[relay-listener] ${resp.ok ? 'ok' : 'reject:' + resp.reason} → ${rumor.pubkey.slice(0, 10)}… (req ${resp.request_id.slice(0, 8)})`);
      } catch (e) {
        log(`[relay-listener] fallo publicando respuesta: ${(e as Error)?.message || e}`);
      }
    },
    oneose() { /* fin del backlog; seguimos vivos para EVENTs en tiempo real */ },
  });

  log(`[relay-listener] escuchando gift-wraps (kind ${KIND_GIFT_WRAP}, #p=${adjPk.slice(0, 10)}…) en: ${relays.join(', ')}`);
  return { close: () => { try { sub.close(); } catch { /* noop */ } } };
}
