// A minimal OpenTimestamps "stamp", with no dependencies.
//
// It asks public calendar servers to commit to a SHA-256 digest and writes the standard
// `.ots` proof file. The proof starts as "pending"; a few hours later any OpenTimestamps
// client completes and verifies it against Bitcoin (`ots upgrade`, `ots verify`).
//
// Why our own: the JavaScript OpenTimestamps library drags in a large tree of abandoned
// packages. Stamping only needs one HTTP request per calendar and ~60 lines of format.
//
// What a calendar learns: nothing about the file. The digest is mixed with a random nonce
// before it is sent, as the official clients do.
import { createHash, randomBytes } from 'node:crypto';

export const DEFAULT_CALENDARS = [
  'https://a.pool.opentimestamps.org',
  'https://b.pool.opentimestamps.org',
  'https://a.pool.eternitywall.com',
  'https://ots.btc.catallaxy.com',
];

const HEADER = Buffer.concat([Buffer.from('\x00OpenTimestamps\x00\x00Proof\x00', 'latin1'), Buffer.from('bf89e2e884e89294', 'hex')]);
const VERSION = 0x01, OP_SHA256 = 0x08, OP_APPEND = 0xf0, OP_PREPEND = 0xf1, FORK = 0xff, ATTESTATION = 0x00;
const UNARY_OPS = new Set([0x02, 0x03, 0x08, 0x67, 0xf2, 0xf3]); // sha1, ripemd160, sha256, keccak256, reverse, hexlify
const MAX_RESPONSE = 10_000, MAX_OP_ARG = 4096, MAX_ATTESTATION = 8192, MAX_DEPTH = 256;

const varuint = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };

/**
 * Checks that `buf` is exactly one well-formed serialized timestamp (operations ending in
 * attestations). Throws otherwise. Returns how many attestations it carries and where its last
 * top-level branch starts (needed to join several answers into one proof). A calendar's
 * answer goes into the proof file as it comes, so it must not be able to corrupt the file.
 */
export function checkTimestampBytes(buf) {
  let pos = 0, attestations = 0, lastBranch = 0;
  const byte = () => { if (pos >= buf.length) throw new Error('truncated'); return buf[pos++]; };
  const readVaruint = () => { let v = 0, shift = 0; for (;;) { const b = byte(); v += (b & 0x7f) * 2 ** shift; if (!(b & 0x80)) return v; shift += 7; if (shift > 28) throw new Error('number too long'); } };
  const skip = (n, max) => { if (n > max) throw new Error('field too long'); if (pos + n > buf.length) throw new Error('truncated'); pos += n; };
  const item = (tag, depth) => {
    if (tag === ATTESTATION) { skip(8, 8); skip(readVaruint(), MAX_ATTESTATION); attestations++; return; }
    if (tag === OP_APPEND || tag === OP_PREPEND) { const n = readVaruint(); if (n === 0) throw new Error('empty operand'); skip(n, MAX_OP_ARG); }
    else if (!UNARY_OPS.has(tag)) throw new Error('unknown operation 0x' + tag.toString(16));
    timestamp(depth + 1);
  };
  const timestamp = (depth) => {
    if (depth > MAX_DEPTH) throw new Error('too deep');
    let tag = byte();
    while (tag === FORK) { item(byte(), depth); tag = byte(); }
    if (depth === 0) lastBranch = pos - 1;
    item(tag, depth);
  };
  timestamp(0);
  if (pos !== buf.length) throw new Error('trailing bytes');
  if (attestations === 0) throw new Error('no attestation');
  return { attestations, lastBranch };
}

async function askCalendar(url, digest, timeoutMs) {
  const res = await fetch(url.replace(/\/+$/, '') + '/digest', {
    method: 'POST', body: digest, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/vnd.opentimestamps.v1', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'sadaka-ots-stamp' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // Read with a hard cap: a calendar must not be able to hand us an endless answer.
  const chunks = []; let size = 0;
  for await (const chunk of res.body) { size += chunk.length; if (size > MAX_RESPONSE) throw new Error('answer too large'); chunks.push(chunk); }
  const buf = Buffer.concat(chunks);
  return { buf, lastBranch: checkTimestampBytes(buf).lastBranch };
}

/**
 * Stamps a SHA-256 digest (Buffer of 32 bytes). Returns { ots, calendars, failed }:
 * `ots` is the content of the .ots file; `calendars` the ones that took it. Throws unless
 * at least `min` calendars answer (2 by default: no single calendar is relied upon).
 */
export async function stampDigest(sha256Digest, { calendars = DEFAULT_CALENDARS, min = Math.min(2, calendars.length), timeoutMs = 20_000 } = {}) {
  if (!Buffer.isBuffer(sha256Digest) || sha256Digest.length !== 32) throw new Error('a SHA-256 digest (32 bytes) is expected');
  const nonce = randomBytes(16);
  const sent = createHash('sha256').update(sha256Digest).update(nonce).digest(); // what the calendars see
  const settled = await Promise.allSettled(calendars.map((c) => askCalendar(c, sent, timeoutMs)));
  const ok = [], failed = [];
  settled.forEach((r, i) => (r.status === 'fulfilled' ? ok.push({ url: calendars[i], ...r.value }) : failed.push({ url: calendars[i], error: r.reason?.message || String(r.reason) })));
  if (ok.length < Math.max(1, min)) throw new Error(`only ${ok.length} of ${calendars.length} calendars answered (${failed.map((f) => `${f.url}: ${f.error}`).join('; ')})`);
  // digest → append(nonce) → sha256 → the branches of every calendar. In the format, every
  // branch but the very last one is preceded by FORK; an answer's own last branch gets its
  // FORK here when another calendar's answer follows.
  const branches = ok.map((c, i) => (i < ok.length - 1 ? Buffer.concat([c.buf.subarray(0, c.lastBranch), Buffer.from([FORK]), c.buf.subarray(c.lastBranch)]) : c.buf));
  const ots = Buffer.concat([HEADER, Buffer.from([VERSION, OP_SHA256]), sha256Digest,
    Buffer.from([OP_APPEND]), varuint(nonce.length), nonce, Buffer.from([OP_SHA256]), ...branches]);
  return { ots, calendars: ok.map((c) => c.url), failed };
}

export const stampBytes = (bytes, opts) => stampDigest(createHash('sha256').update(bytes).digest(), opts);
