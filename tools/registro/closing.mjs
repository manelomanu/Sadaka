// The closing of an event: the signed Nostr event with which the operator says "these are the
// records of this event, and no more" (decided 2026-12-05, third audit, C-2).
//
// Why it exists. Relays are walked by time, and anyone can publish: flooding the second of
// someone's record, or burying the honest records under junk, makes them unreachable without any
// error (demonstrated). Then N changes, and with it who is paid and how much. A closing lists the
// records by their Nostr id, and an id is the one thing a relay cannot bury: the donor asks for
// exactly those. It also fixes N, so every donor reaches the same split whenever they run.
//
// What it does NOT do: prove that the operator included everybody. Omission stays visible (a
// record published before the closing time and left out of it is a public fact, and the donor
// reports it), and it is the trust the pilot's curated phase already assumes. The k-of-n oracles
// replace it later.
//
// Format (content of a kind-2178 event, tags ['d','sadaka-close:<event>'], ['t','sadaka-close']):
//   { "v": 1, "type": "sadaka-close", "event": "<name>", "opening_id": "<64 hex>",
//     "closed_at_ms": <ms>, "records": ["<64 hex>", ...] }
import { verifyEvent } from 'nostr-tools/pure';
import { KIND } from './common.mjs';
import { EVENT_NAME } from './opening.mjs';

export const CLOSING_TAG = 'sadaka-close';
export const closingD = (event) => `sadaka-close:${event}`;
// A closing is one Nostr event: it has to fit in what relays accept (64 hex + quotes + comma per
// record is ~67 bytes, so 5000 records is about 340 KB). Beyond that an event needs splitting,
// which the pilot does not need.
export const MAX_RECORDS_IN_CLOSING = 5000;

const HEX64 = /^[0-9a-f]{64}$/;
const int = (x) => Number.isSafeInteger(x);

/** Checks the content of a closing; returns a list of problems (empty if it is well formed). */
export function checkClosingContent(c) {
  const p = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['the closing is not an object'];
  if (c.v !== 1 || c.type !== 'sadaka-close') p.push('not a closing (v/type)');
  if (typeof c.event !== 'string' || !EVENT_NAME.test(c.event)) p.push('bad event name');
  if (typeof c.opening_id !== 'string' || !HEX64.test(c.opening_id)) p.push('bad opening id');
  if (!int(c.closed_at_ms) || c.closed_at_ms <= 0) p.push('bad closing time');
  if (!Array.isArray(c.records)) p.push('the list of records is missing');
  else {
    if (c.records.length > MAX_RECORDS_IN_CLOSING) p.push(`too many records in one closing (${c.records.length} > ${MAX_RECORDS_IN_CLOSING})`);
    else if (!c.records.every((r) => typeof r === 'string' && HEX64.test(r))) p.push('the list of records holds something that is not a record id');
    else if (new Set(c.records).size !== c.records.length) p.push('the list of records repeats an id');
  }
  // Optional: the Bitcoin block that decides the ORDER in which the cap per shared factory key is
  // applied. It must be a block nobody could know when the records were made — see orderSeed in
  // payout-rules.mjs. Optional because closings published before this existed must stay payable.
  if (c.order_block !== undefined) {
    const b = c.order_block;
    if (!b || typeof b !== 'object' || Array.isArray(b)) p.push('order_block is not an object');
    else {
      if (typeof b.hash !== 'string' || !HEX64.test(b.hash)) p.push('order_block: bad block hash');
      if (!int(b.height) || b.height < 0) p.push('order_block: bad block height');
      if (!int(b.timestamp) || b.timestamp <= 0) p.push('order_block: bad block time');
      if (Object.keys(b).some((k) => !['hash', 'height', 'timestamp'].includes(k))) p.push('order_block: unknown fields');
    }
  }
  return p;
}

/**
 * Validates a Nostr event as the closing of `event` signed by one of `operators` (hex keys).
 * Returns { ok, problems, closing } with closing = { id, pubkey, event, openingId, closedAtMs,
 * records, orderBlock (or null) }.
 */
export function parseClosing(ev, event, operators) {
  const bad = (...problems) => ({ ok: false, problems, closing: null });
  if (!ev || typeof ev !== 'object') return bad('not an event');
  if (!operators.includes(ev.pubkey)) return bad('not signed by an operator key');
  if (ev.kind !== KIND) return bad('wrong kind');
  if (!Array.isArray(ev.tags) || !ev.tags.some((t) => Array.isArray(t) && t[0] === 'd' && t[1] === closingD(event))) return bad('not the closing of this event');
  // On a clean copy: the library remembers "already verified" on the object itself.
  const { id, pubkey, created_at, kind, tags, content, sig } = ev;
  if (!verifyEvent({ id, pubkey, created_at, kind, tags, content, sig })) return bad('bad signature');
  let c;
  try { c = JSON.parse(ev.content); } catch { return bad('unreadable content'); }
  const problems = checkClosingContent(c);
  if (!problems.length && c.event !== event) problems.push('the closing names another event');
  if (problems.length) return bad(...problems);
  return { ok: true, problems: [], closing: { id: ev.id, pubkey: ev.pubkey, event: c.event, openingId: c.opening_id, closedAtMs: c.closed_at_ms, records: c.records, orderBlock: c.order_block ? { ...c.order_block } : null } };
}

/**
 * Picks THE closing of `event`. Exactly one valid closing is required, and it must belong to the
 * opening in hand: two different closings (or one for another opening) would have donors paying
 * different sets, so none is accepted and that is a public fact.
 */
export function pickClosing(events, event, operators, opening) {
  const valid = new Map();
  const rejected = [];
  for (const ev of events) {
    const r = parseClosing(ev, event, operators);
    if (r.ok) valid.set(r.closing.id, r.closing); else if (operators.includes(ev?.pubkey)) rejected.push(r.problems.join(', '));
  }
  if (valid.size === 0) return { closing: null, problems: rejected.length ? [`no valid closing (${rejected.join('; ')})`] : [] };
  if (valid.size > 1) return { closing: null, problems: [`the operator published ${valid.size} different closings for this event: none is accepted`] };
  const closing = [...valid.values()][0];
  if (opening && closing.openingId !== opening.id) return { closing: null, problems: ['the closing belongs to another opening of this event'] };
  return { closing, problems: [] };
}
