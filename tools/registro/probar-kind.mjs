// Checks, relay by relay, whether an event kind can actually be used.
//
//   node probar-kind.mjs [--kind=2178] [--relays=wss://a,wss://b] [--kb=24]
//   node probar-kind.mjs --kind=2178 --id=<id> [--tag=<tag>]   days later: do they still hold it?
//
// Why this exists: the opening and the closing of an event must live on a kind that nobody can
// rewrite, which means a REGULAR kind (1000..9999 in NIP-01) instead of the addressable 30078 we
// started with. But a kind only works if the relays take it: a relay may refuse kinds it does not
// know, or accept them and not give them back. That is a property of other people's servers, not
// something to assume, so it is measured.
//
// It publishes one throwaway event (own key, own tag, nothing to do with any real event), then
// asks for it back two ways: by id, and by the tag a donor would filter on. A relay that takes it
// and returns it both ways is usable; anything else is reported as it happened.
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { newPool } from './nostr-pool.mjs';
import { fetchAllRecords, fetchByIds } from './nostr-fetch.mjs';
import { RELAYS, arg } from './common.mjs';

const kind = Number(arg('kind') || 2178);
if (!Number.isInteger(kind) || kind < 0 || kind > 65535) { console.error('--kind must be a whole number'); process.exit(2); }
const relays = (arg('relays') || '').split(',').map((r) => r.trim()).filter(Boolean);
const list = relays.length ? relays : RELAYS;
// With --id it only reads: the same probe, days later, which is what shows whether a relay KEEPS
// an event of this kind or prunes it (an unknown kind is the first thing a relay drops).
const againId = (arg('id') || '').toLowerCase();
if (againId && !/^[0-9a-f]{64}$/.test(againId)) { console.error('--id must be 64 hex characters'); process.exit(2); }
const tag = againId ? arg('tag') : `sadaka-kindtest-${Date.now().toString(36)}`;
if (againId && !tag) { console.error('--id needs --tag too (the tag printed when the probe was published)'); process.exit(2); }

const sk = againId ? null : generateSecretKey();
// The probe is published at the size of a real record. Records measured 23,891 bytes on
// 5-dic-2026, so 24 KB is the default; --kb changes it.
//
// It was added on the suspicion that relays were refusing us for being big, and the measurement
// says they are not. Run against the same fifteen public relays on 6-dic-2026 at 24 KB and at
// 10 KB, exactly the same ones passed and exactly the same ones refused, with the same reasons:
// a web of trust, NIP-05, owner-only, or no connection at all. Size changed nothing.
//
// It is kept, and the default is a real size, because the alternative is measuring with a
// 200-byte toy and calling that a test. The suspicion was reasonable and wrong, and this is
// written down so that nobody has it again and starts compressing records to fix it: what
// shuts us out of those relays is that a Sadaka record is signed by a throwaway key with no
// identity behind it, which is the same thing that keeps the person anonymous.
const kb = Number(arg('kb', '24'));
if (!Number.isFinite(kb) || kb < 0 || kb > 1024) { console.error('--kb must be a number of kilobytes (0 to 1024)'); process.exit(2); }
const body = { test: 'sadaka kind probe', kind, note: 'padded to the size of a real record' };
const relleno = Math.max(0, Math.round(kb * 1024) - JSON.stringify({ ...body, pad: '' }).length);
const ev = againId ? { id: againId } : finalizeEvent({ kind, created_at: Math.floor(Date.now() / 1000), tags: [['d', tag], ['t', tag]], content: JSON.stringify({ ...body, pad: 'x'.repeat(relleno) }) }, sk);

console.log(`Kind ${kind}${kind >= 1000 && kind <= 9999 ? ' (regular: relays keep every event, nobody can rewrite one)' : kind >= 30000 && kind <= 39999 ? ' (ADDRESSABLE: its author can replace it — not what an opening needs)' : ''}`);
console.log(`Event ${ev.id}, tag ${tag}` + (againId ? '' : `, ${(JSON.stringify(ev).length / 1024).toFixed(1)} KB (the size of a real record)`) + '\n');

const pool = newPool();
const connect = (r) => pool.ensureRelay(r, { connectionTimeout: 8000 });
const accepted = [];
if (againId) {
  accepted.push(...list); // nothing is published this time; only "do you still have it?" is asked
  console.log('  (reading only: this probe was published earlier)');
} else {
  const published = await Promise.allSettled(pool.publish(list, ev));
  published.forEach((r, i) => {
    const ok = r.status === 'fulfilled';
    if (ok) accepted.push(list[i]);
    console.log(`  publish  ${list[i]}: ${ok ? 'accepted' : 'REFUSED (' + String(r.reason?.message || r.reason).slice(0, 120) + ')'}`);
  });
}

// Read back one relay at a time: a merged answer would hide which relay actually holds it.
console.log('');
const rows = [];
for (const relay of list) {
  const byId = await fetchByIds(pool, [relay], [ev.id], { accept: (e) => e.id === ev.id, connect }).catch((e) => ({ events: [], error: e }));
  const byTag = await fetchAllRecords(pool, [relay], { kinds: [kind], '#t': [tag] }, { connect }).catch((e) => ({ events: [], error: e }));
  const hasId = byId.events?.length === 1;
  const hasTag = (byTag.events || []).some((e) => e.id === ev.id);
  rows.push({ relay, accepted: accepted.includes(relay), hasId, hasTag });
  console.log(`  read     ${relay}: by id ${hasId ? 'yes' : 'NO'}, by tag ${hasTag ? 'yes' : 'NO'}`);
}
pool.close(list);

const usable = rows.filter((r) => r.accepted && r.hasId && r.hasTag);
console.log(`\n${usable.length} of ${list.length} relays take kind ${kind} and give it back both ways.`);
if (usable.length < list.length) {
  console.log('Not usable on: ' + rows.filter((r) => !usable.includes(r)).map((r) => r.relay).join(', '));
  console.log('A record is only payable when enough relays carry it (MIN_RELAYS_TO_PAY), so this decides the kind.');
}
// A relay can take an event and drop it hours later: retention policies differ, and an unknown
// kind is the first thing a relay prunes. Taking it today says nothing about holding it next week.
if (!againId) console.log(`\nTo see whether they KEEP it, run this again in a day or two:\n  node probar-kind.mjs --kind=${kind} --id=${ev.id} --tag=${tag}`);
process.exit(usable.length === list.length ? 0 : 1);
