// Self-test of the donor tool's rules that need no network:  node selftest.mjs
import { applyPayoutRules, orderBlockProblems, maxChallengeHeight } from './payout-rules.mjs';
import { KIND } from './common.mjs';
import { fetchAllRecords, looksLikeRecord, readRecordsFrom } from './nostr-fetch.mjs';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { payAll, planSplit, loadSplits } from './pay-run.mjs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { createHash } from 'node:crypto';
import { stampDigest, checkTimestampBytes } from './ots-stamp.mjs';
import { show } from './safe-text.mjs';
import { parseOpening, pickOpening, openingD, OPENING_TAG, madridToMs } from './opening.mjs';
import { parseClosing, pickClosing, closingD, CLOSING_TAG, MAX_RECORDS_IN_CLOSING } from './closing.mjs';
import { fetchByIds } from './nostr-fetch.mjs';
import { newPool } from './nostr-pool.mjs';
import { startTestRelay } from './test-relay.mjs';
import { nwcPagar, testInvoice, requestJson, resolverCobro } from './pagos.mjs';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { encrypt, decrypt } from 'nostr-tools/nip04';

let failed = 0;
const check = (cond, what) => { if (!cond) { failed++; console.error('FAIL  ' + what); } };
const row = (key, device, shared, instant = 1000) => ({ ok: true, problems: [], key, device, shared, instant });

// ---------- payout rules ----------
{
  const rows = applyPayoutRules([row('k1', 'A', false), row('k2', 'A', false), row('k3', 'B', false)], { maxPerSharedKey: 200 });
  check(rows.filter((r) => r.ok).length === 2, 'individual key: a second record from the same phone is a duplicate');
}
{
  const rows = applyPayoutRules([row('k1', 'A', false), row('k1', 'B', false)], { maxPerSharedKey: 200 });
  check(rows.filter((r) => r.ok).length === 1, 'the same record key twice is a duplicate');
}
{
  const rows = applyPayoutRules(Array.from({ length: 250 }, (_, i) => row('k' + String(i).padStart(3, '0'), 'BATCH', true)), { maxPerSharedKey: 200 });
  check(rows.filter((r) => r.ok).length === 200, 'shared factory key: 200 neighbours with the same model are paid, not just one');
  check(rows.filter((r) => !r.ok).every((r) => r.problems.some((p) => p.includes('cap'))), 'shared factory key: beyond the cap the reason is stated');
}
{
  const rows = applyPayoutRules([...Array.from({ length: 5 }, (_, i) => row('a' + i, 'BATCH1', true)), ...Array.from({ length: 5 }, (_, i) => row('b' + i, 'BATCH2', true)),
    row('m1', 'P1', false), row('m2', 'P2', false)], { maxPerSharedKey: 3 });
  check(rows.filter((r) => r.ok).length === 3 + 3 + 2, 'the cap is per shared key; phones with an individual key are not capped');
}
{
  const a = applyPayoutRules([row('z', 'B', true), row('a', 'B', true), row('m', 'B', true)], { maxPerSharedKey: 2 }).filter((r) => r.ok).map((r) => r.key);
  const b = applyPayoutRules([row('m', 'B', true), row('z', 'B', true), row('a', 'B', true)], { maxPerSharedKey: 2 }).filter((r) => r.ok).map((r) => r.key);
  check(JSON.stringify(a) === JSON.stringify(b), 'the result does not depend on the order the records arrive in');
  // The same record published twice (two event ids): whichever arrives first, the same one is kept.
  const twice = (order) => applyPayoutRules(order.map((id) => ({ ...row('k', 'A', false), id })), { maxPerSharedKey: 200 }).filter((r) => r.ok).map((r) => r.id);
  check(JSON.stringify(twice(['e2', 'e1'])) === JSON.stringify(twice(['e1', 'e2'])) && twice(['e2', 'e1']).length === 1, 'a record published twice: the same copy is kept whatever the arrival order');
}
{
  const bad = { ok: false, problems: ['x'], key: 'k', device: 'A', shared: false, instant: 1 };
  const rows = applyPayoutRules([bad, row('k', 'A', false)], { maxPerSharedKey: 200 });
  check(rows.filter((r) => r.ok).length === 1, 'an invalid record does not block a valid one');
}

// ---------- paging through a relay ----------
const fakeRelay = (events, cap) => ({
  calls: 0,
  async querySync(_relays, f) {
    this.calls++;
    return events.filter((e) => f.until === undefined || e.created_at <= f.until)
      .sort((a, b) => b.created_at - a.created_at).slice(0, Math.min(cap, f.limit ?? cap));
  },
});
const ev = (i, t) => ({ id: 'id' + i, created_at: t, content: '{}' });
{
  const all = Array.from({ length: 1234 }, (_, i) => ev(i, 10_000 + i));
  const pool = fakeRelay(all, 100);
  const { events } = await fetchAllRecords(pool, ['r'], {}, { pageSize: 500 });
  check(events.length === 1234, `paging: all 1234 records are fetched from a relay that returns 100 at a time (got ${events.length})`);
}
{
  // A flood: 1000 junk events in the same second, newer than the 50 real ones.
  const junk = Array.from({ length: 1000 }, (_, i) => ev('j' + i, 50_000));
  const real = Array.from({ length: 50 }, (_, i) => ev('r' + i, 40_000 + i));
  const pool = fakeRelay([...junk, ...real], 100);
  const { events } = await fetchAllRecords(pool, ['r'], {}, { pageSize: 500 });
  check(real.every((r) => events.some((e) => e.id === r.id)), 'paging: a flood of junk in one second does not hide the older, real records');
  check(pool.calls < 100, 'paging: it terminates');
}
{
  const good = fakeRelay([ev(1, 5), ev(2, 6)], 100);
  const pool = { async querySync(relays, f) { if (relays[0] === 'down') throw new Error('down'); return good.querySync(relays, f); } };
  const { events, stats } = await fetchAllRecords(pool, ['down', 'ok'], {});
  check(events.length === 2 && stats[0].error === 'down', 'paging: a relay that fails does not stop the others');
}
{
  // A relay that hides records: the merge across relays covers for it, and it shows in the counts.
  const full = Array.from({ length: 100 }, (_, i) => ev(i, 20_000 + i));
  const pool = { async querySync(relays, f) { return fakeRelay(relays[0] === 'honest' ? full : full.slice(0, 10), 40).querySync(relays, f); } };
  const { events, stats } = await fetchAllRecords(pool, ['censor', 'honest'], {});
  check(events.length === 100 && stats[0].held === 10 && stats[1].held === 100, 'relays: one that returns 10 of 100 records does not hide the other 90, and its count says so');
  const { stats: st2 } = await fetchAllRecords(pool, ['honest', 'censor'], {});
  check(st2[0].held === 100 && st2[1].held === 10 && st2[1].got === 0, 'relays: the count of what each relay holds does not depend on the order they are asked in');
}
{
  // Anyone can publish to a relay. Two ways of making it lose records without any error
  // (cold audit, C-2), both of which must now be REPORTED so that the relay does not count:
  const sorted = (events, cap) => ({ async querySync(_r, f) { return events.filter((e) => f.until === undefined || e.created_at <= f.until).sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1)).slice(0, Math.min(cap, f.limit ?? cap)); } });
  const honest = Array.from({ length: 50 }, (_, i) => ev('h' + String(i).padStart(3, '0'), 1000 + i));
  // 1) 600 junk events in the very second of one record, sorting before it: that record cannot be reached.
  const victim = honest[20];
  const junkSecond = Array.from({ length: 600 }, (_, i) => ev('a' + String(i).padStart(4, '0'), victim.created_at));
  let r = await fetchAllRecords(sorted([...honest, ...junkSecond], 500), ['r'], {});
  check(!r.events.some((e) => e.id === victim.id) && !!r.stats[0].truncated, 'relays: a second flooded beyond what the relay returns is reported as truncated (the record in it cannot be reached)');
  // 2) the honest records buried under more junk than the tool will read.
  const junkMany = Array.from({ length: 3000 }, (_, i) => ev('j' + i, 5000 + i));
  r = await fetchAllRecords(sorted([...honest, ...junkMany, ev('x1', 9001)], 500), ['r'], {}, { maxPerRelay: 2000 });
  check(honest.every((h) => !r.events.some((e) => e.id === h.id)) && !!r.stats[0].truncated, 'relays: stopping at the cap is reported as truncated, not as "this is all there is"');
  r = await fetchAllRecords(sorted([...honest, ...junkMany], 500), ['r'], {}, { maxPages: 3 });
  check(!!r.stats[0].truncated, 'relays: running out of pages is reported as truncated');
  // And an ordinary relay, read to the end, is NOT reported: few records, some sharing a second.
  const few = [ev('a', 100), ev('b', 100), ev('c', 100), ev('d', 101), ev('e', 99)];
  r = await fetchAllRecords(sorted(few, 500), ['r'], {});
  check(r.events.length === 5 && r.stats[0].error === null, 'relays: a relay read to the end is not reported as truncated');
  r = await fetchAllRecords(sorted(Array.from({ length: 1234 }, (_, i) => ev('n' + i, 10_000 + Math.floor(i / 3))), 100), ['r'], {});
  check(r.events.length === 1234 && r.stats[0].error === null, 'relays: 1234 records, three per second, through a relay that returns 100 at a time: all read, nothing reported');
  // What another relay already gave says nothing about this one: each is read to its own end.
  const both = Array.from({ length: 300 }, (_, i) => ev('s' + String(i).padStart(3, '0'), 2000 + Math.floor(i / 10)));
  const pool = { async querySync(relays, f) { return sorted(relays[0] === 'full' ? both : both.filter((_, i) => i % 2 === 0), 40).querySync(relays, f); } };
  r = await fetchAllRecords(pool, ['half', 'full'], {});
  check(r.events.length === 300 && r.stats[1].held === 300 && r.stats[0].held === 150, 'relays: the second relay is walked on its own account (it holds records the first did not give)');
}
{
  const endless = { n: 0, async querySync() { this.n++; return [ev('x' + this.n, 1_000_000 - this.n)]; } };
  const { events, stats } = await fetchAllRecords(endless, ['r'], {}, { maxPages: 20 });
  check(events.length === 20 && !!stats[0].truncated, 'paging: bounded even if a relay never runs out, and reported as not read to the end');
}
check(looksLikeRecord({ id: 'a', created_at: 1, content: '{"v":1}' }) && !looksLikeRecord({ id: 'a', created_at: 1, content: 'x'.repeat(300_000) })
  && !looksLikeRecord({ id: 'a', created_at: 1, content: 'hello' }) && !looksLikeRecord(null), 'pre-filter: oversized or non-JSON content is dropped before verification');


{
  // What a hostile relay or a flood adds is dropped on arrival, and still counted.
  const mixed = [ev(1, 10), { id: 'big', created_at: 11, content: '{' + 'x'.repeat(300_000) }, { id: 'txt', created_at: 12, content: 'hello' }, ev(2, 13)];
  const { events, dropped } = await fetchAllRecords(fakeRelay(mixed, 100), ['r'], {}, { accept: (e) => looksLikeRecord(e) });
  check(events.length === 2 && dropped === 2, 'download: oversized or non-record events are dropped on arrival and counted');
}

// ---------- the event opening: who may say when and where ----------
{
  const opSk = generateSecretKey(), op = getPublicKey(opSk), strangerSk = generateSecretKey();
  const body = (over = {}) => ({ v: 1, type: 'sadaka-open', event: 'riada-1', instant_ms: 1_800_000_000_000 - (1_800_000_000_000 % 15_000),
    zone: { lat_min_udeg: 39_300_000, lat_max_udeg: 39_500_000, lon_min_udeg: -500_000, lon_max_udeg: -300_000 }, country: 'es', ...over });
  const mkOpen = (content, sk = opSk, name = 'riada-1', t = 1_799_990_000) =>
    finalizeEvent({ kind: KIND, created_at: t, tags: [['d', openingD(name)], ['t', OPENING_TAG]], content: typeof content === 'string' ? content : JSON.stringify(content) }, sk);
  const one = mkOpen(body());
  const r = parseOpening(one, 'riada-1', [op]);
  check(r.ok && r.opening.id === one.id && r.opening.instantMs === body().instant_ms && r.opening.zone.lon_min_udeg === -500_000 && r.opening.country === 'es', 'opening: a well-formed one signed by the operator is accepted');
  check(!parseOpening(mkOpen(body(), strangerSk), 'riada-1', [op]).ok, 'opening: one signed by a stranger is ignored');
  check(!parseOpening({ ...one, content: JSON.stringify(body({ country: 'fr' })) }, 'riada-1', [op]).ok, 'opening: one altered after signing is rejected');
  check(!parseOpening(one, 'otro-evento', [op]).ok, 'opening: it only opens its own event');
  check(!parseOpening(mkOpen(body({ event: 'otro' })), 'riada-1', [op]).ok, 'opening: the name inside must be the name it is filed under');
  const bad = { 'an instant off the quarter minute': { instant_ms: body().instant_ms + 1000 }, 'latitudes the wrong way round': { zone: { ...body().zone, lat_min_udeg: 39_600_000 } },
    'a zone in decimals': { zone: { ...body().zone, lat_min_udeg: 39.3 } }, 'an extra field in the zone': { zone: { ...body().zone, radius: 5 } }, 'a zone off the map': { zone: { ...body().zone, lon_max_udeg: 181_000_000 } },
    'a bad country code': { country: 'Spain' }, 'another type': { type: 'x' }, 'no zone': { zone: undefined } };
  for (const [what, over] of Object.entries(bad)) check(!parseOpening(mkOpen(body(over)), 'riada-1', [op]).ok, `opening: ${what} is rejected`);
  check(!parseOpening(mkOpen('not json'), 'riada-1', [op]).ok && !parseOpening(null, 'riada-1', [op]).ok, 'opening: junk is rejected');

  // The collection window: the deadline the operator commits to BEFORE anybody takes part. It is
  // what lets an omission be argued at all — without a deadline fixed in advance, a record that
  // is not in a closing could equally be one published afterwards, and anybody could block any
  // payment by publishing late and crying omission.
  const conVentana = parseOpening(mkOpen(body({ window_ms: 3600_000 })), 'riada-1', [op]);
  check(conVentana.ok && conVentana.opening.windowMs === 3600_000, 'opening: a collection window is read');
  check(conVentana.opening.closesAtMs === body().instant_ms + 3600_000, 'opening: the deadline is the instant plus the window, worked out once for everyone');
  check(r.opening.windowMs === null && r.opening.closesAtMs === null, 'opening: one without a window is still valid, and simply has no deadline');
  const malas = { 'a window of seconds': { window_ms: 30_000 }, 'a window of months': { window_ms: 31 * 24 * 3600_000 },
    'a window with a fraction of a second': { window_ms: 3600_500 }, 'a window that is not a number': { window_ms: '1h' },
    'a negative window': { window_ms: -3600_000 } };
  for (const [what, over] of Object.entries(malas)) check(!parseOpening(mkOpen(body(over)), 'riada-1', [op]).ok, `opening: ${what} is rejected`);

  // WHY the event was opened, committed to in the opening. Everything else a donor can check
  // without trusting anybody; that the disaster happened at all, until now, they could not.
  const pruebaOk = { sha256: 'a'.repeat(64), found: [{ time_ms: 1_796_299_301_826, lat: 40.91, lon: 34.26, sources: 2 }] };
  const conPrueba = parseOpening(mkOpen(body({ evidence: pruebaOk })), 'riada-1', [op]);
  check(conPrueba.ok && conPrueba.opening.evidence.sha256 === pruebaOk.sha256, 'opening: the evidence of why it was opened is read');
  check(r.opening.evidence === null, 'opening: one with no evidence is still valid, and says nothing about why');
  const pruebasMalas = {
    'evidence that is not an object': { evidence: 'mucho terremoto' },
    'a hash that is not a hash': { evidence: { ...pruebaOk, sha256: 'no' } },
    'a hash in capitals': { evidence: { ...pruebaOk, sha256: 'A'.repeat(64) } },
    'evidence that found nothing': { evidence: { ...pruebaOk, found: [] } },
    'a finding with no position': { evidence: { ...pruebaOk, found: [{ time_ms: 1, sources: 2 }] } },
    'a finding with no sources': { evidence: { ...pruebaOk, found: [{ time_ms: 1, lat: 1, lon: 1 }] } },
    'a finding off the map': { evidence: { ...pruebaOk, found: [{ time_ms: 1, lat: 99, lon: 1, sources: 2 }] } },
    'a finding whose time is not a time': { evidence: { ...pruebaOk, found: [{ time_ms: 'ayer', lat: 1, lon: 1, sources: 2 }] } },
    'a magnitude that is not a number': { evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], mag: 'grande' }] } },
    'a magnitude off the scale': { evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], mag: 47 }] } },
    'a reason for a wide zone that is empty': { evidence: { ...pruebaOk, wide_zone: '   ' } },
    'a reason for a wide zone that is a speech': { evidence: { ...pruebaOk, wide_zone: 'x'.repeat(301) } },
    'an unknown field smuggled into the evidence': { evidence: { ...pruebaOk, payout_to: 'me' } },
    'a reason for running early that is empty': { evidence: { ...pruebaOk, early: '' } },
    'a reason for running late that is a speech': { evidence: { ...pruebaOk, late: 'x'.repeat(301) } },
    'a channel that is not a name': { evidence: { ...pruebaOk, channel: 'Desastre Natural!' } },
    'more independent observations than sources': { evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], sources: 2, independientes: 3 }] } },
    'a fractional count of observations': { evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], independientes: 1.5 }] } },
    'zero independent observations': { evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], independientes: 0 }] } },
  };
  for (const [what, over] of Object.entries(pruebasMalas)) check(!parseOpening(mkOpen(body(over)), 'riada-1', [op]).ok, `opening: ${what} is rejected`);
  // A magnitude the sources did not give is null, and null must survive: an unknown magnitude is
  // judged by the strictest reach, and reading it as a small number instead would buy a zone.
  const conMag = parseOpening(mkOpen(body({ evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], mag: 4.9 }] } })), 'riada-1', [op]);
  check(conMag.ok && conMag.opening.evidence.found[0].mag === 4.9, 'opening: a magnitude travels with the finding');
  const sinMag = parseOpening(mkOpen(body({ evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], mag: null }] } })), 'riada-1', [op]);
  check(sinMag.ok && sinMag.opening.evidence.found[0].mag === null, 'opening: "the sources gave no magnitude" is a valid answer, and stays null');
  check(parseOpening(mkOpen(body({ evidence: { ...pruebaOk, wide_zone: 'tsunami: the wave crosses the whole basin' } })), 'riada-1', [op]).ok,
    'opening: a signed reason for a zone wider than the evidence is valid');
  // The three declared exceptions, which all have the same shape: refused by default, allowed
  // only by saying why, in writing, signed, where every donor reads it.
  // Three names that turned out to be two observations: the case the whole thing exists for.
  const dosDeTres = parseOpening(mkOpen(body({ evidence: { ...pruebaOk, found: [{ ...pruebaOk.found[0], sources: 3, independientes: 2 }] } })), 'riada-1', [op]);
  check(dosDeTres.ok && dosDeTres.opening.evidence.found[0].independientes === 2 && dosDeTres.opening.evidence.found[0].sources === 3,
    'opening: three sources that are two independent observations is valid, and both numbers survive');
  const conTodo = parseOpening(mkOpen(body({ evidence: { ...pruebaOk, channel: 'desastre',
    early: 'flood: people displaced but safe, phones working', late: 'reconstruction, same emergency' } })), 'riada-1', [op]);
  check(conTodo.ok && conTodo.opening.evidence.early && conTodo.opening.evidence.late && conTodo.opening.evidence.channel === 'desastre',
    'opening: the channel and the reasons for running early or late travel in the opening');
  check(pickOpening([one, mkOpen(body(), strangerSk), mkOpen(body({ country: 'Spain' }))], 'riada-1', [op]).opening?.id === one.id, 'opening: the valid one is picked among strangers\' and malformed ones');
  check(pickOpening([one, one], 'riada-1', [op]).opening?.id === one.id, 'opening: the same opening seen on two relays is one opening');
  const second = mkOpen(body({ instant_ms: body().instant_ms + 15_000 }), opSk, 'riada-1', 1_799_990_500);
  const two = pickOpening([one, second], 'riada-1', [op]);
  check(two.opening === null && /different openings/.test(two.problems[0]), 'opening: two different openings of one event = none accepted');
  check(pickOpening([], 'riada-1', [op]).opening === null && pickOpening([one], 'riada-1', []).opening === null, 'opening: nothing found, or no operator key configured = none');
  // Madrid time → instant
  check(madridToMs('2026-12-06 12:00:00') === Date.UTC(2026, 11, 6, 11, 0, 0), 'instant: Madrid winter time is UTC+1');
  check(madridToMs('2026-07-01 12:00') === Date.UTC(2026, 6, 1, 10, 0, 0), 'instant: Madrid summer time is UTC+2');
  let threw = 0; for (const x of ['2026-03-29 02:30:00', 'mañana', '2026-12-06']) { try { madridToMs(x); } catch { threw++; } }
  check(threw === 3, 'instant: a time that does not exist (clock change) or is not a date-time is refused');
}

// ---------- the closing of the event: who is in it, fixed and signed (third audit, C-2) ----------
{
  const opSk = generateSecretKey(), op = getPublicKey(opSk), strangerSk = generateSecretKey();
  const id = (n) => (String(n).padStart(2, '0') + 'ef').repeat(16); // 64 hex, with letters
  const openingId = 'ab'.repeat(32);
  const body = (over = {}) => ({ v: 1, type: 'sadaka-close', event: 'riada-1', opening_id: openingId, closed_at_ms: 1_800_000_100_000, records: [id(1), id(2), id(3)], ...over });
  const mk = (content, sk = opSk, name = 'riada-1', t = 1_800_000_200) =>
    finalizeEvent({ kind: KIND, created_at: t, tags: [['d', closingD(name)], ['t', CLOSING_TAG]], content: typeof content === 'string' ? content : JSON.stringify(content) }, sk);
  const opening = { id: openingId };
  const one = mk(body());
  const r = parseClosing(one, 'riada-1', [op]);
  check(r.ok && r.closing.records.length === 3 && r.closing.openingId === openingId, 'closing: a well-formed one signed by the operator is accepted');
  check(!parseClosing(mk(body(), strangerSk), 'riada-1', [op]).ok, 'closing: one signed by a stranger is ignored');
  check(!parseClosing({ ...one, content: JSON.stringify(body({ records: [id(1)] })) }, 'riada-1', [op]).ok, 'closing: one altered after signing is rejected');
  check(!parseClosing(one, 'otro', [op]).ok, 'closing: it only closes its own event');
  const bad = { 'another type': { type: 'x' }, 'no list': { records: undefined }, 'a list that is not ids': { records: ['x'] },
    'a repeated record': { records: [id(1), id(1)] }, 'no opening': { opening_id: 'nope' }, 'no closing time': { closed_at_ms: 0 },
    'an upper-case id': { records: [id(1).toUpperCase()] }, 'too many records': { records: Array.from({ length: MAX_RECORDS_IN_CLOSING + 1 }, (_, i) => String(i).padStart(64, '0')) } };
  for (const [what, over] of Object.entries(bad)) check(!parseClosing(mk(body(over)), 'riada-1', [op]).ok, `closing: ${what} is rejected`);
  check(parseClosing(mk(body({ records: [] })), 'riada-1', [op]).ok, 'closing: an event that nobody took part in can be closed with an empty list');
  check(pickClosing([one], 'riada-1', [op], opening).closing?.id === one.id, 'closing: the valid one is picked');
  check(pickClosing([one, one], 'riada-1', [op], opening).closing?.id === one.id, 'closing: the same closing on two relays is one closing');
  const second = mk(body({ records: [id(1)] }), opSk, 'riada-1', 1_800_000_300);
  check(pickClosing([one, second], 'riada-1', [op], opening).closing === null, 'closing: two different closings = none accepted');
  check(pickClosing([one], 'riada-1', [op], { id: 'cd'.repeat(32) }).closing === null, 'closing: a closing of another opening is not accepted');
  check(pickClosing([], 'riada-1', [op], opening).closing === null && pickClosing([one], 'riada-1', [], opening).closing === null, 'closing: nothing found, or no operator key = none');
}

// ---------- asking for records BY ID: what a relay cannot bury ----------
{
  const ev2 = (id, t) => ({ id, created_at: t, content: '{"v":1}' });
  const all = Array.from({ length: 450 }, (_, i) => ev2('r' + String(i).padStart(3, '0'), 1000 + i));
  const want = all.map((e) => e.id);
  const relay = { calls: 0, async querySync(_r, f) { this.calls++; return all.filter((e) => f.ids.includes(e.id)); } };
  let r = await fetchByIds(relay, ['r'], want, { batch: 200 });
  check(r.events.length === 450 && r.missing.length === 0 && relay.calls === 3, 'by id: 450 records in batches, nothing missing');
  // A relay that answers with other events, repeats, or junk: only what was asked for is kept.
  const liar = { async querySync(_r, f) { return [...all.filter((e) => f.ids.includes(e.id)).slice(0, 2), ev2('intruso', 1), ev2('r000', 1), null, 42]; } };
  r = await fetchByIds(liar, ['r'], want, { batch: 200 });
  check(r.events.every((e) => want.includes(e.id)) && !r.events.some((e) => e.id === 'intruso'), 'by id: what the relay slips in on its own is dropped');
  check(new Set(r.events.map((e) => e.id)).size === r.events.length, 'by id: nothing is counted twice');
  // One relay holds half, another the rest: between them, everything.
  const half = { async querySync(rs, f) { const part = rs[0] === 'a' ? all.slice(0, 200) : all.slice(200); return part.filter((e) => f.ids.includes(e.id)); } };
  r = await fetchByIds(half, ['a', 'b'], want, { batch: 200 });
  check(r.events.length === 450 && r.missing.length === 0, 'by id: what one relay lacks, another gives');
  // A relay that is down does not stop the others, and what nobody has is reported.
  const downThenGood = { async querySync(rs, f) { if (rs[0] === 'down') throw new Error('down'); return all.slice(0, 10).filter((e) => f.ids.includes(e.id)); } };
  r = await fetchByIds(downThenGood, ['down', 'ok'], want, { batch: 200 });
  check(r.events.length === 10 && r.missing.length === 440 && r.stats[0].error === 'down', 'by id: a relay that fails is reported and the rest still answer; what nobody has is listed');
  check((await fetchByIds(relay, ['r'], [], {})).events.length === 0, 'by id: an empty list asks for nothing');
}

// ---------- nothing a stranger wrote is printed raw ----------
{
  const cp = (...codes) => String.fromCodePoint(...codes);
  // a line break, a fake tick line, "erase line + cursor up", a right-to-left override, a bell, a C1 escape, an isolate
  const evil = 'ana@x.org' + cp(0x0a) + cp(0x2705) + ' 12:00:00 phone deadbeef payout thief@evil.org' + cp(0x1b) + '[2K' + cp(0x1b) + '[1A'
    + cp(0x202e) + 'gro.live@feiht' + cp(0x07) + cp(0x9b) + '31m' + cp(0x2066) + cp(0x200b) + cp(0x2028) + cp(0xfeff);
  const out = show(evil);
  const left = [...out].filter((ch) => { const c = ch.codePointAt(0); return c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff; });
  check(left.length === 0 && out.startsWith('ana@x.org?') && out.includes('thief@evil.org?[2K?[1A?gro.live@feiht??31m????'), 'screen: line breaks, terminal escapes and text-direction tricks from a record are neutralised');
  check(show('x'.repeat(5000)).length === 300 && show(null) === 'null' && show({}) === '[object Object]', 'screen: any value is printable and capped');
  check(show('ana+tips@getalby.com') === 'ana+tips@getalby.com' && show('Jos' + cp(0xe9) + ' ' + cp(0x4e2d)) === 'Jos' + cp(0xe9) + ' ' + cp(0x4e2d), 'screen: ordinary text, accents and other scripts are left alone');
}

// ---------- the real client against a relay inside this process ----------
// (connections to 127.0.0.1 only; nothing leaves the machine)
const mkEvent = (i, t, tag) => finalizeEvent({ kind: KIND, created_at: t, tags: [['d', 'x' + i], ['t', tag]], content: '{"n":' + i + '}' }, generateSecretKey());
{
  const relay = await startTestRelay({ maxPerQuery: 40 });
  const down = await startTestRelay(); const downUrl = down.url; await down.close(); // a port where nobody listens any more
  for (let i = 0; i < 150; i++) relay.add(mkEvent(i, 1_700_000_000 + i, 'ev-a'));
  for (let i = 0; i < 5; i++) relay.add(mkEvent(1000 + i, 1_700_000_500 + i, 'ev-b'));
  const pool = newPool();
  const { events, stats } = await fetchAllRecords(pool, [downUrl, relay.url], { kinds: [KIND], '#t': ['ev-a'] },
    { pageSize: 500, connect: (r) => pool.ensureRelay(r, { connectionTimeout: 3000 }) });
  pool.close([relay.url]);
  check(events.length === 150, `real client: all 150 records of the event arrive from a relay that returns 40 at a time (got ${events.length})`);
  check(events.every((e) => e.tags.some((t) => t[1] === 'ev-a')), 'real client: records of another event are not mixed in');
  check(stats.length === 2 && stats[1].got === 150, 'real client: a relay that refuses the connection does not stop the tool or the other relays');
  check(/could not connect/.test(stats[0].error || '') && !stats[1].error, 'real client: a relay that is down is REPORTED as down, not shown as "no records"');
  // A relay that accepts the connection and then says nothing (it never finishes the handshake).
  const mute = createTcpServer(() => {}); await new Promise((r) => mute.listen(0, '127.0.0.1', r));
  const pool2 = newPool();
  const slow = await fetchAllRecords(pool2, [`ws://127.0.0.1:${mute.address().port}`, relay.url], { kinds: [KIND], '#t': ['ev-b'] },
    { connect: (r) => pool2.ensureRelay(r, { connectionTimeout: 700 }) });
  await new Promise((r) => setTimeout(r, 300)); // an unhandled error would surface here
  pool2.close([relay.url]); mute.close();
  check(slow.events.length === 5 && slow.stats[0].error && !slow.stats[1].error, 'real client: a relay that never finishes connecting is given up on without stopping the tool');
  await relay.close();
}

// ---------- paying over NWC: answered, refused, silent, relay down ----------
{
  const relay = await startTestRelay();
  const walletSk = generateSecretKey(), walletPub = getPublicKey(walletSk);
  const clientSk = generateSecretKey(), clientPub = getPublicKey(clientSk);
  const nwc = (url) => `nostr+walletconnect://${walletPub}?relay=${encodeURIComponent(url)}&secret=${Buffer.from(clientSk).toString('hex')}`;
  // A stand-in wallet: listens for requests and answers according to `mode`.
  let mode = 'pay'; const seen = [];
  const wpool = newPool();
  const wsub = wpool.subscribeMany([relay.url], { kinds: [23194], '#p': [walletPub] }, {
    onevent: async (e) => {
      const req = JSON.parse(await decrypt(walletSk, clientPub, e.content)); seen.push(req);
      if (mode === 'silent') return;
      const body = mode === 'pay' ? { result_type: 'pay_invoice', result: { preimage: 'ab'.repeat(32) } }
        : mode === 'wrong-proof' ? { result_type: 'pay_invoice', result: { preimage: 'cd'.repeat(32) } }
        : mode === 'no-proof' ? { result_type: 'pay_invoice', result: {} }
        : mode === 'refuse' ? { result_type: 'pay_invoice', error: { code: 'INSUFFICIENT_BALANCE', message: 'not enough funds' } }
        : null;
      const content = body ? await encrypt(walletSk, clientPub, JSON.stringify(body)) : 'garbage';
      await Promise.allSettled(wpool.publish([relay.url], finalizeEvent({ kind: 23195, created_at: Math.floor(Date.now() / 1000), tags: [['p', clientPub], ['e', e.id]], content }, walletSk)));
    },
  });
  await new Promise((r) => setTimeout(r, 300)); // let the wallet's subscription settle
  const inv = testInvoice('lnbc210n'); // 21 sats
  const attempt = async (url, opts) => { try { return { res: await nwcPagar(nwc(url), { bolt11: inv, amountMsats: 21_000 }, opts) }; } catch (e) { return { err: e }; } };

  let r = await attempt(relay.url, { timeoutMs: 5000 });
  check(r.res?.preimage === 'ab'.repeat(32) && seen.at(-1)?.method === 'pay_invoice' && seen.at(-1)?.params.invoice === inv, 'NWC: a payment the wallet confirms returns its preimage');
  // "Paid" must come with the proof: the preimage of THIS invoice (second audit, M04).
  mode = 'wrong-proof'; r = await attempt(relay.url, { timeoutMs: 5000 });
  check(r.err?.uncertain === true && /not the one of this invoice/.test(r.err.message), 'NWC: "paid" with a preimage that is not this invoice\'s is reported as UNKNOWN, not as paid');
  mode = 'no-proof'; r = await attempt(relay.url, { timeoutMs: 5000 });
  check(r.err?.uncertain === true, 'NWC: "paid" without any preimage is reported as UNKNOWN, not as paid');
  mode = 'refuse'; r = await attempt(relay.url, { timeoutMs: 5000 });
  check(r.err && !r.err.uncertain && /not enough funds/.test(r.err.message), 'NWC: a payment the wallet refuses is a plain failure (safe to retry)');
  mode = 'silent'; r = await attempt(relay.url, { timeoutMs: 800 });
  check(r.err?.uncertain === true, 'NWC: no answer from the wallet is reported as UNKNOWN, not as a failure');
  mode = 'garbage'; r = await attempt(relay.url, { timeoutMs: 5000 });
  check(r.err?.uncertain === true, 'NWC: an unreadable answer is reported as UNKNOWN');
  const before = seen.length;
  r = await attempt(relay.url.replace(/\d+$/, '9'), { timeoutMs: 3000 });
  check(r.err?.uncertain === true, 'NWC: a wallet relay that is down is reported as UNKNOWN and does not crash the tool');
  mode = 'pay'; r = await (async () => { try { return { res: await nwcPagar(nwc(relay.url), { bolt11: inv, amountMsats: 22_000 }, { timeoutMs: 2000 }) }; } catch (e) { return { err: e }; } })();
  check(r.err && !r.err.uncertain && seen.length === before, 'NWC: an invoice for another amount never reaches the wallet');
  wsub.close(); wpool.close([relay.url]); await relay.close();
}

// ---------- asking the recipient's payment server: a stranger's server ----------
// A stand-in server on 127.0.0.1. The transport is plain http and the address check is relaxed
// ONLY through the test hooks of requestJson; the code path (one lookup, bound to the socket) is the real one.
{
  const metadata = JSON.stringify([['text/plain', 'Sadaka'], ['text/identifier', 'ana@pay.example.org']]);
  const hashOf = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
  let invoiceFor = (amount) => testInvoice(`lnbc${amount / 100}n`, false, { descriptionHash: hashOf(metadata) });
  const hits = [];
  const srv = createServer((req, res) => {
    hits.push(req.headers.host + req.url);
    const u = new URL(req.url, 'http://x');
    const json = (o, headers = {}) => { res.writeHead(200, { 'content-type': 'application/json', ...headers }); res.end(typeof o === 'string' || Buffer.isBuffer(o) ? o : JSON.stringify(o)); };
    if (u.pathname === '/.well-known/lnurlp/ana') return json({ tag: 'payRequest', callback: 'https://cb.example.org/pay', minSendable: 1000, maxSendable: 10_000_000, metadata });
    if (u.pathname === '/.well-known/lnurlp/nometa') return json({ tag: 'payRequest', callback: 'https://cb.example.org/pay', minSendable: 1000, maxSendable: 10_000_000 });
    if (u.pathname === '/pay') return json({ pr: invoiceFor(Number(u.searchParams.get('amount'))) });
    if (u.pathname === '/redirect') { res.writeHead(302, { location: 'https://internal.example.org/secret' }); return res.end(); }
    if (u.pathname === '/huge') return json('{"x":"' + 'y'.repeat(200_000) + '"}');
    if (u.pathname === '/bomb') return json(gzipSync(Buffer.from('{"x":"' + 'y'.repeat(5_000_000) + '"}')), { 'content-encoding': 'gzip' });
    if (u.pathname === '/gzip') return json(gzipSync(Buffer.from('{"ok":true}')), { 'content-encoding': 'gzip' });
    if (u.pathname === '/text') return json('hello');
    if (u.pathname === '/array') return json('[1,2]');
    if (u.pathname === '/slow') return; // never answers
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const local = [{ address: '127.0.0.1', family: 4 }];
  let lookups = 0;
  const hooks = (over = {}) => ({ transport: http, port, isBlocked: () => false, resolve: async () => { lookups++; return local; }, ...over });
  const tryJson = async (path, h = hooks()) => { try { return { doc: await requestJson('https://pay.example.org' + path, h) }; } catch (e) { return { err: e }; } };

  // One name lookup per request, and it is the connection's own (second audit, H02).
  lookups = 0; let r = await tryJson('/gzip');
  check(r.doc?.ok === true && lookups === 1, `payment server: one request makes exactly one name lookup (made ${lookups})`);
  // DNS rebinding: a public address on the first lookup, a private one from then on. There is no second lookup to poison.
  let n = 0; hits.length = 0;
  const rebinding = hooks({ isBlocked: (ip) => ip !== '127.0.0.1', resolve: async () => (n++ === 0 ? local : [{ address: '10.0.0.5', family: 4 }]) });
  r = await tryJson('/gzip', rebinding);
  check(r.doc?.ok === true && n === 1 && hits.length === 1, 'payment server: the socket connects to the address that was checked; a name that changes afterwards is never asked again');
  r = await tryJson('/gzip', rebinding);
  check(r.err && /private address/.test(r.err.message) && hits.length === 1, 'payment server: once the name points to a private address the request is refused before connecting');
  // With the real address check, a name that resolves to this machine is refused and the server sees nothing.
  hits.length = 0; r = await tryJson('/gzip', { transport: http, port, resolve: async () => local });
  check(r.err && /private address/.test(r.err.message) && hits.length === 0, 'payment server: a name that resolves to 127.0.0.1 is refused, and nothing reaches the local port');
  r = await tryJson('/gzip', { transport: http, port, resolve: async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.10', family: 4 }] });
  check(r.err && /private address/.test(r.err.message) && hits.length === 0, 'payment server: one private address among public ones is enough to refuse');
  // A hostile or broken server.
  r = await tryJson('/redirect'); check(r.err && /redirect/.test(r.err.message), 'payment server: a redirect is not followed');
  r = await tryJson('/huge'); check(r.err && /too large/.test(r.err.message), 'payment server: an oversized answer is cut off');
  r = await tryJson('/bomb'); check(r.err && /too large/.test(r.err.message), 'payment server: a small answer that unpacks into a huge one is refused');
  r = await tryJson('/text'); check(!!r.err, 'payment server: an answer that is not JSON is refused');
  r = await tryJson('/array'); check(r.err && /unexpected/.test(r.err.message), 'payment server: JSON that is not an object is refused');
  r = await tryJson('/nothing'); check(r.err && /HTTP 404/.test(r.err.message), 'payment server: an error status is reported');
  const t0 = Date.now(); r = await tryJson('/slow', hooks({ timeoutMs: 400 }));
  check(r.err && /in time/.test(r.err.message) && Date.now() - t0 < 3000, 'payment server: a server that never answers is given up on');
  for (const bad of ['http://pay.example.org/x', 'https://pay.example.org:8443/x', 'https://user:pw@pay.example.org/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://[::1]/x']) {
    let threw = false; try { await requestJson(bad, hooks()); } catch { threw = true; }
    check(threw, `payment server: ${bad} is never requested`);
  }

  // The whole LNURL-pay exchange: the invoice must be for the amount AND tied to this address (second audit, H04).
  const pay = async (addr = 'ana@pay.example.org') => { try { return { dest: await resolverCobro(addr, 21_000, hooks()) }; } catch (e) { return { err: e }; } };
  hits.length = 0; r = await pay();
  check(typeof r.dest?.bolt11 === 'string' && hits.length === 2 && hits[0].startsWith('pay.example.org/') && hits[1].startsWith('cb.example.org/pay?amount=21000'), 'LNURL: a well-behaved server yields an invoice (address looked up, then its callback asked for the exact amount)');
  invoiceFor = (amount) => testInvoice(`lnbc${amount / 100}n`, false, { descriptionHash: hashOf(metadata + ' ') });
  r = await pay(); check(r.err && /description hash that is not/.test(r.err.message), 'LNURL: an invoice whose description hash is present but wrong is refused');
  invoiceFor = (amount) => testInvoice(`lnbc${amount / 100}n`, false, { description: 'Wallet of Satoshi: ana' });
  r = await pay(); check(typeof r.dest?.bolt11 === 'string', 'LNURL: an invoice with a plain text description and no hash (e.g. Wallet of Satoshi) is accepted');
  invoiceFor = (amount) => testInvoice(`lnbc${amount / 100}n`);
  r = await pay(); check(typeof r.dest?.bolt11 === 'string', 'LNURL: an invoice with neither hash nor description is accepted (the amount and the proof of payment still bind it)');
  invoiceFor = (amount) => testInvoice(`lnbc${amount / 100 + 1}n`, false, { descriptionHash: hashOf(metadata) });
  r = await pay(); check(r.err && /msat of the split/.test(r.err.message), 'LNURL: an invoice for another amount is refused');
  invoiceFor = () => 'not an invoice';
  r = await pay(); check(!!r.err, 'LNURL: something that is not an invoice is refused');
  invoiceFor = (amount) => testInvoice(`lnbc${amount / 100}n`, false, { descriptionHash: hashOf(metadata) });
  r = await pay('nometa@pay.example.org'); check(r.err && /no description/.test(r.err.message), 'LNURL: a server that describes no payment is refused');
  r = await pay(); check(typeof r.dest?.bolt11 === 'string', '(control) the well-behaved server still works at the end');
  srv.closeAllConnections?.(); await new Promise((res) => srv.close(res));
}

// ---------- two paying runs at once must not both pay ----------
// Everything else in pay-run protects runs that FOLLOW one another: the later one reads the
// receipts the earlier left. Two at the same time read the same receipts (none) and both pay
// everybody, each doing exactly the right thing with the facts it had. A run can sit for minutes
// on a wallet that is not answering, and the obvious move for somebody who thinks it hung is a
// second terminal, so this is a normal way to use the tool, not an exotic one.
{
  const dir = mkdtempSync(join(tmpdir(), 'sadaka-lock-'));
  const rows = ['ana', 'bea'].map((n, i) => ({ key: 'k' + i, nostr: 'e' + i, cobro: n + '@example.org' }));
  let clock = 1000;
  const base = { rows, event: 't', totalSats: 200, dir, log: () => {}, now: () => clock++, resolve: async (c) => ({ bolt11: 'inv-' + c }) };
  const pagos = [];
  // Slow on purpose: the first run is still inside the loop when the second starts.
  const lenta = async (dest) => { pagos.push(dest.bolt11); await new Promise((r) => setTimeout(r, 40)); return { preimage: 'p' }; };
  const [a, b] = await Promise.allSettled([payAll({ ...base, payInvoice: lenta }), new Promise((r) => setTimeout(r, 10)).then(() => payAll({ ...base, payInvoice: lenta }))]);
  const hechos = [a, b].filter((x) => x.status === 'fulfilled');
  const rotos = [a, b].filter((x) => x.status === 'rejected');
  check(hechos.length === 1 && rotos.length === 1, `paying twice at once: exactly one run goes ahead (${hechos.length} did)`);
  check(rotos.length === 1 && /only one may pay at a time/i.test(String(rotos[0]?.reason?.message || '')), 'paying twice at once: the second run says why it is refusing');
  check(pagos.length === rows.length, `paying twice at once: each person is paid once, not twice (${pagos.length} payments for ${rows.length} people)`);
  check(new Set(pagos).size === pagos.length, 'paying twice at once: no invoice is paid more than once');
  // The lock is released when the run ends, so the next run is not blocked by the previous one.
  const despues = await payAll({ ...base, payInvoice: async () => ({ preimage: 'p' }) });
  check(despues.refused === null && despues.paid === rows.length, 'paying twice at once: once a run ends, the next one is free to go (and skips those already paid)');
  check(!existsSync(join(dir, 'pagando-t.lock')), 'paying twice at once: the lock file is gone when the run ends');
  // A run that throws must not leave the event locked for ever.
  await payAll({ ...base, rows: [{ key: 'kx', nostr: 'ex', cobro: 'x@example.org' }], resolve: async () => { throw new Error('boom'); }, payInvoice: async () => ({ preimage: 'p' }) }).catch(() => {});
  check(!existsSync(join(dir, 'pagando-t.lock')), 'paying twice at once: a run that fails releases the lock too');
}

// ---------- the paying loop: nobody twice, unknown outcomes, receipts on disk ----------
{
  const dir = mkdtempSync(join(tmpdir(), 'sadaka-pay-'));
  const rows = ['ana', 'bea', 'cris', 'dani'].map((n, i) => ({ key: 'key' + i, nostr: 'ev' + i, cobro: n + '@example.org' }));
  const receipts = () => readdirSync(dir).filter((f) => f.startsWith('comprobantes-t-')).flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')).comprobantes);
  let clock = 1000; const quiet = () => {};
  const base = { rows, event: 't', totalSats: 400, perHead: 100, dir, log: quiet, now: () => clock++, resolve: async (cobro) => { if (cobro.startsWith('cris')) throw new Error('payout server unreachable'); return { bolt11: 'inv-' + cobro }; } };
  // Run 1: ana is paid, bea's payment gets no answer, cris cannot even be invoiced, dani is refused by the wallet.
  const calls1 = []; let traceOnDisk = false;
  const r1 = await payAll({ ...base, payInvoice: async (dest) => {
    calls1.push(dest.bolt11);
    if (dest.bolt11.includes('ana')) { traceOnDisk = receipts().some((c) => c.cobro.startsWith('ana') && c.uncertain === true); return { preimage: 'p-ana' }; }
    if (dest.bolt11.includes('bea')) throw Object.assign(new Error('NWC timeout'), { uncertain: true });
    throw new Error('wallet says no');
  } });
  check(r1.paid === 1 && r1.unknown === 1 && r1.failed === 2, 'paying: one paid, one unknown, two failed are told apart');
  check(traceOnDisk, 'paying: the receipts file already mentions a payment while it is out (an interruption leaves a trace)');
  check(!calls1.some((c) => c.includes('cris')), 'paying: a recipient that cannot be invoiced is never sent to the wallet');
  // Run 2: same event again. ana must not be paid twice, bea must not be repeated blindly; cris and dani are retried.
  const calls2 = [];
  const r2 = await payAll({ ...base, resolve: async (cobro) => ({ bolt11: 'inv-' + cobro }), payInvoice: async (dest) => { calls2.push(dest.bolt11); return { preimage: 'p2' }; } });
  check(!calls2.some((c) => c.includes('ana')), 'paying: someone with a receipt is not paid again');
  check(!calls2.some((c) => c.includes('bea')) && r2.unknown === 1, 'paying: a payment with unknown outcome is NOT repeated on its own');
  check(calls2.length === 2 && r2.paid === 3, 'paying: plain failures are retried on the next run');
  // Run 3: the donor checked the wallet (it did not go out) and asks for it explicitly.
  const calls3 = [];
  const r3 = await payAll({ ...base, retryUncertain: true, resolve: async (cobro) => ({ bolt11: 'inv-' + cobro }), payInvoice: async (dest) => { calls3.push(dest.bolt11); return { preimage: 'p3' }; } });
  check(calls3.length === 1 && calls3[0].includes('bea') && r3.paid === 4, 'paying: with --reintentar-dudosos only the doubtful payment goes out');
  // Run 4: everything settled, nothing leaves the wallet.
  const calls4 = [];
  const r4 = await payAll({ ...base, retryUncertain: true, payInvoice: async (dest) => { calls4.push(dest); return { preimage: 'x' }; } });
  check(calls4.length === 0 && r4.paid === 4, 'paying: once everyone has a receipt, a new run pays nobody');
  // The same record published again under another Nostr event id is the same recipient.
  const calls6 = [];
  await payAll({ ...base, rows: rows.map((r) => ({ ...r, nostr: 'again-' + r.nostr })), payInvoice: async (dest) => { calls6.push(dest); return { preimage: 'x' }; } });
  check(calls6.length === 0, 'paying: a record published again under a new event id is NOT a new recipient');
  // ---------- settling a doubtful payment by asking the wallet, instead of repeating it ----------
  // The case this is for happened for real: the wallet was asked to pay, never answered, and the
  // money had left. Repeating would pay twice; writing it off would leave someone unpaid.
  {
    const one = [{ key: 'k', nostr: 'ev', cobro: 'ana@example.org' }];
    const seeded = () => {
      const d = mkdtempSync(join(tmpdir(), 'sadaka-look-'));
      writeFileSync(join(d, 'comprobantes-t-1.json'), JSON.stringify({ comprobantes: [
        { cobro: 'ana@example.org', sats: 100, preimage: null, uncertain: true, nostr: 'ev', key: 'k', bolt11: 'inv-ana', error: 'NWC timeout' }] }));
      return d;
    };
    const run = async (lookup, extra = {}) => {
      const d = seeded(); const calls = [];
      const r = await payAll({ ...base, dir: d, rows: one, totalSats: 100, lookupInvoice: lookup,
        resolve: async (c) => ({ bolt11: 'nueva-' + c }), payInvoice: async (dest) => { calls.push(dest.bolt11); return { preimage: 'nuevo' }; }, ...extra });
      const left = readdirSync(d).filter((f) => f.startsWith('comprobantes-t-')).flatMap((f) => JSON.parse(readFileSync(join(d, f), 'utf8')).comprobantes);
      rmSync(d, { recursive: true, force: true });
      return { r, calls, left };
    };
    const settled = await run(async () => ({ state: 'settled', preimage: 'ab'.repeat(32) }));
    check(settled.r.paid === 1 && settled.calls.length === 0, 'doubtful: a payment the wallet proves it made is settled as paid WITHOUT paying again');
    check(settled.left.some((c) => c.preimage === 'ab'.repeat(32) && !c.uncertain && c.resuelto === 'lookup_invoice'),
      'doubtful: the proof is written to the receipts, so later runs see it as paid');
    const pending = await run(async () => ({ state: 'pending' }));
    check(pending.r.unknown === 1 && pending.calls.length === 0, 'doubtful: a payment still in flight stays in doubt and is not repeated');
    const pendingForced = await run(async () => ({ state: 'pending' }), { retryUncertain: true });
    check(pendingForced.calls.length === 0, 'doubtful: a payment still in flight is NOT repeated even with --reintentar-dudosos (that is how one pays twice)');
    const failed = await run(async () => ({ state: 'failed' }));
    check(failed.r.unknown === 1 && failed.calls.length === 0, 'doubtful: a wallet saying "failed" is reported, not acted upon on its own');
    const failedForced = await run(async () => ({ state: 'failed' }), { retryUncertain: true });
    check(failedForced.calls.length === 1 && failedForced.calls[0] === 'inv-ana',
      'doubtful: when the donor insists, the payment goes to the SAME invoice, never to a new one');
    const cannotAsk = await run(async () => ({ state: 'unknown', why: 'this wallet cannot be asked' }));
    check(cannotAsk.r.unknown === 1 && cannotAsk.calls.length === 0, 'doubtful: a wallet that cannot answer leaves the payment in doubt');
    const broke = await run(async () => { throw new Error('relay down'); });
    check(broke.r.unknown === 1 && broke.calls.length === 0, 'doubtful: the lookup itself failing is not taken as "it never happened"');
  }

  // Receipts written by the earlier version (no key in them) are still honoured.
  const dir3 = mkdtempSync(join(tmpdir(), 'sadaka-pay-'));
  writeFileSync(join(dir3, 'comprobantes-t-1.json'), JSON.stringify({ comprobantes: [{ cobro: 'ana@example.org', sats: 100, preimage: 'old', nostr: 'ev0' }] }));
  const calls7 = [];
  await payAll({ ...base, dir: dir3, rows: rows.slice(0, 2), resolve: async (c) => ({ bolt11: c }), payInvoice: async (dest) => { calls7.push(dest.bolt11); return { preimage: 'x' }; } });
  check(calls7.length === 1 && calls7[0].startsWith('bea'), 'paying: receipts written by the earlier version are still honoured');
  rmSync(dir3, { recursive: true, force: true });
  // An answer without a preimage is not a receipt.
  const dir2 = mkdtempSync(join(tmpdir(), 'sadaka-pay-'));
  const r5 = await payAll({ ...base, dir: dir2, rows: rows.slice(0, 1), resolve: async () => ({ bolt11: 'i' }), payInvoice: async () => ({}) });
  const again = []; await payAll({ ...base, dir: dir2, rows: rows.slice(0, 1), resolve: async () => ({ bolt11: 'i' }), payInvoice: async (d) => { again.push(d); return { preimage: 'x' }; } });
  check(r5.paid === 0 && r5.unknown === 1 && again.length === 0, 'paying: an answer without a preimage is treated as unknown, not as paid');
  rmSync(dir, { recursive: true, force: true }); rmSync(dir2, { recursive: true, force: true });
}

// ---------- the app's versionCode and the minimum the donor accepts move together (cold audit, M-2) ----------
{
  const src = '../android-probe/app/src/main/java/org/sadaka/probe/';
  const gradle = readFileSync(new URL('../android-probe/app/build.gradle.kts', import.meta.url), 'utf8');
  const code = Number(/versionCode\s*=\s*(\d+)/.exec(gradle)?.[1]);
  const { APP_MIN_VERSION, MIN_RECORD_VERSION } = await import('./common.mjs');
  const { MAX_RECORD_VERSION, HOLD_MS_V7 } = await import('../attest-verify/verify-challenge.mjs');
  const java = readFileSync(new URL(src + 'Challenge.java', import.meta.url), 'utf8');
  const kt = readFileSync(new URL(src + 'MainActivity.kt', import.meta.url), 'utf8');
  const java2 = readFileSync(new URL(src + 'Roughtime.java', import.meta.url), 'utf8');
  check(code === APP_MIN_VERSION, `versions: the app's versionCode (${code}) is the minimum the donor accepts (${APP_MIN_VERSION}); an older build must not pass`);
  check(Number(/\.put\("v", (\d+)\)\s+\.put\("event", o\.event\)\s+\.put\("opening_id"/.exec(kt)?.[1]) === MAX_RECORD_VERSION && MIN_RECORD_VERSION === MAX_RECORD_VERSION, 'versions: the record version the app writes is the one the donor requires');
  check(Number(/HOLD_MS = (\d+)/.exec(java)?.[1]) === HOLD_MS_V7, 'versions: the hold time in the app is the one the verifier requires');
  // The app and the tools must publish and look on the SAME kind: if they drift, the app writes
  // records where no donor is looking and the event comes out empty, with nothing to point at.
  const cfg = readFileSync(new URL(src + 'SadakaConfig.kt', import.meta.url), 'utf8');
  const appKind = Number(/const val KIND = (\d+)/.exec(cfg)?.[1]);
  check(appKind === KIND, `versions: the app publishes on the kind the donor reads (app ${appKind}, tools ${KIND})`);
  // El suelo de trabajo de la cabecera de bloque: si la app y el donante no usan el
  // mismo, la app acepta bloques que el donante rechaza (o al revés) y el reto se
  // pierde después de hacerlo, que es la peor forma de descubrirlo.
  const { MAX_BLOCK_TARGET_HEX } = await import('./common.mjs');
  const appTarget = /const val MAX_BLOCK_TARGET = "([0-9a-f]{64})"/.exec(cfg)?.[1];
  check(appTarget === MAX_BLOCK_TARGET_HEX, 'versions: the app and the donor require the same work from a block header');
  // Los servidores de hora y QUIÉN los publica: la app y el donante tienen que tener la misma
  // lista. Si no, la app puede dar por buena una hora sostenida por dos servidores que para el
  // donante son el mismo operador, y el reto se pierde después de hacerlo (auditoría, B3).
  const { RT_SERVER_INFO, MIN_TIME_OPERATORS } = await import('../attest-verify/verify-challenge.mjs');
  const appServers = [...kt.matchAll(/Rt\("([^"]+)",\s*"([^"]+)",\s*"([^"]+)",\s*(\d+),\s*"([^"]+)"\)/g)]
    .map(([, nombre, operador, , , clave]) => ({ nombre, operador, clave }));
  check(appServers.length === Object.keys(RT_SERVER_INFO).length,
    `versions: the app and the donor list the same number of time servers (app ${appServers.length}, donor ${Object.keys(RT_SERVER_INFO).length})`);
  check(appServers.every((s) => RT_SERVER_INFO[s.nombre]?.operador === s.operador && RT_SERVER_INFO[s.nombre]?.pubkey === s.clave),
    'versions: for every time server, the app and the donor agree on its key and on who publishes it');
  const appMinOper = Number(/MIN_TIME_OPERATORS = (\d+)/.exec(java2)?.[1]);
  check(appMinOper === MIN_TIME_OPERATORS,
    `versions: the app and the donor require the same number of time operators (app ${appMinOper}, donor ${MIN_TIME_OPERATORS})`);
  // And that kind must stay REGULAR. On an addressable kind (30000..39999) the operator can
  // replace a published opening and relays drop the first one, so the terms of an event could be
  // changed after the fact with nothing public to show it; on a replaceable one (10000..19999) the
  // same, without even a `d` tag. This is the check that stops that coming back by accident.
  check(KIND >= 1000 && KIND <= 9999, `the kind is regular, so nobody can rewrite what was published (${KIND})`);
  // Comments are stripped first: both files explain in words why 30078 was abandoned.
  const noComments = (s) => s.replace(/\/\/[^\n]*/g, '');
  check(!/\b[13][0-9]{4}\b/.test(noComments(cfg)) && !/\b[13][0-9]{4}\b/.test(noComments(kt)),
    'no replaceable or addressable kind is left hardcoded in the app');
}

// ---------- the cap per shared factory key is applied in an order nobody can aim for (B-2) ----------
// With a leaked factory key an attacker fabricates records in software, so it chooses its own
// keys. While the order was decided by the key, it could generate keys until its own sorted first
// and take every place under the cap, leaving the real owners of that batch of phones unpaid.
{
  const CAP = 20;
  // The attacker grinds: it keeps the keys that sort lowest. The honest people have whatever key
  // their chip gave them.
  const grind = (n) => Array.from({ length: n }, (_, i) => ({ ok: true, problems: [], key: '0000' + String(i).padStart(12, '0'), device: 'lote', shared: true, instant: 1000, id: 'atacante' + i, atacante: true }));
  const honest = (n) => Array.from({ length: n }, (_, i) => ({ ok: true, problems: [], key: createHash('sha256').update('honesto' + i).digest('hex').slice(0, 16), device: 'lote', shared: true, instant: 1000, id: 'honesto' + i }));
  const mix = () => [...grind(CAP), ...honest(CAP)].map((r) => ({ ...r, problems: [] }));
  const paidAttackers = (rows) => rows.filter((r) => r.ok && r.atacante).length;

  const ground = applyPayoutRules(mix(), { maxPerSharedKey: CAP });
  check(paidAttackers(ground) === CAP, `cap order: with the old order the grinder takes all ${CAP} places (this is the hole B-2 names)`);

  // With a seed nobody knew when the records were made, the grinder gets roughly its share.
  const seeded = applyPayoutRules(mix(), { maxPerSharedKey: CAP, orderSeed: '00'.repeat(32) });
  check(paidAttackers(seeded) < CAP, `cap order: with a block as the seed the grinder no longer takes all the places (it got ${paidAttackers(seeded)} of ${CAP})`);
  check(seeded.filter((r) => r.ok).length === CAP, 'cap order: the cap still holds, whatever the order');

  // Every donor must reach the same list: same seed, same result, whatever order they read.
  const a = applyPayoutRules(mix(), { maxPerSharedKey: CAP, orderSeed: 'abc' }).filter((r) => r.ok).map((r) => r.id).sort().join();
  const b = applyPayoutRules(mix().reverse(), { maxPerSharedKey: CAP, orderSeed: 'abc' }).filter((r) => r.ok).map((r) => r.id).sort().join();
  check(a === b && a.length > 0, 'cap order: two donors with the same closing pay the same people, whatever order the relays answered in');
  const other = applyPayoutRules(mix(), { maxPerSharedKey: CAP, orderSeed: 'xyz' }).filter((r) => r.ok).map((r) => r.id).sort().join();
  check(other !== a, 'cap order: a different block gives a different order (so the order really depends on it)');

  // The closing may carry the block, and a malformed one is refused.
  const { checkClosingContent } = await import('./closing.mjs');
  const good = { v: 1, type: 'sadaka-close', event: 'e', opening_id: 'a'.repeat(64), closed_at_ms: 1, records: [], order_block: { hash: 'b'.repeat(64), height: 900_000, timestamp: 1_796_000_000 } };
  check(checkClosingContent(good).length === 0, 'cap order: a closing may name the block that decides the order');
  check(checkClosingContent({ ...good, order_block: { hash: 'zz', height: 1, timestamp: 1 } }).length > 0, 'cap order: a closing with a bad block hash is refused');
  check(checkClosingContent({ ...good, order_block: { hash: 'b'.repeat(64), height: 1, timestamp: 1, extra: 1 } }).length > 0, 'cap order: unknown fields in the block are refused');
  const { order_block, ...without } = good;
  check(checkClosingContent(without).length === 0, 'cap order: a closing from before this rule is still valid (it just cannot resist a grinder)');

  // Which blocks may seed the order. The operator applies this when picking one and the donor
  // when checking it, from the same function, so the two cannot drift apart.
  const INST = 1_796_500_000_000, RETO = 978_932;        // instant, and the challenge's block
  const seg = (ms) => Math.floor(ms / 1000);
  const ok = (b) => orderBlockProblems(b, { instantMs: INST, maxChallengeHeight: RETO }).length === 0;
  check(ok({ height: RETO + 1, timestamp: seg(INST) + 300 }), 'order block: later in the chain and after the instant is accepted');
  check(ok({ height: RETO + 9, timestamp: seg(INST) + 300 }), 'order block: it need not be the very next block, only a later one');
  check(ok({ height: RETO + 1, timestamp: seg(INST) }), 'order block: a block stamped exactly at the instant is accepted');
  check(!ok({ height: RETO + 1, timestamp: seg(INST) - 1 }), 'order block: a timestamp before the instant is refused');
  // The one this rule exists for: timestamps are not clocks, so a block MINED BEFORE the instant
  // can carry a timestamp after it. Its hash already existed when the records were made, and
  // seeding the order with it is what lets a leaked factory key take every place under the cap.
  check(!ok({ height: RETO, timestamp: seg(INST) + 7200 }), 'order block: the challenge\'s own block is refused however late it claims to be');
  check(!ok({ height: RETO - 1, timestamp: seg(INST) + 7200 }), 'order block: an earlier block post-dated past the instant is refused');
  check(!ok({ height: RETO + 1, timestamp: 'luego' }), 'order block: something that is not a block is refused');
  check(orderBlockProblems({ height: RETO + 1, timestamp: seg(INST) + 300 }, { instantMs: INST, maxChallengeHeight: RETO, closedAtMs: INST + 60_000 }).length === 0,
    'order block: a block from just after the closing is accepted');
  check(orderBlockProblems({ height: RETO + 1, timestamp: seg(INST) + 10 * 3600 }, { instantMs: INST, maxChallengeHeight: RETO, closedAtMs: INST + 60_000 }).length > 0,
    'order block: a block from well after the closing is refused');
  // Without the records' heights (an old closing, or nothing verified) the height rule cannot be
  // applied and only the clock remains: weaker, but it must not crash or refuse everything.
  check(orderBlockProblems({ height: 1, timestamp: seg(INST) + 300 }, { instantMs: INST, maxChallengeHeight: null }).length === 0,
    'order block: with no challenge height known, only the instant is checked');
  check(maxChallengeHeight([RETO, RETO - 5, null, 'x', undefined]) === RETO, 'order block: the highest challenge block is the one that counts');
  check(maxChallengeHeight([]) === null && maxChallengeHeight(undefined) === null, 'order block: no heights at all means no height rule');
}

// ---------- a flood of junk cannot stop an event from being closed ----------
// Anyone can publish a Nostr event carrying an event's tag. The closing used to be built from
// everything with the tag, and a closing is refused above MAX_RECORDS_IN_CLOSING — so 5001 junk
// notes made an event impossible to close, and an event that cannot be closed pays nobody.
{
  const { recordFilterForClosing } = await import('./verificar-registro.mjs');
  const { MAX_RECORDS_IN_CLOSING } = await import('./closing.mjs');
  const { looksLikeRecord } = await import('./nostr-fetch.mjs');
  const real = new Set(['bbbb' + '0'.repeat(56), 'aaaa' + '0'.repeat(56)]);
  // The stub stands in for the real attestation checks, which are tested in attest-verify and
  // proven on the real network; what is under test here is the DECISION of what goes in.
  let verified = 0;
  const accept = recordFilterForClosing({
    cheap: (e) => looksLikeRecord(e),
    verify: async (ev) => { verified++; return { id: ev.id, problems: [], genuine: real.has(ev.id) }; },
  });
  const record = (id) => ({ id, content: '{"v":1}', created_at: 1_800_000_000 });
  const junk = Array.from({ length: MAX_RECORDS_IN_CLOSING + 1 }, (_, i) => record('junk' + String(i).padStart(8, '0')));
  const kept = [];
  for (const ev of [...junk.slice(0, 2500), record([...real][0]), ...junk.slice(2500), record([...real][1])]) {
    if (await accept(ev)) kept.push(ev.id);
  }
  check(kept.length === 2, `closing: ${MAX_RECORDS_IN_CLOSING + 1} junk entries with the event's tag never reach the closing, and the real records still close the event`);
  check(kept.length <= MAX_RECORDS_IN_CLOSING, 'closing: a flood cannot push the closing over its limit and block the event');
  check(kept.sort()[0] < kept.sort()[1], 'closing: the list is sorted, so anyone who repeats it gets the same closing');
  // Oversized entries are turned away before anything expensive is done to them.
  const before = verified;
  check(!(await accept({ id: 'd'.repeat(64), content: '{' + 'x'.repeat(70 * 1024), created_at: 1 })) && verified === before,
    'closing: an oversized entry is refused without even being verified');
  // A record that is genuine but whose payout address the pilot does not support still belongs in
  // the closing: who is IN the event is not the same question as whom this pilot can pay.
  const lenient = recordFilterForClosing({ verify: async (ev) => ({ id: ev.id, problems: [], payProblems: ['BOLT12 offers are not paid in the pilot'], genuine: true, ok: false }) });
  check(await lenient(record('c'.repeat(64))), 'closing: a genuine record is listed even if the pilot cannot pay its address');
  // The cap must stay well above a real record: a real one measured 23,891 bytes, and a cap near
  // that would start dropping honest people as records grow.
  const { MAX_RECORD_BYTES } = await import('./common.mjs');
  check(MAX_RECORD_BYTES >= 2 * 23_891, `closing: the size cap (${MAX_RECORD_BYTES}) leaves room over a real record (23,891 bytes measured)`);
  // A verifier that blows up must not let an entry through.
  const broken = recordFilterForClosing({ verify: async () => { throw new Error('boom'); } });
  check(!(await broken(record('e'.repeat(64)))), 'closing: an entry whose verification throws is left out, not let in');
}

// ---------- the published project is the one that is built, and it cannot fetch a toolchain ----------
// Two ways the reproducible build quietly stops being reproducible: a second copy of the sources
// (the one that is published drifts from the one that is compiled), and a file that lets Gradle
// download a JDK or a Gradle of its own at build time. Both are checked here, not trusted.
{
  const probe = new URL('../android-probe/', import.meta.url);
  const there = (p) => existsSync(new URL(p, probe));
  check(there('app/src/main/java/org/sadaka/probe/MainActivity.kt') && there('app/build.gradle.kts')
    && there('settings.gradle.kts') && there('gradle/libs.versions.toml') && there('app/src/main/res/values/themes.xml'),
    'reproducible: the whole Android project is published (sources, gradle files and resources), so a stranger can build it');
  check(!there('MainActivity.kt') && !there('project/app.build.gradle.kts'),
    'reproducible: there is only ONE copy of the app sources in the repository');
  // These two are asked of GIT, not of the disk: opening the project in Android Studio writes a
  // wrapper and a daemon-JVM criteria file back, and that is fine as long as they are not
  // published — the container deletes them from its copy anyway.
  let tracked = null;
  try {
    // fileURLToPath, not URL.pathname: the repository can sit in a directory with spaces in its
    // name, and pathname would hand git a path full of %20.
    tracked = execFileSync('git', ['ls-files', 'tools/android-probe'], { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8' }).split('\n');
  } catch (e) { console.log(`SKIP  reproducible: cannot ask git what is published (${e.message.split('\n')[0]})`); }
  if (tracked) {
    const bad = tracked.filter((f) => /(^|\/)(gradlew(\.bat)?|gradle-wrapper\.(jar|properties)|gradle-daemon-jvm\.properties|keystore\.properties|local\.properties)$/.test(f));
    check(bad.length === 0, `reproducible: nothing published lets the build download its own JDK or Gradle${bad.length ? ' (found ' + bad.join(', ') + ')' : ''}`);
  }
  // The library checksums. This is the kind of protection that gets switched off by accident: a
  // <trusted-artifacts> catch-all, or verify-metadata turned to false, and the file is decoration.
  const verif = there('gradle/verification-metadata.xml') ? readFileSync(new URL('gradle/verification-metadata.xml', probe), 'utf8') : '';
  check(/<verify-metadata>true<\/verify-metadata>/.test(verif) && (verif.match(/<sha256 /g) || []).length > 300,
    'reproducible: every library artifact is pinned by its SHA-256 (gradle/verification-metadata.xml)');
  check(!/<trusted-artifacts>|<trusted-key|<trusting /.test(verif),
    'reproducible: no blanket trust is configured that would skip those checksums');
  const settings = readFileSync(new URL('settings.gradle.kts', probe), 'utf8');
  // The word appears in a comment there explaining why it is gone; what must not appear is the plugin.
  check(!/foojay-resolver/i.test(settings.replace(/\/\/[^\n]*/g, '')), 'reproducible: the foojay toolchain resolver plugin is not in settings.gradle.kts');
}

// ---------- the split is decided once (cold audit, A-1) ----------
{
  const quiet = () => {}; let clock = 5000;
  const people = (names) => names.map((n) => ({ key: 'k-' + n, nostr: 'ev-' + n, cobro: n + '@example.org' }));
  const first = people(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']);
  const late = people(['k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't']);
  const dir = mkdtempSync(join(tmpdir(), 'sadaka-split-'));
  let spent = 0;
  const base = { event: 's', totalSats: 1000, dir, log: quiet, now: () => clock++, resolve: async (c, msats) => ({ bolt11: `inv-${c}-${msats}` }),
    payInvoice: async (dest, msats) => { spent += msats / 1000; return { preimage: 'p' }; } };
  // Ten people share 1000 sats. Then ten more records are published and the donor runs the tool again.
  let r = await payAll({ ...base, rows: first });
  check(r.paid === 10 && spent === 1000, 'split: ten people, 100 sats each');
  r = await payAll({ ...base, rows: [...first, ...late] });
  check(spent === 1000 && r.late === 10 && r.paid === 10, `split: records published after the split are NOT paid on top of the total (spent ${spent} of 1000)`);
  check(loadSplits(dir, 's').length === 1 && loadSplits(dir, 's')[0].porCabeza === 100 && loadSplits(dir, 's')[0].keys.length === 10, 'split: the first paying run leaves the split on disk');
  // Another total for the same event is refused, with nothing paid.
  r = await payAll({ ...base, totalSats: 5000, rows: [...first, ...late] });
  check(spent === 1000 && /already split/.test(r.refused || ''), 'split: running again with another total is refused');
  // New money for those who came later: an explicit new split, only among them.
  r = await payAll({ ...base, totalSats: 500, newSplit: true, rows: [...first, ...late] });
  check(spent === 1500 && r.paid === 20 && loadSplits(dir, 's').length === 2 && loadSplits(dir, 's')[1].porCabeza === 50 && loadSplits(dir, 's')[1].keys.every((k) => late.some((p) => p.key === k)),
    'split: --nuevo-reparto shares NEW money among the newcomers only');
  r = await payAll({ ...base, totalSats: 500, rows: [...first, ...late] });
  check(spent === 1500 && r.paid === 20, 'split: after that, everyone keeps the amount of their own split and nobody is paid again');
  r = await payAll({ ...base, totalSats: 700, newSplit: true, rows: [...first, ...late] });
  check(spent === 1500 && /nobody new/.test(r.refused || ''), 'split: a new split with nobody new is refused');
  // If N shrinks between runs (records hidden the second time), those left do not get a bigger share.
  const dir2 = mkdtempSync(join(tmpdir(), 'sadaka-split-')); spent = 0;
  await payAll({ ...base, dir: dir2, rows: first, payInvoice: async (dest, msats) => { if (/-[f-j]@/.test(dest.bolt11)) throw new Error('down'); spent += msats / 1000; return { preimage: 'p' }; } });
  r = await payAll({ ...base, dir: dir2, rows: first.slice(5, 8) });
  check(spent === 800 && r.paid === 3, 'split: fewer records visible on a later run does not raise anyone\'s share');
  // The plan itself.
  const p0 = planSplit([], first, 1000);
  check(p0.splits.length === 1 && p0.amounts.get('k-a') === 100 && planSplit([], first, 5).problem && planSplit([], [{ cobro: 'x' }], 10).problem, 'split: plan for a first run; a total too small or a record without a key is a problem');
  rmSync(dir, { recursive: true, force: true }); rmSync(dir2, { recursive: true, force: true });
}

// ---------- a doubtful payment is retried with the same invoice (cold audit, M-1) ----------
{
  const quiet = () => {}; let clock = 9000;
  const dir = mkdtempSync(join(tmpdir(), 'sadaka-hold-'));
  const rows = [{ key: 'k-eve', nostr: 'ev-eve', cobro: 'eve@example.org' }];
  let asked = 0; const sent = [];
  const base = { event: 'h', totalSats: 100, rows, dir, log: quiet, now: () => clock++, resolve: async () => ({ bolt11: 'invoice-' + (++asked) }) };
  // The recipient's server holds the payment: the wallet never answers.
  let r = await payAll({ ...base, payInvoice: async (dest) => { sent.push(dest.bolt11); throw Object.assign(new Error('NWC timeout'), { uncertain: true }); } });
  check(r.unknown === 1 && asked === 1 && sent[0] === 'invoice-1', 'hold: a payment that gets no answer is left in doubt');
  r = await payAll({ ...base, payInvoice: async (dest) => { sent.push(dest.bolt11); return { preimage: 'x' }; } });
  check(r.unknown === 1 && sent.length === 1, 'hold: it is not repeated on its own');
  // The donor retries: the SAME invoice goes out, no new one is requested.
  r = await payAll({ ...base, retryUncertain: true, payInvoice: async (dest) => { sent.push(dest.bolt11); throw new Error('invoice expired'); } });
  check(asked === 1 && sent.at(-1) === 'invoice-1' && r.unknown === 1 && r.failed === 0, 'hold: the retry sends the same invoice; if that fails, the payment stays in doubt and no fresh invoice is asked for');
  r = await payAll({ ...base, retryUncertain: true, payInvoice: async (dest) => { sent.push(dest.bolt11); return { preimage: 'x' }; } });
  check(asked === 1 && sent.at(-1) === 'invoice-1' && r.paid === 1, 'hold: when the same invoice goes through, it is paid once');
  r = await payAll({ ...base, retryUncertain: true, payInvoice: async (dest) => { sent.push(dest.bolt11); return { preimage: 'x' }; } });
  check(sent.length === 3 && r.paid === 1, 'hold: and never again');
  rmSync(dir, { recursive: true, force: true });
}

// ---------- sealing with OpenTimestamps: calendars inside this process ----------
{
  const vb = (b) => Buffer.concat([Buffer.from([b.length]), b]);
  const pending = (uri) => Buffer.concat([Buffer.from('0083dfe30d2ef90c8e', 'hex'), vb(vb(Buffer.from(uri)))]);
  const single = (uri) => Buffer.concat([Buffer.from([0xf1]), vb(Buffer.from('5f000001', 'hex')), Buffer.from([0x08]), pending(uri)]);
  const forked = (u1, u2) => Buffer.concat([Buffer.from([0xff, 0xf0]), vb(Buffer.from('aabb', 'hex')), Buffer.from([0x08]), pending(u1), Buffer.from([0xf1]), vb(Buffer.from('cc', 'hex')), pending(u2)]);
  const answers = { '/a/digest': forked('https://a1.example', 'https://a2.example'), '/b/digest': single('https://b.example'),
    '/junk/digest': Buffer.from('ff', 'hex'), '/unknown-op/digest': Buffer.concat([Buffer.from([0x55]), pending('x')]),
    '/no-attestation/digest': Buffer.from([0x08]), '/trailing/digest': Buffer.concat([single('y'), Buffer.from([0x00])]), '/huge/digest': Buffer.alloc(50_000, 8) };
  const seen = [];
  const srv = createServer((req, res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => { seen.push(Buffer.concat(ch)); const a = answers[req.url]; if (!a) { res.statusCode = 500; return res.end(); } res.end(a); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`; const cal = (...p) => p.map((x) => base + x);
  const digest = createHash('sha256').update('a file to seal').digest();
  const r = await stampDigest(digest, { calendars: cal('/a', '/junk', '/unknown-op', '/no-attestation', '/trailing', '/huge', '/down', '/b') });
  check(r.calendars.length === 2 && r.failed.length === 6, 'sealing: good calendars are used, every kind of bad answer is discarded');
  const head = Buffer.concat([Buffer.from('\x00OpenTimestamps\x00\x00Proof\x00', 'latin1'), Buffer.from('bf89e2e884e89294', 'hex'), Buffer.from([0x01, 0x08]), digest]);
  check(r.ots.subarray(0, head.length).equals(head), 'sealing: the proof file starts with the standard header and the file digest');
  let n = 0; try { n = checkTimestampBytes(r.ots.subarray(head.length)).attestations; } catch {}
  check(n === 3, 'sealing: the proof is well formed and carries the attestations of both calendars');
  check(seen.length > 0 && seen.every((s) => s.length === 32 && !s.equals(digest)), 'sealing: calendars receive 32 bytes that are not the file digest (nonce)');
  let refused = false; try { await stampDigest(digest, { calendars: cal('/junk', '/b') }); } catch { refused = true; }
  check(refused, 'sealing: refuses to write a proof backed by a single calendar when two were asked');
  let refused2 = false; try { await stampDigest(Buffer.alloc(20), { calendars: cal('/a', '/b') }); } catch { refused2 = true; }
  check(refused2, 'sealing: refuses anything that is not a SHA-256 digest');
  srv.closeAllConnections?.(); await new Promise((res) => srv.close(res));
}

// ---------- records read from a folder (--archivo), for when the relays dropped them ----------
// This is the only path by which bytes enter the donor without a relay, so what it refuses
// matters as much as what it accepts. It must let through a record whose id and signature check
// out, and refuse everything else without a word of excuse.
{
  const dir = mkdtempSync(join(tmpdir(), 'sadaka-arch-'));
  const buenoId = 'a'.repeat(64);
  const bueno = { id: buenoId, kind: KIND, pubkey: 'b'.repeat(64), created_at: 1, tags: [], content: '{}', sig: 'c'.repeat(128) };
  writeFileSync(join(dir, `${buenoId}.json`), JSON.stringify(bueno));
  writeFileSync(join(dir, 'retocado.json'), JSON.stringify({ ...bueno, id: 'd'.repeat(64), content: '{"otra":"cosa"}' }));
  writeFileSync(join(dir, 'otro-kind.json'), JSON.stringify({ ...bueno, id: 'e'.repeat(64), kind: 1 }));
  writeFileSync(join(dir, 'roto.json'), '{ no es json');
  writeFileSync(join(dir, 'nota.txt'), 'esto no se mira siquiera');
  // Stands in for nostr-tools' verifyEvent: only the one file we wrote as genuine passes.
  const verify = (ev) => ev.id === buenoId;
  const leer = (d = dir, v = verify) => readRecordsFrom(d, {
    readdir: (x) => readdirSync(x), readFile: (n) => readFileSync(join(dir, n), 'utf8'), verify: v, kind: KIND,
  });
  const r = leer();
  check(r.fatal === null, 'archive: a folder that exists is not a fatal error');
  check(r.events.length === 1 && r.events[0].id === buenoId, `archive: only the record whose id and signature check out is read (${r.events.length})`);
  const porque = (n) => r.problems.find((p) => p.name === n)?.why || '';
  check(/id or the signature/.test(porque('retocado.json')), 'archive: a tampered record is refused, and the reason says so');
  check(/kind/.test(porque('otro-kind.json')), 'archive: an event of another kind is refused');
  check(/JSON/.test(porque('roto.json')), 'archive: a file that is not JSON is refused and does not stop the rest');
  check(!r.problems.some((p) => p.name === 'nota.txt'), 'archive: files that are not .json are not even looked at');
  check(r.problems.length === 3, `archive: every refusal is reported, none is swallowed (${r.problems.length})`);
  // A verifier that throws must not take the whole run down with it.
  const conExcepcion = leer(dir, () => { throw new Error('boom'); });
  check(conExcepcion.events.length === 0 && conExcepcion.problems.length === 4, 'archive: a verifier that throws refuses the file instead of the run');
  // A folder that is not there is reported, not crashed on: a donor typing the path wrong must
  // not look like a donor with no archive.
  const noExiste = readRecordsFrom(join(dir, 'no-existe'), {
    readdir: (x) => readdirSync(x), readFile: () => '', verify, kind: KIND,
  });
  check(typeof noExiste.fatal === 'string' && noExiste.fatal.length > 0, 'archive: a folder that is not there is reported as such');
  rmSync(dir, { recursive: true, force: true });
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('SELF-TEST OK: payout rules, relay paging, a relay that is down, the recipient\'s payment server (bound connection, LNURL), paying over NWC (confirmed with proof / refused / unknown), the paying loop (nobody twice, one run at a time), records read from a folder, OpenTimestamps sealing, and the event opening');
process.exit(0);
