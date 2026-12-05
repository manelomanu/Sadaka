// Publishes a challenge record to Nostr and anchors it in Bitcoin with OpenTimestamps.
// usage: node publicar.mjs --dir=<challenge folder> [--event=prueba]
// The Nostr key is throwaway: the record's authenticity comes from the phone's chip, not from Nostr.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { newPool } from './nostr-pool.mjs';
import { stampDigest } from './ots-stamp.mjs';
import { RELAYS, KIND, eventTag, arg } from './common.mjs';

const dir = arg('dir');
if (!dir) { console.error('usage: node publicar.mjs --dir=<folder> [--event=<name>]   (v5 records carry their event)'); process.exit(2); }
const read = (f) => readFileSync(join(dir, f), 'utf8');
const claim = {
  v: 1,
  chain_pem: read('chain.pem'),
  transcript: read('transcript.json'), // exact text: it is what the fingerprint signed
  end_sig: read('end_sig.b64').trim(),
  rt_post: JSON.parse(read('rt_post.json')),
};
const t = JSON.parse(claim.transcript);
// A v5 record names its event: it is published under that one, never another.
if (t.event && arg('event') && arg('event') !== t.event) { console.error(`This record is for event "${t.event}", not "${arg('event')}".`); process.exit(2); }
const event = t.event || arg('event', 'prueba');
const content = JSON.stringify(claim);
const who = createHash('sha256').update(t.pubkey).digest('hex').slice(0, 16);
const ev = finalizeEvent({
  kind: KIND,
  created_at: Math.floor(Date.now() / 1000),
  tags: [['d', `sadaka:${event}:${who}`], ['t', 'sadaka-claim'], ['t', eventTag(event)]],
  content,
}, generateSecretKey());

console.log(`Record: ${(content.length / 1024).toFixed(1)} KB, Nostr event ${ev.id}`);
const pool = newPool();
const res = await Promise.allSettled(pool.publish(RELAYS, ev));
res.forEach((r, i) => console.log(`  ${RELAYS[i]}: ${r.status === 'fulfilled' ? 'published' : 'failed (' + (r.reason?.message || r.reason) + ')'}`));
pool.close(RELAYS);

// Anchoring: the Nostr event id commits to all its content.
try {
  const stamp = await stampDigest(Buffer.from(ev.id, 'hex'));
  writeFileSync(join(dir, 'registro.ots'), stamp.ots);
  console.log(`OpenTimestamps anchoring: taken by ${stamp.calendars.length} calendars, pending confirmation in a block (a few hours). Saved registro.ots`);
} catch (e) { console.log('OpenTimestamps anchoring failed: ' + e.message); }
writeFileSync(join(dir, 'nostr-event.json'), JSON.stringify(ev, null, 1));
console.log(`Done. A donor can check it with: node donante.mjs --event=${event}`);
process.exit(0);
