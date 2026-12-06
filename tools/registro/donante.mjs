// Donor tool: downloads an event's records from Nostr, verifies each one without trusting anyone,
// removes duplicates (one phone = one payout) and lists whom to pay.
// usage: node donante.mjs [--event=prueba] [--online] [--archivo=<folder>] [--guardar=<folder>|--no-guardar] [--evidencia=<folder>]
//      payment v1 (non-custodial): [--total=<sats>] [--pagar]   with the wallet's NWC string in the SADAKA_NWC
//      environment variable (or --nwc="nostr+walletconnect://...").
// The event's signed opening (opening.mjs) fixes its instant and its zone, the same for everyone. Only
// challenges done at that instant, against that zone, count: that way a phone cannot reinstall the app
// and do another challenge later, nor pick its own zone. Without a valid opening nothing is paid.
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyEvent } from 'nostr-tools/pure';
import { newPool } from './nostr-pool.mjs';
import { RELAYS, KIND, eventTag, arg, APP_SIGNATURE_DIGESTS_B64, REVOCATION_URL,
  MAX_PAYOUTS_PER_SHARED_KEY, OPERATOR_PUBKEYS, MIN_OS_PATCH_LEVEL, MIN_RELAYS_TO_PAY } from './common.mjs';
import { applyPayoutRules, orderBlockProblems, maxChallengeHeight } from './payout-rules.mjs';
import { pickOpening, openingD, EVENT_NAME } from './opening.mjs';
import { pickClosing, closingD } from './closing.mjs';
import { fetchAllRecords, fetchByIds, looksLikeRecord, readRecordsFrom } from './nostr-fetch.mjs';
import { repartir, resolverCobro, nwcPagar, nwcConsultar } from './pagos.mjs';
import { payAll, loadSplits, planSplit } from './pay-run.mjs';
import { verifyRecord, loadRevocationList } from './verificar-registro.mjs';
import { fetchBlock } from '../attest-verify/verify-challenge.mjs';
import { zoneBoundProblems, timeBoundProblems } from '../deteccion/alcance.mjs';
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
  revoked = await loadRevocationList(REVOCATION_URL);
  console.log(`Revocation list: ${Object.keys(revoked.entries).length} revoked or suspended certificates`);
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
    // WHY the event was opened. Every other claim in this run is checked against something; this
    // one used to be the operator's word. If the opening carries evidence, it is shown, and
    // --evidencia=<folder> checks that the folder the operator handed over is the very one the
    // opening committed to, before anybody looked at it.
    if (opening.evidence) {
      const e = opening.evidence;
      // An opening that does not state how many distinct observations saw a finding is not
      // treated as if it did. "3 sources" and "3 observations" are different claims, and the
      // weaker one must not be printed under the stronger word just because it is the number
      // that happens to be there.
      const sabido = e.found.every((f) => Number.isInteger(f.independientes));
      const indep = (f) => (f.independientes ?? f.sources);
      console.log(`  Opened on evidence ${e.sha256.slice(0, 12)}…: ${e.found.length} finding(s) in this zone, each seen by ${Math.min(...e.found.map(indep))}+ ${sabido ? 'independent observation(s)' : 'SOURCE(S) — this opening does not say how many of them are one observation'}`);
      for (const f of e.found) {
        // Two numbers, because they are not the same and the gap between them matters: how many
        // reported it, and how many distinct observations that actually is.
        const nota = !Number.isInteger(f.independientes)
          ? '  ← how many of these are ONE observation is not recorded'
          : (f.independientes < f.sources ? `  ← ${f.sources} sources, but only ${f.independientes} distinct observation(s)` : '');
        const cuantas = Number.isInteger(f.independientes) ? `, ${f.independientes} independent` : '';
        console.log(`    ${madrid(f.time_ms).dia} ${madrid(f.time_ms).hora}  ${f.lat.toFixed(2)}, ${f.lon.toFixed(2)}  M${f.mag ?? '?'}  ${f.sources} source(s)${cuantas}${nota}`);
      }
      // Does the zone reach further than the earthquake supports? The opening cannot be trusted
      // to have checked itself, so this is recomputed here from the positions and magnitudes the
      // opening carries. The attack it catches is a REAL earthquake with REAL sources and a zone
      // stretched two thousand kilometres to cover somebody who was never affected.
      const reach = zoneBoundProblems(e.found, {
        minLat: z.lat_min_udeg / 1e6, maxLat: z.lat_max_udeg / 1e6, minLon: z.lon_min_udeg / 1e6, maxLon: z.lon_max_udeg / 1e6 });
      if (reach.ok) console.log(`    ✓ the zone stays within what the evidence supports (furthest corner ${reach.worst.km.toFixed(0)} km, limit ${reach.worst.allowedKm} km)`);
      else if (e.wide_zone) {
        console.log(`    ⚠️  the zone reaches ${reach.worst.km.toFixed(0)} km from the nearest finding, past the ${reach.worst.allowedKm} km its magnitude supports.`);
        console.log(`        The operator signed a reason: "${show(e.wide_zone, 300)}"`);
        console.log('        Judge it yourself: that reason is the whole justification for paying anyone in the far part of this zone.');
      } else {
        console.log(`    ⚠️  the zone reaches ${reach.worst.km.toFixed(0)} km from the nearest finding, past the ${reach.worst.allowedKm} km its magnitude supports, AND NO REASON IS GIVEN.`);
        console.log('        People far from the disaster can be paid out of this event. Consider not paying it.');
      }
      // And WHEN. Recomputed here rather than taken on the opening's word, same as the zone.
      const when = timeBoundProblems(e.found, opening.instantMs, e.channel || 'desastre');
      const dias = when.fromMs ? ((opening.instantMs - when.fromMs) / 86_400_000).toFixed(1) : '?';
      if (!when.earliestMs) console.log(`    (channel "${show(String(e.channel || 'desastre'), 32)}" has no timing window stated yet: nothing is checked about when this was run. The challenge is ${dias} days after the disaster.)`);
      else if (when.ok) console.log(`    ✓ the challenge is ${dias} days after the disaster, inside the window this channel allows`);
      else {
        const excuse = when.when === 'soon' ? e.early : e.late;
        console.log(`    ⚠️  ${when.problems[0]}.`);
        if (when.when === 'soon') console.log('        Run that early, an event pays whoever still has a charged phone, a network and two free hands — which is whoever still has a house.');
        if (excuse) {
          console.log(`        The operator signed a reason: "${show(excuse, 300)}"`);
          console.log('        Judge it yourself.');
        } else {
          console.log('        AND NO REASON IS GIVEN.');
        }
      }
      const dir = arg('evidencia', '');
      if (!dir) console.log('    (--evidencia=<folder> checks the manifest against this hash, and the sources\' raw answers against the manifest)');
      else {
        try {
          const body = readFileSync(join(dir, 'manifiesto.json'), 'utf8');
          const got = createHash('sha256').update(body).digest('hex');
          if (got !== e.sha256) console.log(`    ⚠️  that folder's manifest hashes to ${got.slice(0, 12)}…, NOT what this opening names. It is evidence for something else.`);
          else {
            console.log('    ✓ the manifest is the one this opening names');
            // And the manifest is only worth what its sources are: each raw answer is checked
            // against the hash the manifest recorded for it, so a doctored answer shows up.
            const m = JSON.parse(body);
            let bad = 0;
            for (const src of m.sources || []) {
              const raw = readFileSync(join(dir, src.file));
              if (createHash('sha256').update(raw).digest('hex') !== src.sha256) { bad++; console.log(`    ⚠️  ${show(src.source, 20)}: the kept answer does not match the hash in the manifest`); }
            }
            if (!bad) console.log(`    ✓ the raw answer of each of the ${(m.sources || []).length} source(s) matches the manifest`);
            console.log('    (what the manifest does NOT prove by itself is WHEN the sources said it: that is manifiesto.json.ots, which an OpenTimestamps client checks against a Bitcoin block)');
          }
        } catch (err) { console.log(`    ⚠️  the evidence folder could not be read: ${show(err?.message || String(err), 160)}`); }
      }
    } else {
      console.log('  Opened on no stated evidence: that this disaster happened is the operator\'s word. Everything else here is checked.');
    }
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
// ---------- records from a folder, when the relays no longer have them ----------
// Relays are a transport, not an archive: on 6-dic-2026 records published the evening before
// were served by two relays of four the next morning, one of which had reported the publish as
// accepted. A record that falls off every relay is still perfectly valid and, until now, could
// not be paid — the message below used to be the end of the story.
//
// This changes WHERE the bytes come from and nothing else. The id of a Nostr event is the hash
// of its content, so a file can only supply the record the closing already named: anything else
// has another id and is not in the list. The signature and the id are checked here, and then it
// goes through exactly the same verifyRecord as a record off a relay — chip, time, gestures,
// location, block header. A folder is not trusted; it is read.
//
// Which is why anyone's copy will do: the operator's (cerrar-evento.mjs writes
// registros-<event>/), the phone's own, a donor who kept one from last time.
const archiveDir = arg('archivo', '');
let archive = { events: [], problems: [] };
if (archiveDir) {
  const r = readRecordsFrom(archiveDir, {
    readdir: (d) => readdirSync(d),
    readFile: (n) => readFileSync(join(archiveDir, n), 'utf8'),
    verify: verifyEvent,
    kind: KIND,
  });
  if (r.fatal) console.log(`\u26a0\ufe0f  the archive ${show(archiveDir, 120)} could not be read: ${show(r.fatal, 160)}`);
  else {
    archive = r;
    console.log(`Archive ${show(archiveDir, 120)}: ${r.events.length} record(s) read` + (r.problems.length ? `, ${r.problems.length} file(s) ignored` : ''));
    if (verbose) for (const p of r.problems) console.log(`     ignored ${show(p.name, 80)}: ${show(p.why, 140)}`);
    else if (r.problems.length) console.log('     (--verbose to see which)');
  }
}

// What the event is made of: the closing decides if there is one.
let uniq;
if (closing) {
  uniq = byIds.events;
  if (byIds.missing.length && archive.events.length) {
    // Only ids the closing named, and only those no relay gave: the archive fills gaps, it does
    // not add people. A file claiming an id that is not in the closing changes nothing.
    const wanted = new Set(byIds.missing);
    const rescued = archive.events.filter((e) => wanted.has(e.id));
    if (rescued.length) {
      uniq = [...uniq, ...rescued];
      byIds.missing = byIds.missing.filter((id) => !rescued.some((e) => e.id === id));
      console.log(`${rescued.length} record(s) of the closing came from the archive instead of the relays, and are verified the same way.`);
    }
  }
  if (byIds.missing.length) console.log(`⚠️  ${byIds.missing.length} record(s) of the closing are on no relay any more and are not in any archive given with --archivo: they cannot be checked or paid.`);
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
// One record at a time, with exactly the rules the operator applied when closing the event
// (verificar-registro.mjs), so that what is in a closing is what a donor accepts.
for (const ev of uniq) rows.push(await verifyRecord(ev, { roots, revoked, opening, online: online || ejecutar, strictBlock: ejecutar }));
for (const r of rows) r.hora = Number.isSafeInteger(r.instant) ? madrid(r.instant).hora : null;

// ---------- and keep a copy, because the relays will not ----------
// Every record here has just been verified from scratch. Writing it down costs nothing and is
// the only thing standing between a valid record and the day the relays drop it (measured
// 6-dic-2026: two relays of four, overnight). It saves by DEFAULT and says so, because silent
// loss is worse than an unexpected folder, and --no-guardar turns it off.
//
// The donor is the right one to do this, better than the operator: anybody who verifies can
// archive, and then no single party is the keeper of the proof. The files are plain signed
// events, so any of these copies feeds any other donor's --archivo.
if (!process.argv.includes('--no-guardar')) {
  const keep = rows.map((r, i) => (r.genuine ? uniq[i] : null)).filter(Boolean);
  if (keep.length) {
    const dir = arg('guardar', `registros-${event}`);
    try {
      mkdirSync(dir, { recursive: true });
      for (const e of keep) writeFileSync(join(dir, `${e.id}.json`), JSON.stringify(e));
      console.log(`Kept ${keep.length} verified record(s) in ${show(dir, 120)}/ — pass it as --archivo to a later run, or to another donor, if the relays drop them (--no-guardar to skip).\n`);
    } catch (e) {
      console.log(`⚠️  could not keep the records in ${show(dir, 120)}: ${show(e?.message || String(e), 160)}. Nothing here will outlive the relays.\n`);
    }
  }
}
// The order in which the cap per shared factory key is applied comes from a Bitcoin block the
// closing names, mined after the challenge: see orderSeed in payout-rules.mjs. The block is
// checked against an explorer, because it decides WHO gets paid when the cap bites.
let orderSeed = null;
const orderProblems = [];
if (closing?.orderBlock) {
  if (!online && !ejecutar) orderProblems.push('the block that decides the order of the cap was not checked (add --online)');
  else {
    try {
      const b = await fetchBlock(closing.orderBlock.hash);
      if (b.height !== closing.orderBlock.height) throw new Error(`the block is at height ${b.height}, not ${closing.orderBlock.height}`);
      if (b.timestamp !== closing.orderBlock.timestamp) throw new Error('the block time in the closing is not the block\'s');
      // The rule itself lives in payout-rules.mjs, so the operator who picked this block and the
      // donor who checks it apply the same one. It asks for a timestamp at or after the instant
      // AND a height above every challenge block: a block timestamp is not a clock, so "after
      // the instant" alone can be a block that already existed when the records were made.
      const malo = orderBlockProblems(b, {
        instantMs: opening ? opening.instantMs : null,
        maxChallengeHeight: maxChallengeHeight(rows.map((r) => r.bloque)),
        closedAtMs: closing.closedAtMs,
      });
      if (malo.length) throw new Error(malo[0]);
      orderSeed = closing.orderBlock.hash;
    } catch (e) { orderProblems.push('the block that decides the order of the cap does not hold up: ' + (e?.message || String(e))); }
  }
} else if (closing) {
  orderProblems.push('this closing names no block for the order of the cap per shared factory key, so that order is one an attacker with a leaked factory key could have aimed for (it only matters if the cap bites)');
}
for (const p of orderProblems) console.log(`⚠️  ${show(p, 400)}`);
applyPayoutRules(rows, { maxPerSharedKey: MAX_PAYOUTS_PER_SHARED_KEY, orderSeed });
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
  // Only a closing that CLAIMS an order block and then fails to back it up blocks paying: a
  // closing with none is older than this rule, and its order merely cannot be trusted against a
  // grinder. Deciding who is paid on a block the operator made up is a different matter.
  if (closing?.orderBlock && !orderSeed) blockers.push('the closing names a block for the order of the cap and that block does not check out');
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
  // A refusal to start (another paying run holds the lock) arrives as an exception, because
  // inside payAll it must be impossible to ignore. Here it has to read like every other refusal:
  // a stack trace from the tool that pays looks like a crash, and what people do after a crash is
  // run it again — which is the very thing the lock is there to stop. No money has moved at this
  // point: the lock is taken before anything is read or paid.
  let done;
  try {
    done = await payAll({
      rows: pay, event, totalSats, dir: here, retryUncertain, newSplit,
      resolve: (cobro, msats) => resolverCobro(cobro, msats),
      payInvoice: (dest, msats) => nwcPagar(nwc, { ...dest, amountMsats: msats }),
      // Asked only about payments a previous run left in doubt, and it moves no money: it asks
      // your own wallet what became of that invoice, so an unknown outcome can be closed as paid
      // against a proof instead of being repeated or written off.
      lookupInvoice: (bolt11) => nwcConsultar(nwc, { bolt11 }),
    });
  } catch (e) {
    console.log(`\nNOT PAYING: ${show(e?.message || String(e), 400)}`);
    console.log('Nothing was paid in this run: this is refused before anything is read or sent.');
    process.exit(1);
  }
  if (done.refused) process.exit(1);
  console.log(`\nPaid ${done.paid}/${pay.length - done.late}` + (done.unknown ? `, ${done.unknown} with unknown outcome (check your wallet)` : '') + (done.failed ? `, ${done.failed} failed` : '') + `. Receipts in ${done.file}`);
  process.exit(done.paid === pay.length - done.late ? 0 : 1);
}
process.exit(0);
