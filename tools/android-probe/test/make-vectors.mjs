// Writes test vectors for test/CryptoCheck.java, produced by INDEPENDENT implementations
// (Node's own Ed25519, the noble secp256k1 library used by nostr-tools, and the donor-side
// Roughtime verifier), so the app's Java code is checked against them, not against itself.
//   node make-vectors.mjs [<record folder> ...] > vectors.txt
// Record folders (transcript.json + rt_post.json) add real Roughtime answers captured by phones.
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const reg = join(here, '../../registro/node_modules');
const { schnorr } = await import(pathToFileURL(join(reg, '@noble/curves/secp256k1.js')).href).catch(() => import(pathToFileURL(join(reg, 'nostr-tools/node_modules/@noble/curves/secp256k1.js')).href));
const { finalizeEvent, generateSecretKey } = await import(pathToFileURL(join(reg, 'nostr-tools/lib/esm/pure.js')).href);
const { verifyRtEntry, deriveGestures, holds6 } = await import(pathToFileURL(join(here, '../../attest-verify/verify-challenge.mjs')).href);
const { isLightningAddress } = await import(pathToFileURL(join(here, '../../registro/pagos.mjs')).href);
// Taken from the tools, not copied: the vectors must carry the kind the app really publishes on.
const { KIND, MAX_BLOCK_TARGET_HEX } = await import(pathToFileURL(join(here, '../../registro/common.mjs')).href);
const { objetivoDesdeBits, hashDeCabecera, comprobarCabecera } = await import(pathToFileURL(join(here, '../../attest-verify/cabecera-bloque.mjs')).href);
const { agreeingTimes, MIN_TIME_OPERATORS } = await import(pathToFileURL(join(here, '../../attest-verify/verify-challenge.mjs')).href);

const hex = (b) => Buffer.from(b).toString('hex');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const flip = (buf, i) => { const c = Buffer.from(buf); c[i % c.length] ^= 1; return c; };
const lines = [];

// Ed25519
for (let i = 0; i < 40; i++) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(12);
  const msg = randomBytes(i * 7);
  const sig = sign(null, msg, privateKey);
  lines.push(`ED|${hex(pub)}|${hex(msg)}|${hex(sig)}|1`);
  if (i % 4 === 0) lines.push(`ED|${hex(pub)}|${hex(msg)}|${hex(flip(sig, i))}|0`);
  if (i % 4 === 1) lines.push(`ED|${hex(pub)}|${hex(flip(msg.length ? msg : Buffer.alloc(1), i))}|${hex(sig)}|0`);
  if (i % 4 === 2) lines.push(`ED|${hex(flip(pub, i))}|${hex(msg)}|${hex(sig)}|0`);
  if (i % 4 === 3) { const s = Buffer.from(sig); s[63] |= 0xf0; lines.push(`ED|${hex(pub)}|${hex(msg)}|${hex(s)}|0`); } // S out of range
}

// BIP340 Schnorr
for (let i = 0; i < 40; i++) {
  const sk = schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(sk), msg = randomBytes(32), sig = schnorr.sign(msg, sk);
  lines.push(`SCH|${hex(pub)}|${hex(msg)}|${hex(sig)}|1`);
  lines.push(`SCH|${hex(pub)}|${hex(msg)}|${hex(flip(sig, i * 3))}|0`);
  if (i % 3 === 0) lines.push(`SCH|${hex(pub)}|${hex(flip(msg, i))}|${hex(sig)}|0`);
}

// Nostr events with awkward content (the id must be recomputed byte for byte)
const awkward = ['', 'plain', 'quote " backslash \\ slash / done', 'line\nbreak\ttab\rcr\bbs\ffeed', 'ctrl \u0001\u001f del \u007f',
  'accents áéí ñ 中文 😀', '{"v":1,"event":"x","zone":{"lat_min_udeg":1}}', String.fromCodePoint(0x2028) + ' and ' + String.fromCodePoint(0x2029)];
for (const [i, content] of awkward.entries()) {
  const tags = [['d', 'sadaka-open:ev' + i], ['t', 'sadaka-open'], ['t', 'sadaka-event-ev' + i], ['x', 'a"b\\c\nd']];
  const ev = finalizeEvent({ kind: KIND, created_at: 1_800_000_000 + i, tags, content }, generateSecretKey());
  const enc = (e) => [e.id, e.pubkey, e.created_at, e.kind, e.tags.map((t) => t.map(b64).join(',')).join(';'), b64(e.content), e.sig].join('|');
  lines.push(`EV|${enc(ev)}|1`);
  lines.push(`EV|${enc({ ...ev, content: ev.content + ' ' })}|0`);
  lines.push(`EV|${enc({ ...ev, created_at: ev.created_at + 1 })}|0`);
}

// BIP340 signing: same key, message and auxiliary randomness must give the same signature
for (let i = 0; i < 25; i++) {
  const sk = schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey();
  const msg = randomBytes(32), aux = randomBytes(32);
  lines.push(`SIGN|${hex(sk)}|${hex(msg)}|${hex(aux)}|${hex(schnorr.sign(msg, sk, aux))}|${hex(schnorr.getPublicKey(sk))}`);
}

// v6 gestures: the donor-side derivation and "is it held" rule
for (let i = 0; i < 300; i++) {
  const block = randomBytes(32).toString('hex'), pub = randomBytes(91);
  const g = deriveGestures(block, pub, 6);
  lines.push(`GEST|${block}|${hex(pub)}|${g.join(',')}|${g.diags.join(',')}`);
}
const NAMES6 = ['IZQUIERDA', 'DERECHA', 'DE PIE', 'TECHO', 'SUELO'];
for (let i = 0; i < 2000; i++) {
  // on the sphere of gravity, plus some inside and outside it (a moving hand)
  const v = [0, 0, 0].map(() => Math.random() * 2 - 1), n = Math.hypot(...v) || 1, r = i % 3 === 0 ? 9.81 : Math.random() * 14;
  const [x, y, z] = v.map((c) => Math.fround((c / n) * r));
  lines.push(`HOLD|${x}|${y}|${z}|${NAMES6.map((name) => (holds6(name, x, y, z) ? 1 : 0)).join('')}`);
}

// Payout addresses: the donor's rule decides, the app must agree on every one of these.
// (The app lower-cases and trims first; so does this.)
{
  const cp = (...c) => String.fromCodePoint(...c);
  const fixed = ['ana@getalby.com', 'a.b+c_d-e@sub.domain.org', 'upmostecho174@walletofsatoshi.com', 'Ana@GetAlby.com', '  ana@getalby.com  ', 'x@a.co',
    'ana@localhost', 'ana@127.0.0.1', 'ana@evil.com:8080', 'ana@evil.com/x', 'a@b@c.com', '../x@evil.com', 'ana@evil.com?x=1', 'ana@-bad.com', 'ana@bad-.com', '@evil.com', 'ana@evil.c',
    'ana@', 'ana', '', '@', 'ana @getalby.com', 'ana@get alby.com', 'ana@getalby..com', 'ana@.com', 'ana@getalby.com.', 'a'.repeat(64) + '@x.org', 'a'.repeat(65) + '@x.org',
    'ana@' + 'a'.repeat(63) + '.org', 'ana@' + 'a'.repeat(64) + '.org', 'ana@x.' + 'a'.repeat(63), 'ana@x.' + 'a'.repeat(64), 'ana@' + 'a.'.repeat(125) + 'org', 'ana@' + 'a.'.repeat(126) + 'org',
    'lno1qpzry9x8gf2tvdw0s3jn54khce6mua7lqpzry9x8gf2tvdw0s3jn54khce6mua7l', 'an' + cp(0xe1) + '@getalby.com', 'ana@getalby.c' + cp(0xf3) + 'm', 'ana@getalby.com' + cp(0x0a), 'ana' + cp(0x200b) + '@getalby.com', 'ana@xn--bcher-kva.example', 'ana@1.2.3.4', 'ana@a.b1'];
  const pool = 'abz019._+-@ /:?#' + cp(0xe9);
  const random = Array.from({ length: 400 }, () => Array.from({ length: 3 + Math.floor(Math.random() * 20) }, () => pool[Math.floor(Math.random() * pool.length)]).join(''));
  const plausible = Array.from({ length: 200 }, (_, i) => `u${i}${'._+-'[i % 4]}x@${'ab-c'.slice(0, 1 + (i % 4))}${i % 7 === 0 ? '-' : ''}.${['com', 'org', 'io', 'c', 'co.uk', 'x1'][i % 6]}`);
  // Trimmed the way the app does it (Java's trim: characters up to the space), then the donor's rule.
  const appTrim = (s) => s.replace(new RegExp('^[\\x00-\\x20]+|[\\x00-\\x20]+$', 'g'), '');
  for (const a of [...fixed, ...random, ...plausible]) lines.push(`LNADDR|${b64(a)}|${isLightningAddress(appTrim(a).toLowerCase()) ? 1 : 0}`);

  // La cabecera de bloque (registro v8, M5): el objetivo que codifica `bits` y la
  // comprobación completa. La app lo hace en Java y el donante en JavaScript, y aquí
  // se comparan: una diferencia entre las dos es un registro que una acepta y la otra
  // rechaza, o al revés.
  const bitsCasos = [
    0x1701f0a3, // el bloque 978922, medido el 5-dic-2026
    0x1d00ffff, // el génesis
    0x170ec1ff, 0x1a01b7bd, 0x04123456, 0x03123456, 0x02123456, 0x01123456,
    0x20ffffff, 0x21010000, // exponentes en el borde
    0x00000000, 0x1700ffff, 0x17800000, 0x18000000, // casos inválidos o raros
  ];
  for (let i = 0; i < 48; i += 1) {
    bitsCasos.push(((17 + (i % 14)) << 24) | ((randomBytes(3).readUIntBE(0, 3)) & 0x007fffff));
  }
  for (const bits of bitsCasos) {
    const t = objetivoDesdeBits(bits >>> 0);
    lines.push(`BITS|${(bits >>> 0).toString(16).padStart(8, '0')}|${t === null ? '-' : t.toString(16).padStart(64, '0')}`);
  }
  // El suelo de trabajo va ANTES de las cabeceras: Java lo lee de este vector, y si
  // llegase después, las comprobaciones de cabecera se harían sin suelo (y pasarían
  // cabeceras de dificultad de 2009). Lo cazó el propio cross-check.
  // La regla de la hora (auditoría, B3): el grupo que coincide tiene que venir de operadores
  // distintos. Está implementada dos veces —en Java para la app y aquí para el donante— y estos
  // vectores las comparan: una diferencia es un reto que una acepta y la otra rechaza.
  const casosHora = [
    [['a:uno.com:100:1'], ''],
    [['a:uno.com:100:1', 'b:dos.com:100:1'], '100,100'],
    [['a:uno.com:100:1', 'b:uno.com:100:1'], ''],                        // mismo operador
    [['a:uno.com:100:1', 'b:uno.com:100:1', 'c:dos.com:100:1'], '100,100,100'],
    [['a:uno.com:100:1', 'b:uno.com:100:1', 'c:dos.com:500:1'], ''],     // el segundo operador discrepa
    [['a:uno.com:100:1', 'b:dos.com:101:1', 'c:tres.com:500:1'], '100,101'],
    [['a:uno.com:100:1', 'b:dos.com:300:1'], ''],
    [['a:uno.com:100:1', 'b:dos.com:101:1', 'c:tres.com:300:1', 'd:cuatro.com:301:1'], ''], // grupos rivales
    [['a:uno.com:100:5', 'b:dos.com:108:5', 'c:tres.com:116:5'], ''],    // cadena, no acuerdo
    [['a:uno.com:100:5', 'b:dos.com:108:5', 'c:tres.com:104:1'], '100,108,104'],
    [['a::100:1', 'b:dos.com:100:1'], ''],                               // sin operador conocido
    [['a:uno.com:100:1', 'a:uno.com:100:1'], ''],                        // el mismo servidor dos veces
    // Tres servidores de un mismo dueño NO tapan a dos operadores que sí coinciden: lo que cuenta
    // es cuántos operadores están de acuerdo, no cuántas respuestas. Antes esto daba vacío.
    [['a1:uno.com:100:5', 'a2:uno.com:100:5', 'a3:uno.com:100:5', 'b:dos.com:130:5', 'c:tres.com:131:5'], '130,131'],
    // Y a igualdad de operadores gana el grupo con más respuestas, que es el mismo instante
    // sostenido por más servidores, no un instante distinto.
    [['a:uno.com:100:5', 'b:dos.com:100:5', 'c:dos.com:101:1'], '100,100,101'],
  ];
  for (const [entrada, _esperado] of casosHora) {
    const times = entrada.map((x) => {
      const [server, operador, mid, radi] = x.split(':');
      return { server, operador: operador || null, mid: Number(mid), radi: Number(radi) };
    });
    const salida = agreeingTimes(times).map((t) => t.mid).join(',');
    lines.push(`TIMERULE|${entrada.join(',')}|${salida}`);
  }
  lines.push(`MINOPER|${MIN_TIME_OPERATORS}`);
  lines.push(`MAXTARGET|${MAX_BLOCK_TARGET_HEX}`);
  // Cabeceras completas: la real, el génesis, y la real con un byte cambiado.
  const real = '00a00220321e4d05777fed5cb281b705908a9d2a60065411709c00000000000000000000aef5f840c9b6a2ff09eb4aab32b2b4aede7e7af8078daf356e41d45afc44f73df964146ba3f001171ee6255b';
  const genesis = '0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c';
  const tocada = real.slice(0, 158) + (real.slice(158) === 'ff' ? '00' : 'ff');
  for (const hex of [real, genesis, tocada]) {
    const hash = hashDeCabecera(Buffer.from(hex, 'hex'));
    const r = comprobarCabecera(hex, hash, { objetivoMaximo: BigInt('0x' + MAX_BLOCK_TARGET_HEX) });
    lines.push(`HEADER|${hex}|${hash}|${r.ok ? 1 : 0}`);
    // Y con un hash que no es el suyo: siempre debe fallar.
    lines.push(`HEADER|${hex}|${'0'.repeat(63)}1|0`);
  }
}

// Real Roughtime answers, judged by the donor-side verifier
for (const dir of process.argv.slice(2)) {
  if (!existsSync(join(dir, 'transcript.json'))) continue;
  const t = JSON.parse(readFileSync(join(dir, 'transcript.json'), 'utf8'));
  const post = JSON.parse(readFileSync(join(dir, 'rt_post.json'), 'utf8'));
  for (const e of [...(t.rt_pre || []), ...post]) {
    if (!e.response) continue;
    const r = verifyRtEntry(e);
    lines.push(`RT|${e.server}|${e.pubkey}|${e.request}|${e.response}|${r.ok ? r.mid + ',' + r.radi : 'null'}`);
    const resp = Buffer.from(e.response, 'base64');
    for (const k of [40, resp.length - 70, resp.length - 3]) {
      const bad = { ...e, response: flip(resp, k).toString('base64') };
      const rb = verifyRtEntry(bad);
      lines.push(`RT|${e.server}|${e.pubkey}|${e.request}|${bad.response}|${rb.ok ? rb.mid + ',' + rb.radi : 'null'}`);
    }
  }
}
console.log(lines.join('\n'));
