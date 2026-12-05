// Self-test of the verifier's defences. No dependencies, no network, no test data:
//   node selftest.mjs        → prints "SELF-TEST OK" and exits 0, or says what failed and exits 1.
//
// It covers what an attacker can reach WITHOUT a phone (anyone can publish a record):
//  - malformed time-server answers must be rejected quickly (never hang the donor's tool);
//  - a record with missing fields or an old version must be rejected;
//  - the policy must tell "our app" by its signing certificate, not by its name.
import { checkPolicy } from './verify.mjs';
import { verifyRtEntry, verifyRtChain, checkTranscriptShape, RT_SERVERS, agreeingTimes, compareWithOpening, deriveGestures, holds6 } from './verify-challenge.mjs';
import { randomBytes } from 'node:crypto';

let failed = 0;
const check = (cond, what) => { if (!cond) { failed++; console.error('FAIL  ' + what); } };

// ---------- Roughtime: malformed answers ----------
function msg(obj) {
  const key = (t) => Buffer.from(t.padEnd(4, '\0'), 'latin1').readUInt32LE(0);
  const tags = Object.keys(obj).sort((a, b) => key(a) - key(b));
  const n = tags.length, head = Buffer.alloc(4 + 4 * (n - 1) + 4 * n);
  head.writeUInt32LE(n, 0);
  let off = 0;
  tags.forEach((t, i) => { if (i > 0) head.writeUInt32LE(off, 4 * i); off += obj[t].length; Buffer.from(t.padEnd(4, '\0'), 'latin1').copy(head, 4 * n + 4 * i); });
  return Buffer.concat([head, ...tags.map((t) => obj[t])]);
}
const z = (n) => Buffer.alloc(n);
const entry = ({ root = z(32), path = z(0), pubk = z(32), sig = z(64), midp = z(8) } = {}) => {
  const req = msg({ NONC: z(32), PAD: z(8) });
  const srep = msg({ ROOT: root, MIDP: midp, RADI: z(4) });
  const cert = msg({ DELE: msg({ PUBK: pubk, MINT: z(8), MAXT: z(8) }), SIG: sig });
  const resp = msg({ SREP: srep, CERT: cert, SIG: z(64), PATH: path, INDX: z(4) });
  return { server: 'cloudflare', pubkey: RT_SERVERS.cloudflare, rand: z(32).toString('base64'), request: req.toString('base64'), response: resp.toString('base64') };
};
const malformed = {
  'ROOT of length 0 with a non-empty PATH (used to loop forever)': entry({ root: z(0), path: z(32) }),
  'ROOT of an odd length': entry({ root: z(7), path: z(7) }),
  'PATH that is not a multiple of the hash length': entry({ path: z(33) }),
  'absurdly deep PATH': entry({ path: z(32 * 64) }),
  'short public key': entry({ pubk: z(5) }),
  'short signature': entry({ sig: z(3) }),
  'short time field': entry({ midp: z(2) }),
  'truncated answer': { ...entry(), response: z(3).toString('base64') },
  'answer that is not a string': { ...entry(), response: 42 },
  'unknown server': { ...entry(), server: 'constructor' },
  'well-formed but unsigned': entry(),
};
for (const [name, e] of Object.entries(malformed)) {
  const t0 = Date.now();
  let r = null, threw = false;
  try { r = verifyRtEntry(e); } catch { threw = true; }
  check(!threw && r && r.ok === false && r.problems.length > 0, `time answer — ${name}: must be rejected, not thrown`);
  check(Date.now() - t0 < 1000, `time answer — ${name}: must be rejected quickly`);
}
{
  const r = verifyRtChain([entry({ root: z(0), path: z(32) }), null, { server: 'x' }, 'junk'], null);
  check(r.times.length === 0 && r.problems.length > 0, 'a chain of junk entries yields no valid time');
  check(verifyRtChain('nope', null).problems.length > 0, 'a chain that is not a list is rejected');
  check(verifyRtChain(Array(1000).fill(entry()), null).problems.length > 0, 'an oversized chain is rejected');
}

// ---------- shape and version of the record ----------
const good = {
  v: 4, instant_ms: 1_800_000_000_000, late_ms: 1200, duration_ms: 38_000, pubkey: 'AA==', block_hash: '00', start_sig: 'AA==',
  gestures: ['IZQUIERDA'], events: [{ slot: 0, gesture: 'IZQUIERDA', t_ms: 100, abs_ms: 12_100, touches: [[180, 120], [820, 880]] }],
  slot_base_ms: 12_000, slot_ms: 6000, diags: [0],
  loc_inicio: { resultado: 'DENTRO', hora_ms: 1_800_000_000_000 }, loc_final: { resultado: 'DENTRO', hora_ms: 1_800_000_040_000 },
};
check(checkTranscriptShape(good, { minVersion: 4 }).length === 0, 'a complete v4 record has a valid shape');
check(checkTranscriptShape({ ...good, v: 1 }, { minVersion: 4 }).length > 0, 'version downgrade (v1) is rejected when v4 is required');
check(checkTranscriptShape({ ...good, v: 3 }, { minVersion: 4 }).length > 0, 'version downgrade (v3) is rejected when v4 is required');
check(checkTranscriptShape({ ...good, v: '4' }, { minVersion: 4 }).length > 0, 'a version that is not a number is rejected');
for (const k of ['instant_ms', 'late_ms', 'duration_ms', 'pubkey', 'block_hash', 'start_sig', 'events', 'gestures', 'slot_ms']) {
  const t = { ...good }; delete t[k];
  check(checkTranscriptShape(t, { minVersion: 4 }).length > 0, `a record without ${k} is rejected`);
}
check(checkTranscriptShape({ ...good, late_ms: 'soon' }).length > 0, 'a non-numeric delay is rejected');
check(checkTranscriptShape({ ...good, duration_ms: NaN }).length > 0, 'a NaN duration is rejected');
check(checkTranscriptShape({ ...good, events: [{ gesture: 'IZQUIERDA' }] }).length > 0, 'a gesture event without timing is rejected');
check(checkTranscriptShape({ ...good, loc_final: { resultado: 'DENTRO' } }).length > 0, 'a location without its time is rejected');
check(checkTranscriptShape(null).length > 0 && checkTranscriptShape('x').length > 0, 'a record that is not an object is rejected');

// ---------- v5: the record is tied to the event opening ----------
const zona = { lat_min_udeg: 41_300_000, lat_max_udeg: 41_500_000, lon_min_udeg: 2_000_000, lon_max_udeg: 2_300_000, pais: 'es' };
const good5 = { ...good, v: 5, event: 'prueba-1', opening_id: 'ab'.repeat(32), zona, usb_debugging_off: true };
check(checkTranscriptShape(good5, { minVersion: 5 }).length === 0, 'a complete v5 record has a valid shape');
check(checkTranscriptShape(good, { minVersion: 5 }).length > 0, 'a v4 record is rejected when v5 is required');
for (const k of ['event', 'opening_id', 'zona', 'usb_debugging_off']) {
  const t = { ...good5 }; delete t[k];
  check(checkTranscriptShape(t, { minVersion: 5 }).length > 0, `a v5 record without ${k} is rejected`);
}
check(checkTranscriptShape({ ...good5, usb_debugging_off: 'true' }).length > 0, 'USB debugging must be certified off with a real boolean');
check(checkTranscriptShape({ ...good5, zona: { ...zona, lat_min_udeg: 41.3 } }).length > 0, 'a zone that is not in whole millionths of a degree is rejected');
check(checkTranscriptShape({ ...good5, zona: { lat: 41.4, lon: 2.1, radio_m: 8000 } }).length > 0, 'the old self-chosen circle is not a v5 zone');
check(checkTranscriptShape({ ...good5, opening_id: 'AB'.repeat(32) }).length > 0, 'an opening id that is not lower-case hex is rejected');
const opening = { id: 'ab'.repeat(32), event: 'prueba-1', instantMs: good.instant_ms, zone: { lat_min_udeg: 41_300_000, lat_max_udeg: 41_500_000, lon_min_udeg: 2_000_000, lon_max_udeg: 2_300_000 }, country: 'es' };
check(compareWithOpening(good5, opening).length === 0, 'a record made against the opening matches it');
check(compareWithOpening({ ...good5, event: 'otro' }, opening).length > 0, 'a record of another event is rejected');
check(compareWithOpening({ ...good5, opening_id: 'cd'.repeat(32) }, opening).length > 0, 'a record made against another opening is rejected');
check(compareWithOpening({ ...good5, instant_ms: good.instant_ms + 15_000 }, opening).length > 0, 'a record made at another instant is rejected');
check(compareWithOpening({ ...good5, zona: { ...zona, lon_max_udeg: 9_000_000 } }, opening).length > 0, 'a record with a wider zone is rejected');
check(compareWithOpening({ ...good5, zona: { ...zona, pais: '' } }, opening).length > 0, 'a record that skipped the country check is rejected');
check(compareWithOpening({ ...good5, zona: { ...zona, pais: '' } }, { ...opening, country: '' }).length === 0, 'no country in the opening: none in the record');

// ---------- the time rule: at least two servers that agree ----------
// (the same cases as the app's own check, tools/android-probe/test/CryptoCheck.java)
const T = (mid, radi) => ({ server: 's' + mid, mid, radi });
const agree = (...ts) => agreeingTimes(ts).map((x) => x.mid).sort((a, b) => a - b).join(',');
check(agree(T(100, 1), T(101, 1), T(500, 1)) === '100,101', 'time rule: the outlier is ignored');
check(agree(T(100, 1), T(101, 1), T(102, 1), T(500, 1)) === '100,101,102', 'time rule: the largest group wins');
check(agree(T(100, 1), T(300, 1)) === '', 'time rule: two that disagree give no time');
check(agree(T(100, 1)) === '', 'time rule: a single server is not enough');
check(agree(T(100, 1), T(101, 1), T(300, 1), T(301, 1)) === '', 'time rule: two rival pairs give no time');
check(agree(T(100, 5), T(108, 5), T(116, 5)) === '', 'time rule: a chain of overlaps is not agreement');
check(agree(T(100, 5), T(108, 5), T(104, 1)) === '100,104,108', 'time rule: all three share a moment');
check(agree() === '', 'time rule: no answers, no time');

// ---------- v6: gestures on three axes ----------
{
  const ROLL = ['IZQUIERDA', 'DERECHA'], PITCH = ['TECHO', 'SUELO'], ALL = [...ROLL, 'DE PIE', ...PITCH];
  let okShape = true; const seen = new Set(); let fixed = 0;
  for (let i = 0; i < 4000; i++) {
    const g = deriveGestures(randomBytes(32).toString('hex'), randomBytes(91), 6);
    g.forEach((x) => seen.add(x));
    if (g.length !== 5 || g.diags.length !== 5 || g.some((x) => !ALL.includes(x)) || g.some((x, k) => k > 0 && x === g[k - 1])
      || !g.some((x) => ROLL.includes(x)) || !g.some((x) => PITCH.includes(x))) okShape = false;
  }
  check(okShape, 'v6 gestures: five, never the same twice in a row, always at least one roll and one screen-up/down');
  check(seen.size === 5, 'v6 gestures: the five orientations all come up');
  check(JSON.stringify(deriveGestures('00'.repeat(32), Buffer.alloc(91, 7), 6)) === JSON.stringify(deriveGestures('00'.repeat(32), Buffer.alloc(91, 7), 6)), 'v6 gestures: the same block and key always give the same gestures');
  // No fixed position of the phone satisfies two different gestures.
  let both = 0;
  for (let i = 0; i < 20000; i++) {
    const v = [0, 0, 0].map(() => Math.random() * 2 - 1), n = Math.hypot(...v) || 1;
    const [x, y, z] = v.map((c) => (c / n) * 9.81);
    if (ALL.filter((name) => holds6(name, x, y, z)).length > 1) both++;
  }
  check(both === 0, 'v6 gestures: no fixed position counts as two different gestures');
  check(holds6('TECHO', 0, 0, 9.8) && !holds6('TECHO', 0, 9.8, 0) && holds6('SUELO', 0, 0, -9.8) && holds6('DE PIE', 0, 9.8, 0) && holds6('IZQUIERDA', 9.8, 0, 0) && holds6('DERECHA', -9.8, 0, 0), 'v6 gestures: each pose is recognised on its own axis');
  check(!holds6('TECHO', 0, 0, 0) && !holds6('IZQUIERDA', 5.9, 0, 7.8) && !holds6('PLANO', 0, 0, 9.8), 'v6 gestures: a weak tilt, the wrong axis or an unknown name do not count');
  // "Screen to the floor" is a forward lean of about 20° past upright, not a full turn.
  const lean = (deg) => [0, 9.81 * Math.cos(deg * Math.PI / 180), -9.81 * Math.sin(deg * Math.PI / 180)];
  check(holds6('SUELO', ...lean(25)) && !holds6('DE PIE', ...lean(25)) && !holds6('SUELO', ...lean(10)) && holds6('DE PIE', ...lean(10)), 'v6 gestures: leaning 25° forward is SUELO, 10° is still DE PIE');
  check(!holds6('SUELO', ...lean(15)) && !holds6('DE PIE', ...lean(15)), 'v6 gestures: between the two there is a gap where neither counts');
  check(!holds6('SUELO', 4.5, 7, -4.5), 'v6 gestures: SUELO does not count while the phone is rolled to a side');
}

// ---------- policy: "our app" ----------
const DIGEST = 'b3VyLXNpZ25pbmctY2VydGlmaWNhdGUtZGlnZXN0';
const kd = ({ sig = DIGEST, name = 'org.sadaka.probe', version = '3', authType = 2, timeout, noAuth = false } = {}) => ({
  attestationSecurityLevel: 'STRONG_BOX', keyMintSecurityLevel: 'STRONG_BOX', attestationChallenge: 'AA==',
  softwareEnforced: { attestationApplicationId: { packages: [{ name, version }], signatures: [sig] } },
  hardwareEnforced: {
    origin: 0, userAuthType: authType, ...(timeout !== undefined ? { authTimeout: timeout } : {}), ...(noAuth ? { noAuthRequired: true } : {}),
    rootOfTrust: { verifiedBootKey: 'AA==', deviceLocked: true, verifiedBootState: 'VERIFIED', verifiedBootHash: null },
  },
});
const policy = { packageName: 'org.sadaka.probe', signatureDigestsB64: [DIGEST], minAppVersion: 2, requireBiometric: true, biometricOnly: true, requireAuthPerUse: true };
check(checkPolicy(kd(), policy).ok, 'our app, current version, biometrics on every use: accepted');
check(!checkPolicy(kd({ sig: 'c29tZW9uZS1lbHNlcy1jZXJ0aWZpY2F0ZQ==' }), policy).ok, 'same package NAME but another signing certificate: rejected');
check(!checkPolicy(kd({ name: 'org.example.other' }), policy).ok, 'another package: rejected');
check(!checkPolicy(kd({ version: '1' }), policy).ok, 'an older version of the app: rejected');
check(!checkPolicy(kd({ version: 'x' }), policy).ok, 'an unreadable app version: rejected');
check(!checkPolicy(kd({ authType: 3 }), policy).ok, 'a key that also accepts PIN/password: rejected');
check(!checkPolicy(kd({ authType: 1 }), policy).ok, 'a key that only asks for PIN/password: rejected');
check(!checkPolicy(kd({ timeout: 600 }), policy).ok, 'a key that stays unlocked for a while after one fingerprint: rejected');
check(!checkPolicy(kd({ noAuth: true }), policy).ok, 'a key usable without authentication: rejected');
check(checkPolicy(kd({ sig: 'c29tZW9uZS1lbHNlcy1jZXJ0aWZpY2F0ZQ==' }), { ...policy, signatureDigestsB64: [] }).ok,
  '(control) without a configured signature the name alone passes — which is why the donor tool refuses to pay in that case');
{
  const two = kd(); two.softwareEnforced.attestationApplicationId.signatures.push('eHg=');
  check(!checkPolicy(two, policy).ok, 'more than one signer: rejected');
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('SELF-TEST OK: malformed time answers, record shape and version, event opening, time rule, app identity');
