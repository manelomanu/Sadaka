// Republishes an event's records to every relay, so that what the relays drop comes back.
//
//   node replicar.mjs --event=<name> [--archivo=<folder>]
//
// Why this exists. Relays are a transport, not an archive: measured on 6-dic-2026, records
// published the evening before were served by two relays of four the next morning, and one of
// the two that had forgotten them had reported the publish as accepted. A record that is on no
// relay is still perfectly valid and cannot be paid, because the donor has nowhere to read it.
//
// Sadaka's own relay (the .onion first in RELAYS) keeps everything, but the phone cannot reach
// it: a hidden service needs Tor, and the app has none yet. So the records get there the long
// way round — somebody who already has them puts them there. Anybody can run this: the records
// are signed and checked by content, so republishing cannot alter one, and a relay that already
// holds it simply ignores it. It is a copy, not an authority.
//
// Where the records come from: the folder the donor keeps (registros-<event>/ by default), or
// any folder given with --archivo. Each one is checked before it is sent — republishing junk
// with an event's tag would be helping the flood this protocol already defends against.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyEvent } from 'nostr-tools/pure';
import { newPool } from './nostr-pool.mjs';
import { readRecordsFrom } from './nostr-fetch.mjs';
import { RELAYS, KIND, arg } from './common.mjs';
import { EVENT_NAME } from './opening.mjs';
import { show } from './safe-text.mjs';

const event = arg('event', '');
if (!EVENT_NAME.test(event)) { console.error('usage: node replicar.mjs --event=<name> [--archivo=<folder>]'); process.exit(2); }
const dir = arg('archivo', `registros-${event}`);

const { events, problems, fatal } = readRecordsFrom(dir, {
  readdir: (d) => readdirSync(d),
  readFile: (n) => readFileSync(join(dir, n), 'utf8'),
  verify: verifyEvent,
  kind: KIND,
});
if (fatal) { console.error(`Cannot read ${show(dir, 160)}: ${show(fatal, 160)}`); process.exit(1); }
for (const p of problems) console.log(`⚠️  ignored ${show(p.name, 80)}: ${show(p.why, 140)}`);
if (!events.length) { console.error(`No record to republish in ${show(dir, 160)}. Run the donor once (it keeps them) or point --archivo at a folder that has them.`); process.exit(1); }

console.log(`Republishing ${events.length} record(s) of "${show(event)}" to ${RELAYS.length} relays…\n`);
const pool = newPool();
const tally = new Map(RELAYS.map((r) => [r, { ok: 0, fail: 0, why: '' }]));
for (const ev of events) {
  const res = await Promise.allSettled(pool.publish(RELAYS, ev));
  res.forEach((r, i) => {
    const t = tally.get(RELAYS[i]);
    if (r.status === 'fulfilled') t.ok++;
    else { t.fail++; if (!t.why) t.why = r.reason?.message || String(r.reason); }
  });
}
pool.close(RELAYS);
for (const [relay, t] of tally) {
  console.log(`  ${relay}: ${t.ok} accepted` + (t.fail ? `, ${t.fail} failed (${show(t.why, 120)})` : ''));
}
// A relay that took them all now holds this event even if every other one forgets it.
const safe = [...tally.values()].filter((t) => t.ok === events.length).length;
console.log(`\n${safe} of ${RELAYS.length} relays now hold all ${events.length} record(s).`);
if (!safe) console.log('⚠️  Not one relay took them all: these records are no safer than before.');
