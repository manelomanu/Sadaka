// Seals a file in Bitcoin with OpenTimestamps. usage: node sellar.mjs <file>  → <file>.ots
import { readFileSync, writeFileSync } from 'node:fs';
import OTS from 'opentimestamps';
const f = process.argv[2];
const d = OTS.DetachedTimestampFile.fromBytes(new OTS.Ops.OpSHA256(), readFileSync(f));
await OTS.stamp(d);
writeFileSync(f + '.ots', Buffer.from(d.serializeToBytes()));
console.log('Sellado: ' + f + '.ots (pendiente de confirmar en un bloque; en unas horas, "ots upgrade")');
