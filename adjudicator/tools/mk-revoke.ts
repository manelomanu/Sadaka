// Utilidad de prueba: revoca un evento firmándolo m-de-n con los guardianes.
//   tsx tools/mk-revoke.ts <event_id> [nGuardians]
import fs from 'node:fs';
import path from 'node:path';
import { finalizeEvent } from 'nostr-tools/pure';
import { KIND } from '../src/protocol';

const BASE = process.env.ADJ_URL || 'http://localhost:8787';
const EVENT_ID = process.argv[2] || 'evt_test';
const N = Number(process.argv[3] ?? 2);

const guardians = (JSON.parse(fs.readFileSync(path.resolve('.data/guardians.json'), 'utf8')).guardians as { sk: string }[]).slice(0, N);
const content = JSON.stringify({ type: 'event_revocation', event_id: EVENT_ID, reason: 'test' });
const events = guardians.map((g) =>
  finalizeEvent({ kind: KIND.EVENT_REVOCATION, created_at: Math.floor(Date.now() / 1000), tags: [['d', EVENT_ID]], content }, Buffer.from(g.sk, 'hex'))
);
const res = await fetch(`${BASE}/revocation`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }) });
console.log(res.status, await res.json());
