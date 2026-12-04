// ============================================================================
//  Protocolo Sadaka — constantes y helpers compartidos (ver PROTOCOL.md §2, §5, §6).
//  Define los tipos de evento Nostr, la serialización canónica (para comparar
//  firmas m-de-n de forma determinista) y el cálculo del nullifier.
// ============================================================================
import { createHash, randomBytes } from 'node:crypto';

// Kinds de evento Nostr. PROVISIONALES: PROTOCOL.md §8 los deja "por asignar".
// Elegidos en rangos razonables (31xxx = parameterized replaceable con `d`;
// 21xxx = efímero; 11xx = regular). Documentar como borrador, no como NIP final.
export const KIND = {
  EVENT_AUTHORIZATION: 31111, // Guardianes (m-de-n), d = event_id
  CHALLENGE: 21111,           // Adjudicador → receptor (efímero)
  CLAIM: 1111,                // Receptor (firmado con clave efímera)
  CLAIM_CERTIFICATE: 31112,   // Adjudicador
  PAYMENT_PROOF: 1113,        // Adjudicador (preimage → dashboard)
  CLAIM_REJECTED: 1114,       // Adjudicador (motivo minimizado)
  EVENT_REVOCATION: 31113,    // Guardianes (m-de-n), pausa/cancela
} as const;

// Vocabulario de estado del reclamo (PROTOCOL.md §6). NO confundir con el estado
// de la fila de nullifier ('reserved' | 'spent'), que es un detalle interno.
export type ClaimState = 'pendiente' | 'pagado' | 'fallido';

// Serialización canónica: claves ordenadas recursivamente. Permite comparar que
// m guardianes firmaron EXACTAMENTE el mismo contenido, no solo "algo".
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

// Nullifier = hash(ancla de dispositivo, event_id) (PROTOCOL.md §6). Se calcula
// SIEMPRE en el adjudicador a partir del ancla FIRMADA; nunca se confía en un
// nullifier enviado por el cliente (sería forjable).
export function nullifierOf(deviceAnchor: string, eventId: string): string {
  return createHash('sha256').update(deviceAnchor + '|' + eventId).digest('hex');
}

export function newNonce(): string {
  return randomBytes(32).toString('hex');
}
