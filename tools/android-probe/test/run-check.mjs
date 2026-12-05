// Runs CryptoCheck.java end to end: fresh vectors, compile, and a WebSocket conversation with a
// relay started inside this process (127.0.0.1). Needs Node 20+ and a JDK (javac/java).
//   node run-check.mjs [<record folder> ...]
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const reg = join(here, '../../registro');
const { startTestRelay } = await import(pathToFileURL(join(reg, 'test-relay.mjs')).href);
const { finalizeEvent, generateSecretKey, verifyEvent } = await import(pathToFileURL(join(reg, 'node_modules/nostr-tools/lib/esm/pure.js')).href);
// The kind is taken from the tools, never copied here: this test must break if they disagree.
const { KIND } = await import(pathToFileURL(join(reg, 'common.mjs')).href);

const work = mkdtempSync(join(tmpdir(), 'sadaka-java-'));
try {
  writeFileSync(join(work, 'vectors.txt'), execFileSync(process.execPath, [join(here, 'make-vectors.mjs'), ...process.argv.slice(2)]));
  execFileSync('javac', ['--release', '11', '-d', join(work, 'out'), ...['SadakaCrypto', 'Roughtime', 'Nostr', 'Challenge', 'Payout'].map((f) => join(here, '..', 'app/src/main/java/org/sadaka/probe', f + '.java')), join(here, 'CryptoCheck.java')], { stdio: 'inherit' });
  const relay = await startTestRelay();
  for (let i = 0; i < 7; i++) relay.add(finalizeEvent({ kind: KIND, created_at: 1_800_000_000 + i, tags: [['t', 'sadaka-open']], content: 'x'.repeat(i * 12_000) }, generateSecretKey()));
  relay.add(finalizeEvent({ kind: KIND, created_at: 1_800_000_100, tags: [['t', 'other']], content: '' }, generateSecretKey()));
  const code = await new Promise((res) => spawn('java', ['-cp', join(work, 'out'), 'CryptoCheck', join(work, 'vectors.txt'), relay.url, '7', String(KIND)], { stdio: 'inherit' }).on('close', res));
  // What Java published must be a valid event for an independent implementation, content intact.
  const mine = relay.events.find((e) => Array.isArray(e.tags) && e.tags.some((t) => t[1] === 'java-publish'));
  const { id, pubkey, created_at, kind, tags, content, sig } = mine || {};
  const okEvent = !!mine && verifyEvent({ id, pubkey, created_at, kind, tags, content, sig }) && JSON.parse(content.slice(0, content.lastIndexOf('}') + 1)).transcript === '{\n "cobro": "a@b.org"\n}';
  console.log(okEvent ? 'PUBLISH CHECK OK: the event published from Java verifies with nostr-tools, content intact' : 'PUBLISH CHECK FAILED');
  await relay.close();
  process.exitCode = code || (okEvent ? 0 : 1);
} finally { rmSync(work, { recursive: true, force: true }); }
