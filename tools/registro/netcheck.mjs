// Checks, against the real network, everything the donor tool needs to reach. No money moves.
//   node netcheck.mjs [--cobro=<lightning address>]
// 1) Google's revocation list   2) each relay   3) the OpenTimestamps calendars (seals 32 random
// bytes and checks the proof they return)   4) optional: asks the payment server of a Lightning
// address for an invoice of 21 sats and checks that it is for exactly that amount.
import { randomBytes } from 'node:crypto';
import { RELAYS, REVOCATION_URL, arg } from './common.mjs';
import { newPool } from './nostr-pool.mjs';
import { stampDigest, DEFAULT_CALENDARS, checkTimestampBytes } from './ots-stamp.mjs';
import { resolverCobro, invoiceAmountMsat } from './pagos.mjs';
import { show } from './safe-text.mjs';

let bad = 0;
const ok = (what) => console.log('  OK    ' + what);
const fail = (what) => { bad++; console.log('  FAIL  ' + what); };

console.log('1) Revocation list');
try {
  const res = await fetch(REVOCATION_URL, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  const list = await res.json();
  if (!res.ok || !list || typeof list.entries !== 'object') throw new Error('unexpected answer');
  ok(`${Object.keys(list.entries).length} revoked or suspended certificates`);
} catch (e) { fail(show(e.message)); }

console.log('2) Relays');
const pool = newPool();
for (const r of RELAYS) {
  try { await pool.ensureRelay(r, { connectionTimeout: 8000 }); ok(r); } catch (e) { fail(`${r}: ${show(e?.message || e)}`); }
}
pool.close(RELAYS);

console.log('3) OpenTimestamps calendars');
try {
  const r = await stampDigest(randomBytes(32), { calendars: DEFAULT_CALENDARS, min: 1 });
  const { attestations } = checkTimestampBytes(r.ots.subarray(31 + 2 + 32)); // header (31) + version + hash tag + digest
  r.calendars.forEach((c) => ok(c));
  r.failed.forEach((c) => fail(`${c.url}: ${show(c.error)}`));
  ok(`proof of ${r.ots.length} bytes with ${attestations} pending attestation(s)`);
} catch (e) { fail(show(e.message)); }

const cobro = arg('cobro');
if (cobro) {
  console.log('4) Payment server of ' + show(cobro, 120) + ' (an invoice is requested, nothing is paid)');
  try {
    const dest = await resolverCobro(cobro, 21_000);
    if (dest.bolt11) ok(`invoice for ${invoiceAmountMsat(dest.bolt11) / 1000n} sats, exactly what was asked`); else ok('BOLT12 offer: nothing to request, the wallet pays it directly');
  } catch (e) { fail(show(e.message)); }
}

console.log(bad ? `\n${bad} check(s) failed.` : '\nEverything reachable.');
process.exit(bad ? 1 : 0);
