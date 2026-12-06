// Closes an event: publishes the signed list of its records (closing.mjs).
//
//   node cerrar-evento.mjs --event=<name> [--publicar] [--sin-bloque-de-orden]
//
// Without --publicar it only shows what would be published. Run it once the people have had
// their time to publish: after the closing, a record that was left out is not paid (and the
// donor reports it, so an omission is a public fact).
//
// Every entry is VERIFIED before it goes in (verificar-registro.mjs), with the same rules the
// donor applies. Anyone can publish a Nostr event carrying this event's tag, so a closing built
// from everything with the tag is a closing an attacker fills: and because a closing is refused
// above MAX_RECORDS_IN_CLOSING, a few thousand junk notes used to be enough to make an event
// impossible to close — which means nobody in it gets paid. Now junk costs the attacker nothing
// and achieves nothing: it is counted and dropped.
import { writeFileSync, mkdirSync } from 'node:fs';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { newPool } from './nostr-pool.mjs';
import { fetchAllRecords, looksLikeRecord } from './nostr-fetch.mjs';
import { verifyRecord, recordFilterForClosing, loadRevocationList } from './verificar-registro.mjs';
import { fetchTipBlock } from '../attest-verify/verify-challenge.mjs';
import { orderBlockProblems, maxChallengeHeight } from './payout-rules.mjs';
import { stampDigest } from './ots-stamp.mjs';
import { RELAYS, KIND, eventTag, arg, OPERATOR_PUBKEYS, REVOCATION_URL, MAX_RECORD_BYTES } from './common.mjs';
import { openingD, pickOpening, EVENT_NAME } from './opening.mjs';
import { CLOSING_TAG, closingD, pickClosing, MAX_RECORDS_IN_CLOSING } from './closing.mjs';
import { show } from './safe-text.mjs';

const keyFile = join(homedir(), '.sadaka', 'operador.key');
const event = arg('event');
if (!event || !EVENT_NAME.test(event)) { console.error('usage: node cerrar-evento.mjs --event=<name> [--publicar]'); process.exit(2); }
if (!existsSync(keyFile)) { console.error(`No operator key (${keyFile}).`); process.exit(1); }
const sk = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex');
const pub = getPublicKey(sk);
if (!OPERATOR_PUBKEYS.includes(pub)) console.log(`⚠️  This key (${pub}) is not in OPERATOR_PUBKEYS: donors will ignore its closing.`);

const pool = newPool();
const connect = (r) => pool.ensureRelay(r, { connectionTimeout: 8000 });

// 1) The opening: a closing belongs to one opening, so that the pair cannot be mixed up.
const got = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], authors: OPERATOR_PUBKEYS, '#d': [openingD(event)] }, { connect });
const { opening, problems } = pickOpening(got.events, event, OPERATOR_PUBKEYS);
if (!opening) { console.error(`No single valid opening of "${event}": ${problems.join('; ')}`); pool.close(RELAYS); process.exit(1); }

// 2) There can be only one closing.
const prev = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], authors: OPERATOR_PUBKEYS, '#d': [closingD(event)] }, { connect });
if (pickClosing(prev.events, event, OPERATOR_PUBKEYS, opening).closing) { console.error(`This event is already closed. A second closing would make donors disagree; none would be accepted.`); pool.close(RELAYS); process.exit(1); }
// Not before the opening's collection window is over. The window is the deadline the operator
// committed to in advance, and closing early would leave out people who still had time to
// publish — who would then have a valid record missing from the closing, which is exactly what
// an omission looks like and what the operator cannot be allowed to cause by being impatient.
// An opening without a window (the ones made before this existed) sets no deadline, so there is
// nothing to wait for.
if (opening.closesAtMs !== null && Date.now() < opening.closesAtMs) {
  const falta = Math.ceil((opening.closesAtMs - Date.now()) / 60_000);
  const cierra = new Date(opening.closesAtMs).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
  console.error(`Too early: the opening collects records until ${cierra} Madrid (${falta} min away). Closing now would leave out people who still have time, and a record left out of a closing is indistinguishable from one the operator omitted.`);
  pool.close(RELAYS); process.exit(1);
}

// 3) Every record of the event that the relays will give. This is the one moment where the
//    operator's view matters, so a relay that could not show everything is a reason to stop.
const tag = eventTag(event);
// Each entry is verified AS IT ARRIVES, with the same rules the donor applies: see the note at
// the top of this file. So junk never reaches memory, and the count of records is a count of
// people, which is what MAX_RECORDS_IN_CLOSING is meant to limit.
const roots = JSON.parse(readFileSync(new URL('../attest-verify/roots.json', import.meta.url), 'utf8'));
const revoked = await loadRevocationList(REVOCATION_URL).catch(() => null);
if (!revoked) console.log("⚠️  Google's revocation list could not be downloaded: a phone with a revoked key would not be caught by this closing. Donors check it again themselves.");
// Dropped for SIZE is counted on its own. Everything else dropped here is junk somebody
// published with the tag; an oversized entry could also be an honest record from an app that
// writes bigger ones than MAX_RECORD_BYTES allows, and that would be a real person left out, so
// it is never lumped in with the junk.
let oversized = 0;
const accept = recordFilterForClosing({
  cheap: (e) => {
    const right = !!e && e.kind === KIND && typeof e.content === 'string' && Array.isArray(e.tags)
      && e.tags.some((t) => Array.isArray(t) && t[0] === 't' && t[1] === tag);
    if (right && e.content.length > MAX_RECORD_BYTES) { oversized++; return false; }
    return right && looksLikeRecord(e);
  },
  verify: (e) => verifyRecord(e, { roots, revoked, opening, online: true, strictBlock: false }),
});
const fetched = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], '#t': [tag] }, { accept, connect });
pool.close(RELAYS);
const reached = fetched.stats.filter((s) => !s.error).length;
const truncated = fetched.stats.filter((s) => s.truncated);
for (const s of fetched.stats) if (s.error) console.log(`⚠️  ${s.relay}: ${show(s.error)}`);
for (const s of truncated) console.log(`⚠️  ${s.relay} could not show everything it holds: ${show(s.truncated)}`);

// Deterministic order, so that anyone who repeats this gets the same list.
const ids = fetched.events.map((e) => e.id).sort();
const w = (ms) => new Date(ms).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
console.log(`Event:    ${show(event)}`);
console.log(`Opening:  ${opening.id.slice(0, 12)} (instant ${w(opening.instantMs)} Madrid)`);
console.log(`Relays:   ${reached} of ${RELAYS.length} answered` + (truncated.length ? `, ${truncated.length} could not show everything` : ''));
console.log(`Records:  ${ids.length} verified` + (fetched.dropped ? `, ${fetched.dropped} entr${fetched.dropped === 1 ? 'y' : 'ies'} with this event's tag dropped (junk, or a challenge that does not hold up)` : ''));
if (oversized) console.log(`⚠️  ${oversized} entr${oversized === 1 ? 'y was' : 'ies were'} larger than a record may be (${MAX_RECORD_BYTES} bytes) and were not even read. If the app now writes bigger records, raise MAX_RECORD_BYTES in common.mjs: otherwise those are real people being left out.`);
if (!ids.length) { console.error('\nNothing to close: no record of this event was found.'); process.exit(1); }
if (ids.length > MAX_RECORDS_IN_CLOSING) { console.error(`\nToo many records for one closing (${ids.length} > ${MAX_RECORDS_IN_CLOSING}).`); process.exit(1); }
if (reached < 2) { console.error('\nFewer than two relays answered: the list could be missing records. Not closing.'); process.exit(1); }
if (truncated.length) { console.error('\nA relay could not show everything it holds, so the list may be incomplete. Not closing; try again (or from a better connection).'); process.exit(1); }

// ---------- keep the records, not just their names ----------
// A closing lists ids. An id is useless on its own: the donor has to GET the record to verify
// the chip, the time, the gestures and the location, and it gets it from the relays. Relays are
// a transport, not an archive — on 6-dic-2026 records published the evening before were served
// by two of four relays the next morning, one of which had reported the publish as accepted.
// A record that falls off every relay is still perfectly valid and completely unpayable.
//
// So the operator keeps what it just verified. It has it in memory already; throwing it away and
// keeping only the hash of it was the mistake. These files make the operator an archive without
// asking it to be trusted for anything: the id of a Nostr event IS the hash of its content, so a
// record handed over from here can only be the record the closing named. Anybody else who keeps
// a copy is just as good an archive, which is the point — see donante.mjs --archivo.
// Beside the closing file (`cierre-<event>.json`, written relative to the working directory too):
// the two belong together, and a donor given one should be given the other.
const recordsDir = `registros-${event}`;
try {
  mkdirSync(recordsDir, { recursive: true });
  for (const e of fetched.events) writeFileSync(join(recordsDir, `${e.id}.json`), JSON.stringify(e));
  console.log(`Kept:     ${fetched.events.length} record(s) in ${recordsDir}/ (a donor can verify from here if the relays drop them: donante.mjs --archivo=…)`);
} catch (e) {
  // Not fatal: the closing is still correct, the archive is simply missing.
  console.log(`⚠️  the records could not be kept in ${recordsDir}: ${show(e?.message || String(e))}. The closing is unaffected, but nothing here will outlive the relays.`);
}

// The block that decides the ORDER in which the cap per shared factory key is applied. It has to
// be a block that did not exist when the records were made, so that nobody could generate keys to
// win the places under the cap (payout-rules.mjs, orderSeed). The tip at closing time is such a
// block: the closing happens after the instant, by definition.
//
// "Did not exist yet" is checked by HEIGHT as well as by time, because a block timestamp is not a
// clock: consensus only asks that it beat the median of the previous eleven and stay under two
// hours ahead of network time. So a block mined BEFORE the instant can carry a timestamp after
// it, and naming that one would seed the order with a hash that already existed. Heights cannot
// be post-dated, and every record's own height was checked against the explorer when it was
// verified above, so the tip must sit above all of them. The donor repeats both checks.
let orderBlock = null;
try {
  const maxAltura = maxChallengeHeight(fetched.events.map((e) => {
    try { return JSON.parse(JSON.parse(e.content).transcript).block_height; } catch { return null; }
  }));
  const tip = await fetchTipBlock();
  const malo = orderBlockProblems(tip, { instantMs: opening.instantMs, maxChallengeHeight: maxAltura });
  if (malo.length) throw new Error(`the explorer's latest block will not do: ${malo[0]}`);
  orderBlock = { hash: tip.hash, height: tip.height, timestamp: tip.timestamp };
  console.log(`Order:    block ${tip.height} (${tip.hash.slice(0, 12)}…) decides the order of the cap per shared factory key`);
} catch (e) {
  console.log(`⚠️  No block could be had for the order of the cap (${show(e?.message || String(e))}). The closing will not carry one, and donors will fall back to an order that an attacker with a leaked factory key could aim for. Try again with a working explorer.`);
}

const content = { v: 1, type: 'sadaka-close', event, opening_id: opening.id, closed_at_ms: Date.now(), records: ids, ...(orderBlock ? { order_block: orderBlock } : {}) };
if (!process.argv.includes('--publicar')) { console.log('\nNot published (add --publicar).'); process.exit(0); }

// A closing is published once and never again (that is what stops an operator from relisting an
// event after the fact), so everything missing from it is missing for good. Without the order
// block, the cap per shared factory key falls back to an order an attacker with a leaked key can
// aim for — and the usual reason it is missing is simply that no block has been mined since the
// instant yet, which fixes itself by waiting ten minutes. Warning and publishing anyway turns a
// wait into a permanent loss, so the tool refuses and the operator has to say out loud that the
// event is worth closing without it.
if (!orderBlock && !process.argv.includes('--sin-bloque-de-orden')) {
  console.error('\nREFUSED: this closing would carry no block to order the cap, and a closing cannot be');
  console.error('republished. If the message above says the explorer is behind the instant, wait for a');
  console.error('block (ten minutes on average) and run this again. To close without one anyway — because');
  console.error('nobody can be paid until the event closes and waiting costs more than the weaker order —');
  console.error('add --sin-bloque-de-orden.');
  process.exit(1);
}

const pool2 = newPool();
const ev = finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000), tags: [['d', closingD(event)], ['t', CLOSING_TAG]], content: JSON.stringify(content) }, sk);
const res = await Promise.allSettled(pool2.publish(RELAYS, ev));
res.forEach((r, i) => console.log(`  ${RELAYS[i]}: ${r.status === 'fulfilled' ? 'published' : 'failed (' + show(r.reason?.message || r.reason) + ')'}`));
pool2.close(RELAYS);
if (!res.some((r) => r.status === 'fulfilled')) { console.error('Not published anywhere.'); process.exit(1); }
const out = `cierre-${event}.json`;
writeFileSync(out, JSON.stringify(ev, null, 1));
try {
  const stamp = await stampDigest(Buffer.from(ev.id, 'hex'));
  writeFileSync(`${out}.ots`, stamp.ots);
  console.log(`Sealed with OpenTimestamps by ${stamp.calendars.length} calendars (${out}.ots).`);
} catch (e) { console.log('OpenTimestamps sealing failed: ' + show(e.message)); }
console.log(`\nClosing ${ev.id} published with ${ids.length} records. Saved ${out}.`);
console.log(`Donors: node donante.mjs --event=${event} --total=<sats>`);
process.exit(0);
