// Herramienta del donante: descarga de Nostr los registros de un evento, verifica cada uno sin fiarse de nadie,
// quita repetidos (un móvil = un cobro) y lista a quién pagar.
// uso: node donante.mjs [--event=prueba] [--instante=HH:MM:SS] [--online]
//      pago v1 (no custodia): [--total=<sats>] [--nwc="nostr+walletconnect://..."] [--pagar]
// El evento fija su instante (igual para todos). Solo cuentan los retos hechos en él: así un móvil
// no puede reinstalar la app y hacer otro reto más tarde. Sin --instante: se listan los instantes vistos.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { SimplePool } from 'nostr-tools/pool';
import { verifyEvent } from 'nostr-tools/pure';
import { RELAYS, KIND, eventTag, arg, BOOT_KEYS_B64 } from './common.mjs';
import { verifyAttestation, splitPem } from '../attest-verify/verify.mjs';
import { verifyChallenge } from '../attest-verify/verify-challenge.mjs';
import { repartir, resolverCobro, nwcPagar } from './pagos.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const roots = JSON.parse(readFileSync(join(here, '../attest-verify/roots.json'), 'utf8'));
const event = arg('event', 'prueba'); const online = process.argv.includes('--online');
const totalSats = Number(arg('total', '0')); const nwc = arg('nwc'); const ejecutar = process.argv.includes('--pagar');
const inst = arg('instante'); // hora local de Madrid, del día de hoy: HH:MM:SS
const madrid = (ms) => ({
  hora: new Date(ms).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour12: false }),
  dia: new Date(ms).toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid' }),
});
const norm = (h) => h.split(':').map((x) => x.padStart(2, '0')).concat(['00']).slice(0, 3).join(':');
const instantMs = inst ? norm(inst) : null; // se compara como texto con la hora de Madrid del reto

const pool = new SimplePool();
const evs = await pool.querySync(RELAYS, { kinds: [KIND], '#t': [eventTag(event)] });
pool.close(RELAYS);
const uniq = [...new Map(evs.map((e) => [e.id, e])).values()];
console.log(`Evento "${event}": ${uniq.length} registros encontrados en Nostr\n`);

const rows = [];
for (const ev of uniq) {
  const row = { nostr: ev.id.slice(0, 12), problems: [] };
  try {
    if (!verifyEvent(ev)) throw new Error('evento Nostr mal firmado');
    const c = JSON.parse(ev.content);
    const t = JSON.parse(c.transcript);
    const d = mkdtempSync(join(tmpdir(), 'sadaka-'));
    writeFileSync(join(d, 'chain.pem'), c.chain_pem);
    writeFileSync(join(d, 'transcript.json'), c.transcript);
    writeFileSync(join(d, 'end_sig.b64'), c.end_sig);
    writeFileSync(join(d, 'rt_post.json'), JSON.stringify(c.rt_post));
    // 1) el móvil: chip auténtico, nuestra app, arranque verificado, huella obligatoria
    const a = verifyAttestation(c.chain_pem, { roots, at: new Date(t.instant_ms),
      policy: { packageName: 'org.sadaka.probe', requireBiometric: true, allowedBootKeysB64: BOOT_KEYS_B64 } });
    row.problems.push(...a.problems.map((p) => 'chip: ' + p));
    // 2) el reto: persona, hora, gestos, ubicación
    const r = await verifyChallenge(d, { online });
    row.problems.push(...r.problems);
    // 3) a quién pagar
    if (!t.cobro) row.problems.push('sin dirección de cobro');
    row.hora = madrid(t.instant_ms).hora;
    if (instantMs !== null && (row.hora !== instantMs || madrid(t.instant_ms).dia !== madrid(Date.now()).dia)) row.problems.push(`reto hecho a las ${row.hora}, fuera del instante del evento`);
    const chain = splitPem(c.chain_pem);
    row.device = chain.length > 1 ? createHash('sha256').update(chain[1].publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16) : '?';
    row.key = createHash('sha256').update(t.pubkey).digest('hex').slice(0, 16);
    row.cobro = t.cobro || '-';
    row.instant = t.instant_ms;
  } catch (e) { row.problems.push('ilegible: ' + e.message); }
  row.ok = row.problems.length === 0;
  rows.push(row);
}
// Un móvil = un cobro: entre registros válidos del mismo móvil (o de la misma clave), vale solo el primero.
rows.sort((x, y) => (x.instant || 0) - (y.instant || 0));
const seenDev = new Set(), seenKey = new Set();
for (const r of rows.filter((r) => r.ok)) {
  if (seenDev.has(r.device) || seenKey.has(r.key)) { r.ok = false; r.problems.push('repetido: este móvil ya tiene un registro válido'); continue; }
  seenDev.add(r.device); seenKey.add(r.key);
}
for (const r of rows) {
  console.log(`${r.ok ? '✅' : '❌'} ${r.hora || '?'}  móvil ${r.device || '?'}  cobro ${r.cobro || '-'}  (nostr ${r.nostr})`);
  r.problems.forEach((p) => console.log('     - ' + p));
}
const pay = rows.filter((r) => r.ok);
if (instantMs === null) console.log('\n(Sin --instante: en un evento real solo valdrían los retos hechos en el instante anunciado.)');
console.log(`\nVerificados a pagar: ${pay.length}`);
pay.forEach((r) => console.log(`  ${r.cobro}`));

// --- Pago v1: promesa directa, no custodia (pagos.mjs). Paga TU cartera por NWC; esta herramienta no toca fondos. ---
if (totalSats > 0 && pay.length > 0) {
  const { porCabeza, sobra } = repartir(totalSats, pay.length);
  console.log(`\nReparto total\u00f7N: ${totalSats} sats \u00f7 ${pay.length} = ${porCabeza} sats a cada uno` + (sobra ? ` (sobran ${sobra}, sin asignar en v1)` : ''));
  if (porCabeza <= 0) { console.log('Nada que pagar: el total es menor que el n\u00famero de verificados.'); process.exit(0); }
  if (!ejecutar) {
    console.log('\nSIMULACI\u00d3N. Para pagar de verdad desde TU cartera, repite con --nwc="..." --pagar.');
    console.log('(No custodia: paga tu propia cartera por NWC; esta herramienta no toca fondos. Prueba en signet / cantidades peque\u00f1as.)');
    process.exit(0);
  }
  if (!nwc) { console.log('\nFalta --nwc="<cadena Nostr Wallet Connect de tu cartera>" para pagar.'); process.exit(1); }
  console.log(`\nPagando ${porCabeza} sats a cada uno desde tu cartera (NWC)\u2026`);
  const msats = porCabeza * 1000;
  let okN = 0; const comprobantes = [];
  for (const r of pay) {
    try {
      const dest = await resolverCobro(r.cobro, msats);
      const res = await nwcPagar(nwc, { ...dest, amountMsats: msats });
      console.log(`  \u2705 ${r.cobro}  preimage ${String(res?.preimage || '(sin preimage)').slice(0, 16)}\u2026`);
      comprobantes.push({ cobro: r.cobro, sats: porCabeza, preimage: res?.preimage || null, nostr: r.nostr });
      okN++;
    } catch (e) {
      console.log(`  \u274c ${r.cobro}  ${e.message}`);
      comprobantes.push({ cobro: r.cobro, sats: porCabeza, error: e.message, nostr: r.nostr });
    }
  }
  const out = join(here, `comprobantes-${event}-${Date.now()}.json`);
  writeFileSync(out, JSON.stringify({ event, totalSats, porCabeza, pagados: okN, de: pay.length, comprobantes }, null, 2));
  console.log(`\nPagados ${okN}/${pay.length}. Comprobantes en ${out}`);
  process.exit(okN === pay.length ? 0 : 1);
}
process.exit(0);
