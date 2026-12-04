// ============================================================================
//  Discovery round-trip over relays (STEP B.1) — does NOT touch the client/UI.
//  It discovers the guardian events on the discovery relays and confirms
//  that they VERIFY against the root (guardians.generated.js), reusing the SAME
//  logic as the client gate (verifyEvent + membership + canonical content
//  + threshold). It reports per relay which one returned the events.
//
//  Usage (from adjudicator/):   npm run relay:roundtrip
//  Requires: local relay running (npm run relay) and having seeded (npm run seed).
//
//  B.1 criterion: the LOCAL relay returns the 3 events AND they verify against the root.
//  Public relays are reported separately (best-effort); they do not block.
// ============================================================================
import { SimplePool } from 'nostr-tools/pool';
import { verifyEvent } from 'nostr-tools/pure';
import {
  GUARDIAN_PUBKEYS, GUARDIAN_THRESHOLD, discoveryRelays,
} from '../../src/lib/guardians.generated.js';

const EVENT_ID = process.argv[2] || 'evt_demo_venezuela_2026';
const KIND = 31111;
const filter = { kinds: [KIND], '#d': [EVENT_ID], authors: GUARDIAN_PUBKEYS };
const TRUST = new Set(GUARDIAN_PUBKEYS.map((s) => s.toLowerCase()));

// Canonical serialization — mirror of adjudicator/src/protocol.ts and of the client.
const stable = (v) =>
  v === null || typeof v !== 'object' ? JSON.stringify(v)
    : Array.isArray(v) ? '[' + v.map(stable).join(',') + ']'
      : '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';

// m-of-n verification (same doctrine as the client gate).
function verify(events) {
  const byContent = new Map();
  for (const e of events) {
    if (!e || e.kind !== KIND) continue;
    const pk = (e.pubkey || '').toLowerCase();
    if (!TRUST.has(pk)) continue;
    let ok = false;
    try { ok = verifyEvent(e); } catch { ok = false; }
    if (!ok) continue;
    let parsed;
    try { parsed = JSON.parse(e.content); } catch { continue; }
    const c = stable(parsed);
    if (!byContent.has(c)) byContent.set(c, new Set());
    byContent.get(c).add(pk);
  }
  let best = 0;
  for (const s of byContent.values()) best = Math.max(best, s.size);
  return { ok: best >= GUARDIAN_THRESHOLD, signers: best };
}

const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((res) => setTimeout(() => res([]), ms))]);

const isLocal = (r) => r.startsWith('ws://127.0.0.1') || r.startsWith('ws://localhost');

const pool = new SimplePool();
console.log('discovery round-trip over relays');
console.log('  event_id:', EVENT_ID);
console.log('  guardians (root):', GUARDIAN_PUBKEYS.map((p) => p.slice(0, 10) + '…').join(', '));
console.log('  umbral:', GUARDIAN_THRESHOLD);
console.log('  relays:', discoveryRelays.join(', '));
console.log('');

let localPass = false;
for (const relay of discoveryRelays) {
  let evs = [];
  try { evs = await withTimeout(pool.querySync([relay], filter), 5000); } catch { evs = []; }
  const uniq = [...new Map(evs.map((e) => [e.id, e])).values()];
  const v = verify(uniq);
  const tag = isLocal(relay) ? 'LOCAL ' : 'public';
  const verdict = uniq.length === 0 ? 'no events (rejected/does not have them/timeout)'
    : `${uniq.length} events · verifies=${v.ok ? 'YES' : 'NO'} (${v.signers}/${GUARDIAN_THRESHOLD})`;
  console.log(`  [${tag}] ${relay}  →  ${verdict}`);
  if (isLocal(relay) && uniq.length >= 3 && v.ok) localPass = true;
}

pool.close(discoveryRelays);
console.log('');
console.log(localPass
  ? '✅ B.1 CRITERION: the LOCAL relay returned the 3 events and they verify against the root.'
  : '❌ B.1 CRITERION NOT met: check that the local relay is running and that you have seeded.');
process.exit(localPass ? 0 : 1);
