// Who gets paid among the records that passed verification. Pure functions, no I/O.
//
// What prevents double payouts is the single event instant (one phone can do one challenge
// at a time) together with the genuine, attested app. The rules here are the backstop, and
// they differ by the kind of attestation key the phone has:
//
//  - INDIVIDUAL key (phones launched with Android 13+; Google provisions a short-lived key
//    per phone and per app install; these chains end in Google's newer root): the key does
//    identify one install, so a second record with the same attestation key is a duplicate.
//
//  - SHARED factory key (phones launched with Android 12 or earlier): the same attestation
//    key is burnt into a whole production batch (100,000 phones or more), so neighbours
//    with the same model look identical. Paying only one would exclude real people; paying
//    without limit would let a single leaked factory key fabricate unlimited "phones".
//    Hence a cap per shared key and per event.
import { createHash } from 'node:crypto';

const spkiHash = (cert) => createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');

/**
 * Classifies a verified chain (leaf first, root last).
 * @returns {{ device: string, shared: boolean }} device = id of the attestation key (16 hex)
 */
export function classifyChain(chain, individualRootSpkiSha256) {
  if (!Array.isArray(chain) || chain.length < 2) return { device: '?', shared: true };
  const root = spkiHash(chain[chain.length - 1]);
  return { device: spkiHash(chain[1]).slice(0, 16), shared: !individualRootSpkiSha256.includes(root) };
}

/**
 * Is this block fit to seed the order of the cap? Pure, and the ONLY copy of the rule: the
 * operator applies it when picking the tip to name in a closing (cerrar-evento.mjs) and the donor
 * applies it to whatever the closing names (donante.mjs). Written once because a rule written
 * twice is a rule that drifts, and a donor that refuses what the operator published means an
 * event nobody can be paid for.
 *
 * What is asked, and why it is two things and not one:
 *  - a timestamp at or after the event's instant, and
 *  - a height strictly above every block a challenge of this event was derived from.
 *
 * A block timestamp is not a clock. Consensus asks only that it beat the median of the previous
 * eleven and stay under about two hours ahead of network time, so a block mined BEFORE the
 * instant can carry a timestamp after it — and seeding the order with a hash that already existed
 * when the records were made is the one thing the seed exists to prevent. Heights cannot be
 * post-dated, and each record's height is checked against the explorer when it is verified.
 *
 * Declared limit: a block mined shortly before the instant, already above the challenge block and
 * post-dated past the instant, passes both. The challenge block is at most three hours older than
 * the instant and usually minutes, so the window is narrow, not zero.
 *
 * @param block  { height, timestamp } as the explorer gives it (timestamp in seconds)
 * @param instantMs           the event's instant, or null if unknown
 * @param maxChallengeHeight  the highest challenge block of the event, or null if unknown
 * @param closedAtMs          when the closing says it was made, or null not to check it
 * @returns string[] — empty means the block can seed the order
 */
export function orderBlockProblems(block, { instantMs = null, maxChallengeHeight = null, closedAtMs = null } = {}) {
  const p = [];
  if (!block || !Number.isSafeInteger(block.height) || !Number.isSafeInteger(block.timestamp)) return ['the block is not a block'];
  if (instantMs !== null && block.timestamp * 1000 < instantMs) {
    p.push(`block ${block.height} is older than the event's instant: an order anyone could have aimed for`);
  }
  if (maxChallengeHeight !== null && block.height <= maxChallengeHeight) {
    p.push(`block ${block.height} is not above the challenge's block (${maxChallengeHeight}): its hash already existed when the records were made`);
  }
  if (closedAtMs !== null && block.timestamp * 1000 > closedAtMs + 2 * 3600_000) {
    p.push(`block ${block.height} is from well after the closing`);
  }
  return p;
}

/** The highest block any of these records derived its gestures from, or null if none say. */
export const maxChallengeHeight = (alturas) => {
  const h = (alturas || []).filter(Number.isSafeInteger);
  return h.length ? Math.max(...h) : null;
};

/**
 * Marks duplicates and applies the cap. Mutates and returns the rows.
 *
 * The order is deterministic, so every donor reaches the same result whatever order the relays
 * answer in — and it must also be an order NOBODY COULD AIM FOR. That matters only where the cap
 * bites: with a leaked factory key an attacker fabricates records in software, so it picks its own
 * keys, and with the order decided by the key it could generate keys until its own sorted first and
 * take every slot under the cap, leaving the real owners of phones from that batch unpaid.
 *
 * `orderSeed` is the hash of a Bitcoin block mined AFTER the challenge (the closing of the event
 * names it). Sorting by sha256(seed + key) cannot be aimed at, because the seed did not exist when
 * the records were made. Without a seed the old order is used and the caller says so: a closing
 * published before this existed must stay payable.
 *
 * @param rows  [{ ok, problems, key, device, shared, instant, id }]
 */
export function applyPayoutRules(rows, { maxPerSharedKey, orderSeed = null }) {
  // Plain code-unit comparison, not localeCompare: the order must not depend on the donor's locale.
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const rank = orderSeed
    ? (r) => createHash('sha256').update(String(orderSeed)).update('|').update(String(r.key)).digest('hex')
    : (r) => String(r.key);
  for (const r of rows) r.orden = rank(r);
  rows.sort((x, y) => (x.instant || 0) - (y.instant || 0) || byText(x.orden, y.orden) || byText(String(x.id || ''), String(y.id || '')));
  const seenKey = new Set(), seenIndividual = new Set(), perShared = new Map();
  for (const r of rows) {
    if (!r.ok) continue;
    if (seenKey.has(r.key)) { r.ok = false; r.problems.push('duplicate: this key already has a valid record'); continue; }
    seenKey.add(r.key);
    if (!r.shared) {
      if (seenIndividual.has(r.device)) { r.ok = false; r.problems.push('duplicate: this phone already has a valid record'); continue; }
      seenIndividual.add(r.device);
    } else {
      const n = (perShared.get(r.device) || 0) + 1;
      perShared.set(r.device, n);
      if (n > maxPerSharedKey) { r.ok = false; r.problems.push(`shared factory key: the cap of ${maxPerSharedKey} payouts for this key is reached`); }
    }
  }
  return rows;
}
