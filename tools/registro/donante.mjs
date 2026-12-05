// Donor tool: downloads an event's records from Nostr, verifies each one without trusting anyone,
// removes duplicates (one phone = one payout) and lists whom to pay.
// usage: node donante.mjs [--event=prueba] [--instante=HH:MM:SS] [--online]
//      payment v1 (non-custodial): [--total=<sats>] [--pagar]   with the wallet's NWC string in the SADAKA_NWC
//      environment variable (or --nwc="nostr+walletconnect://..."). Paying requires --instante.
// The event fixes its instant (the same for everyone). Only challenges done at it count: that way a phone
// cannot reinstall the app and do another challenge later. Without --instante: the instants seen are listed.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { newPool } from './nostr-pool.mjs';
import { verifyEvent } from 'nostr-tools/pure';
import { RELAYS, KIND, eventTag, arg, BOOT_KEYS_B64, APP_PACKAGE, APP_SIGNATURE_DIGESTS_B64, APP_MIN_VERSION, MIN_RECORD_VERSION, REVOCATION_URL,
  INDIVIDUAL_KEY_ROOT_SPKI_SHA256, MAX_PAYOUTS_PER_SHARED_KEY } from './common.mjs';
import { classifyChain, applyPayoutRules } from './payout-rules.mjs';
import { fetchAllRecords, looksLikeRecord } from './nostr-fetch.mjs';
import { verifyAttestation, splitPem } from '../attest-verify/verify.mjs';
import { verifyChallenge } from '../attest-verify/verify-challenge.mjs';
import { repartir, resolverCobro, nwcPagar, isPayoutAddress } from './pagos.mjs';
import { payAll } from './pay-run.mjs';
import { show } from './safe-text.mjs'; // everything printed from a record goes through it

const here = dirname(fileURLToPath(import.meta.url));
const roots = JSON.parse(readFileSync(join(here, '../attest-verify/roots.json'), 'utf8'));
const event = arg('event', 'prueba'); const online = process.argv.includes('--online');
const totalSats = Number(arg('total', '0')); const ejecutar = process.argv.includes('--pagar');
const retryUncertain = process.argv.includes('--reintentar-dudosos'); // pay again what a previous run left in doubt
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

const pool = newPool();
// Every relay is walked page by page: a single query would silently drop records once an
// event has more than the relay returns at once (or once someone floods the tag with junk).
// A relay is not trusted to answer what was asked: only events of this kind and this event's tag are kept.
const tag = eventTag(event);
const fetched = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], '#t': [tag] },
  { accept: (e) => looksLikeRecord(e) && e.kind === KIND && Array.isArray(e.tags) && e.tags.some((t) => Array.isArray(t) && t[0] === 't' && t[1] === tag),
    connect: (relay) => pool.ensureRelay(relay, { connectionTimeout: 8000 }) });
pool.close(RELAYS);
for (const s of fetched.stats) if (s.error) console.log(`⚠️  ${s.relay}: ${show(s.error)}`);
const reached = fetched.stats.filter((s) => !s.error).length;
if (reached === 0) console.log('⚠️  No relay could be reached: this is NOT "no records", it is "could not look". Check the connection.');
else if (reached < RELAYS.length) console.log(`(${reached} of ${RELAYS.length} relays answered; records published only on the others are not seen)`);
const uniq = fetched.events;
console.log(`Event "${show(event)}": ${uniq.length} records found on Nostr` + (fetched.dropped ? ` (${fetched.dropped} ignored: not records of this event)` : '') + '\n');

const rows = [];
for (const ev of uniq) {
  const row = { nostr: ev.id.slice(0, 12), id: ev.id, problems: [] };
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
    else if (!isPayoutAddress(t.cobro)) row.problems.push('payout address not supported (a Lightning address or a BOLT12 offer is expected)');
    row.hora = madrid(t.instant_ms).hora;
    if (instantMs !== null && (row.hora !== instantMs || madrid(t.instant_ms).dia !== madrid(Date.now()).dia)) row.problems.push(`challenge done at ${row.hora}, outside the event instant`);
    Object.assign(row, classifyChain(splitPem(c.chain_pem), INDIVIDUAL_KEY_ROOT_SPKI_SHA256)); // device, shared
    row.key = createHash('sha256').update(t.pubkey).digest('hex').slice(0, 16);
    row.cobro = typeof t.cobro === 'string' && t.cobro ? t.cobro : '-';
    row.instant = t.instant_ms;
  } catch (e) { row.problems.push('unreadable: ' + e.message); row.unreadable = true; }
  finally { if (d) try { rmSync(d, { recursive: true, force: true }); } catch {} }
  row.ok = row.problems.length === 0;
  rows.push(row);
}
// One phone = one payout. The single event instant is what enforces it; these rules are the
// backstop (duplicates, and a cap for old phones that share a factory key). See payout-rules.mjs.
applyPayoutRules(rows, { maxPerSharedKey: MAX_PAYOUTS_PER_SHARED_KEY });
// Entries that are not even records (anyone can publish junk with the event's tag) are counted,
// not listed one by one, unless --verbose.
const verbose = process.argv.includes('--verbose');
const junk = rows.filter((r) => r.unreadable).length;
for (const r of rows) {
  if (r.unreadable && !verbose) continue;
  console.log(`${r.ok ? '✅' : '❌'} ${r.hora || '?'}  phone ${r.device || '?'}${r.shared && r.device ? ' (shared factory key)' : ''}  payout ${show(r.cobro || '-', 120)}  (nostr ${show(r.nostr)})`);
  r.problems.forEach((p) => console.log('     - ' + show(p)));
}
if (junk && !verbose) console.log(`(${junk} entries could not be read as records and are not listed; --verbose shows them)`);
const pay = rows.filter((r) => r.ok);
if (instantMs === null) console.log('\n(Without --instante: in a real event only challenges done at the announced instant would count.)');
console.log(`\nVerified, to be paid: ${pay.length}`);
pay.forEach((r) => console.log(`  ${show(r.cobro, 120)}`));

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
  if (reached === 0) blockers.push('no relay could be reached');
  if (blockers.length) {
    console.log('\nNOT PAYING:'); blockers.forEach((b) => console.log('  - ' + b));
    process.exit(1);
  }
  // Each recipient's payment server sees the address this request comes from. Running the
  // tool through Tor (e.g. `torsocks node donante.mjs …`) hides the donor's IP from them.
  if (!/torsocks/.test(process.env.LD_PRELOAD || '')) console.log('\nNote: the recipients\' payment servers will see your IP address. To hide it, run this tool through Tor (torsocks).');
  console.log(`\nPaying ${porCabeza} sats each from your wallet (NWC)…`);
  // The loop (no double payment, unknown outcomes, receipts written as it goes) is in pay-run.mjs.
  const done = await payAll({
    rows: pay, event, totalSats, perHead: porCabeza, dir: here, retryUncertain,
    resolve: (cobro, msats) => resolverCobro(cobro, msats),
    payInvoice: (dest, msats) => nwcPagar(nwc, { ...dest, amountMsats: msats }),
  });
  console.log(`\nPaid ${done.paid}/${pay.length}` + (done.unknown ? `, ${done.unknown} with unknown outcome (check your wallet)` : '') + (done.failed ? `, ${done.failed} failed` : '') + `. Receipts in ${done.file}`);
  process.exit(done.paid === pay.length ? 0 : 1);
}
process.exit(0);
