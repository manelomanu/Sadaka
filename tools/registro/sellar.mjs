// Sella un archivo en Bitcoin con OpenTimestamps. uso: node sellar.mjs <archivo>  → <archivo>.ots
import { readFileSync, writeFileSync } from 'node:fs';
import OTS from 'opentimestamps';
const f = process.argv[2];
const d = OTS.DetachedTimestampFile.fromBytes(new OTS.Ops.OpSHA256(), readFileSync(f));
await OTS.stamp(d);
writeFileSync(f + '.ots', Buffer.from(d.serializeToBytes()));
console.log('Sellado: ' + f + '.ots (pendiente de confirmar en un bloque; en unas horas, "ots upgrade")');
