// Donor tool: downloads an event's records from Nostr, verifies each one without trusting anyone,
// removes duplicates (one phone = one payout) and lists whom to pay.
// usage: node donante.mjs [--event=prueba] [--online]
//      payment v1 (non-custodial): [--total=<sats>] [--pagar]   with the wallet's NWC string in the SADAKA_NWC
//      environment variable (or --nwc="nostr+walletconnect://...").
// The event's signed opening (opening.mjs) fixes its instant and its zone, the same for everyone. Only
// challenges done at that instant, against that zone, count: that way a phone cannot reinstall the app
// and do another challenge later, nor pick its own zone. Without a valid opening nothing is paid.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { newPool } from './nostr-pool.mjs';
import { verifyEvent } from 'nostr-tools/pure';
import { RELAYS, KIND, eventTag, arg, BOOT_KEYS_B64, APP_PACKAGE, APP_SIGNATURE_DIGESTS_B64, APP_MIN_VERSION, MIN_RECORD_VERSION, REVOCATION_URL,
  INDIVIDUAL_KEY_ROOT_SPKI_SHA256, MAX_PAYOUTS_PER_SHARED_KEY, OPERATOR_PUBKEYS, MIN_OS_PATCH_LEVEL, MIN_RELAYS_TO_PAY, ALLOW_BOLT12 } from './common.mjs';
import { classifyChain, applyPayoutRules } from './payout-rules.mjs';
import { pickOpening, openingD, EVENT_NAME } from './opening.mjs';
import { pickClosing, closingD } from './closing.mjs';
import { fetchAllRecords, fetchByIds, looksLikeRecord } from './nostr-fetch.mjs';
import { verifyAttestation, splitPem } from '../attest-verify/verify.mjs';
import { verifyChallenge } from '../attest-verify/verify-challenge.mjs';
import { repartir, resolverCobro, nwcPagar, nwcConsultar, isPayoutAddress, isBolt12Offer } from './pagos.mjs';
import { payAll, loadSplits, planSplit } from './pay-run.mjs';
import { show } from './safe-text.mjs'; // everything printed from a record goes through it

const here = dirname(fileURLToPath(import.meta.url));
const roots = JSON.parse(readFileSync(join(here, '../attest-verify/roots.json'), 'utf8'));
const event = arg('event', 'prueba'); const online = process.argv.includes('--online');
// The name ends up in relay filters and in the name of the receipts file: only what an event can be called.
if (!EVENT_NAME.test(event)) { console.error('Event name: lower-case letters, digits and hyphens, up to 64.'); process.exit(2); }
// A total that is not a number must NOT look like "no payment asked for": a typo in --total
// would silently skip the whole paying part (seen in a real run with a stray character).
const totalArg = arg('total', '0');
if (!/^\d+$/.test(String(totalArg).trim())) { console.error(`--total must be a whole number of sats (it is "${String(totalArg).slice(0, 32)}")`); process.exit(2); }
const totalSats = Number(totalArg); const ejecutar = process.argv.includes('--pagar');
const verbose = process.argv.includes('--verbose');
const retryUncertain = process.argv.includes('--reintentar-dudosos'); // pay again what a previous run left in doubt
const newSplit = process.argv.includes('--nuevo-reparto'); // share NEW money among those who came after the first split
// The NWC string is a spending credential: prefer the SADAKA_NWC environment variable, so it
// does not end up in the shell history or in the process list. --nwc still works.
const nwc = arg('nwc') ?? process.env.SADAKA_NWC;
const madrid = (ms) => ({
  hora: new Date(ms).toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour12: false }),
  dia: new Date(ms).toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid' }),
});
if (arg('instante')) console.log('Note: --instante is no longer used; the instant comes from the event opening.');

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
// The event opening: signed by an operator key, exactly one. It says when and where.
let opening = null;
if (!OPERATOR_PUBKEYS.length) console.log('⚠️  No operator key configured (OPERATOR_PUBKEYS in common.mjs): no event opening can be trusted and nothing will be paid.');
else {
  const got = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], authors: OPERATOR_PUBKEYS, '#d': [openingD(event)] },
    { connect: (relay) => pool.ensureRelay(relay, { connectionTimeout: 8000 }) });
  const pick = pickOpening(got.events, event, OPERATOR_PUBKEYS);
  opening = pick.opening;
  if (!opening) console.log(`⚠️  Event opening: ${pick.problems.join('; ')}. Nothing will be paid.`);
  else {
    const z = opening.zone, w = madrid(opening.instantMs);
    console.log(`Event opening ${opening.id.slice(0, 12)}: instant ${w.dia} ${w.hora} (Madrid), zone ${z.lat_min_udeg / 1e6}..${z.lat_max_udeg / 1e6} N, ${z.lon_min_udeg / 1e6}..${z.lon_max_udeg / 1e6} E${opening.country ? ', country ' + opening.country : ''}`);
  }
}
// The closing of the event (closing.mjs): the operator's signed list of its records. With it,
// the records are asked for BY ID, which no relay can bury under junk, and N is the same for
// every donor. Without it the relays are walked by time, which is enumerable but floodable.
let closing = null;
if (opening) {
  const got = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], authors: OPERATOR_PUBKEYS, '#d': [closingD(event)] },
    { connect: (relay) => pool.ensureRelay(relay, { connectionTimeout: 8000 }) });
  const pick = pickClosing(got.events, event, OPERATOR_PUBKEYS, opening);
  closing = pick.closing;
  if (pick.problems.length) console.log(`⚠️  Event closing: ${pick.problems.join('; ')}.`);
  if (closing) console.log(`Event closing ${closing.id.slice(0, 12)}: ${closing.records.length} records, closed ${madrid(closing.closedAtMs).dia} ${madrid(closing.closedAtMs).hora} (Madrid)`);
}

// Every relay is walked page by page: a single query would silently drop records once an
// event has more than the relay returns at once (or once someone floods the tag with junk).
// A relay is not trusted to answer what was asked: only events of this kind and this event's tag are kept.
const tag = eventTag(event);
const fetched = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], '#t': [tag] },
  { accept: (e) => looksLikeRecord(e) && e.kind === KIND && Array.isArray(e.tags) && e.tags.some((t) => Array.isArray(t) && t[0] === 't' && t[1] === tag),
    connect: (relay) => pool.ensureRelay(relay, { connectionTimeout: 8000 }) });
// With a closing, the records it lists are fetched by id, whatever the walk managed to see.
const byIds = closing
  ? await fetchByIds(pool, RELAYS, closing.records, { accept: (e) => looksLikeRecord(e) && e.kind === KIND, connect: (relay) => pool.ensureRelay(relay, { connectionTimeout: 8000 }) })
  : null;
pool.close(RELAYS);
for (const s of fetched.stats) if (s.error) console.log(`⚠️  ${s.relay}: ${show(s.error)}`);
const reached = fetched.stats.filter((s) => !s.error).length;
const truncated = fetched.stats.filter((s) => s.truncated);
for (const s of truncated) console.log(`⚠️  ${s.relay} could not show everything it holds (${show(s.truncated)}): what it gave is not the whole event.`);
if (reached === 0) console.log('⚠️  No relay could be reached: this is NOT "no records", it is "could not look". Check the connection.');
else if (reached < RELAYS.length) console.log(`(${reached} of ${RELAYS.length} relays answered; records published only on the others are not seen)`);
// What the event is made of: the closing decides if there is one.
let uniq;
if (closing) {
  uniq = byIds.events;
  if (byIds.missing.length) console.log(`⚠️  ${byIds.missing.length} record(s) of the closing are on no relay any more: they cannot be checked or paid.`);
  const inClosing = new Set(closing.records);
  const left = fetched.events.filter((e) => !inClosing.has(e.id));
  // Anyone can publish with an event's tag, so most of what is left out is junk — and verifying
  // it here would be work an attacker gets to choose. It is counted, not checked: what matters is
  // that if a GENUINE record was left out, it is published and anyone can verify it and say so.
  // That is the trust the curated phase puts in the operator, and it is visible.
  if (left.length) {
    console.log(`(${left.length} entr${left.length === 1 ? 'y carries' : 'ies carry'} this event's tag but ${left.length === 1 ? 'is' : 'are'} not in the closing, so ${left.length === 1 ? 'it is' : 'they are'} not paid. Anyone can publish with a tag, so most of this is junk; if a real record is among them, the operator left it out and that is checkable by anyone${verbose ? '' : ' — see --verbose'}.)`);
    if (verbose) for (const e of left) console.log(`     ${show(e.id)} (published ${madrid(e.created_at * 1000).dia} ${madrid(e.created_at * 1000).hora})`);
  }
} else {
  uniq = fetched.events;
  // Relays can hide records, never forge them. What they returned is merged; a relay holding
  // fewer than the merged set is missing some (or hiding them), and it is said.
  for (const s of fetched.stats) if (!s.error && s.held < uniq.length) console.log(`(${s.relay} returned ${s.held} of the ${uniq.length} entries found; the others cover for it)`);
  console.log('⚠️  This event has no closing: who is in it depends on what the relays give right now. Close it first (cerrar-evento.mjs) so that every donor pays the same set.');
}
console.log(`Event "${show(event)}": ${uniq.length} records` + (closing ? ' from the closing' : ' found on Nostr') + (fetched.dropped ? ` (${fetched.dropped} ignored: not records of this event)` : '') + '\n');

const rows = [];
for (const ev of uniq) {
  const row = { nostr: ev.id.slice(0, 12), id: ev.id, problems: [] };
  let d = null;
  try {
    { // checked on a clean copy (the library caches "verified" on the object itself)
      const { id, pubkey, created_at, kind, tags, content, sig } = ev;
      if (!verifyEvent({ id, pubkey, created_at, kind, tags, content, sig })) throw new Error('badly signed Nostr event');
    }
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
        requireBiometric: true, biometricOnly: true, requireAuthPerUse: true, allowedBootKeysB64: BOOT_KEYS_B64, minOsPatchLevel: MIN_OS_PATCH_LEVEL } });
    row.problems.push(...a.problems.map((p) => 'chip: ' + p));
    row.patch = a.keyDescription?.hardwareEnforced?.osPatchLevel ?? null;
    // 2) the challenge: person, time, gestures, location
    const r = await verifyChallenge(d, { online: online || ejecutar, strictBlock: ejecutar, minVersion: MIN_RECORD_VERSION, opening });
    row.problems.push(...r.problems);
    // 3) whom to pay
    if (!t.cobro) row.problems.push('no payout address');
    else if (!isPayoutAddress(t.cobro)) row.problems.push('payout address not supported (a Lightning address or a BOLT12 offer is expected)');
    else if (!ALLOW_BOLT12 && isBolt12Offer(t.cobro)) row.problems.push('BOLT12 offers are not paid in the pilot: use a Lightning address (user@domain)');
    row.hora = madrid(t.instant_ms).hora;
    if (!opening) row.problems.push('no valid event opening to check the record against');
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
const junk = rows.filter((r) => r.unreadable).length;
for (const r of rows) {
  if (r.unreadable && !verbose) continue;
  console.log(`${r.ok ? '✅' : '❌'} ${r.hora || '?'}  phone ${r.device || '?'}${r.shared && r.device ? ' (shared factory key)' : ''}  payout ${show(r.cobro || '-', 120)}  (nostr ${show(r.nostr)})`);
  r.problems.forEach((p) => console.log('     - ' + show(p)));
}
if (junk && !verbose) console.log(`(${junk} entries could not be read as records and are not listed; --verbose shows them)`);
const pay = rows.filter((r) => r.ok);
console.log(`\nVerified, to be paid: ${pay.length}`);
pay.forEach((r) => console.log(`  ${show(r.cobro, 120)}`));
{ // Data for the patch-level policy (MIN_OS_PATCH_LEVEL in common.mjs): how old the verified phones' systems are.
  const patches = pay.map((r) => r.patch).filter((p) => Number.isSafeInteger(p)).sort((a, b) => a - b);
  if (patches.length) console.log(`Android security patch of the verified phones: oldest ${patches[0]}, newest ${patches.at(-1)}` + (patches.length < pay.length ? ` (${pay.length - patches.length} do not report it)` : ''));
}

// --- Payment v1: direct promise, non-custodial (pagos.mjs). YOUR wallet pays over NWC; this tool touches no funds. ---
if (totalSats > 0 && pay.length > 0) {
  // The split is decided once (pay-run.mjs): if this event was already split, that split stands.
  const plan = planSplit(loadSplits(here, event), pay, totalSats, { newSplit });
  if (plan.problem) { console.log(`\nNOT PAYING: ${plan.problem}`); process.exit(1); }
  const sp = plan.splits.at(-1);
  const fresh = loadSplits(here, event).length < plan.splits.length;
  console.log(`\nSplit total\u00f7N: ${sp.totalSats} sats \u00f7 ${sp.keys.length} = ${sp.porCabeza} sats each` + (sp.totalSats - sp.porCabeza * sp.keys.length ? ` (${sp.totalSats - sp.porCabeza * sp.keys.length} left over, unassigned in v1)` : '')
    + (fresh ? '' : `  [decided on ${sp.creado}; it does not change]`));
  if (plan.late.length) console.log(`${plan.late.length} verified record(s) appeared after that split and are not in it.`);
  const porCabeza = sp.porCabeza;
  if (!ejecutar) {
    console.log('\nSIMULATION. To really pay from YOUR wallet, repeat with --nwc="..." --pagar.');
    console.log('(Non-custodial: your own wallet pays over NWC; this tool touches no funds. Test on signet / small amounts.)');
    process.exit(0);
  }
  if (!nwc) { console.log('\nMissing the Nostr Wallet Connect string of your wallet: set SADAKA_NWC (or pass --nwc="...").'); process.exit(1); }
  // Paying is refused unless every safeguard is in place.
  const blockers = [];
  if (!opening) blockers.push('there is no single valid opening of this event (it fixes the instant and the zone)');
  if (!revoked) blockers.push("Google's revocation list could not be downloaded");
  if (!APP_SIGNATURE_DIGESTS_B64.length) blockers.push('no app signature is configured (APP_SIGNATURE_DIGESTS_B64 in common.mjs)');
  if (reached === 0) blockers.push('no relay could be reached');
  else if (reached < Math.min(MIN_RELAYS_TO_PAY, RELAYS.length)) blockers.push(`only ${reached} of ${RELAYS.length} relays answered: a single relay could be hiding records, which changes who is paid and how much. Try again, or check with netcheck.mjs`);
  // Without a closing, who is in the event is whatever the relays gave, and a relay that could
  // not show everything it holds makes that set a guess. With a closing the set is fixed, so a
  // truncated walk only affects the report of records left out.
  else if (!closing && truncated.length) blockers.push('a relay could not show everything it holds, so the list of recipients may be incomplete. Close the event (cerrar-evento.mjs) or try again');
  if (blockers.length) {
    console.log('\nNOT PAYING:'); blockers.forEach((b) => console.log('  - ' + b));
    process.exit(1);
  }
  // Each recipient's payment server sees the address this request comes from. Running the
  // tool through Tor (e.g. `torsocks node donante.mjs …`) hides the donor's IP from them.
  if (!/torsocks/.test(process.env.LD_PRELOAD || '')) console.log('\nNote: the recipients\' payment servers will see your IP address. To hide it, run this tool through Tor (torsocks).');
  console.log(`\nPaying ${porCabeza} sats each from your wallet (NWC)…`);
  // The loop (split frozen, no double payment, unknown outcomes, receipts written as it goes) is in pay-run.mjs.
  const done = await payAll({
    rows: pay, event, totalSats, dir: here, retryUncertain, newSplit,
    resolve: (cobro, msats) => resolverCobro(cobro, msats),
    payInvoice: (dest, msats) => nwcPagar(nwc, { ...dest, amountMsats: msats }),
    // Asked only about payments a previous run left in doubt, and it moves no money: it asks
    // your own wallet what became of that invoice, so an unknown outcome can be closed as paid
    // against a proof instead of being repeated or written off.
    lookupInvoice: (bolt11) => nwcConsultar(nwc, { bolt11 }),
  });
  if (done.refused) process.exit(1);
  console.log(`\nPaid ${done.paid}/${pay.length - done.late}` + (done.unknown ? `, ${done.unknown} with unknown outcome (check your wallet)` : '') + (done.failed ? `, ${done.failed} failed` : '') + `. Receipts in ${done.file}`);
  process.exit(done.paid === pay.length - done.late ? 0 : 1);
}
process.exit(0);
