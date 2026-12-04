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
  const problems = [];
  const pubB64 = RT_SERVERS[e.server];
  if (!pubB64 || pubB64 !== e.pubkey) return { ok: false, problems: [`servidor desconocido o clave cambiada: ${e.server}`] };
  const req = Buffer.from(e.request, 'base64'), resp = Buffer.from(e.response, 'base64');
  const reqMsg = parseMsg(body(req));
  const top = parseMsg(body(resp));
  const srep = parseMsg(top.SREP), cert = parseMsg(top.CERT), dele = parseMsg(cert.DELE);
  const ctx = (list) => list.map((s) => Buffer.from(s + '\0', 'latin1'));
  const deleOk = ctx(['Roughtime v1 delegation signature', 'RoughTime v1 delegation signature', 'RoughTime v1 delegation signature--'])
    .some((c) => cverify(null, Buffer.concat([c, cert.DELE]), ed(Buffer.from(pubB64, 'base64')), cert.SIG));
  if (!deleOk) problems.push('firma de delegación inválida');
  const srepOk = ctx(['Roughtime v1 response signature', 'RoughTime v1 response signature'])
    .some((c) => cverify(null, Buffer.concat([c, top.SREP]), ed(dele.PUBK), top.SIG));
  if (!srepOk) problems.push('firma de la respuesta inválida');
  if (top.NONC && !top.NONC.equals(reqMsg.NONC)) problems.push('la respuesta no corresponde a nuestro nonce');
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
  if (!merkleOk) problems.push('nuestra petición no está en el árbol firmado');
  let midRaw = srep.MIDP.readBigUInt64LE(0);
  let radi = srep.RADI.readUInt32LE(0);
  const mint = dele.MINT.readBigUInt64LE(0), maxt = dele.MAXT.readBigUInt64LE(0);
  if (midRaw < mint || midRaw > maxt) problems.push('hora fuera del periodo de la clave temporal');
  let mid = Number(midRaw);
  if (mid > 1e10) { mid = mid / 1e6; radi = Math.ceil(radi / 1e6); }
  const ver = (top.VER || srep.VER || srep.VERS)?.readUInt32LE(0) ?? null;
  return { ok: problems.length === 0, problems, mid, radi, ver };
}

// Verifies a chain of queries: chained nonces (and bound to `bind` if given), signatures and time order.
export function verifyRtChain(arr, bind) {
  const problems = [], times = [], discarded = [];
  let prev = null;
  for (const e of arr) {
    const rand = Buffer.from(e.rand, 'base64');
    const expected = prev ? H32(prev, rand) : bind ? H32(bind, rand) : rand;
    const nonce = parseMsg(body(Buffer.from(e.request, 'base64'))).NONC;
    if (!nonce.equals(expected)) problems.push(`${e.server}: nonce no encadenado`);
    if (!e.response) continue;
    prev = Buffer.from(e.response, 'base64'); // the phone chains with any response received
    const r = verifyRtEntry(e);
    // An invalid response is discarded as if the server had not answered (a minimum of valid ones is required separately).
    if (!r.ok) { discarded.push(`${e.server} (${r.problems.join(', ')})`); continue; }
    times.push({ server: e.server, ...r });
  }
  for (let i = 0; i < times.length; i++) for (let j = i + 1; j < times.length; j++)
    if (times[i].mid - times[i].radi > times[j].mid + times[j].radi) problems.push(`${times[i].server} y ${times[j].server} no cuadran en hora`);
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

export async function verifyChallenge(dir, { online = false } = {}) {
  const problems = [], notes = [];
  const txt = readFileSync(join(dir, 'transcript.json'), 'utf8');
  const t = JSON.parse(txt);
  const endSig = Buffer.from(readFileSync(join(dir, 'end_sig.b64'), 'utf8').trim(), 'base64');
  const csvPath = join(dir, 'samples.csv');
  const csv = existsSync(csvPath) ? readFileSync(csvPath, 'utf8') : null;
  const chain = splitPem(readFileSync(join(dir, 'chain.pem'), 'utf8'));

  // 1) the record's key is the chip's
  const pubDer = Buffer.from(t.pubkey, 'base64');
  const leafDer = chain[0].publicKey.export({ type: 'spki', format: 'der' });
  if (!pubDer.equals(leafDer)) problems.push('la clave del registro no es la clave atestada');
  const pub = createPublicKey({ key: pubDer, format: 'der', type: 'spki' });

  // 2) signatures (each requires a fingerprint on the chip)
  let startText = `start|${t.block_hash}|${t.instant_ms}`;
  if (t.v >= 2) {
    const resps = (t.rt_pre || []).filter((e) => e.response).map((e) => Buffer.from(e.response, 'base64'));
    const ph = H32(...resps).toString('hex');
    if (ph !== t.rt_pre_hash) problems.push('rt_pre_hash no corresponde a las respuestas de hora');
    startText += `|${ph}`;
  }
  const startMsg = Buffer.from(startText, 'utf8');
  if (!cverify('sha256', startMsg, pub, Buffer.from(t.start_sig, 'base64'))) problems.push('firma de inicio inválida');
  if (!cverify('sha256', Buffer.from(txt, 'utf8'), pub, endSig)) problems.push('firma final inválida (registro alterado)');

  // 3) gestures
  const expected = deriveGestures(t.block_hash, pubDer, t.v);
  if (JSON.stringify(expected) !== JSON.stringify(t.gestures)) problems.push(`gestos no corresponden: tocaban ${expected.join(',')}`);
  const done = t.events.map((e) => e.gesture);
  if (JSON.stringify(done) !== JSON.stringify(expected)) problems.push('los gestos hechos no son los que tocaban');

  // 4) deadlines
  if (t.late_ms < 0 || t.late_ms > LIMITS.lateMs) problems.push(`retraso fuera de plazo: ${t.late_ms} ms`);
  const maxDur = t.v >= 3 ? t.slot_base_ms + 5 * t.slot_ms : LIMITS.durationMs; // in time: the windows set it
  if (t.duration_ms > maxDur) problems.push(`duración excesiva: ${t.duration_ms} ms`);
  if (t.v >= 3) {
    // gestures in time: each within its window, and with two fingers on the circles of its diagonal
    if (t.slot_base_ms !== 12000 || t.slot_ms !== 6000) problems.push('ventanas de gesto no estándar');
    if (JSON.stringify(t.diags) !== JSON.stringify(expected.diags)) problems.push('las diagonales no son las que tocaban');
    if (t.events.length !== 5) problems.push(`gestos completados: ${t.events.length} de 5`);
    t.events.forEach((e, k) => {
      const a = t.slot_base_ms + k * t.slot_ms;
      if (e.slot !== k || e.abs_ms < a || e.abs_ms >= a + t.slot_ms) problems.push(`gesto ${k + 1} fuera de su ventana`);
      const cs = expected.diags[k] === 0 ? [[180, 120], [820, 880]] : [[820, 120], [180, 880]];
      const hit = cs.every(([cx, cy]) => (e.touches || []).some(([x, y]) => Math.abs(x - cx) < 220 && Math.abs(y - cy) < 160));
      if (!hit) problems.push(`gesto ${k + 1}: no hay dos dedos en los círculos`);
      if ((e.touches || []).length !== 2) problems.push(`gesto ${k + 1}: ${(e.touches || []).length} toques en pantalla (deben ser 2)`);
    });
  }
  if (t.instant_ms % 15_000 !== 0) problems.push('el instante no es un cuarto de minuto en punto');

  // 5) raw sensor data (optional: the public record only carries its hash)
  if (csv === null) notes.push('datos crudos del sensor no incluidos (solo su hash firmado)');
  else {
  if (createHash('sha256').update(csv, 'utf8').digest('hex') !== t.samples_sha256) problems.push('samples.csv no es el firmado');
  const rows = csv.trim().split('\n').slice(1).map((l) => l.split(',').map(Number));
  const span = rows.length ? rows[rows.length - 1][0] - rows[0][0] : 0;
  const hz = span > 0 ? (rows.length / (span / 1000)) : 0;
  notes.push(`muestras: ${rows.length}, ${hz.toFixed(0)} Hz`);
  let prevT = 0;
  for (const e of t.events) {
    const win = rows.filter(([ms]) => ms > e.t_ms - LIMITS.holdMs && ms <= e.t_ms && ms >= prevT);
    const okFrac = win.length ? win.filter(([, x, y, z]) => holds(e.gesture, x, y, z, t.v)).length / win.length : 0;
    if (okFrac < 0.9) problems.push(`el sensor no muestra ${e.gesture} mantenido en t=${e.t_ms} ms (${(okFrac * 100).toFixed(0)}%)`);
    prevT = e.t_ms;
  }
  // sign of life: a phone lying still on a table or an emulator barely trembles
  const mags = rows.map(([, x, y, z]) => Math.hypot(x, y, z));
  const mean = mags.reduce((a, b) => a + b, 0) / (mags.length || 1);
  const sd = Math.sqrt(mags.reduce((a, b) => a + (b - mean) ** 2, 0) / (mags.length || 1));
  notes.push(`temblor (desv. del módulo): ${sd.toFixed(3)} m/s²`);
  if (sd < 0.05) problems.push('sin temblor de mano: parece simulado o automatizado');

  }

  // 5b) independent time (Roughtime): it started after the "before" chain and ended before the "after" chain
  if (t.v >= 2) {
    const pre = verifyRtChain(t.rt_pre || [], null);
    const postPath = join(dir, 'rt_post.json');
    const post = existsSync(postPath)
      ? verifyRtChain(JSON.parse(readFileSync(postPath, 'utf8')), H32(endSig, Buffer.from(txt, 'utf8')))
      : { problems: ['falta rt_post.json'], times: [] };
    problems.push(...pre.problems.map((p) => 'antes: ' + p), ...post.problems.map((p) => 'después: ' + p));
    for (const [w, c] of [['antes', pre], ['después', post]]) if (c.discarded.length) notes.push(`${w}: respuesta descartada de ${c.discarded.join('; ')}`);
    if (pre.times.length < 2) problems.push(`antes: solo ${pre.times.length} servidores válidos`);
    if (post.times.length < 2) problems.push(`después: solo ${post.times.length} servidores válidos`);
    if (pre.times.length && post.times.length) {
      const lo = Math.max(...pre.times.map((x) => x.mid - x.radi));   // it started after this
      const hi = Math.min(...post.times.map((x) => x.mid + x.radi));  // it ended before this
      const inst = t.instant_ms / 1000;
      notes.push(`ventana probada por terceros: de ${(lo - inst).toFixed(0)} s a +${(hi - inst).toFixed(0)} s del instante (${(hi - lo).toFixed(0)} s)`);
      notes.push(`servidores: ${pre.times.map((x) => x.server).join(', ')} | ${post.times.map((x) => x.server).join(', ')}; versión ${pre.times[0].ver?.toString(16)}`);
      if (lo < inst - 15) problems.push('la hora de inicio probada es demasiado anterior al instante');
      // end = gesture windows + final location (≤8 s) + final fingerprint + sealing; 90 s of slack for the fingerprint
      const endMax = t.v >= 3 ? (t.slot_base_ms + 5 * t.slot_ms) / 1000 + 90 : (LIMITS.lateMs + LIMITS.durationMs) / 1000 + 30;
      if (hi > inst + endMax) problems.push('la hora de fin probada es demasiado posterior');
      if (hi < lo) problems.push('las horas de antes y después se contradicen');
    }
  } else notes.push('registro v1: sin hora independiente');

  // 5c) location (v4): verdict computed on the attested phone, at the start and at the end, signed in the record
  if (t.v >= 4) {
    const z = t.zona || {};
    if (typeof z.lat !== 'number' || typeof z.lon !== 'number' || !z.radio_m) problems.push('zona del evento ausente');
    else notes.push(`zona: radio ${z.radio_m / 1000} km, país ${z.pais || '?'}`);
    const inst = t.instant_ms;
    for (const [name, L] of [['inicio', t.loc_inicio], ['final', t.loc_final]]) {
      if (!L) { problems.push(`ubicación de ${name} ausente`); continue; }
      const bad = Object.entries(L.comprobaciones || {}).filter(([, v]) => v !== 'SI').map(([k, v]) => `${k}=${v}`);
      notes.push(`ubicación ${name}: ${L.resultado}${bad.length ? ' (' + bad.join(', ') + ')' : ''}`);
      if (L.resultado !== 'DENTRO') problems.push(`ubicación de ${name}: ${L.resultado}`);
      if (!/^[0-9a-f]{64}$/.test(L.compromiso_datos || '')) problems.push(`ubicación de ${name}: sin compromiso de datos`);
      if (L.hora_ms < inst - 60_000 || L.hora_ms > inst + 120_000) problems.push(`ubicación de ${name} tomada fuera de la ventana del reto`);
    }
    if (t.loc_inicio && t.loc_final && t.loc_inicio.hora_ms > t.loc_final.hora_ms) problems.push('ubicaciones en orden imposible');
  }

  // 6) block
  if (!/^0{8,}[0-9a-f]{56}$/.test(t.block_hash) || t.block_hash.length !== 64) problems.push('hash de bloque con formato raro');
  if (online) {
    try {
      const b = await (await fetch(`https://mempool.space/api/block/${t.block_hash}`)).json();
      if (String(b.height) !== String(t.block_height)) problems.push('la altura del bloque no coincide');
      const ageS = t.instant_ms / 1000 - b.timestamp;
      notes.push(`bloque minado ${(ageS / 60).toFixed(1)} min antes del instante`);
      if (ageS < -7200 || ageS > 3 * 3600) problems.push('el instante no cuadra con la hora del bloque');
    } catch (e) { notes.push('no se pudo consultar el bloque: ' + e.message); }
  } else notes.push('bloque no consultado (usa --online)');

  return { ok: problems.length === 0, problems, notes, summary: { block: t.block_height, gestures: t.gestures, late_ms: t.late_ms, duration_ms: t.duration_ms } };
}

if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
  const dir = arg('dir');
  if (!dir) { console.error('uso: node verify-challenge.mjs --dir=<carpeta> [--online]'); process.exit(2); }
  const r = await verifyChallenge(dir, { online: process.argv.includes('--online') });
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
}
