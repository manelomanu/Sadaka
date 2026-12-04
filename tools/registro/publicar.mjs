// Publishes a challenge record to Nostr and anchors it in Bitcoin with OpenTimestamps.
// usage: node publicar.mjs --dir=<challenge folder> [--event=prueba]
// The Nostr key is throwaway: the record's authenticity comes from the phone's chip, not from Nostr.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure';
import { SimplePool } from 'nostr-tools/pool';
import OTS from 'opentimestamps';
import { RELAYS, KIND, eventTag, arg } from './common.mjs';

const dir = arg('dir'); const event = arg('event', 'prueba');
if (!dir) { console.error('uso: node publicar.mjs --dir=<carpeta> [--event=prueba]'); process.exit(2); }
const read = (f) => readFileSync(join(dir, f), 'utf8');
const claim = {
  v: 1,
  chain_pem: read('chain.pem'),
  transcript: read('transcript.json'), // exact text: it is what the fingerprint signed
  end_sig: read('end_sig.b64').trim(),
  rt_post: JSON.parse(read('rt_post.json')),
};
const t = JSON.parse(claim.transcript);
const content = JSON.stringify(claim);
const who = createHash('sha256').update(t.pubkey).digest('hex').slice(0, 16);
const ev = finalizeEvent({
  kind: KIND,
  created_at: Math.floor(Date.now() / 1000),
  tags: [['d', `sadaka:${event}:${who}`], ['t', 'sadaka-claim'], ['t', eventTag(event)]],
  content,
}, generateSecretKey());

console.log(`Registro: ${(content.length / 1024).toFixed(1)} KB, evento Nostr ${ev.id}`);
const pool = new SimplePool();
const res = await Promise.allSettled(pool.publish(RELAYS, ev));
res.forEach((r, i) => console.log(`  ${RELAYS[i]}: ${r.status === 'fulfilled' ? 'publicado' : 'fallo (' + (r.reason?.message || r.reason) + ')'}`));
pool.close(RELAYS);

// Anchoring: the Nostr event id commits to all its content.
const detached = OTS.DetachedTimestampFile.fromHash(new OTS.Ops.OpSHA256(), Buffer.from(ev.id, 'hex'));
try {
  await OTS.stamp(detached);
  writeFileSync(join(dir, 'registro.ots'), Buffer.from(detached.serializeToBytes()));
  console.log('Anclaje OpenTimestamps: pendiente de confirmar en un bloque (unas horas). Guardado registro.ots');
} catch (e) { console.log('Anclaje OpenTimestamps falló: ' + e.message); }
writeFileSync(join(dir, 'nostr-event.json'), JSON.stringify(ev, null, 1));
console.log(`Hecho. Que un donante lo compruebe con: node donante.mjs --event=${event}`);
process.exit(0);
