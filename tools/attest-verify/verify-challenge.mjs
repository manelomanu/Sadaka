// Verifier of the synchronized challenge (v1). No dependencies: only node:crypto.
// It checks, without trusting the phone:
//  - that the key that signed the challenge is the key attested by the chip (chain.pem)
//  - start signature (fingerprint) and end signature (fingerprint) over the record
//  - that the gestures are the ones due according to block + key
//  - deadlines: delay over the instant and maximum duration
//  - that the raw sensor data is what was signed and shows each gesture held
//  - (with --online) that the block exists and its height matches
// usage: node verify-challenge.mjs --dir=<folder with chain.pem, transcript.json, end_sig.b64, samples.csv> [--online]
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, createPublicKey, verify as cverify } from 'node:crypto';
import { splitPem } from './verify.mjs';

// ---------- Roughtime (RFC 10049 and drafts) ----------
// Public keys of the accepted servers: they are NOT taken from the phone.
export const RT_SERVERS = {
  'cloudflare': '0GD7c3yP8xEc4Zl2zeuN2SlLvDVVocjsPSL8/Rl/7zg=',
  'int08h': 'AW5uAoTSTDfG5NfY1bTh08GUnOqlRb+HVhbJ3ODJvsE=',
  'roughtime.se': 'S3AzfZJ5CjSdkJ21ZJGbxqdYP/SoE8fXKY0+aicsehI=',
  'txryan': 'iBVjxg/1j7y1+kQUTBYdTabxCppesU/07D4PMDJk2WA=',
};
const H32 = (...b) => createHash('sha512').update(Buffer.concat(b)).digest().subarray(0, 32);
const H64 = (...b) => createHash('sha512').update(Buffer.concat(b)).digest();
const ed = (raw) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });

export function parseMsg(m) {
  const n = m.readUInt32LE(0);
  const offs = [0];
  for (let i = 1; i < n; i++) offs.push(m.readUInt32LE(4 * i));
  const base = 8 * n, out = {};
  for (let i = 0; i < n; i++) {
    const tag = m.subarray(4 * n + 4 * i, 4 * n + 4 * i + 4).toString('latin1').replace(/\0+$/, '');
    out[tag] = m.subarray(base + offs[i], i + 1 < n ? base + offs[i + 1] : m.length);
  }
  return out;
}
const body = (pkt) => pkt.subarray(0, 8).toString('latin1') === 'ROUGHTIM' ? pkt.subarray(12, 12 + pkt.readUInt32LE(8)) : pkt;

// Verifies a response: signatures (delegation + response), Merkle tree with our request, MIDP in [MINT,MAXT].
export function verifyRtEntry(e) {
  // Everything in `e` comes from an untrusted record: any malformed field is a rejection,
  // never an exception or an unbounded loop.
  try { return verifyRtEntryUnsafe(e); }
  catch (err) { return { ok: false, problems: [`malformed time response (${err.message})`] }; }
}

const MAX_MERKLE_DEPTH = 32;
const need = (buf, len, what) => { if (!Buffer.isBuffer(buf) || buf.length !== len) throw new Error(`${what}: bad length`); return buf; };

function verifyRtEntryUnsafe(e) {
  const problems = [];
  const pubB64 = Object.hasOwn(RT_SERVERS, e.server) ? RT_SERVERS[e.server] : null;
  if (!pubB64 || pubB64 !== e.pubkey) return { ok: false, problems: [`unknown server or changed key: ${e.server}`] };
  if (typeof e.request !== 'string' || typeof e.response !== 'string' || e.request.length > 8192 || e.response.length > 8192) throw new Error('request/response');
  const req = Buffer.from(e.request, 'base64'), resp = Buffer.from(e.response, 'base64');
  const reqMsg = parseMsg(body(req));
  const top = parseMsg(body(resp));
  const srep = parseMsg(top.SREP), cert = parseMsg(top.CERT), dele = parseMsg(cert.DELE);
  need(cert.SIG, 64, 'CERT.SIG'); need(top.SIG, 64, 'SIG'); need(dele.PUBK, 32, 'PUBK');
  need(dele.MINT, 8, 'MINT'); need(dele.MAXT, 8, 'MAXT'); need(srep.MIDP, 8, 'MIDP'); need(srep.RADI, 4, 'RADI');
  need(reqMsg.NONC, reqMsg.NONC?.length === 64 ? 64 : 32, 'NONC');
  if (!Buffer.isBuffer(srep.ROOT) || (srep.ROOT.length !== 32 && srep.ROOT.length !== 64)) throw new Error('ROOT: bad length');
  const pathLen = top.PATH ? top.PATH.length : 0;
  if (pathLen % srep.ROOT.length !== 0 || pathLen / srep.ROOT.length > MAX_MERKLE_DEPTH) throw new Error('PATH: bad length');
  if (top.INDX) need(top.INDX, 4, 'INDX');
  const ctx = (list) => list.map((s) => Buffer.from(s + '\0', 'latin1'));
  const deleOk = ctx(['Roughtime v1 delegation signature', 'RoughTime v1 delegation signature', 'RoughTime v1 delegation signature--'])
    .some((c) => cverify(null, Buffer.concat([c, cert.DELE]), ed(Buffer.from(pubB64, 'base64')), cert.SIG));
  if (!deleOk) problems.push('invalid delegation signature');
  const srepOk = ctx(['Roughtime v1 response signature', 'RoughTime v1 response signature'])
    .some((c) => cverify(null, Buffer.concat([c, top.SREP]), ed(dele.PUBK), top.SIG));
  if (!srepOk) problems.push('invalid response signature');
  // Unsigned data is not worth any more work.
  if (problems.length) return { ok: false, problems };
  if (top.NONC && !top.NONC.equals(reqMsg.NONC)) problems.push('the response does not correspond to our nonce');
  // Merkle: the leaf may be the whole request (RFC), the message or the nonce (old drafts)
  const H = srep.ROOT.length === 64 ? H64 : H32, hl = srep.ROOT.length;
  const leaves = [req, body(req), reqMsg.NONC];
  const merkleOk = leaves.some((leaf) => {
    let h = H(Buffer.from([0]), leaf), idx = top.INDX ? top.INDX.readUInt32LE(0) : 0;
    const path = top.PATH || Buffer.alloc(0);
    for (let i = 0; i < path.length; i += hl) {
      const node = path.subarray(i, i + hl);
      h = (idx & 1) ? H(Buffer.from([1]), node, h) : H(Buffer.from([1]), h, node);
      idx >>>= 1;
    }
    return idx === 0 && h.equals(srep.ROOT);
  });
  if (!merkleOk) problems.push('our request is not in the signed tree');
  let midRaw = srep.MIDP.readBigUInt64LE(0);
  let radi = srep.RADI.readUInt32LE(0);
  const mint = dele.MINT.readBigUInt64LE(0), maxt = dele.MAXT.readBigUInt64LE(0);
  if (midRaw < mint || midRaw > maxt) problems.push('time outside the validity period of the temporary key');
  let mid = Number(midRaw);
  if (mid > 1e10) { mid = mid / 1e6; radi = Math.ceil(radi / 1e6); }
  const ver = (top.VER || srep.VER || srep.VERS)?.readUInt32LE(0) ?? null;
  return { ok: problems.length === 0, problems, mid, radi, ver };
}

// Verifies a chain of queries: chained nonces (and bound to `bind` if given), signatures and time order.
const MAX_RT_ENTRIES = 16;
export function verifyRtChain(arr, bind) {
  const problems = [], times = [], discarded = [];
  if (!Array.isArray(arr) || arr.length > MAX_RT_ENTRIES) return { problems: ['malformed list of time responses'], times, discarded };
  let prev = null;
  for (const e of arr) {
    let nonce = null, expected = null;
    try {
      const rand = Buffer.from(e.rand, 'base64');
      expected = prev ? H32(prev, rand) : bind ? H32(bind, rand) : rand;
      nonce = parseMsg(body(Buffer.from(e.request, 'base64'))).NONC;
    } catch { /* handled below */ }
    if (!nonce || !expected || !nonce.equals(expected)) { problems.push(`${String(e?.server).slice(0, 32)}: nonce not chained`); continue; }
    if (!e.response) continue;
    prev = Buffer.from(e.response, 'base64'); // the phone chains with any response received
    const r = verifyRtEntry(e);
    // An invalid response is discarded as if the server had not answered (a minimum of valid ones is required separately).
    if (!r.ok) { discarded.push(`${e.server} (${r.problems.join(', ')})`); continue; }
    times.push({ server: e.server, ...r });
  }
  for (let i = 0; i < times.length; i++) for (let j = i + 1; j < times.length; j++)
    if (times[i].mid - times[i].radi > times[j].mid + times[j].radi) problems.push(`${times[i].server} and ${times[j].server} do not agree on the time`);
  return { problems, times, discarded };
}

const NAMES = ['IZQUIERDA', 'DERECHA', 'DE PIE', 'PLANO'];
const LIMITS = { lateMs: 10_000, durationMs: 40_000, holdMs: 700 };

const sha256 = (b) => createHash('sha256').update(b).digest();

export function deriveGestures(blockHash, pubDer, v = 1) {
  const seed = sha256(Buffer.concat([Buffer.from(blockHash, 'utf8'), pubDer]));
  if (v >= 3) { // v3: no PLANO, and one diagonal of circles per gesture
    let prev = seed[0] % 3;
    const g = [NAMES[prev]];
    for (let k = 1; k < 5; k++) { prev = (prev + 1 + (seed[k] % 2)) % 3; g.push(NAMES[prev]); }
    g.diags = [0, 1, 2, 3, 4].map((i) => seed[8 + i] & 1);
    return g;
  }
  let prev = seed[0] % 4;
  const g = [NAMES[prev]];
  for (let k = 1; k < 5; k++) { prev = (prev + 1 + (seed[k] % 3)) % 4; g.push(NAMES[prev]); }
  return g;
}

const holds = (name, x, y, z, v = 1) => v >= 3
  ? (name === 'IZQUIERDA' ? x > 4.5 : name === 'DERECHA' ? x < -4.5 : y > 6)
  : (name === 'IZQUIERDA' ? x > 6 : name === 'DERECHA' ? x < -6 : name === 'DE PIE' ? y > 7 : z > 8);

// Shape of the signed record. A missing or non-numeric field must be a problem: in JS a
// comparison against `undefined` is silently false, which would let the check pass.
export function checkTranscriptShape(t, { minVersion = 1 } = {}) {
  const problems = [];
  const int = (x) => Number.isSafeInteger(x);
  if (!t || typeof t !== 'object') return ['record is not an object'];
  const v = t.v === undefined ? 1 : t.v; // the first records carried no version field
  if (!int(v) || v < 1) problems.push('bad record version');
  else if (v < minVersion) problems.push(`record version ${v} is older than the minimum accepted (${minVersion})`);
  for (const k of ['instant_ms', 'late_ms', 'duration_ms']) if (!int(t[k])) problems.push(`field ${k} missing or not an integer`);
  for (const k of ['pubkey', 'block_hash', 'start_sig']) if (typeof t[k] !== 'string') problems.push(`field ${k} missing`);
  if (!Array.isArray(t.gestures) || !Array.isArray(t.events) || t.events.length > 16) problems.push('gestures/events missing');
  else for (const e of t.events) {
    if (!e || typeof e !== 'object' || typeof e.gesture !== 'string' || !int(e.t_ms)) { problems.push('malformed gesture event'); break; }
    if (v >= 3 && (!int(e.slot) || !int(e.abs_ms) || !Array.isArray(e.touches) || e.touches.length > 10)) { problems.push('malformed gesture event'); break; }
  }
  if (v >= 3 && (!int(t.slot_base_ms) || !int(t.slot_ms) || !Array.isArray(t.diags))) problems.push('gesture windows missing');
  if (v >= 4) for (const k of ['loc_inicio', 'loc_final']) {
    const L = t[k];
    if (L && (typeof L !== 'object' || !int(L.hora_ms) || typeof L.resultado !== 'string')) problems.push(`malformed location (${k})`);
  }
  return problems;
}

// One lookup per block, shared by all the records of an event.
const blockCache = new Map();
async function fetchBlock(hash) {
  if (!blockCache.has(hash)) {
    blockCache.set(hash, (async () => {
      const res = await fetch(`https://mempool.space/api/block/${hash}`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const b = await res.json();
      if (!Number.isSafeInteger(b.height) || !Number.isSafeInteger(b.timestamp) || b.id !== hash) throw new Error('unexpected answer');
      return b;
    })());
  }
  return blockCache.get(hash);
}

/**
 * @param {string} dir  folder with chain.pem, transcript.json, end_sig.b64 [, samples.csv, rt_post.json]
 * @param {object} opts
 *   online: check the block against a block explorer
 *   strictBlock: with `online`, failing to check the block is a problem (not a note)
 *   minVersion: oldest record version accepted (older ones prove much less)
 */
export async function verifyChallenge(dir, { online = false, strictBlock = false, minVersion = 1 } = {}) {
  const problems = [], notes = [];
  const txt = readFileSync(join(dir, 'transcript.json'), 'utf8');
  const t = JSON.parse(txt);
  const shape = checkTranscriptShape(t, { minVersion });
  if (shape.length) return { ok: false, problems: shape, notes, summary: {} };
  const endSig = Buffer.from(readFileSync(join(dir, 'end_sig.b64'), 'utf8').trim(), 'base64');
  const csvPath = join(dir, 'samples.csv');
  const csv = existsSync(csvPath) ? readFileSync(csvPath, 'utf8') : null;
  const chain = splitPem(readFileSync(join(dir, 'chain.pem'), 'utf8'));

  // 1) the record's key is the chip's
  const pubDer = Buffer.from(t.pubkey, 'base64');
  const leafDer = chain[0].publicKey.export({ type: 'spki', format: 'der' });
  if (!pubDer.equals(leafDer)) problems.push('the record key is not the attested key');
  const pub = createPublicKey({ key: pubDer, format: 'der', type: 'spki' });

  // 2) signatures (each requires a fingerprint on the chip)
  let startText = `start|${t.block_hash}|${t.instant_ms}`;
  if (t.v >= 2) {
    const resps = (t.rt_pre || []).filter((e) => e.response).map((e) => Buffer.from(e.response, 'base64'));
    const ph = H32(...resps).toString('hex');
    if (ph !== t.rt_pre_hash) problems.push('rt_pre_hash does not correspond to the time responses');
    startText += `|${ph}`;
  }
  const startMsg = Buffer.from(startText, 'utf8');
  if (!cverify('sha256', startMsg, pub, Buffer.from(t.start_sig, 'base64'))) problems.push('invalid start signature');
  if (!cverify('sha256', Buffer.from(txt, 'utf8'), pub, endSig)) problems.push('invalid end signature (record altered)');

  // 3) gestures
  const expected = deriveGestures(t.block_hash, pubDer, t.v);
  if (JSON.stringify(expected) !== JSON.stringify(t.gestures)) problems.push(`gestures do not match: expected ${expected.join(',')}`);
  const done = t.events.map((e) => e.gesture);
  if (JSON.stringify(done) !== JSON.stringify(expected)) problems.push('the gestures performed are not the expected ones');

  // 4) deadlines
  if (t.late_ms < 0 || t.late_ms > LIMITS.lateMs) problems.push(`delay out of bounds: ${t.late_ms} ms`);
  const maxDur = t.v >= 3 ? t.slot_base_ms + 5 * t.slot_ms : LIMITS.durationMs; // in time: the windows set it
  if (t.duration_ms > maxDur) problems.push(`excessive duration: ${t.duration_ms} ms`);
  if (t.v >= 3) {
    // gestures in time: each within its window, and with two fingers on the circles of its diagonal
    if (t.slot_base_ms !== 12000 || t.slot_ms !== 6000) problems.push('non-standard gesture windows');
    if (JSON.stringify(t.diags) !== JSON.stringify(expected.diags)) problems.push('the diagonals are not the expected ones');
    if (t.events.length !== 5) problems.push(`gestures completed: ${t.events.length} of 5`);
    t.events.forEach((e, k) => {
      const a = t.slot_base_ms + k * t.slot_ms;
      if (e.slot !== k || e.abs_ms < a || e.abs_ms >= a + t.slot_ms) problems.push(`gesture ${k + 1} outside its window`);
      const cs = expected.diags[k] === 0 ? [[180, 120], [820, 880]] : [[820, 120], [180, 880]];
      const hit = cs.every(([cx, cy]) => (e.touches || []).some(([x, y]) => Math.abs(x - cx) < 220 && Math.abs(y - cy) < 160));
      if (!hit) problems.push(`gesture ${k + 1}: there are not two fingers on the circles`);
      if ((e.touches || []).length !== 2) problems.push(`gesture ${k + 1}: ${(e.touches || []).length} touches on screen (must be 2)`);
    });
  }
  if (t.instant_ms % 15_000 !== 0) problems.push('the instant is not an exact quarter minute');

  // 5) raw sensor data (optional: the public record only carries its hash)
  if (csv === null) notes.push('raw sensor data not included (only its signed hash)');
  else {
  if (createHash('sha256').update(csv, 'utf8').digest('hex') !== t.samples_sha256) problems.push('samples.csv is not the signed one');
  const rows = csv.trim().split('\n').slice(1).map((l) => l.split(',').map(Number));
  const span = rows.length ? rows[rows.length - 1][0] - rows[0][0] : 0;
  const hz = span > 0 ? (rows.length / (span / 1000)) : 0;
  notes.push(`samples: ${rows.length}, ${hz.toFixed(0)} Hz`);
  let prevT = 0;
  for (const e of t.events) {
    const win = rows.filter(([ms]) => ms > e.t_ms - LIMITS.holdMs && ms <= e.t_ms && ms >= prevT);
    const okFrac = win.length ? win.filter(([, x, y, z]) => holds(e.gesture, x, y, z, t.v)).length / win.length : 0;
    if (okFrac < 0.9) problems.push(`the sensor does not show ${e.gesture} held at t=${e.t_ms} ms (${(okFrac * 100).toFixed(0)}%)`);
    prevT = e.t_ms;
  }
  // sign of life: a phone lying still on a table or an emulator barely trembles
  const mags = rows.map(([, x, y, z]) => Math.hypot(x, y, z));
  const mean = mags.reduce((a, b) => a + b, 0) / (mags.length || 1);
  const sd = Math.sqrt(mags.reduce((a, b) => a + (b - mean) ** 2, 0) / (mags.length || 1));
  notes.push(`tremor (std. dev. of the magnitude): ${sd.toFixed(3)} m/s²`);
  if (sd < 0.05) problems.push('no hand tremor: it looks simulated or automated');

  }

  // 5b) independent time (Roughtime): it started after the "before" chain and ended before the "after" chain
  if (t.v >= 2) {
    const pre = verifyRtChain(t.rt_pre || [], null);
    const postPath = join(dir, 'rt_post.json');
    const post = existsSync(postPath)
      ? verifyRtChain(JSON.parse(readFileSync(postPath, 'utf8')) ?? [], H32(endSig, Buffer.from(txt, 'utf8')))
      : { problems: ['rt_post.json is missing'], times: [] };
    problems.push(...pre.problems.map((p) => 'before: ' + p), ...post.problems.map((p) => 'after: ' + p));
    for (const [w, c] of [['before', pre], ['after', post]]) if (c.discarded.length) notes.push(`${w}: response discarded from ${c.discarded.join('; ')}`);
    if (pre.times.length < 2) problems.push(`before: only ${pre.times.length} valid servers`);
    if (post.times.length < 2) problems.push(`after: only ${post.times.length} valid servers`);
    if (pre.times.length && post.times.length) {
      const lo = Math.max(...pre.times.map((x) => x.mid - x.radi));   // it started after this
      const hi = Math.min(...post.times.map((x) => x.mid + x.radi));  // it ended before this
      const inst = t.instant_ms / 1000;
      notes.push(`window proven by third parties: from ${(lo - inst).toFixed(0)} s to +${(hi - inst).toFixed(0)} s from the instant (${(hi - lo).toFixed(0)} s)`);
      notes.push(`servers: ${pre.times.map((x) => x.server).join(', ')} | ${post.times.map((x) => x.server).join(', ')}; version ${pre.times[0].ver?.toString(16)}`);
      if (lo < inst - 15) problems.push('the proven start time is too far before the instant');
      // end = gesture windows + final location (≤8 s) + final fingerprint + sealing; 90 s of slack for the fingerprint
      const endMax = t.v >= 3 ? (t.slot_base_ms + 5 * t.slot_ms) / 1000 + 90 : (LIMITS.lateMs + LIMITS.durationMs) / 1000 + 30;
      if (hi > inst + endMax) problems.push('the proven end time is too late');
      if (hi < lo) problems.push('the before and after times contradict each other');
    }
  } else notes.push('record v1: no independent time');

  // 5c) location (v4): verdict computed on the attested phone, at the start and at the end, signed in the record
  if (t.v >= 4) {
    const z = t.zona || {};
    if (typeof z.lat !== 'number' || typeof z.lon !== 'number' || !z.radio_m) problems.push('event zone missing');
    else notes.push(`zone: radius ${z.radio_m / 1000} km, country ${z.pais || '?'}`);
    const inst = t.instant_ms;
    for (const [name, L] of [['start', t.loc_inicio], ['end', t.loc_final]]) {
      if (!L) { problems.push(`location at ${name} missing`); continue; }
      const bad = Object.entries(L.comprobaciones || {}).filter(([, v]) => v !== 'SI').map(([k, v]) => `${k}=${v}`);
      notes.push(`location at ${name}: ${L.resultado}${bad.length ? ' (' + bad.join(', ') + ')' : ''}`);
      if (L.resultado !== 'DENTRO') problems.push(`location at ${name}: ${L.resultado}`);
      if (!/^[0-9a-f]{64}$/.test(L.compromiso_datos || '')) problems.push(`location at ${name}: no data commitment`);
      if (L.hora_ms < inst - 60_000 || L.hora_ms > inst + 120_000) problems.push(`location at ${name} taken outside the challenge window`);
    }
    if (t.loc_inicio && t.loc_final && t.loc_inicio.hora_ms > t.loc_final.hora_ms) problems.push('locations in an impossible order');
  }

  // 6) block
  if (!/^0{8,}[0-9a-f]{56}$/.test(t.block_hash) || t.block_hash.length !== 64) problems.push('block hash with an odd format');
  if (online) {
    try {
      if (!/^[0-9a-f]{64}$/.test(t.block_hash)) throw new Error('bad hash');
      const b = await fetchBlock(t.block_hash);
      if (String(b.height) !== String(t.block_height)) problems.push('the block height does not match');
      const ageS = t.instant_ms / 1000 - b.timestamp;
      notes.push(`block mined ${(ageS / 60).toFixed(1)} min before the instant`);
      if (ageS < -7200 || ageS > 3 * 3600) problems.push('the instant does not fit the block time');
    } catch (e) {
      // When money depends on it, "could not check" must not count as "checked".
      (strictBlock ? problems : notes).push('could not query the block: ' + e.message);
    }
  } else notes.push('block not queried (use --online)');

  return { ok: problems.length === 0, problems, notes, summary: { block: t.block_height, gestures: t.gestures, late_ms: t.late_ms, duration_ms: t.duration_ms } };
}

if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
  const dir = arg('dir');
  if (!dir) { console.error('usage: node verify-challenge.mjs --dir=<folder> [--online]'); process.exit(2); }
  const r = await verifyChallenge(dir, { online: process.argv.includes('--online') });
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
}
