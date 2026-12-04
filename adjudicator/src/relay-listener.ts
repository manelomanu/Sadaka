// ============================================================================
//  CLAIM listener over Nostr relays — STEP C, stage 3 (CENSORSHIP.md §3.1).
//
//  Turns the most blockable HTTP endpoint (/challenge + /claim) into a PUBKEY
//  that listens on relays: the adjudicator subscribes to NIP-17 gift-wraps (kind
//  1059) addressed to IT (#p = ADJ_PK), unwraps them with ADJ_SK, dispatches to the
//  SAME transport-agnostic logic (issueChallenge / certifyClaim) and returns the
//  reply wrapped to the client's EPHEMERAL pubkey. With this, the demo's "simulate
//  blocking" toggle covers the WHOLE FLOW (discovery + challenge + claim).
//
//  SPIKE FINDINGS reused (tools/spike-giftwrap-roundtrip.mjs):
//   - Do NOT filter by `since`: NIP-59 randomizes created_at into the past → a since=now
//     misses the event. We subscribe wide by #p + kind.
//   - SEEN-SET by gift-wrap id: the relay re-delivers the same envelopes on every
//     REQ/EOSE/reconnect → without dedup it would reprocess (honest idempotence below).
//   - CORRELATION by request_id inside the rumor + rumor.pubkey (the SENDER,
//     authenticated by the NIP-59 seal: unwrapEvent requires seal.pubkey === rumor.pubkey).
//
//  The real IDEMPOTENCE is NOT reimplemented here: issueChallenge/certifyClaim already
//  burn the nonce and reserve the nullifier in SQLite; a retry returns
//  already_pending / nonce_replayed with NO double spend. The listener only SERIALIZES
//  that reply to {ok, reason} (no HTTP codes) and avoids re-processing the SAME envelope.
// ============================================================================
import { wrapEvent, unwrapEvent } from 'nostr-tools/nip17';
import type { SimplePool } from 'nostr-tools/pool';
import type { Event } from './nostr';
import { HttpError, RejectedError } from './adjudicator';

const KIND_GIFT_WRAP = 1059; // NIP-59

// Injected dependencies → handleRequestRumor is PURE and testable without network/DB.
export interface Dispatchers {
  issueChallenge: (eventId: string, recipientPubkey: string) => Event;
  certifyClaim: (claimEv: Event) => { certificate: Event; claim_id: string; nullifier: string; state: string };
}

// Reply serialized WITHOUT HTTP codes (the relay channel has none). The client
// correlates by request_id and tells ok:true from {ok:false, reason}.
export type Response =
  | { request_id: string; ok: true; type: 'challenge'; nonce: string; expiresAt: number }
  | { request_id: string; ok: true; type: 'claim'; claim_id: string; nullifier: string; certificate: Event }
  | { request_id: string; ok: false; reason: string };

// Maps the core's typed errors to a plain `reason` (what the client would
// show). RejectedError → business reason; HttpError → its code.
function reasonOf(e: unknown): string {
  if (e instanceof RejectedError) return e.reason;
  if (e instanceof HttpError) return e.code;
  return 'internal';
}

// --- PURE DISPATCH -----------------------------------------------------------
// Receives the ALREADY unwrapped rumor (its `pubkey` is the sender authenticated by
// the seal) and returns the reply to send, or null if the rumor is not routable
// (no request_id / unknown type → nothing to answer). It does NOT touch the network.
export function handleRequestRumor(
  rumor: { pubkey: string; content: string },
  deps: Dispatchers
): Response | null {
  let body: any;
  try { body = JSON.parse(rumor.content); } catch { return null; }
  const requestId: unknown = body?.request_id;
  if (typeof requestId !== 'string' || !requestId) return null; // no correlation → do not answer

  // recipient_pubkey = the SENDER authenticated by the seal (not a forgeable field
  // of the body). issueChallenge validates that it is 64-char hex.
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
    // The SIGNED claim (kind 1111) travels identical to the HTTP one; only the envelope changed.
    // certifyClaim verifies its signature and that recipient_pubkey === claim.pubkey.
    try {
      const out = deps.certifyClaim(body.claim as Event);
      return { request_id: requestId, ok: true, type: 'claim', claim_id: out.claim_id, nullifier: out.nullifier, certificate: out.certificate };
    } catch (e) {
      return { request_id: requestId, ok: false, reason: reasonOf(e) };
    }
  }

  return null; // unknown type
}

// --- WIRING (long-lived subscription + seen-set + lifecycle) -----------------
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
  // gift-wrap ids already processed (anti-reprocessing). In memory → dedup WITHIN one
  // run; after a restart, public relays re-serve the old ones (NIP-59 does not allow
  // filtering by since). Safe by the core's idempotence; production: persist it or
  // bound it by a time window (see config.ts LISTEN_RELAYS).
  const seen = new Set<string>();

  // NO `since` (see header). Wide by #p = adjPk + kind 1059.
  const sub = pool.subscribeMany(relays, { kinds: [KIND_GIFT_WRAP], '#p': [adjPk] }, {
    onevent(wrap: Event) {
      if (seen.has(wrap.id)) return; // same envelope re-delivered → ignore
      seen.add(wrap.id);
      let rumor: { pubkey: string; content: string };
      try { rumor = unwrapEvent(wrap, adjSk); } catch { return; } // foreign/corrupt envelope
      const resp = handleRequestRumor(rumor, deps);
      if (!resp) return;
      try {
        const out = wrapEvent(adjSk, { publicKey: rumor.pubkey }, JSON.stringify(resp));
        pool.publish(relays, out);
        log(`[relay-listener] ${resp.ok ? 'ok' : 'reject:' + resp.reason} → ${rumor.pubkey.slice(0, 10)}… (req ${resp.request_id.slice(0, 8)})`);
      } catch (e) {
        log(`[relay-listener] failed to publish reply: ${(e as Error)?.message || e}`);
      }
    },
    oneose() { /* end of the backlog; we stay alive for real-time EVENTs */ },
  });

  log(`[relay-listener] listening for gift-wraps (kind ${KIND_GIFT_WRAP}, #p=${adjPk.slice(0, 10)}…) on: ${relays.join(', ')}`);
  return { close: () => { try { sub.close(); } catch { /* noop */ } } };
}
