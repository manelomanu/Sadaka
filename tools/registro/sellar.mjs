// Seals a file in Bitcoin with OpenTimestamps. usage: node sellar.mjs <file> [--calendar=<url> ...]  → <file>.ots
// Without --calendar the public calendars are used (at least two must answer). With one or
// more --calendar only those are asked (for instance, your own calendar).
import { readFileSync, writeFileSync } from 'node:fs';
import { stampBytes, DEFAULT_CALENDARS } from './ots-stamp.mjs';
const f = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!f) { console.error('usage: node sellar.mjs <file> [--calendar=<url> ...]'); process.exit(2); }
const own = process.argv.filter((a) => a.startsWith('--calendar=')).map((a) => a.slice('--calendar='.length));
try {
  const r = await stampBytes(readFileSync(f), { calendars: own.length ? own : DEFAULT_CALENDARS });
  writeFileSync(f + '.ots', r.ots);
  for (const c of r.failed) console.log(`  (no answer from ${c.url}: ${c.error})`);
  console.log(`Sealed: ${f}.ots — taken by ${r.calendars.length} calendar(s); pending confirmation in a block (in a few hours, "ots upgrade")`);
} catch (e) { console.error('Not sealed: ' + e.message); process.exit(1); }
