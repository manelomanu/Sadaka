// ============================================================================
//  Helpers Nostr: firmar como adjudicador y verificar firmas entrantes.
//  Todo evento (challenge, certificado, payment_proof) se firma con la clave
//  del adjudicador; claims y autorizaciones se verifican por su firma schnorr.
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
