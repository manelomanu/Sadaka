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
import { comprobarCabecera } from './cabecera-bloque.mjs';
import { MAX_BLOCK_TARGET_HEX } from '../registro/common.mjs';
import { join } from 'node:path';
import { createHash, createPublicKey, verify as cverify } from 'node:crypto';
import { splitPem } from './verify.mjs';

// ---------- Roughtime (RFC 10049 and drafts) ----------
// Public keys of the accepted servers: they are NOT taken from the phone.
// Los servidores de hora aceptados, con su clave y QUIÉN los publica.
//
// El `operador` no es decoración: la regla de la hora exige que coincidan servidores de
// operadores DISTINTOS, no solo con nombres distintos (auditoría, B3). Mientras eso no estuviera
// escrito, añadir mañana un segundo servidor de Cloudflare a esta lista convertía «dos servidores
// que coinciden» en «un operador dos veces», y la regla valía la mitad de lo que parecía, en
// silencio.
//
// El operador se identifica por el DOMINIO DE REGISTRO que publica la clave, porque es lo único
// que cualquiera puede comprobar por su cuenta. Límite declarado: dos dominios distintos pueden
// ser la misma gente, y eso no hay forma de comprobarlo desde aquí. Así que MIN_TIME_OPERATORS es
// un suelo —«al menos tantos dominios distintos»—, no una garantía de tantas partes
// independientes. Lo que sí impide es el caso fácil y silencioso: el mismo dominio contado dos
// veces.
//
// roughtime.se: anunciado por Marcus Dansarie, alojado por STUPI AB (Estocolmo), julio de 2019
// (groups.google.com/a/chromium.org/g/proto-roughtime, hilo «New server: roughtime.se»).
export const RT_SERVER_INFO = {
  'cloudflare': { pubkey: '0GD7c3yP8xEc4Zl2zeuN2SlLvDVVocjsPSL8/Rl/7zg=', operador: 'cloudflare.com' },
  'int08h': { pubkey: 'AW5uAoTSTDfG5NfY1bTh08GUnOqlRb+HVhbJ3ODJvsE=', operador: 'int08h.com' },
  'roughtime.se': { pubkey: 'S3AzfZJ5CjSdkJ21ZJGbxqdYP/SoE8fXKY0+aicsehI=', operador: 'roughtime.se' },
  'txryan': { pubkey: 'iBVjxg/1j7y1+kQUTBYdTabxCppesU/07D4PMDJk2WA=', operador: 'txryan.com' },
};
/** Nombre → clave, como antes (el resto del código solo necesita la clave). */
export const RT_SERVERS = Object.fromEntries(
  Object.entries(RT_SERVER_INFO).map(([n, i]) => [n, i.pubkey]),
);
/** Quién publica cada servidor; un nombre que no esté en la lista no tiene operador conocido. */
export const rtOperator = (nombre) => RT_SERVER_INFO[nombre]?.operador ?? null;
/**
 * Cuántos operadores DISTINTOS tienen que coincidir para que una hora cuente. Dos: una hora
 * sostenida por un solo operador es una hora que un solo operador puede mover.
 */
export const MIN_TIME_OPERATORS = 2;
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
  const answered = new Set();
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
    // Each server is asked once (the app does exactly that). A second answer from the same
    // server is not a second opinion: it would let ONE server pass for two that agree.
    if (answered.has(e.server)) { problems.push(`${String(e.server).slice(0, 32)}: the same time server appears twice`); continue; }
    answered.add(e.server);
    const r = verifyRtEntry(e);
    // An invalid response is discarded as if the server had not answered (a minimum of valid ones is required separately).
    if (!r.ok) { discarded.push(`${e.server} (${r.problems.join(', ')})`); continue; }
    times.push({ server: e.server, ...r });
  }
  return { problems, times, discarded };
}

/**
 * A v5 record carries its own copy of the event (name, opening id, instant, zone). It must be
 * exactly the opening's, as validated by the donor tool (registro/opening.mjs). Returns problems.
 * opening = { id, event, instantMs, zone: { lat_min_udeg, lat_max_udeg, lon_min_udeg, lon_max_udeg }, country }
 */
export function compareWithOpening(t, o) {
  const p = [];
  if (t.event !== o.event) p.push('the record is for another event');
  if (t.opening_id !== o.id) p.push('the record was made against another opening');
  if (t.instant_ms !== o.instantMs) p.push('the record was made at another instant');
  const z = t.zona || {};
  for (const k of ['lat_min_udeg', 'lat_max_udeg', 'lon_min_udeg', 'lon_max_udeg']) if (z[k] !== o.zone[k]) { p.push('the record used another zone'); break; }
  if ((z.pais ?? '') !== o.country) p.push('the record used another country');
  return p;
}

/**
 * The rule for trusting a time (decided 2026-12-05, operators formalized 5-dic-2026 for B3): it
 * counts only if answers from at least MIN_TIME_OPERATORS DIFFERENT OPERATORS agree, i.e. their
 * intervals [mid-radi, mid+radi] overlap. A server that disagrees with the rest is ignored. If the
 * answers split into rival groups of the same size, nobody can tell which is right and the result
 * is empty. Each server counts once: a list where the same server appears twice gives no time at
 * all — and now neither does a list where two servers turn out to be the same operator.
 * Same rule as the app (Roughtime.java, agreeing()).
 * Returns the largest group of agreeing servers, or [].
 */
export function agreeingTimes(times) {
  // "Two servers" means two different servers: with a repeated one there is nothing to count.
  if (new Set(times.map((t) => t.server)).size !== times.length) return [];
  // El operador puede venir en el propio dato (así se comparan las dos implementaciones de esta
  // regla, en Java y aquí, con los mismos vectores) o de la lista. Un servidor sin operador
  // conocido no puede sostener una hora: no se sabe si es independiente de ningún otro.
  const oper = (t) => t.operador ?? rtOperator(t.server);
  if (times.some((t) => !oper(t))) return [];
  // Lo que cuenta es cuántos OPERADORES coinciden, no cuántos servidores: tres respuestas del
  // mismo dueño son una sola opinión. Así que un grupo que no llega al mínimo de operadores no es
  // candidato siquiera, y entre los que sí llegan gana el de más operadores.
  //
  // Antes se elegía primero el grupo más numeroso y DESPUÉS se miraba el operador, que es otra
  // cosa: con tres servidores de un mismo dueño y dos operadores independientes de acuerdo entre
  // ellos, el grupo grande ganaba, no cumplía la regla, y la función devolvía vacío — es decir,
  // los dos operadores independientes que sí coincidían quedaban tapados y la persona se quedaba
  // sin hora. Hoy la lista no tiene dos servidores del mismo dueño y no podía pasar; el día que
  // crezca, sí. Falla hacia fuera (excluye honestos), nunca hacia dentro.
  const nOper = (g) => new Set(g.map((t) => oper(t))).size;
  let best = [], bestOper = 0, tie = false;
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  // Intervals that pairwise overlap share a point, and the left end of one of them is such a point.
  for (const c of times) {
    const lo = c.mid - c.radi;
    const g = times.filter((t) => t.mid - t.radi <= lo && lo <= t.mid + t.radi);
    const ops = nOper(g);
    if (ops < MIN_TIME_OPERATORS) continue;
    // Más operadores gana; a igualdad de operadores, el grupo que contiene a más servidores
    // (que es el mismo instante sostenido por más respuestas, no un instante distinto).
    if (ops > bestOper || (ops === bestOper && g.length > best.length)) { best = g; bestOper = ops; tie = false; }
    else if (ops === bestOper && g.length === best.length && !same(g, best)) tie = true;
  }
  return tie ? [] : best;
}

const NAMES = ['IZQUIERDA', 'DERECHA', 'DE PIE', 'PLANO'];
// v6: five orientations on three axes (roll, upright, screen to the ceiling / to the floor).
// Same rules as the app (tools/android-probe/Challenge.java).
const NAMES6 = ['IZQUIERDA', 'DERECHA', 'DE PIE', 'TECHO', 'SUELO'];
const LIMITS = { lateMs: 10_000, durationMs: 40_000, holdMs: 700 };
// What the app checks before it says a location is inside the zone (MainActivity.kt, computeLoc):
// a GPS fix, inside the zone, not simulated; a network fix, not simulated, that agrees with the
// GPS and is not a copy of it. Plus the mobile network's country when the opening names one.
export const LOCATION_CHECKS = ['gps', 'gps_en_zona', 'gps_no_simulado', 'red_no_simulada', 'red_coincide', 'red_independiente'];
// The newest record version this verifier knows how to check. A record that declares a later
// one was made under rules this code has never seen: it is rejected, not read with old rules.
export const MAX_RECORD_VERSION = 8;
// v7: each gesture is held this long (ms) (Challenge.java, HOLD_MS), and the two thumbs never
// leave the screen between the first gesture and the last, which is what stops one person from
// doing the same on a second phone (Challenge.java, CONTACT_GRACE_MS).
export const HOLD_MS_V7 = 1200;

const sha256 = (b) => createHash('sha256').update(b).digest();
const int = (x) => Number.isSafeInteger(x);

/**
 * v6 gestures from the 32-byte seed. Three guarantees, for EVERY seed (selftest.mjs walks all
 * the sequences this can produce): five gestures, never the same twice in a row, and at least
 * one roll (IZQUIERDA/DERECHA) and one screen-up/down (TECHO/SUELO).
 * Why replacing the middle gesture breaks nothing: the two replacements cannot both apply (that
 * would need five times "DE PIE", which cannot repeat); the replaced gesture's neighbours are of
 * another kind, so nothing ends up repeated; and the first two gestures differ, so between them
 * they already hold the kind that is not being added.
 */
export function gesturesFromSeed6(seed) {
  const g = [seed[0] % 5];
  for (let k = 1; k < 5; k++) g.push((g[k - 1] + 1 + (seed[k] % 4)) % 5); // never the same twice in a row
  if (!g.some((x) => x >= 3)) g[2] = 3 + (seed[5] & 1);
  if (!g.some((x) => x <= 1)) g[2] = seed[5] & 1;
  const out = g.map((x) => NAMES6[x]);
  out.diags = [0, 1, 2, 3, 4].map((i) => seed[8 + i] & 1);
  return out;
}

export function deriveGestures(blockHash, pubDer, v = 1) {
  const seed = sha256(Buffer.concat([Buffer.from(blockHash, 'utf8'), pubDer]));
  if (v >= 6) return gesturesFromSeed6(seed);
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

// v6: a gesture counts while ITS axis carries most of gravity and more than 6 m/s². SUELO is
// gentler (a forward lean: z < -3.5 without rolling, |x| < 4) and DE PIE must not lean forward
// (z > -2). The five poses are mutually exclusive: no fixed position satisfies two gestures.
export const holds6 = (name, x, y, z) => {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  return name === 'IZQUIERDA' ? x > 6 && ax > ay && ax > az
    : name === 'DERECHA' ? x < -6 && ax > ay && ax > az
    : name === 'DE PIE' ? y > 6 && ay > ax && ay > az && z > -2
    : name === 'TECHO' ? z > 6 && az > ax && az > ay
    : name === 'SUELO' ? z < -3.5 && ax < 4
    : false;
};
const holds = (name, x, y, z, v = 1) => v >= 6 ? holds6(name, x, y, z) : v >= 3
  ? (name === 'IZQUIERDA' ? x > 4.5 : name === 'DERECHA' ? x < -4.5 : y > 6)
  : (name === 'IZQUIERDA' ? x > 6 : name === 'DERECHA' ? x < -6 : name === 'DE PIE' ? y > 7 : z > 8);

// Shape of the signed record. A missing or non-numeric field must be a problem: in JS a
// comparison against `undefined` is silently false, which would let the check pass.
export function checkTranscriptShape(t, { minVersion = 1 } = {}) {
  const problems = [];
  if (!t || typeof t !== 'object') return ['record is not an object'];
  const v = t.v === undefined ? 1 : t.v; // the first records carried no version field
  if (!int(v) || v < 1) problems.push('bad record version');
  else if (v > MAX_RECORD_VERSION) problems.push(`record version ${v} is newer than this verifier understands (${MAX_RECORD_VERSION}): update the tool`);
  else if (v < minVersion) problems.push(`record version ${v} is older than the minimum accepted (${minVersion})`);
  for (const k of ['instant_ms', 'late_ms', 'duration_ms']) if (!int(t[k])) problems.push(`field ${k} missing or not an integer`);
  for (const k of ['pubkey', 'block_hash', 'start_sig']) if (typeof t[k] !== 'string') problems.push(`field ${k} missing`);
  if (!Array.isArray(t.gestures) || !Array.isArray(t.events) || t.events.length > 16) problems.push('gestures/events missing');
  else for (const e of t.events) {
    if (!e || typeof e !== 'object' || typeof e.gesture !== 'string' || !int(e.t_ms)) { problems.push('malformed gesture event'); break; }
    if (v >= 3 && (!int(e.slot) || !int(e.abs_ms) || !Array.isArray(e.touches) || e.touches.length > 10)) { problems.push('malformed gesture event'); break; }
  }
  if (v >= 3 && (!int(t.slot_base_ms) || !int(t.slot_ms) || !Array.isArray(t.diags))) problems.push('gesture windows missing');
  if (v >= 5) {
    if (typeof t.event !== 'string' || !/^[0-9a-f]{64}$/.test(t.opening_id || '')) problems.push('event or opening missing');
    const z = t.zona;
    if (!z || typeof z !== 'object' || !['lat_min_udeg', 'lat_max_udeg', 'lon_min_udeg', 'lon_max_udeg'].every((k) => int(z[k])) || typeof (z.pais ?? '') !== 'string') problems.push('event zone missing or malformed');
    if (t.usb_debugging_off !== true) problems.push('the app did not certify that USB debugging was off');
  }
  if (v >= 8) {
    // La cabecera del bloque, dentro del registro: 80 bytes que se comprueban
    // sin preguntar a nadie (cabecera-bloque.mjs, M5).
    if (typeof t.block_header !== 'string' || !/^[0-9a-f]{160}$/i.test(t.block_header)) {
      problems.push('the block header is missing from the record (80 bytes of hex)');
    }
  }
  if (v >= 7) {
    if (t.hold_ms !== HOLD_MS_V7) problems.push(`gestures were not held for the required time (${HOLD_MS_V7} ms)`);
    if (t.thumbs_continuous !== true) problems.push('the app did not certify that the two thumbs stayed on the screen throughout');
    if (t.external_pointer_off !== true) problems.push('the app did not certify that no external pointing device was connected');
    if (t.multi_window_off !== true) problems.push('the app did not certify that it was alone on the screen');
  }
  if (v >= 4) for (const k of ['loc_inicio', 'loc_final']) {
    const L = t[k];
    if (L && (typeof L !== 'object' || !int(L.hora_ms) || typeof L.resultado !== 'string')) problems.push(`malformed location (${k})`);
  }
  return problems;
}

/**
 * The two location verdicts of a record (at the start and at the end of the challenge). They are
 * computed on the attested phone and signed in the record; what is checked here is that each one
 * is complete and consistent, and taken during the challenge. Returns { problems, notes }.
 */
export function checkLocations(t) {
  const problems = [], notes = [];
  const inst = t.instant_ms;
  for (const [name, L] of [['start', t.loc_inicio], ['end', t.loc_final]]) {
    if (!L) { problems.push(`location at ${name} missing`); continue; }
    const checks = L.comprobaciones && typeof L.comprobaciones === 'object' && !Array.isArray(L.comprobaciones) ? L.comprobaciones : {};
    const bad = Object.entries(checks).filter(([, v]) => v !== 'SI').map(([k, v]) => `${String(k).slice(0, 32)}=${String(v).slice(0, 16)}`);
    notes.push(`location at ${name}: ${L.resultado}${bad.length ? ' (' + bad.join(', ') + ')' : ''}`);
    if (L.resultado !== 'DENTRO') problems.push(`location at ${name}: ${L.resultado}`);
    else {
      // The verdict alone is not taken on trust: every check behind it must be there and passed.
      // (The app says DENTRO only with all of them at SI; this holds it to that.)
      if (bad.length) problems.push(`location at ${name}: says DENTRO with failed checks (${bad.join(', ')})`);
      if (t.v >= 5) {
        const required = [...LOCATION_CHECKS, ...((t.zona || {}).pais ? ['pais_operador'] : [])];
        const missing = required.filter((k) => !Object.hasOwn(checks, k));
        if (missing.length) problems.push(`location at ${name}: says DENTRO without the checks ${missing.join(', ')}`);
      }
    }
    if (!/^[0-9a-f]{64}$/.test(L.compromiso_datos || '')) problems.push(`location at ${name}: no data commitment`);
    if (L.hora_ms < inst - 60_000 || L.hora_ms > inst + 120_000) problems.push(`location at ${name} taken outside the challenge window`);
  }
  if (t.loc_inicio && t.loc_final && t.loc_inicio.hora_ms > t.loc_final.hora_ms) problems.push('locations in an impossible order');
  return { problems, notes };
}

// One lookup per block, shared by all the records of an event.
// Whoever answers this is trusted to say whether a block exists and when it was mined. By default
// a public explorer; a donor with their own node can point SADAKA_EXPLORER at their own instance
// (same web API as mempool.space / Esplora, e.g. http://127.0.0.1:3006/api) and trust nobody.
const EXPLORER = (process.env.SADAKA_EXPLORER || 'https://mempool.space/api').trim().replace(/\/+$/, '');
if (!/^https?:\/\/[^\s]+$/.test(EXPLORER)) throw new Error('SADAKA_EXPLORER must be an http(s) address');
const blockCache = new Map();
/** The block with this hash: { id, height, timestamp, ... }. Exported: the closing of an event
 *  names a block too, and both places must ask the same explorer the same way. */
export async function fetchBlock(hash) {
  if (!blockCache.has(hash)) {
    blockCache.set(hash, (async () => {
      const res = await fetch(`${EXPLORER}/block/${hash}`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const b = await res.json();
      if (!Number.isSafeInteger(b.height) || !Number.isSafeInteger(b.timestamp) || b.id !== hash) throw new Error('unexpected answer');
      return b;
    })());
  }
  return blockCache.get(hash);
}

/** The highest block the explorer knows, as { height, hash, timestamp }. */
export async function fetchTipBlock() {
  const res = await fetch(`${EXPLORER}/blocks/tip/hash`, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const hash = (await res.text()).trim();
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('the explorer did not answer a block hash');
  const b = await fetchBlock(hash);
  return { height: b.height, hash: b.id, timestamp: b.timestamp };
}

/**
 * @param {string} dir  folder with chain.pem, transcript.json, end_sig.b64 [, samples.csv, rt_post.json]
 * @param {object} opts
 *   online: check the block against a block explorer
 *   strictBlock: with `online`, failing to check the block is a problem (not a note)
 *   minVersion: oldest record version accepted (older ones prove much less)
 *   opening: the event opening the record must have been made against (opening.mjs), or null
 */
export async function verifyChallenge(dir, { online = false, strictBlock = false, minVersion = 1, opening = null } = {}) {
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
      // v7: a gesture is recorded when its hold COMPLETES, so it cannot be earlier than the hold itself.
      else if (t.v >= 7 && e.abs_ms < a + HOLD_MS_V7) problems.push(`gesture ${k + 1} was recorded before it could have been held for ${HOLD_MS_V7} ms`);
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
    const win = rows.filter(([ms]) => ms > e.t_ms - (t.v >= 7 ? HOLD_MS_V7 : LIMITS.holdMs) && ms <= e.t_ms && ms >= prevT);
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
    // Only servers that agree with each other count (at least two); one that disagrees is ignored.
    const preOk = agreeingTimes(pre.times), postOk = agreeingTimes(post.times);
    for (const [w, all, ok] of [['before', pre.times, preOk], ['after', post.times, postOk]]) {
      if (ok.length < 2) problems.push(`${w}: fewer than two time servers agree (${all.length} valid)`);
      else if (ok.length < all.length) notes.push(`${w}: ignored ${all.filter((x) => !ok.includes(x)).map((x) => x.server).join(', ')} (disagrees with the others)`);
    }
    if (preOk.length >= 2 && postOk.length >= 2) {
      const lo = Math.max(...preOk.map((x) => x.mid - x.radi));   // it started after this
      const hi = Math.min(...postOk.map((x) => x.mid + x.radi));  // it ended before this
      const inst = t.instant_ms / 1000;
      notes.push(`window proven by third parties: from ${(lo - inst).toFixed(0)} s to +${(hi - inst).toFixed(0)} s from the instant (${(hi - lo).toFixed(0)} s)`);
      notes.push(`servers: ${preOk.map((x) => x.server).join(', ')} | ${postOk.map((x) => x.server).join(', ')}; version ${preOk[0].ver?.toString(16)}`);
      if (lo < inst - 15) problems.push('the proven start time is too far before the instant');
      // end = gesture windows + final location (≤8 s) + final fingerprint + sealing (≤7 s).
      // v5: 45 s of slack (was 90 s: it left time to hand the phone to someone else).
      const slack = t.v >= 5 ? 45 : 90;
      const endMax = t.v >= 3 ? (t.slot_base_ms + 5 * t.slot_ms) / 1000 + slack : (LIMITS.lateMs + LIMITS.durationMs) / 1000 + 30;
      if (hi > inst + endMax) problems.push('the proven end time is too late');
      if (hi < lo) problems.push('the before and after times contradict each other');
    }
  } else notes.push('record v1: no independent time');

  // 5c) location (v4): verdict computed on the attested phone, at the start and at the end, signed in the record
  if (t.v >= 4) {
    const z = t.zona || {};
    if (t.v >= 5) {
      // v5: the zone and the instant come from the signed opening of the event, not from the phone.
      if (!opening) notes.push('event opening not checked (pass it to compare zone, instant and event)');
      else {
        problems.push(...compareWithOpening(t, opening));
      }
      if (int(z.lat_min_udeg)) notes.push(`zone: ${z.lat_min_udeg / 1e6}..${z.lat_max_udeg / 1e6} N, ${z.lon_min_udeg / 1e6}..${z.lon_max_udeg / 1e6} E, country ${z.pais || '(not checked)'}`);
    } else if (typeof z.lat !== 'number' || typeof z.lon !== 'number' || !z.radio_m) problems.push('event zone missing');
    else notes.push(`zone: radius ${z.radio_m / 1000} km, country ${z.pais || '?'}`);
    const loc = checkLocations(t);
    problems.push(...loc.problems); notes.push(...loc.notes);
  }

  // 6) block
  if (!/^0{8,}[0-9a-f]{56}$/.test(t.block_hash) || t.block_hash.length !== 64) problems.push('block hash with an odd format');
  // La cabecera que viaja en el registro (v8+) se comprueba SIN red: que es la del
  // bloque que dice (doble SHA-256) y que cumple su propia dificultad, con un suelo
  // para que ese trabajo sea de Bitcoin y no de una cadena de juguete. Falsificarla
  // no es mentir, es minar. Con eso, la cota «el reto no pudo ser antes de este
  // bloque» ya no depende de que un explorador diga la verdad.
  let tiempoBloque = null;
  if (typeof t.block_header === 'string') {
    const cab = comprobarCabecera(t.block_header, t.block_hash, {
      objetivoMaximo: BigInt('0x' + MAX_BLOCK_TARGET_HEX),
    });
    problems.push(...cab.problems);
    if (cab.ok) {
      tiempoBloque = cab.campos.timestamp;
      const ageS = t.instant_ms / 1000 - tiempoBloque;
      notes.push(`block mined ${(ageS / 60).toFixed(1)} min before the instant (from the header in the record, checked without asking anyone)`);
      if (ageS < -7200 || ageS > 3 * 3600) problems.push('the instant does not fit the block time');
    }
  }
  if (online) {
    try {
      if (!/^[0-9a-f]{64}$/.test(t.block_hash)) throw new Error('bad hash');
      const b = await fetchBlock(t.block_hash);
      if (String(b.height) !== String(t.block_height)) problems.push('the block height does not match');
      // La cabecera ya dio la marca de tiempo; si además hay explorador, tienen que
      // decir lo mismo. Si no coinciden, uno de los dos miente y no se paga.
      if (tiempoBloque !== null && b.timestamp !== tiempoBloque) {
        problems.push(`the block time in the record's header (${tiempoBloque}) is not the one the explorer gives (${b.timestamp})`);
      }
      if (tiempoBloque === null) {
        const ageS = t.instant_ms / 1000 - b.timestamp;
        notes.push(`block mined ${(ageS / 60).toFixed(1)} min before the instant (from the explorer)`);
        if (ageS < -7200 || ageS > 3 * 3600) problems.push('the instant does not fit the block time');
      }
    } catch (e) {
      // When money depends on it, "could not check" must not count as "checked".
      // Con la cabecera dentro del registro lo que falta aquí es solo saber que el
      // bloque está en la cadena principal, no si existe y cuándo se minó.
      (strictBlock ? problems : notes).push('could not query the block: ' + e.message);
    }
  } else if (tiempoBloque === null) notes.push('block not queried (use --online)');
  else notes.push('the block is not checked against the chain (use --online); its header was checked here');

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
