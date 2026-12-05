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
