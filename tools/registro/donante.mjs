// Donor tool: downloads an event's records from Nostr, verifies each one without trusting anyone,
// removes duplicates (one phone = one payout) and lists whom to pay.
// usage: node donante.mjs [--event=prueba] [--instante=HH:MM:SS] [--online]
//      payment v1 (non-custodial): [--total=<sats>] [--pagar]   with the wallet's NWC string in the SADAKA_NWC
//      environment variable (or --nwc="nostr+walletconnect://..."). Paying requires --instante.
// The event fixes its instant (the same for everyone). Only challenges done at it count: that way a phone
// cannot reinstall the app and do another challenge later. Without --instante: the instants seen are listed.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { SimplePool } from 'nostr-tools/pool';
import { verifyEvent } from 'nostr-tools/pure';
import { RELAYS, KIND, eventTag, arg, BOOT_KEYS_B64, APP_PACKAGE, APP_SIGNATURE_DIGESTS_B64, APP_MIN_VERSION, MIN_RECORD_VERSION, REVOCATION_URL } from './common.mjs';
import { verifyAttestation, splitPem } from '../attest-verify/verify.mjs';
import { verifyChallenge } from '../attest-verify/verify-challenge.mjs';
import { repartir, resolverCobro, nwcPagar } from './pagos.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const roots = JSON.parse(readFileSync(join(here, '../attest-verify/roots.json'), 'utf8'));
const event = arg('event', 'prueba'); const online = process.argv.includes('--online');
const totalSats = Number(arg('total', '0')); const ejecutar = process.argv.includes('--pagar');
// The NWC string is a spending credential: prefer the SADAKA_NWC environment variable, so it
// does not end up in the shell history or in the process list. --nwc still works.
const nwc = arg('nwc') ?? process.env.SADAKA_NWC;
const inst = arg('instante'); // Madrid local time, today's date: HH:MM:SS
const madrid = (ms) => ({
  hora: new Date(ms).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour12: false }),
  dia: new Date(ms).toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid' }),
});
const norm = (h) => h.split(':').map((x) => x.padStart(2, '0')).concat(['00']).slice(0, 3).join(':');
const instantMs = inst ? norm(inst) : null; // compared as text with the challenge's Madrid time

// Google's revocation list: leaked attestation keys let anyone fabricate "phones" in
// software. Without the list the records are still shown, but nothing is paid.
let revoked = null;
try {
  const res = await fetch(REVOCATION_URL, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = await res.json();
  if (!list || typeof list.entries !== 'object' || list.entries === null) throw new Error('unexpected format');
  revoked = list;
  console.log(`Revocation list: ${Object.keys(list.entries).length} revoked or suspended certificates`);
} catch (e) {
  console.log(`⚠️  Could not download the revocation list (${e.message}): records are checked WITHOUT it and nothing will be paid.`);
}

const pool = new SimplePool();
const evs = await pool.querySync(RELAYS, { kinds: [KIND], '#t': [eventTag(event)] });
pool.close(RELAYS);
const uniq = [...new Map(evs.map((e) => [e.id, e])).values()];
console.log(`Event "${event}": ${uniq.length} records found on Nostr\n`);

const rows = [];
for (const ev of uniq) {
  const row = { nostr: ev.id.slice(0, 12), problems: [] };
  let d = null;
  try {
    if (!verifyEvent(ev)) throw new Error('badly signed Nostr event');
    const c = JSON.parse(ev.content);
    const t = JSON.parse(c.transcript);
    d = mkdtempSync(join(tmpdir(), 'sadaka-'));
    writeFileSync(join(d, 'chain.pem'), c.chain_pem);
    writeFileSync(join(d, 'transcript.json'), c.transcript);
    writeFileSync(join(d, 'end_sig.b64'), c.end_sig);
    writeFileSync(join(d, 'rt_post.json'), JSON.stringify(c.rt_post));
    // 1) the phone: authentic chip, our app, verified boot, mandatory fingerprint
    const a = verifyAttestation(c.chain_pem, { roots, revoked, at: new Date(t.instant_ms),
      policy: { packageName: APP_PACKAGE, signatureDigestsB64: APP_SIGNATURE_DIGESTS_B64, minAppVersion: APP_MIN_VERSION,
        requireBiometric: true, biometricOnly: true, requireAuthPerUse: true, allowedBootKeysB64: BOOT_KEYS_B64 } });
    row.problems.push(...a.problems.map((p) => 'chip: ' + p));
    // 2) the challenge: person, time, gestures, location
    const r = await verifyChallenge(d, { online: online || ejecutar, strictBlock: ejecutar, minVersion: MIN_RECORD_VERSION });
    row.problems.push(...r.problems);
    // 3) whom to pay
    if (!t.cobro) row.problems.push('no payout address');
    row.hora = madrid(t.instant_ms).hora;
    if (instantMs !== null && (row.hora !== instantMs || madrid(t.instant_ms).dia !== madrid(Date.now()).dia)) row.problems.push(`challenge done at ${row.hora}, outside the event instant`);
    const chain = splitPem(c.chain_pem);
    row.device = chain.length > 1 ? createHash('sha256').update(chain[1].publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16) : '?';
    row.key = createHash('sha256').update(t.pubkey).digest('hex').slice(0, 16);
    row.cobro = t.cobro || '-';
    row.instant = t.instant_ms;
  } catch (e) { row.problems.push('unreadable: ' + e.message); }
  finally { if (d) try { rmSync(d, { recursive: true, force: true }); } catch {} }
  row.ok = row.problems.length === 0;
  rows.push(row);
}
// One phone = one payout: among valid records from the same phone (or the same key), only the first counts.
rows.sort((x, y) => (x.instant || 0) - (y.instant || 0));
const seenDev = new Set(), seenKey = new Set();
for (const r of rows.filter((r) => r.ok)) {
  if (seenDev.has(r.device) || seenKey.has(r.key)) { r.ok = false; r.problems.push('duplicate: this phone already has a valid record'); continue; }
  seenDev.add(r.device); seenKey.add(r.key);
}
for (const r of rows) {
  console.log(`${r.ok ? '✅' : '❌'} ${r.hora || '?'}  phone ${r.device || '?'}  payout ${r.cobro || '-'}  (nostr ${r.nostr})`);
  r.problems.forEach((p) => console.log('     - ' + p));
}
const pay = rows.filter((r) => r.ok);
if (instantMs === null) console.log('\n(Without --instante: in a real event only challenges done at the announced instant would count.)');
console.log(`\nVerified, to be paid: ${pay.length}`);
pay.forEach((r) => console.log(`  ${r.cobro}`));

// --- Payment v1: direct promise, non-custodial (pagos.mjs). YOUR wallet pays over NWC; this tool touches no funds. ---
if (totalSats > 0 && pay.length > 0) {
  const { porCabeza, sobra } = repartir(totalSats, pay.length);
  console.log(`\nSplit total\u00f7N: ${totalSats} sats \u00f7 ${pay.length} = ${porCabeza} sats each` + (sobra ? ` (${sobra} left over, unassigned in v1)` : ''));
  if (porCabeza <= 0) { console.log('Nothing to pay: the total is less than the number of verified people.'); process.exit(0); }
  if (!ejecutar) {
    console.log('\nSIMULATION. To really pay from YOUR wallet, repeat with --nwc="..." --pagar.');
    console.log('(Non-custodial: your own wallet pays over NWC; this tool touches no funds. Test on signet / small amounts.)');
    process.exit(0);
  }
  if (!nwc) { console.log('\nMissing the Nostr Wallet Connect string of your wallet: set SADAKA_NWC (or pass --nwc="...").'); process.exit(1); }
  // Paying is refused unless every safeguard is in place.
  const blockers = [];
  if (instantMs === null) blockers.push('the event instant is not set (--instante=HH:MM:SS): without it a phone could repeat the challenge');
  if (!revoked) blockers.push("Google's revocation list could not be downloaded");
  if (!APP_SIGNATURE_DIGESTS_B64.length) blockers.push('no app signature is configured (APP_SIGNATURE_DIGESTS_B64 in common.mjs)');
  if (blockers.length) {
    console.log('\nNOT PAYING:'); blockers.forEach((b) => console.log('  - ' + b));
    process.exit(1);
  }
  // Records already paid in a previous run (a lost wallet reply or a second run must not pay twice).
  const paidBefore = new Set();
  for (const f of readdirSync(here).filter((f) => f.startsWith(`comprobantes-${event}-`) && f.endsWith('.json'))) {
    try { for (const c of JSON.parse(readFileSync(join(here, f), 'utf8')).comprobantes || []) if (c.preimage) paidBefore.add(`${c.nostr}|${c.cobro}`); } catch {}
  }
  console.log(`\nPaying ${porCabeza} sats each from your wallet (NWC)…`);
  const msats = porCabeza * 1000;
  let okN = 0; const comprobantes = [];
  for (const r of pay) {
    if (paidBefore.has(`${r.nostr}|${r.cobro}`)) {
      console.log(`  \u23ed  ${r.cobro}  already paid in a previous run`);
      okN++; continue;
    }
    try {
      const dest = await resolverCobro(r.cobro, msats);
      const res = await nwcPagar(nwc, { ...dest, amountMsats: msats });
      console.log(`  \u2705 ${r.cobro}  preimage ${String(res?.preimage || '(no preimage)').slice(0, 16)}\u2026`);
      comprobantes.push({ cobro: r.cobro, sats: porCabeza, preimage: res?.preimage || null, nostr: r.nostr });
      okN++;
    } catch (e) {
      console.log(`  \u274c ${r.cobro}  ${e.message}`);
      comprobantes.push({ cobro: r.cobro, sats: porCabeza, error: e.message, nostr: r.nostr });
    }
  }
  const out = join(here, `comprobantes-${event}-${Date.now()}.json`);
  writeFileSync(out, JSON.stringify({ event, totalSats, porCabeza, pagados: okN, de: pay.length, comprobantes }, null, 2));
  console.log(`\nPaid ${okN}/${pay.length}. Receipts in ${out}`);
  process.exit(okN === pay.length ? 0 : 1);
}
process.exit(0);
