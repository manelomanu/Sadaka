// ============================================================================
//  Nostr helpers: sign as the adjudicator and verify incoming signatures.
//  Every event (challenge, certificate, payment_proof) is signed with the
//  adjudicator's key; claims and authorizations are verified by their schnorr signature.
// ============================================================================
import { finalizeEvent, verifyEvent, type Event, type EventTemplate } from 'nostr-tools/pure';
import { ADJ_SK } from './config';

export type { Event, EventTemplate };

export function signAsAdjudicator(tmpl: EventTemplate): Event {
  return finalizeEvent(tmpl, ADJ_SK);
}

export function verify(ev: Event): boolean {
  try {
    return verifyEvent(ev);
  } catch {
    return false;
  }
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}
