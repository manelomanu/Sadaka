// Self-test of the verifier's defences. No dependencies, no network, no test data:
//   node selftest.mjs        → prints "SELF-TEST OK" and exits 0, or says what failed and exits 1.
//
// It covers what an attacker can reach WITHOUT a phone (anyone can publish a record):
//  - malformed time-server answers must be rejected quickly (never hang the donor's tool);
//  - a record with missing fields or an old version must be rejected;
//  - the policy must tell "our app" by its signing certificate, not by its name.
import { checkPolicy } from './verify.mjs';
import { verifyRtEntry, verifyRtChain, checkTranscriptShape, RT_SERVERS } from './verify-challenge.mjs';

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
console.log('SELF-TEST OK: malformed time answers, record shape and version, app identity');
