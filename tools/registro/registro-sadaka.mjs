// Registro de auditoría encadenado de Sadaka, sobre @timestamp-bot/core.
//
// Sadaka NO reimplementa Merkle ni encadenado: usa el registro encadenado de
// Timestamp Bot (RFC 6962/9162, separación de dominios por prefijo, export .ots).
// Lo único que añade Sadaka, en SU capa, es el blockhash reciente como hoja
// pública ("ancla-blockhash") en cada ronda: da la cota inferior "no antes del
// bloque Y" sin tocar el formato estándar de TSB (decisión #42 de TIMESTAMP.md).
//
// Todo el resto de Sadaka importa las primitivas DESDE AQUÍ, no desde el paquete
// de TSB directamente: si mañana cambia el nombre o la forma del paquete, se
// toca un solo sitio.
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

/** Normaliza y valida un blockhash de Bitcoin (32 bytes = 64 hex). */
export function normalizarBlockhash(blockhash) {
  const bh = String(blockhash).trim().toLowerCase();
  if (!HEX32.test(bh)) {
    throw new Error('blockhash inválido: se esperan 64 caracteres hex (32 bytes)');
  }
  return bh;
}

/**
 * Devuelve los ítems de la ronda con el blockhash reciente añadido como hoja
 * pública. La hoja va sin sal (el blockhash ya es público).
 */
export function itemsConAncla(items, blockhash) {
  return [...items, { tipo: TIPO_ANCLA_BLOCKHASH, hash: normalizarBlockhash(blockhash) }];
}

/**
 * Cierra una ronda de auditoría de Sadaka: inyecta la hoja ancla-blockhash y
 * delega el Merkle y la raíz en el core de Timestamp Bot. Devuelve la
 * RondaCerrada de core: { hojas, nHojas, raizRonda }.
 */
export function cerrarRondaSadaka(items, blockhash) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('la ronda necesita al menos un ítem además del ancla');
  }
  return cerrarRonda(itemsConAncla(items, blockhash));
}

// Re-export de las primitivas de TSB que usa el resto de Sadaka.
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
