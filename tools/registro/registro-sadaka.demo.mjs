// Runnable demo of Sadaka's audit log on top of @timestamp-bot/core.
// It builds two realistic rounds, chains them and verifies inclusion, non-
// inclusion, completeness and consistency; and checks that the ancla-blockhash
// goes in as one more leaf. usage: node registro-sadaka.demo.mjs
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
  if (!cond) throw new Error('FAILURE: ' + msg);
  console.log('  ✓ ' + msg);
};

// Example recent blockhash (in production Sadaka's node/mempool provides it).
const blockhash = sha256('signet-bloque-333200-ejemplo');

// --- Round 1: one Sadaka split batch ---
const eventoNostr  = sha256('nostr-event-id-del-reto-evento-X');
const propuesta    = sha256('propuesta-ia-crisis-yemen');
const confirmacion = sha256('confirmacion-ia-operador-2');
const comprobante  = sha256('comprobante-pago-lightning-preimage');

const itemsRonda1 = [
  { tipo: 'nostr-event',      hash: eventoNostr },
  { tipo: 'propuesta-ia',     hash: propuesta },
  { tipo: 'confirmacion-ia',  hash: confirmacion },
  { tipo: 'comprobante-pago', hash: comprobante, sal: generarSal() }, // private
];

const ronda1 = cerrarRondaSadaka(itemsRonda1, blockhash);
console.log('Round 1:', ronda1.nHojas, 'leaves (includes ancla-blockhash) · root', ronda1.raizRonda.slice(0, 16) + '…');
ok(ronda1.nHojas === itemsRonda1.length + 1, 'the ancla-blockhash goes in as one more leaf (n = items + 1)');

const hojaAncla = hashHoja({ tipo: TIPO_ANCLA_BLOCKHASH, hash: blockhash });
ok(verificarInclusion(pruebaInclusion(ronda1, hojaAncla), ronda1.raizRonda), 'ancla-blockhash included (lower bound "not before block Y")');

const hojaEvento = hashHoja({ tipo: 'nostr-event', hash: eventoNostr });
ok(verificarInclusion(pruebaInclusion(ronda1, hojaEvento), ronda1.raizRonda), 'inclusion of the Nostr event');

const ausente = hashHoja({ tipo: 'nostr-event', hash: sha256('evento-que-no-existe') });
ok(verificarNoInclusion(pruebaNoInclusion(ronda1, ausente), ronda1.raizRonda), 'non-inclusion of an absent event');

ok(verificarCompletitud(itemsConAncla(itemsRonda1, blockhash), ronda1.raizRonda), 'completeness with the full list');
ok(!verificarCompletitud(itemsRonda1, ronda1.raizRonda), 'completeness FAILS if the anchor is missing (one item short)');

// --- Chaining: round 1 + round 2 ---
const registro = [];
registro.push(anadirRonda(registro, ronda1.raizRonda, ronda1.nHojas));
const cabezaTras1 = registro[0].raizEncadenada; // a third party stores/publishes it

const blockhash2 = sha256('signet-bloque-333260-ejemplo');
const ronda2 = cerrarRondaSadaka([{ tipo: 'cierre-evento', hash: sha256('cierre-evento-X') }], blockhash2);
registro.push(anadirRonda(registro, ronda2.raizRonda, ronda2.nHojas));

ok(verificarConsistencia(pruebaConsistencia(registro, 0, 1), cabezaTras1), 'consistency: round 2 extends without rewriting');

console.log('\nSADAKA LOG · OK — integration with @timestamp-bot/core verified');
