// La cabecera de un bloque de Bitcoin, comprobada SIN preguntar a nadie.
//
// Por qué existe esto (auditoría, M5). El reto deriva sus gestos del hash de un
// bloque reciente: eso es lo que impide prepararlos de antemano. Pero el registro
// solo llevaba el HASH, así que para saber que ese bloque existe de verdad, y
// cuándo se minó, el donante tenía que preguntárselo a un explorador de bloques y
// creerse la respuesta. Un explorador que mienta puede afirmar que existe un
// bloque que no existe, y con eso un atacante presenta gestos calculados con un
// hash inventado.
//
// Con los 80 bytes de la cabecera dentro del registro eso se cae: la cabecera es
// autosuficiente. Se comprueba que su doble SHA-256 es el hash que dice ser, y
// que ese hash cumple el objetivo de dificultad que la propia cabecera declara.
// Falsificarla no es mentir: es minar. Y la marca de tiempo que lleva dentro es
// la del bloque, así que la cota «el reto no pudo ser antes de este bloque» ya no
// pasa por nadie.
//
// Lo que esto NO prueba: que el bloque esté en la cadena principal. Para eso hace
// falta contexto de cadena (un nodo propio, SADAKA_EXPLORER). Lo que prueba es
// que alguien hizo ese trabajo, y a la dificultad de Bitcoin eso cuesta más que
// cualquier pago de un evento.
import { createHash } from 'node:crypto';

export const TAMANO_CABECERA = 80;

const sha256 = (b) => createHash('sha256').update(b).digest();
const sha256d = (b) => sha256(sha256(b));

/**
 * El hash de un bloque a partir de su cabecera: doble SHA-256, leído al revés
 * (Bitcoin imprime los hashes en orden inverso al de los bytes).
 */
export function hashDeCabecera(cabecera) {
  return Buffer.from(sha256d(cabecera)).reverse().toString('hex');
}

/**
 * El objetivo (target) que codifican los 4 bytes `bits`, como BigInt.
 * Formato compacto: el primer byte es el exponente (en bytes de 256) y los otros
 * tres la mantisa. Un `bits` con la mantisa negativa o a cero no es válido.
 */
export function objetivoDesdeBits(bits) {
  const exponente = bits >>> 24;
  const mantisa = bits & 0x00ffffff;
  if (mantisa === 0) return null;
  if (mantisa & 0x00800000) return null; // mantisa negativa: no existe en bloques reales
  if (exponente <= 3) return BigInt(mantisa) >> BigInt(8 * (3 - exponente));
  if (exponente > 32) return null;
  return BigInt(mantisa) << BigInt(8 * (exponente - 3));
}

/** Los campos de una cabecera de 80 bytes. */
export function leerCabecera(cabecera) {
  if (!Buffer.isBuffer(cabecera) || cabecera.length !== TAMANO_CABECERA) {
    throw new Error(`una cabecera son ${TAMANO_CABECERA} bytes`);
  }
  return {
    version: cabecera.readInt32LE(0),
    prevHash: Buffer.from(cabecera.subarray(4, 36)).reverse().toString('hex'),
    merkleRoot: Buffer.from(cabecera.subarray(36, 68)).reverse().toString('hex'),
    timestamp: cabecera.readUInt32LE(68),
    bits: cabecera.readUInt32LE(72),
    nonce: cabecera.readUInt32LE(76),
  };
}

/**
 * Comprueba una cabecera contra el hash que el registro dice que tiene.
 *
 * @param headerHex  los 80 bytes en hexadecimal (160 caracteres)
 * @param hashEsperado  el hash que el registro afirma (el que derivó los gestos)
 * @param objetivoMaximo  el target MÁS FÁCIL que se acepta, como BigInt: pone un
 *   suelo al trabajo exigido. Sin él, un atacante mina una cabecera de dificultad
 *   ridícula en un segundo y la prueba de trabajo no prueba nada.
 * @returns { ok, problems, campos }
 */
export function comprobarCabecera(headerHex, hashEsperado, { objetivoMaximo = null } = {}) {
  const problems = [];
  if (typeof headerHex !== 'string' || !/^[0-9a-f]{160}$/i.test(headerHex)) {
    return { ok: false, problems: ['the block header is not 80 bytes of hex'], campos: null };
  }
  const cabecera = Buffer.from(headerHex, 'hex');
  const campos = leerCabecera(cabecera);
  const hash = hashDeCabecera(cabecera);
  if (typeof hashEsperado !== 'string' || hash !== hashEsperado.toLowerCase()) {
    problems.push(`the header is not the one of this block (it hashes to ${hash})`);
  }
  const objetivo = objetivoDesdeBits(campos.bits);
  if (objetivo === null || objetivo === 0n) {
    problems.push('the header declares a difficulty that no real block has');
  } else {
    // La prueba de trabajo: el hash, leído como número, por debajo del objetivo.
    const valor = BigInt('0x' + hash);
    if (valor > objetivo) problems.push('the header does not meet its own difficulty: no work was done on it');
    // Y ese objetivo tiene que ser de Bitcoin, no de una cadena de juguete.
    if (objetivoMaximo !== null && objetivo > objetivoMaximo) {
      problems.push('the header was mined at a difficulty far below Bitcoin\'s: it proves nothing');
    }
  }
  return { ok: problems.length === 0, problems, campos };
}
