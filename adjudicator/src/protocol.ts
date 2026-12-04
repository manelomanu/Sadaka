// ============================================================================
//  Sadaka protocol — shared constants and helpers (see PROTOCOL.md §2, §5, §6).
//  Defines the Nostr event types, the canonical serialization (to compare
//  m-of-n signatures deterministically) and the nullifier computation.
// ============================================================================
import { createHash, randomBytes } from 'node:crypto';

// Nostr event kinds. PROVISIONAL: PROTOCOL.md §8 leaves them "to be assigned".
// Chosen in reasonable ranges (31xxx = parameterized replaceable with `d`;
// 21xxx = ephemeral; 11xx = regular). Document as a draft, not as a final NIP.
export const KIND = {
  EVENT_AUTHORIZATION: 31111, // Guardians (m-of-n), d = event_id
  CHALLENGE: 21111,           // Adjudicator → recipient (ephemeral)
  CLAIM: 1111,                // Recipient (signed with an ephemeral key)
  CLAIM_CERTIFICATE: 31112,   // Adjudicator
  PAYMENT_PROOF: 1113,        // Adjudicator (preimage → dashboard)
  CLAIM_REJECTED: 1114,       // Adjudicator (minimized reason)
  EVENT_REVOCATION: 31113,    // Guardians (m-of-n), pauses/cancels
} as const;

// Claim state vocabulary (PROTOCOL.md §6). Do NOT confuse with the state of
// the nullifier row ('reserved' | 'spent'), which is an internal detail.
export type ClaimState = 'pendiente' | 'pagado' | 'fallido';

// Canonical serialization: keys sorted recursively. It lets us check that
// m guardians signed EXACTLY the same content, not just "something".
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

// Nullifier = hash(device anchor, event_id) (PROTOCOL.md §6). It is ALWAYS
// computed on the adjudicator from the SIGNED anchor; a nullifier sent by the
// client is never trusted (it would be forgeable).
export function nullifierOf(deviceAnchor: string, eventId: string): string {
  return createHash('sha256').update(deviceAnchor + '|' + eventId).digest('hex');
}

export function newNonce(): string {
  return randomBytes(32).toString('hex');
}
