// Utilidad de prueba: autoriza un evento desechable firmándolo con los guardianes
// de .data/guardians.json y lo envía a /authorization. Para ejercitar los caps.
//   npm run -s exec -- tsx tools/mk-event.ts <event_id> <budgetUsd> <maxClaimsPerCell>
import fs from 'node:fs';
import path from 'node:path';
import { finalizeEvent } from 'nostr-tools/pure';
import { KIND } from '../src/protocol';

const BASE = process.env.ADJ_URL || 'http://localhost:8787';
const EVENT_ID = process.argv[2] || 'evt_test';
const BUDGET = Number(process.argv[3] ?? 15);
const MAX_CELL = Number(process.argv[4] ?? 100);

const guardians = JSON.parse(
  fs.readFileSync(path.resolve('.data/guardians.json'), 'utf8')
).guardians as { sk: string }[];

const now = Date.now();
const auth = {
  event_id: EVENT_ID,
  name: { es: 'prueba', en: 'test' },
  geofence: { kind: 'demo-polygon', label: 'test' },
  window: { opensAt: now - 864e5, closesAt: now + 864e5 },
  capFiatUsd: 15,
  maxClaimsPerCell: MAX_CELL,
  budgetFiatUsd: BUDGET,
  adjudicators: [],
};
const content = JSON.stringify(auth);
const events = guardians.map((g) =>
  finalizeEvent(
    { kind: KIND.EVENT_AUTHORIZATION, created_at: Math.floor(now / 1000), tags: [['d', EVENT_ID]], content },
    Buffer.from(g.sk, 'hex')
  )
);

const res = await fetch(`${BASE}/authorization`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events }),
});
console.log(await res.json());
