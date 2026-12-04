// Sadaka's chained audit log, on top of @timestamp-bot/core.
//
// Sadaka does NOT reimplement Merkle or chaining: it uses Timestamp Bot's chained
// log (RFC 6962/9162, domain separation by prefix, .ots export).
// The only thing Sadaka adds, in ITS layer, is the recent blockhash as a public
// leaf ("ancla-blockhash") in each round: it gives the lower bound "not before
// block Y" without touching TSB's standard format (see TIMESTAMP.md §2).
//
// The rest of Sadaka imports the primitives FROM HERE, not from the TSB package
// directly: if the package's name or shape changes tomorrow, a single place
// is touched.
import {
  cerrarRonda,
  anadirRonda,
  pruebaInclusion,
  verificarInclusion,
  pruebaNoInclusion,
  verificarNoInclusion,
  verificarCompletitud,
  pruebaConsistencia,
  verificarConsistencia,
  hashHoja,
  generarSal,
} from '@timestamp-bot/core';

const HEX32 = /^[0-9a-f]{64}$/;

export const TIPO_ANCLA_BLOCKHASH = 'ancla-blockhash';

/** Normalizes and validates a Bitcoin blockhash (32 bytes = 64 hex). */
export function normalizarBlockhash(blockhash) {
  const bh = String(blockhash).trim().toLowerCase();
  if (!HEX32.test(bh)) {
    throw new Error('blockhash inválido: se esperan 64 caracteres hex (32 bytes)');
  }
  return bh;
}

/**
 * Returns the round's items with the recent blockhash added as a public
 * leaf. The leaf goes unsalted (the blockhash is already public).
 */
export function itemsConAncla(items, blockhash) {
  return [...items, { tipo: TIPO_ANCLA_BLOCKHASH, hash: normalizarBlockhash(blockhash) }];
}

/**
 * Closes a Sadaka audit round: it injects the ancla-blockhash leaf and
 * delegates the Merkle and the root to Timestamp Bot's core. Returns core's
 * RondaCerrada: { hojas, nHojas, raizRonda }.
 */
export function cerrarRondaSadaka(items, blockhash) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('la ronda necesita al menos un ítem además del ancla');
  }
  return cerrarRonda(itemsConAncla(items, blockhash));
}

// Re-export of the TSB primitives the rest of Sadaka uses.
export {
  anadirRonda,
  pruebaInclusion,
  verificarInclusion,
  pruebaNoInclusion,
  verificarNoInclusion,
  verificarCompletitud,
  pruebaConsistencia,
  verificarConsistencia,
  hashHoja,
  generarSal,
};
