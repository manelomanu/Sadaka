// Demo ejecutable del registro de auditoría de Sadaka sobre @timestamp-bot/core.
// Construye dos rondas realistas, las encadena y verifica inclusión, no
// inclusión, completitud y consistencia; y comprueba que el ancla-blockhash
// entra como una hoja más. uso: node registro-sadaka.demo.mjs
import { createHash } from 'node:crypto';
import {
  cerrarRondaSadaka,
  itemsConAncla,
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
  TIPO_ANCLA_BLOCKHASH,
} from './registro-sadaka.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const ok = (cond, msg) => {
  if (!cond) throw new Error('FALLO: ' + msg);
  console.log('  ✓ ' + msg);
};

// Blockhash reciente de ejemplo (en producción lo da el nodo/mempool de Sadaka).
const blockhash = sha256('signet-bloque-333200-ejemplo');

// --- Ronda 1: una tanda de reparto de Sadaka ---
const eventoNostr  = sha256('nostr-event-id-del-reto-evento-X');
const propuesta    = sha256('propuesta-ia-crisis-yemen');
const confirmacion = sha256('confirmacion-ia-operador-2');
const comprobante  = sha256('comprobante-pago-lightning-preimage');

const itemsRonda1 = [
  { tipo: 'nostr-event',      hash: eventoNostr },
  { tipo: 'propuesta-ia',     hash: propuesta },
  { tipo: 'confirmacion-ia',  hash: confirmacion },
  { tipo: 'comprobante-pago', hash: comprobante, sal: generarSal() }, // privado
];

const ronda1 = cerrarRondaSadaka(itemsRonda1, blockhash);
console.log('Ronda 1:', ronda1.nHojas, 'hojas (incluye ancla-blockhash) · raíz', ronda1.raizRonda.slice(0, 16) + '…');
ok(ronda1.nHojas === itemsRonda1.length + 1, 'el ancla-blockhash entra como una hoja mas (n = items + 1)');

const hojaAncla = hashHoja({ tipo: TIPO_ANCLA_BLOCKHASH, hash: blockhash });
ok(verificarInclusion(pruebaInclusion(ronda1, hojaAncla), ronda1.raizRonda), 'ancla-blockhash incluido (cota inferior "no antes del bloque Y")');

const hojaEvento = hashHoja({ tipo: 'nostr-event', hash: eventoNostr });
ok(verificarInclusion(pruebaInclusion(ronda1, hojaEvento), ronda1.raizRonda), 'inclusion del evento Nostr');

const ausente = hashHoja({ tipo: 'nostr-event', hash: sha256('evento-que-no-existe') });
ok(verificarNoInclusion(pruebaNoInclusion(ronda1, ausente), ronda1.raizRonda), 'no inclusion de un evento ausente');

ok(verificarCompletitud(itemsConAncla(itemsRonda1, blockhash), ronda1.raizRonda), 'completitud con la lista integra');
ok(!verificarCompletitud(itemsRonda1, ronda1.raizRonda), 'completitud FALLA si falta el ancla (un item de menos)');

// --- Encadenado: ronda 1 + ronda 2 ---
const registro = [];
registro.push(anadirRonda(registro, ronda1.raizRonda, ronda1.nHojas));
const cabezaTras1 = registro[0].raizEncadenada; // un tercero la guarda/publica

const blockhash2 = sha256('signet-bloque-333260-ejemplo');
const ronda2 = cerrarRondaSadaka([{ tipo: 'cierre-evento', hash: sha256('cierre-evento-X') }], blockhash2);
registro.push(anadirRonda(registro, ronda2.raizRonda, ronda2.nHojas));

ok(verificarConsistencia(pruebaConsistencia(registro, 0, 1), cabezaTras1), 'consistencia: la ronda 2 extiende sin reescribir');

console.log('\nREGISTRO SADAKA · OK — integracion con @timestamp-bot/core verificada');
