// Self-test of the verifier's defences. No dependencies, no network, no test data:
//   node selftest.mjs        → prints "SELF-TEST OK" and exits 0, or says what failed and exits 1.
//
// It covers what an attacker can reach WITHOUT a phone (anyone can publish a record):
//  - malformed time-server answers must be rejected quickly (never hang the donor's tool);
//  - a record with missing fields or an old version must be rejected;
//  - the policy must tell "our app" by its signing certificate, not by its name.
import { checkPolicy } from './verify.mjs';
import { verifyRtEntry, verifyRtChain, checkTranscriptShape, RT_SERVERS, agreeingTimes, compareWithOpening, deriveGestures, holds6,
  gesturesFromSeed6, checkLocations, LOCATION_CHECKS, MAX_RECORD_VERSION, HOLD_MS_V7 } from './verify-challenge.mjs';
import { randomBytes, createHash } from 'node:crypto';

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
const entry = ({ root = z(32), path = z(0), pubk = z(32), sig = z(64), midp = z(8), nonce = z(32) } = {}) => {
  const req = msg({ NONC: nonce, PAD: z(8) });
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
  // The same server twice is not two servers (second audit, H01). The second entry is correctly
  // chained to the first, so the only thing wrong with this chain is the repetition.
  const first = entry();
  const second = entry({ nonce: createHash('sha512').update(Buffer.concat([Buffer.from(first.response, 'base64'), z(32)])).digest().subarray(0, 32) });
  const twice = verifyRtChain([first, second], null);
  check(twice.problems.some((p) => /appears twice/.test(p)) && !twice.problems.some((p) => /not chained/.test(p)), 'a chain that asks the same time server twice is rejected for that reason');
  check(!verifyRtChain([first], null).problems.length, '(control) the same chain with that server once raises no problem of its own');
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
// A version this verifier has never seen is not read with the old rules (second audit, L01).
check(checkTranscriptShape({ ...good, v: MAX_RECORD_VERSION + 1 }, { minVersion: 4 }).some((p) => /newer than this verifier/.test(p)), 'a record of a future version is rejected');
check(checkTranscriptShape({ ...good, v: 2 ** 40 }, { minVersion: 4 }).length > 0 && checkTranscriptShape({ ...good, v: 6.5 }, { minVersion: 4 }).length > 0, 'an absurd or fractional version is rejected');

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
// v7: gestures held, nothing external pressing the screen, the app alone on it (cold audit, C-1 and A-2).
const good7 = { ...good5, v: 7, hold_ms: HOLD_MS_V7, external_pointer_off: true, multi_window_off: true, thumbs_continuous: true };
check(checkTranscriptShape(good7, { minVersion: 7 }).length === 0, 'a complete v7 record has a valid shape');
check(checkTranscriptShape({ ...good5, v: 6 }, { minVersion: 7 }).length > 0, 'a v6 record (thumbs could be lifted between gestures) is rejected when v7 is required');
for (const k of ['hold_ms', 'external_pointer_off', 'multi_window_off', 'thumbs_continuous']) {
  const t = { ...good7 }; delete t[k];
  check(checkTranscriptShape(t, { minVersion: 7 }).length > 0, `a v7 record without ${k} is rejected`);
}
check(checkTranscriptShape({ ...good7, hold_ms: 700 }, { minVersion: 7 }).length > 0 && checkTranscriptShape({ ...good7, hold_ms: String(HOLD_MS_V7) }, { minVersion: 7 }).length > 0, 'a v7 record that held its gestures for less is rejected');
check(checkTranscriptShape({ ...good7, thumbs_continuous: false }, { minVersion: 7 }).length > 0, 'a v7 record whose thumbs came off the screen is rejected');
check(checkTranscriptShape({ ...good7, external_pointer_off: 1 }, { minVersion: 7 }).length > 0, 'the absence of external pointers must be certified with a real boolean');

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
// Cada servidor con su propio operador, como en la lista real (si no, la regla de B3 los
// descarta por no saber si son independientes, que es justo lo que debe hacer).
const T = (mid, radi) => ({ server: 's' + mid, operador: 's' + mid + '.example', mid, radi });
const agree = (...ts) => agreeingTimes(ts).map((x) => x.mid).sort((a, b) => a - b).join(',');
check(agree(T(100, 1), T(101, 1), T(500, 1)) === '100,101', 'time rule: the outlier is ignored');
check(agree(T(100, 1), T(101, 1), T(102, 1), T(500, 1)) === '100,101,102', 'time rule: the largest group wins');
check(agree(T(100, 1), T(300, 1)) === '', 'time rule: two that disagree give no time');
check(agree(T(100, 1)) === '', 'time rule: a single server is not enough');
check(agree(T(100, 1), T(101, 1), T(300, 1), T(301, 1)) === '', 'time rule: two rival pairs give no time');
check(agree(T(100, 5), T(108, 5), T(116, 5)) === '', 'time rule: a chain of overlaps is not agreement');
check(agree(T(100, 5), T(108, 5), T(104, 1)) === '100,104,108', 'time rule: all three share a moment');
check(agree() === '', 'time rule: no answers, no time');
// Each server counts once (second audit, H01): answers that overlap are not agreement if they
// come from the same server.
const S = (server, mid, radi) => ({ server, operador: server + '.example', mid, radi });
check(agreeingTimes([S('a', 100, 1), S('a', 100, 1)]).length === 0, 'time rule: one server answering twice is not two servers');
check(agreeingTimes([S('a', 100, 1), S('a', 101, 1), S('a', 102, 1)]).length === 0, 'time rule: one server answering three times is still one server');
check(agreeingTimes([S('a', 100, 1), S('a', 100, 1), S('b', 100, 1)]).length === 0, 'time rule: a list with a repeated server gives no time, even next to another server');
check(agreeingTimes([S('a', 100, 1), S('b', 100, 1)]).length === 2, 'time rule: two different servers that agree do give a time');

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
  // The same three guarantees for EVERY sequence the derivation can produce, not a sample
  // (second audit, M03). The gestures depend on the seed only through seed[0] mod 5, seed[1..4]
  // mod 4 and the low bit of seed[5]: 5 x 4^4 x 2 = 2560 cases cover them all.
  let cases = 0, broken = 0; const distinct = new Set();
  for (let a = 0; a < 5; a++) for (let b = 0; b < 4; b++) for (let c = 0; c < 4; c++) for (let d = 0; d < 4; d++) for (let e = 0; e < 4; e++) for (let bit = 0; bit < 2; bit++) {
    const seed = Buffer.alloc(32); seed.set([a, b, c, d, e, bit]);
    const g = gesturesFromSeed6(seed);
    cases++; distinct.add(g.join(','));
    if (g.length !== 5 || g.some((x) => !ALL.includes(x)) || g.some((x, k) => k > 0 && x === g[k - 1]) || !g.some((x) => ROLL.includes(x)) || !g.some((x) => PITCH.includes(x))) broken++;
  }
  check(cases === 2560 && broken === 0, `v6 gestures: all ${cases} possible derivations keep the three guarantees (${broken} broken)`);
  check(distinct.size > 1000, `v6 gestures: plenty of different sequences (${distinct.size})`);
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

// ---------- location: the verdict must be backed by its checks (second audit, M01) ----------
{
  const allYes = Object.fromEntries(LOCATION_CHECKS.map((k) => [k, 'SI']));
  const L = (over = {}, checks = { ...allYes, pais_operador: 'SI' }) => ({ comprobaciones: checks, resultado: 'DENTRO', hora_ms: good.instant_ms + 1000, compromiso_datos: 'ab'.repeat(32), ...over });
  const rec = (inicio, final = L({ hora_ms: good.instant_ms + 50_000 }), z = zona) => ({ v: 6, instant_ms: good.instant_ms, zona: z, loc_inicio: inicio, loc_final: final });
  const bad = (t) => checkLocations(t).problems;
  check(bad(rec(L())).length === 0, 'location: DENTRO with every check passed is accepted');
  check(bad(rec(L({}, { ...allYes, pais_operador: 'SI', gps_en_zona: 'NO' }))).some((p) => /failed checks/.test(p)), 'location: DENTRO with a failed check (outside the zone) is rejected');
  check(bad(rec(L({}, { ...allYes, pais_operador: 'SI', gps_no_simulado: 'NO' }))).length > 0, 'location: DENTRO with a simulated GPS is rejected');
  check(bad(rec(L({}, { ...allYes, pais_operador: 'SI', red_coincide: 'SIN DATO' }))).length > 0, 'location: DENTRO with a check that has no data is rejected');
  check(bad(rec(L({}, {}))).some((p) => /without the checks/.test(p)), 'location: DENTRO with no checks at all is rejected');
  check(bad(rec(L({ comprobaciones: undefined }))).length > 0 && bad(rec(L({ comprobaciones: ['SI'] }))).length > 0 && bad(rec(L({ comprobaciones: 'SI' }))).length > 0, 'location: DENTRO with a missing or malformed list of checks is rejected');
  for (const k of LOCATION_CHECKS) { const c = { ...allYes, pais_operador: 'SI' }; delete c[k]; check(bad(rec(L({}, c))).length > 0, `location: DENTRO without the check ${k} is rejected`); }
  check(bad(rec(L({}, allYes))).some((p) => /pais_operador/.test(p)), 'location: the country check is required when the event names a country');
  check(bad(rec(L({}, allYes), L({ hora_ms: good.instant_ms + 50_000 }, allYes), { ...zona, pais: '' })).length === 0, 'location: no country in the event, no country check required');
  check(bad(rec(L(), L({ hora_ms: good.instant_ms + 50_000 }, { ...allYes, pais_operador: 'NO' }))).length > 0, 'location: the verdict at the END is held to the same rule');
  check(bad(rec(L({ resultado: 'DUDOSO' }))).length > 0 && bad(rec(L({ resultado: 'RECHAZADO' }))).length > 0 && bad(rec(undefined)).length > 0, 'location: any verdict other than DENTRO, or none, is rejected');
  check(bad(rec(L({ compromiso_datos: 'xyz' }))).length > 0 && bad(rec(L({ hora_ms: good.instant_ms - 61_000 }))).length > 0, 'location: no data commitment, or taken outside the challenge, is rejected');
  check(bad(rec(L({ hora_ms: good.instant_ms + 60_000 }))).some((p) => /impossible order/.test(p)), 'location: the end before the start is rejected');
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


// ---------- La hora: operadores distintos, no solo nombres distintos (B3) ----------
{
  const { RT_SERVER_INFO, rtOperator, MIN_TIME_OPERATORS } = await import('./verify-challenge.mjs');
  const t = (server, operador, mid, radi = 1) => ({ server, operador, mid, radi });
  check(MIN_TIME_OPERATORS === 2, 'time: two different operators are required');
  // Todos los servidores de la lista declaran quién los publica, y son todos distintos: si
  // mañana alguien añade un segundo servidor del mismo operador, esto lo dice en vez de dejar
  // que «dos servidores que coinciden» siga valiendo lo mismo que antes.
  const nombres = Object.keys(RT_SERVER_INFO);
  check(nombres.every((n) => typeof rtOperator(n) === 'string' && rtOperator(n).length > 0),
    'time: every server in the list says who publishes it');
  const operadores = new Set(nombres.map(rtOperator));
  check(operadores.size === nombres.length,
    `time: no two servers in the list share an operator (${nombres.length} servers, ${operadores.size} operators)`);
  check(operadores.size >= MIN_TIME_OPERATORS,
    'time: the list has at least as many operators as the rule requires');
  // La regla.
  check(agreeingTimes([t('a', 'uno.com', 100), t('b', 'dos.com', 100)]).length === 2, 'time: two operators that agree give a time');
  check(agreeingTimes([t('a', 'uno.com', 100), t('b', 'uno.com', 100)]).length === 0, 'time: two servers of the same operator are one time, not two');
  check(agreeingTimes([t('a', 'uno.com', 100), t('b', 'uno.com', 100), t('c', 'dos.com', 100)]).length === 3, 'time: a second operator in the group makes it count');
  check(agreeingTimes([t('a', 'uno.com', 100), t('b', 'uno.com', 100), t('c', 'dos.com', 500)]).length === 0, 'time: a second operator that disagrees does not make the pair independent');
  check(agreeingTimes([t('a', null, 100), t('b', 'dos.com', 100)]).length === 0, 'time: a server with no known operator cannot hold up a time');
  // Lo que se cuenta son operadores, no respuestas. Si se contaran respuestas, el grupo más
  // numeroso (tres del mismo dueño, que es UNA opinión) taparía a los dos operadores que de
  // verdad coinciden y la persona se quedaría sin hora: honesto excluido en silencio.
  {
    const o = (server, operador, mid, radi) => ({ server, operador, mid, radi });
    const tapado = [o('a1', 'uno.com', 100, 5), o('a2', 'uno.com', 100, 5), o('a3', 'uno.com', 100, 5),
                    o('b', 'dos.com', 130, 5), o('c', 'tres.com', 131, 5)];
    check(agreeingTimes(tapado).map((x) => x.server).sort().join(',') === 'b,c',
      'time: three servers of one operator do not hide two operators that do agree');
    // Pero a igualdad de operadores sigue ganando el grupo con más respuestas: es el mismo
    // instante sostenido por más servidores, no otro instante que compita con él.
    check(agreeingTimes([o('a', 'uno.com', 100, 5), o('b', 'dos.com', 100, 5), o('c', 'dos.com', 101, 1)]).length === 3,
      'time: with the same operators, the group with more answers wins and is not a tie');
  }
  // Y un servidor que no está en la lista tampoco tiene operador: no cuenta.
  check(agreeingTimes([{ server: 'desconocido', mid: 100, radi: 1 }, { server: 'cloudflare', mid: 100, radi: 1 }]).length === 0,
    'time: a server that is not in the list cannot hold up a time');
  check(agreeingTimes([{ server: 'cloudflare', mid: 100, radi: 1 }, { server: 'int08h', mid: 100, radi: 1 }]).length === 2,
    'time: two servers of the real list still agree as before');
}

// ---------- La cabecera del bloque, comprobada sin red (M5) ----------
{
  const { comprobarCabecera, hashDeCabecera, objetivoDesdeBits, leerCabecera } = await import('./cabecera-bloque.mjs');
  const { MAX_BLOCK_TARGET_HEX } = await import('../registro/common.mjs');
  const suelo = BigInt('0x' + MAX_BLOCK_TARGET_HEX);
  // Bloque 978922 de la cadena principal, medido el 5-dic-2026.
  const real = '00a00220321e4d05777fed5cb281b705908a9d2a60065411709c00000000000000000000aef5f840c9b6a2ff09eb4aab32b2b4aede7e7af8078daf356e41d45afc44f73df964146ba3f001171ee6255b';
  const hashReal = '00000000000000000001e6c7f8cc032dc86841ea8302242012ac6b27b75d636c';
  const genesis = '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c';
  const hashGenesis = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';

  check(hashDeCabecera(Buffer.from(real, 'hex')) === hashReal, 'header: a real header gives the hash of its block');
  check(hashDeCabecera(Buffer.from(genesis, 'hex')) === hashGenesis, 'header: the genesis header gives the genesis hash');
  check(leerCabecera(Buffer.from(real, 'hex')).timestamp === 1796498681, 'header: the block time is read from the header');
  check(comprobarCabecera(real, hashReal, { objetivoMaximo: suelo }).ok, 'header: a real recent header passes');
  // El hash es el que es: no vale afirmar otro.
  check(!comprobarCabecera(real, hashGenesis, { objetivoMaximo: suelo }).ok, 'header: a header cannot claim to be another block');
  // Un byte cambiado rompe el hash, y con él la prueba de trabajo.
  const tocada = real.slice(0, 158) + '00';
  check(!comprobarCabecera(tocada, hashReal, { objetivoMaximo: suelo }).ok, 'header: one changed byte and it is no longer that block');
  // Trabajo de verdad pero de 2009: por debajo del suelo de hoy.
  const g = comprobarCabecera(genesis, hashGenesis, { objetivoMaximo: suelo });
  check(!g.ok && g.problems.some((p) => /difficulty far below/.test(p)), 'header: a header mined at 2009 difficulty does not pass today');
  // Sin suelo sí pasaría: por eso el suelo no es opcional donde hay dinero.
  check(comprobarCabecera(genesis, hashGenesis).ok, 'header: without a work floor the old header would pass (that is what the floor is for)');
  // Formas inválidas.
  for (const malo of ['', 'zz', real.slice(0, 158), real + '00', null, undefined, 123])
    check(!comprobarCabecera(malo, hashReal, { objetivoMaximo: suelo }).ok, `header: a header that is not 80 bytes is refused (${String(malo).slice(0, 8)})`);
  // `bits` que ningún bloque real lleva.
  check(objetivoDesdeBits(0x00000000) === null, 'header: bits with a zero mantissa is not a target');
  check(objetivoDesdeBits(0x17800000) === null, 'header: bits with a negative mantissa is not a target');
  check(objetivoDesdeBits(0x21010000) === null, 'header: bits with an impossible exponent is not a target');
  check(objetivoDesdeBits(0x1d00ffff).toString(16) === 'ffff0000000000000000000000000000000000000000000000000000',
    'header: the genesis target comes out as it should');
  // Una cabecera cuyo hash no cumple su propio objetivo: trabajo no hecho.
  {
    const bytes = Buffer.from(real, 'hex');
    bytes.writeUInt32LE(0x1b0404cb, 72); // un objetivo mucho más duro que el que cumple
    const hex = bytes.toString('hex');
    const r = comprobarCabecera(hex, hashDeCabecera(bytes), { objetivoMaximo: suelo });
    check(!r.ok && r.problems.some((p) => /does not meet its own difficulty/.test(p)), 'header: a header that does not meet its own target is refused');
  }
}

// ---------- Un registro v8 tiene que llevar la cabecera ----------
{
  const base = {
    v: 8, instant_ms: 1, late_ms: 0, duration_ms: 1, pubkey: 'x', block_hash: 'y', start_sig: 'z',
    gestures: [], events: [], slot_base_ms: 1, slot_ms: 1, diags: [],
    event: 'e', opening_id: 'a'.repeat(64), zona: { lat_min_udeg: 1, lat_max_udeg: 2, lon_min_udeg: 1, lon_max_udeg: 2 },
    usb_debugging_off: true, hold_ms: HOLD_MS_V7, thumbs_continuous: true, external_pointer_off: true, multi_window_off: true,
  };
  const sin = checkTranscriptShape({ ...base }, { minVersion: 8 });
  check(sin.some((p) => /block header is missing/.test(p)), 'record v8: without the block header it is refused');
  const con = checkTranscriptShape({ ...base, block_header: '0'.repeat(160) }, { minVersion: 8 });
  check(!con.some((p) => /block header/.test(p)), 'record v8: with a header of the right shape, the shape check passes');
  const corta = checkTranscriptShape({ ...base, block_header: '0'.repeat(158) }, { minVersion: 8 });
  check(corta.some((p) => /block header is missing/.test(p)), 'record v8: a header that is not 80 bytes is refused');
  check(MAX_RECORD_VERSION === 8, 'record: the verifier understands version 8');
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('SELF-TEST OK: malformed time answers, record shape and version, event opening, time rule, gestures, location checks, app identity, block header, time operators');
