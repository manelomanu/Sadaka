// Verifying ONE record, without trusting anyone. Used by the donor (to decide whom to pay) and by
// the operator (to decide what goes into the closing of an event), so that both apply the same
// rules to the same bytes: whatever the operator puts in a closing is what a donor would accept.
//
// Why the operator has to verify at all: anyone can publish a Nostr event carrying an event's tag.
// A closing built from everything with that tag is a closing an attacker fills with junk — and
// since a closing is refused above MAX_RECORDS_IN_CLOSING, a few thousand junk notes were enough
// to make an event impossible to close, and an event that cannot be closed is one where nobody is
// paid. Verifying before closing is what makes that attack cost the attacker a real phone, a real
// challenge and a real fingerprint, per entry.
//
// The two callers want different amounts of it:
//  - `genuine`: a real phone, with our released app, did a real challenge for THIS event at ITS
//    instant and inside ITS zone. That is what the operator needs, and nothing else: whether a
//    payout address is one the pilot supports is a rule that can change without the record
//    changing, and it is not the operator's business.
//  - `ok`: `genuine` and payable — the payout address is there and supported.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { verifyEvent } from 'nostr-tools/pure';
import { verifyAttestation, splitPem } from '../attest-verify/verify.mjs';
import { verifyChallenge } from '../attest-verify/verify-challenge.mjs';
import { classifyChain } from './payout-rules.mjs';
import { isPayoutAddress, isBolt12Offer } from './pagos.mjs';
import { BOOT_KEYS_B64, APP_PACKAGE, APP_SIGNATURE_DIGESTS_B64, APP_MIN_VERSION, MIN_RECORD_VERSION,
  INDIVIDUAL_KEY_ROOT_SPKI_SHA256, MIN_OS_PATCH_LEVEL, ALLOW_BOLT12 } from './common.mjs';

/**
 * Google's revocation list: leaked attestation keys let anyone fabricate "phones" in software, so
 * a verifier without it is a weaker verifier. It is downloaded, never cached: a list from
 * yesterday is exactly what an attacker with a freshly leaked key would want used.
 * Returns the list, or null if it could not be had (the caller says so out loud).
 */
export async function loadRevocationList(url, { timeoutMs = 20_000 } = {}) {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = await res.json();
  if (!list || typeof list.entries !== 'object' || list.entries === null) throw new Error('unexpected format');
  return list;
}

/**
 * Verifies one Nostr event as a record of `opening`'s event.
 * @param ev        the event as the relays gave it
 * @param roots     Google's attestation roots (attest-verify/roots.json)
 * @param revoked   Google's revocation list, or null if it could not be downloaded
 * @param opening   the event's signed opening (instant and zone); without it nothing is genuine
 * @param online    check the Bitcoin block of the challenge against a block explorer
 * @param strictBlock  a block that cannot be checked is a problem, not a warning
 * @returns row: { id, nostr, problems[], genuine, ok, unreadable?, key, device, shared, instant, cobro, patch }
 */
export async function verifyRecord(ev, { roots, revoked, opening, online = false, strictBlock = false } = {}) {
  const row = { nostr: String(ev?.id || '').slice(0, 12), id: ev?.id, problems: [], payProblems: [] };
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
    const r = await verifyChallenge(d, { online, strictBlock, minVersion: MIN_RECORD_VERSION, opening });
    row.problems.push(...r.problems);
    if (!opening) row.problems.push('no valid event opening to check the record against');
    // 3) whom to pay. Kept apart: these are the pilot's payment rules, not what makes a record real.
    if (!t.cobro) row.payProblems.push('no payout address');
    else if (!isPayoutAddress(t.cobro)) row.payProblems.push('payout address not supported (a Lightning address or a BOLT12 offer is expected)');
    else if (!ALLOW_BOLT12 && isBolt12Offer(t.cobro)) row.payProblems.push('BOLT12 offers are not paid in the pilot: use a Lightning address (user@domain)');
    Object.assign(row, classifyChain(splitPem(c.chain_pem), INDIVIDUAL_KEY_ROOT_SPKI_SHA256)); // device, shared
    row.key = createHash('sha256').update(t.pubkey).digest('hex').slice(0, 16);
    row.cobro = typeof t.cobro === 'string' && t.cobro ? t.cobro : '-';
    row.instant = t.instant_ms;
    // The height of the block the gestures were derived from. The caller needs it to check that
    // the block deciding the order of the cap comes LATER IN THE CHAIN than this one: a block
    // timestamp is not a clock (consensus only asks that it beat the median of the previous
    // eleven and stay under two hours ahead of network time), so "after the instant" measured in
    // timestamps can be a block that already existed when the records were made.
    row.bloque = r.summary?.block ?? null;
  } catch (e) { row.problems.push('unreadable: ' + e.message); row.unreadable = true; }
  finally { if (d) try { rmSync(d, { recursive: true, force: true }); } catch {} }
  row.genuine = row.problems.length === 0;
  row.ok = row.genuine && row.payProblems.length === 0;
  row.problems = [...row.problems, ...row.payProblems];
  return row;
}

/**
 * The filter the operator closes an event with, to be given to fetchAllRecords as `accept`: it
 * runs as each event arrives, so what ends up in memory is the genuine records and not whatever
 * anyone published with the event's tag. That is both the fix for the flood (a closing is refused
 * above MAX_RECORDS_IN_CLOSING, so junk could make an event impossible to close) and the reason
 * memory stays bounded by the number of real participants.
 *
 * `cheap` is the structural test, done first because it costs nothing; `verify` is the full one
 * and is injected, so the decision can be tested without real attestations.
 */
export function recordFilterForClosing({ verify, cheap = () => true }) {
  if (typeof verify !== 'function') throw new Error('a verify function is required');
  return async (ev) => {
    if (!cheap(ev)) return false;
    try { return (await verify(ev)).genuine === true; } catch { return false; } // a verifier that throws is not a reason to let an entry in
  };
}
