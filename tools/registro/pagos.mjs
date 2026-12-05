// Donor payments v1 — DIRECT PROMISE, non-custodial.
// The donor pays total÷N to each verified person from THEIR OWN wallet over NWC
// (Nostr Wallet Connect, NIP-47). Sadaka/this tool NEVER touches funds:
// it only asks the donor's wallet to pay. If the donor does not execute,
// nothing moves (trivial refund). Prototype: test on signet / small
// amounts. k-of-n / binding locks = future north star (adaptor-sig/DLC), not this.
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import { newPool } from './nostr-pool.mjs';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import { encrypt, decrypt } from 'nostr-tools/nip04';

// Equal integer split. Returns what each one gets and what is left over
// (the remainder is not distributed in v1; it stays unassigned — the donor will see it).
export function repartir(totalSats, n) {
  if (!Number.isInteger(totalSats) || totalSats < 0) throw new Error('invalid total');
  if (!Number.isInteger(n) || n <= 0) throw new Error('invalid N');
  const porCabeza = Math.floor(totalSats / n);
  return { porCabeza, sobra: totalSats - porCabeza * n };
}

// ---------- BOLT11: read the amount an invoice asks for ----------
// The invoice comes from the RECIPIENT's server. The wallet pays whatever the invoice
// says, so the amount must be checked here: otherwise one recipient could hand back an
// invoice for the donor's whole budget. No dependencies: bech32 checksum + the amount in
// the human-readable part (BOLT #11).
const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}
// Checks the bech32 envelope of an invoice. Returns its human-readable part and its data
// (5-bit groups, checksum removed).
function decodeInvoice(invoice) {
  if (typeof invoice !== 'string' || invoice.length < 20 || invoice.length > 8192) throw new Error('invoice: bad length');
  if (invoice !== invoice.toLowerCase() && invoice !== invoice.toUpperCase()) throw new Error('invoice: mixed case');
  const s = invoice.toLowerCase();
  const pos = s.lastIndexOf('1');
  if (pos < 4 || s.length - pos - 1 < 6) throw new Error('invoice: not bech32');
  const hrp = s.slice(0, pos);
  const data = [];
  for (const ch of s.slice(pos + 1)) { const d = BECH32.indexOf(ch); if (d < 0) throw new Error('invoice: bad character'); data.push(d); }
  const expanded = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  if (bech32Polymod([...expanded, ...data]) !== 1) throw new Error('invoice: bad checksum');
  return { hrp, data: data.slice(0, -6) };
}

/**
 * What a BOLT11 invoice says about itself (each hex, or null if absent):
 *  - paymentHash ('p'): whoever pays learns its preimage, which is the proof of payment;
 *  - descriptionHash ('h'): the hash of what it is for (LNURL-pay: the server's metadata);
 *  - description ('d'): a plain text purpose, used instead of the hash by many wallets
 *    (Wallet of Satoshi among them). BOLT11 allows one of 'd' or 'h', not both.
 * Layout (BOLT #11): timestamp (7 groups), tagged fields (type, 2 groups of length, data),
 * signature (104 groups). A 'p' or 'h' of the wrong length is skipped, as the standard says;
 * a repeated hash field is ambiguous and rejected.
 */
export function invoiceHashes(invoice) {
  const { data } = decodeInvoice(invoice);
  if (data.length < 7 + 104) throw new Error('invoice: too short');
  const end = data.length - 104;
  const out = { paymentHash: null, descriptionHash: null, description: null };
  const bytesOf = (groups) => { // 5-bit groups -> bytes (the trailing padding bits are dropped)
    const bytes = []; let acc = 0, bits = 0;
    for (const g of groups) { acc = (acc << 5) | g; bits += 5; if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); acc &= (1 << bits) - 1; } }
    return Buffer.from(bytes);
  };
  for (let i = 7; i < end;) {
    if (i + 3 > end) throw new Error('invoice: truncated field');
    const type = data[i], len = data[i + 1] * 32 + data[i + 2];
    if (i + 3 + len > end) throw new Error('invoice: truncated field');
    const groups = data.slice(i + 3, i + 3 + len);
    if ((type === 1 || type === 23) && len === 52) {
      const key = type === 1 ? 'paymentHash' : 'descriptionHash';
      if (out[key] !== null) throw new Error('invoice: repeated hash field');
      out[key] = bytesOf(groups).subarray(0, 32).toString('hex');
    } else if (type === 13 && out.description === null) out.description = bytesOf(groups).toString('utf8');
    i += 3 + len;
  }
  return out;
}

/** Amount of a BOLT11 invoice in millisatoshis (BigInt). Throws if the invoice is malformed or carries no amount. */
export function invoiceAmountMsat(invoice) {
  const { hrp } = decodeInvoice(invoice);
  const m = /^ln(?:bcrt|bc|tbs|tb)(?:([1-9]\d*)([munp])?)?$/.exec(hrp);
  if (!m) throw new Error('invoice: unknown prefix or amount');
  if (!m[1]) throw new Error('invoice without amount');
  const n = BigInt(m[1]);
  switch (m[2]) {
    case undefined: return n * 100_000_000_000n; // whole bitcoin
    case 'm': return n * 100_000_000n;
    case 'u': return n * 100_000n;
    case 'n': return n * 100n;
    default: // 'p': tenths of a millisatoshi
      if (n % 10n !== 0n) throw new Error('invoice: sub-millisatoshi amount');
      return n / 10n;
  }
}

// A Lightning address is user@domain and nothing else: no port, path, query or IP. The
// string comes from a public record, so it must not be able to aim a request anywhere else.
const LN_ADDRESS = /^[a-z0-9._+-]{1,64}@(?=[a-z0-9.-]{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HOSTNAME = /^(?=[a-z0-9.-]{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const BOLT12_OFFER = /^lno1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,2000}$/;
export const isLightningAddress = (s) => typeof s === 'string' && LN_ADDRESS.test(s.toLowerCase());
export const isBolt12Offer = (s) => typeof s === 'string' && (s === s.toLowerCase() || s === s.toUpperCase()) && BOLT12_OFFER.test(s.toLowerCase());
/** What a record may carry as payout address in v1. Anything else is not payable and must not count as a recipient. */
export const isPayoutAddress = (s) => isLightningAddress(s) || isBolt12Offer(s);

// ---------- requests to the recipient's payment server ----------
// That server belongs to the recipient, i.e. to a stranger. It must not be able to:
//  - aim the donor's computer at its own network (redirects, or a name that resolves to a
//    private address), nor
//  - hand back an endless answer.
const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) PRIVATE.addSubnet(net, bits, 'ipv4');
// IPv6: unspecified/loopback and the old "IPv4-compatible" block, unique-local, link-local, multicast, and
// every block that carries an IPv4 address inside (NAT64, 6to4, Teredo): those could lead to a private IPv4.
for (const [net, bits] of [['::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16], ['2001::', 32], ['2001:db8::', 32]]) PRIVATE.addSubnet(net, bits, 'ipv6');
/** True for loopback, private, link-local, multicast and other non-public addresses (IPv4-mapped IPv6 included). */
export function isPrivateAddress(ip) {
  if (typeof ip !== 'string') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return PRIVATE.check(mapped[1], 'ipv4');
  const family = isIP(ip);
  if (family === 4) return PRIVATE.check(ip, 'ipv4');
  if (family === 6) return PRIVATE.check(ip, 'ipv6') || /^::ffff:/i.test(ip);
  return true; // not an address at all
}
const resolveAll = (hostname) => lookup(hostname, { all: true });
/**
 * The name lookup OF THE CONNECTION ITSELF. Checking the name first and connecting afterwards
 * would be two lookups, and the recipient's DNS could answer a public address to the first and
 * a private one to the second ("DNS rebinding"). Here there is one lookup: its answers are
 * checked, and the socket connects to exactly those addresses or not at all.
 * (`resolve` and `isBlocked` can be replaced only by the tests.)
 */
export function guardedLookup(resolve = resolveAll, isBlocked = isPrivateAddress) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    Promise.resolve().then(() => resolve(hostname)).then((addrs) => {
      const list = Array.isArray(addrs) ? addrs : [];
      if (!list.length || list.some((a) => !a || typeof a.address !== 'string' || isBlocked(a.address))) throw new Error('the payment server resolves to a private address');
      return list.map((a) => ({ address: a.address, family: a.family || isIP(a.address) }));
    }).then((out) => { if (options && options.all) cb(null, out); else cb(null, out[0].address, out[0].family); }, (e) => cb(e));
  };
}
const MAX_JSON_BYTES = 64 * 1024;
const decoders = { gzip: gunzipSync, 'x-gzip': gunzipSync, deflate: inflateSync, br: brotliDecompressSync };
/**
 * One GET of a JSON document from a stranger's server: https only, no redirects, a size cap, a
 * deadline for the whole exchange, and the connection bound to the checked addresses.
 * `test` replaces the transport, the port, the resolver and the address check; only for tests.
 */
export function requestJson(url, test = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return Promise.reject(new Error('only plain https addresses are requested'));
  if (!HOSTNAME.test(u.hostname)) return Promise.reject(new Error('the payment server is not a plain domain name'));
  return new Promise((ok, fail) => {
    const req = (test.transport || https).request({
      host: u.hostname, servername: u.hostname, port: test.port || 443, path: u.pathname + u.search, method: 'GET',
      headers: { accept: 'application/json', 'accept-encoding': 'identity', 'user-agent': 'node', host: u.hostname },
      agent: false, // a fresh connection each time: nothing reuses a socket opened under other rules
      lookup: guardedLookup(test.resolve, test.isBlocked),
      signal: AbortSignal.timeout(test.timeoutMs || 15_000),
    }, (res) => {
      const stop = (msg) => { res.destroy(); fail(new Error(msg)); };
      if (res.statusCode >= 300 && res.statusCode < 400) return stop('the payment server answered with a redirect, which is not followed');
      if (res.statusCode !== 200) return stop(`HTTP ${res.statusCode}`);
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_JSON_BYTES) stop('answer too large'); else chunks.push(c); });
      res.on('error', (e) => fail(e));
      res.on('end', () => {
        try {
          let raw = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || 'identity').toLowerCase();
          if (enc !== 'identity') {
            if (!Object.hasOwn(decoders, enc)) throw new Error('answer in an unknown encoding');
            raw = decoders[enc](raw, { maxOutputLength: MAX_JSON_BYTES }); // a small answer must not unpack into a huge one
          }
          const doc = JSON.parse(raw.toString('utf8'));
          if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('unexpected answer');
          ok(doc);
        } catch (e) { fail(e?.code === 'ERR_BUFFER_TOO_LARGE' ? new Error('answer too large') : e); }
      });
    });
    req.on('error', (e) => fail(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? new Error('the payment server did not answer in time') : e));
    req.end();
  });
}
// Resolves a payout address to a bolt11 invoice for exactly `msats`.
// v1: Lightning address (user@domain, via LNURL-pay). bolt12 (lno...) is passed
// as is to the wallet (support depends on the wallet). A fixed bolt11 does not fit
// total÷N (fixed amount) → it is rejected.
export async function resolverCobro(cobro, msats, test = undefined) { // `test`: see requestJson; only for tests
  if (typeof cobro !== 'string') throw new Error('malformed payout address');
  cobro = cobro.trim();
  if (!Number.isSafeInteger(msats) || msats <= 0) throw new Error('invalid amount');
  if (cobro.includes('@')) {
    if (!isLightningAddress(cobro)) throw new Error('malformed Lightning address');
    const [user, dominio] = cobro.toLowerCase().split('@');
    const getJson = (url) => requestJson(url, test);
    const meta = await getJson(`https://${dominio}/.well-known/lnurlp/${user}`);
    if (meta.tag !== 'payRequest') throw new Error('not LNURL-pay');
    if (typeof meta.metadata !== 'string' || meta.metadata.length > 16_384) throw new Error('the payment server sent no description of the payment');
    if (!(msats >= Number(meta.minSendable) && msats <= Number(meta.maxSendable))) throw new Error(`amount out of range (${String(meta.minSendable).slice(0, 24)}-${String(meta.maxSendable).slice(0, 24)} msat)`);
    if (typeof meta.callback !== 'string' || meta.callback.length > 2048) throw new Error('malformed callback');
    const cb = new URL(meta.callback);
    if (cb.protocol !== 'https:') throw new Error('the callback is not https');
    cb.searchParams.set('amount', String(msats));
    const inv = await getJson(cb);
    if (typeof inv.pr !== 'string') throw new Error('the server returned no invoice');
    const asked = invoiceAmountMsat(inv.pr);
    if (asked !== BigInt(msats)) throw new Error(`the invoice asks for ${asked} msat, not the ${msats} msat of the split`);
    // The invoice must carry a payment hash: its preimage is the proof of payment, checked after
    // paying (nwcPagar). If it also carries a description hash (LNURL-pay, LUD-06), that hash must
    // be the one of THIS address's metadata, which ties the invoice to the request. Many real
    // wallets (Wallet of Satoshi among them) instead put a plain text description, which BOLT11
    // allows: there is no hash to check then, and the amount plus the proof of payment still bind
    // the invoice. Either way the ultimate destination rests on the recipient's provider (PAYMENT.md).
    const { paymentHash, descriptionHash } = invoiceHashes(inv.pr);
    if (!paymentHash) throw new Error('the invoice carries no payment hash (nothing would prove the payment)');
    if (descriptionHash !== null && descriptionHash !== createHash('sha256').update(meta.metadata, 'utf8').digest('hex')) throw new Error("the invoice carries a description hash that is not this Lightning address's");
    return { bolt11: inv.pr };
  }
  if (isBolt12Offer(cobro)) return { bolt12: cobro.toLowerCase() }; // offer: the wallet pays it
  throw new Error('payout not supported in v1 (use a Lightning address or a BOLT12 offer)');
}

// Parses an NWC string: nostr+walletconnect://<pubkey>?relay=<wss>&secret=<hex>
function parseNwc(uri) {
  const u = new URL(uri.replace('nostr+walletconnect://', 'https://'));
  const walletPub = u.host;
  const relay = u.searchParams.get('relay');
  const secret = u.searchParams.get('secret');
  if (!walletPub || !relay || !secret) throw new Error('incomplete NWC string');
  return { walletPub, relay, secret };
}

// Pays an invoice over NWC from the donor's wallet. Returns {preimage}.
export async function nwcPagar(nwcUri, { bolt11, bolt12, amountMsats }, { timeoutMs = 60000 } = {}) {
  // Last line of defence, right before the wallet is asked to pay: the invoice must be for
  // exactly the agreed amount.
  if (bolt11 && invoiceAmountMsat(bolt11) !== BigInt(amountMsats)) throw new Error('the invoice amount is not the amount of the split');
  const params = bolt11 ? { invoice: bolt11 } : { invoice: bolt12, amount: amountMsats };
  const res = await nwcRequest(nwcUri, 'pay_invoice', params, { timeoutMs });
  if (res.error) throw new Error(res.error.message || JSON.stringify(res.error));
  return checkPaymentProof(res, bolt11);
}

/**
 * Asks the donor's OWN wallet what became of a payment, by the payment hash of the invoice it
 * was sent to (NIP-47 `lookup_invoice`). This exists for the case that actually happens: the
 * wallet is asked to pay, never answers, and the donor is left not knowing whether the money
 * went out. Repeating the payment is not an option (it could pay twice) and neither is writing
 * it off, so the only honest way out is to ask the wallet afterwards.
 *
 * It can only ever turn "unknown" into "settled", and only against a proof: the preimage of
 * this invoice's payment hash. Everything else — pending, failed, not found, a wallet that does
 * not support the method, a "settled" with no preimage — comes back as something for the donor
 * to read, never as permission to pay again. The reason is that "not found" means two opposite
 * things depending on the wallet (it never sent it, or it does not index outgoing payments), and
 * acting on the wrong one pays a person twice.
 *
 * Returns { state, why?, preimage?, raw } with state one of:
 *   'settled'  the money went out, proven by the preimage
 *   'pending'  still in flight: still unknown, and nothing may be done about it yet
 *   'failed'   the wallet says it failed. Reported, NOT acted upon
 *   'unknown'  the question could not be answered (see `why`)
 */
export async function nwcConsultar(nwcUri, { bolt11 }, { timeoutMs = 30_000 } = {}) {
  const { paymentHash } = invoiceHashes(bolt11 || '');
  if (!paymentHash) return { state: 'unknown', why: 'the invoice carries no payment hash, so there is nothing to ask about', raw: null };
  let res;
  try {
    res = await nwcRequest(nwcUri, 'lookup_invoice', { payment_hash: paymentHash }, { timeoutMs });
  } catch (e) {
    return { state: 'unknown', why: 'the wallet could not be asked (' + e.message + ')', raw: null };
  }
  return readLookup(res, bolt11);
}

/** Reads a `lookup_invoice` answer. Exported so it can be tested without a wallet. */
export function readLookup(res, bolt11) {
  const out = (state, why) => ({ state, why, raw: res });
  if (!res || typeof res !== 'object') return out('unknown', 'the wallet answered nothing readable');
  if (res.error) {
    const code = String(res.error.code || '');
    // NOT_FOUND is NOT "it never happened": plenty of wallets simply do not keep outgoing
    // payments where this method looks. Treating it as a failure is how a person gets paid twice.
    if (code === 'NOT_FOUND') return out('unknown', 'the wallet does not find this payment, which does not mean it never sent it (many wallets do not index outgoing payments)');
    if (code === 'NOT_IMPLEMENTED' || code === 'UNSUPPORTED_METHOD') return out('unknown', 'this wallet cannot be asked about past payments (it does not support lookup_invoice)');
    return out('unknown', 'the wallet answered an error: ' + (res.error.message || code || 'no reason given'));
  }
  if (res.result_type !== undefined && res.result_type !== 'lookup_invoice') return out('unknown', 'the wallet answered something that is not the result of a lookup');
  const r = res.result;
  if (!r || typeof r !== 'object') return out('unknown', 'the wallet answered a lookup with no result');
  const state = typeof r.state === 'string' ? r.state.toLowerCase() : null;
  if (state === 'pending' || (state === null && !r.settled_at && !r.preimage)) return out('pending', 'the payment is still on its way: nothing can be concluded, and nothing may be repeated');
  if (state === 'failed' || state === 'expired') return out('failed', 'the wallet says this payment failed. Check it yourself; only then repeat with --reintentar-dudosos');
  // Settled, by `state` or by the older `settled_at`. It still has to prove it.
  const preimage = typeof r.preimage === 'string' ? r.preimage : null;
  if (!preimage || !/^[0-9a-fA-F]{64}$/.test(preimage)) return out('unknown', 'the wallet says this payment went through but gives no proof of it (no preimage)');
  const { paymentHash } = invoiceHashes(bolt11);
  if (!paymentHash || createHash('sha256').update(Buffer.from(preimage, 'hex')).digest('hex') !== paymentHash) {
    return out('unknown', 'the proof the wallet returned is not the one of this invoice');
  }
  return { state: 'settled', why: null, preimage, raw: res };
}

// The one place that talks to an NWC wallet: a request, and the wallet's answer to it.
async function nwcRequest(nwcUri, method, params, { timeoutMs }) {
  const { walletPub, relay, secret } = parseNwc(nwcUri);
  const sk = Buffer.from(secret, 'hex');
  getPublicKey(sk); // validates the key
  const content = await encrypt(sk, walletPub, JSON.stringify({ method, params }));
  const req = finalizeEvent({ kind: 23194, created_at: Math.floor(Date.now() / 1000), tags: [['p', walletPub]], content }, sk);
  const pool = newPool();
  try {
    const res = await new Promise((resolve, reject) => {
      // No answer is NOT a failure: the wallet may have paid and the reply got lost. The caller
      // must treat it as "unknown" and never retry blindly (error.uncertain).
      const t = setTimeout(() => { try { sub.close(); } catch {} reject(Object.assign(new Error('NWC timeout (is the wallet awake?)'), { uncertain: true })); }, timeoutMs);
      const sub = pool.subscribeMany([relay], { kinds: [23195], '#e': [req.id], authors: [walletPub] }, {
        onevent: async (e) => {
          clearTimeout(t); try { sub.close(); } catch {}
          // An answer that cannot be read says nothing about whether the payment went out.
          try { resolve(JSON.parse(await decrypt(sk, walletPub, e.content))); } catch (err) { reject(Object.assign(new Error('unreadable answer from the wallet: ' + err.message), { uncertain: true })); }
        },
      });
      // If the relay does not confirm it took the request, the wallet may or may not have seen it.
      Promise.any(pool.publish([relay], req)).catch((err) => {
        clearTimeout(t); try { sub.close(); } catch {}
        const why = err?.errors?.[0]?.message || err?.errors?.[0] || err?.message || String(err);
        reject(Object.assign(new Error('the wallet relay did not confirm the request (' + why + ')'), { uncertain: true }));
      });
    });
    // The answer is handed back as it came, errors included: what an error MEANS depends on what
    // was asked. "Not found" is a failure for a payment and merely unhelpful for a lookup.
    return res;
  } finally { pool.close([relay]); }
}

/**
 * The wallet said "paid": it must prove it. The proof of a Lightning payment is the preimage
 * of the invoice's payment hash, and only whoever was paid can reveal it. An answer without
 * it, or with one that is not this invoice's, is neither "paid" nor "failed": it is reported
 * as unknown (error.uncertain), so the donor checks the wallet and nothing is repeated blindly.
 */
export function checkPaymentProof(res, bolt11) {
  const doubt = (msg) => Object.assign(new Error(msg), { uncertain: true });
  if (!res || typeof res !== 'object' || (res.result_type !== undefined && res.result_type !== 'pay_invoice')) throw doubt('the wallet answered something that is not the result of a payment');
  const result = res.result;
  if (!bolt11) return result; // an offer: there is no invoice here to check the proof against
  const preimage = result && typeof result === 'object' ? result.preimage : null;
  if (typeof preimage !== 'string' || !/^[0-9a-fA-F]{64}$/.test(preimage)) throw doubt('the wallet answered without a proof of payment');
  const { paymentHash } = invoiceHashes(bolt11);
  if (!paymentHash || createHash('sha256').update(Buffer.from(preimage, 'hex')).digest('hex') !== paymentHash) throw doubt('the proof of payment the wallet returned is not the one of this invoice');
  return result; // { preimage, ... }
}

// For tests only: an invoice with a valid prefix (network + amount), the standard layout
// (timestamp, payment hash, optional description hash, a blank signature) and checksum. It can be
// read like a real one but nobody could pay it. Its payment hash is the hash of `preimage`.
export function testInvoice(hrp, mangle = false, { preimage = 'ab'.repeat(32), descriptionHash = null, description = null } = {}) {
  const groupsFrom = (bytes) => { // bytes -> 5-bit groups, zero-padded
    const out = []; let acc = 0, bits = 0;
    for (const byte of bytes) { acc = (acc << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; out.push((acc >> bits) & 31); acc &= (1 << bits) - 1; } }
    if (bits) out.push((acc << (5 - bits)) & 31);
    return out;
  };
  const field = (type, g) => [type, g.length >> 5, g.length & 31, ...g];
  const data = [1, 21, 12, 0, 0, 0, 0, // timestamp
    ...field(1, groupsFrom(createHash('sha256').update(Buffer.from(preimage, 'hex')).digest())),
    ...(descriptionHash ? field(23, groupsFrom(Buffer.from(descriptionHash, 'hex'))) : []),
    ...(description !== null ? field(13, groupsFrom(Buffer.from(description, 'utf8'))) : []),
    ...Array(104).fill(0)]; // signature
  const exp = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const pm = bech32Polymod([...exp, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const chk = [0, 1, 2, 3, 4, 5].map((i) => (pm >>> (5 * (5 - i))) & 31);
  if (mangle) chk[0] ^= 1;
  return hrp + '1' + [...data, ...chk].map((d) => BECH32[d]).join('');
}

// Self-test of the split (the only thing testable without network/wallet).
if (process.argv.includes('--selftest')) {
  const casos = [[100000, 7, 14285, 5], [100, 4, 25, 0], [10, 3, 3, 1], [0, 5, 0, 0]];
  for (const [tot, n, pc, so] of casos) {
    const r = repartir(tot, n);
    if (r.porCabeza !== pc || r.sobra !== so) { console.error(`FAIL repartir(${tot},${n}) = ${JSON.stringify(r)}, expected {${pc},${so}}`); process.exit(1); }
  }
  let err = 0; try { repartir(100, 0); } catch { err++; } try { repartir(-1, 3); } catch { err++; }
  if (err !== 2) { console.error('FAIL: it did not reject invalid inputs'); process.exit(1); }

  // Invoice amounts. Test invoices are built here (valid bech32, arbitrary payload).
  const mk = testInvoice;
  const amounts = [['lnbc2500u', 250_000_000n], ['lnbc20m', 2_000_000_000n], ['lnbc10n', 1000n], ['lnbc15000p', 1500n],
    ['lntbs100n', 10_000n], ['lnbc1', 100_000_000_000n], ['lnbcrt7u', 700_000n]];
  for (const [hrp, want] of amounts) {
    const got = invoiceAmountMsat(mk(hrp));
    if (got !== want) { console.error(`FAIL invoiceAmountMsat(${hrp}) = ${got}, expected ${want}`); process.exit(1); }
  }
  if (invoiceAmountMsat(mk('lnbc2500u').toUpperCase()) !== 250_000_000n) { console.error('FAIL: upper-case invoice'); process.exit(1); }
  const bad = [mk('lnbc'), mk('lnbc2500u', true), mk('lnbc05u'), mk('lnbc15p'), mk('lnxx10u'), mk('lnbc10x'), 'lnbc2500u1', '', null,
    mk('lnbc2500u').replace('q', 'b')];
  for (const b of bad) { let threw = false; try { invoiceAmountMsat(b); } catch { threw = true; } if (!threw) { console.error(`FAIL: accepted a bad invoice (${String(b).slice(0, 24)})`); process.exit(1); } }

  // Payout addresses: only user@domain.
  const okAddr = ['ana@getalby.com', 'a.b+c_d-e@sub.domain.org'];
  const badAddr = ['ana@localhost', 'ana@127.0.0.1', 'ana@evil.com:8080', 'ana@evil.com/x', 'a@b@c.com', '../x@evil.com', 'ana@evil.com?x=1', 'ana@-bad.com', '@evil.com', 'ana@evil.c'];
  if (!okAddr.every(isLightningAddress) || badAddr.some(isLightningAddress)) { console.error('FAIL: Lightning address validation'); process.exit(1); }

  const okOffer = 'lno1' + 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(3);
  if (!isBolt12Offer(okOffer) || !isBolt12Offer(okOffer.toUpperCase()) || isBolt12Offer('lno1short') || isBolt12Offer(okOffer + '!') || isBolt12Offer('Lno1' + okOffer.slice(4))
    || !isPayoutAddress('ana@getalby.com') || !isPayoutAddress(okOffer) || [null, 42, {}, [], 'lnbc1...', 'https://x.org', ''].some(isPayoutAddress)) { console.error('FAIL: payout address kinds'); process.exit(1); }

  // The recipient's server must not be able to aim requests at the donor's own network.
  const priv = ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.16.0.9', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', 'not-an-ip', '', null,
    '192.0.2.7', '198.51.100.7', '203.0.113.7', '192.88.99.1', '::10.0.0.1', '::7f00:1', '2002:7f00:1::1', '2002:a00:1::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', '64:ff9b::a00:1'];
  const pub = ['8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2001:4860:4860::8888', '2a00:1450:4003:80f::200e', '192.0.3.1', '203.0.114.1'];
  if (!priv.every(isPrivateAddress) || pub.some(isPrivateAddress)) { console.error('FAIL: private address detection ' + JSON.stringify([priv.filter((x) => !isPrivateAddress(x)), pub.filter(isPrivateAddress)])); process.exit(1); }
  for (const bad of ['ana@localhost.localdomain.', 42, null, { a: 1 }, 'lnbc1qqq']) {
    let threw = false; try { await resolverCobro(bad, 1000); } catch { threw = true; }
    if (!threw) { console.error('FAIL: resolverCobro accepted ' + JSON.stringify(bad)); process.exit(1); }
  }

  // The two hashes of an invoice. These three were built and signed by an independent library
  // (bolt11 on npm), so the reader here is checked against someone else's writer.
  const real = [
    ['lnbc210n1p45n5sqpp59jdjfsccxxp33mgle7y3gf85w2p234f3sgc06hq9nf7hncaumn0qsp5quh4eq3dxqz5jkr26q2mw44jj2mpjp0ajee2v9cknes749hqwe5qhp5resmkwqlw9mydcthfd92htladnnlze6v7d95a5u7q6ldm2g04uzqxqrrss9qypqsqcqpf0fcnkwalstvhhmfq0t9nr2hu08y8t9esdku4ldjzk2fkyxjuwh2rzepmwpaj8whgllgqyg2vqn83cedtqv8jmxhye5vmtutxmvlg48sqdy32xh',
      21_000n, '46386ce106658a31583b8d6b7d2d70a6099bd201af7d2425e63ddbf3e8768ff9', '2c9b24c318318318ed1fcf891424f47282a8d5318230fd5c059a7d79e3bcdcde', '1e61bb381f717646e1774b4aabaffd6ce7f1674cf34b4ed39e06bedda90faf04'],
    ['lnbc25u1p45n5sqpp57ksulza0pv26eya63d5pu6a2gpvsrpwpw8njqynvpdryck49p0cqsp57hq0m7hzcfkc98vk5tauu3fzk7htaye6dfl3e208dwr65gg7qh7qdqdvysxxmmxvejk2xqrrss9qypqsqcqpf934dzypmq02ymc80ax86a2tjvt0c322hm60yur5q84faktnmk2794h78fu8wmp3kn60gy27typ36f7dsp9wys06cnz3rexl58m8qlrcqj4q77k',
      2_500_000n, '3812cc4bbf8c319d8290894cbc6b2ec8727bb927afbd6e01681852472307a3fb', 'f5a1cf8baf0b15ac93ba8b681e6baa40590185c171e720126c0b464c5aa50bf0', null],
    ['lntb10n1p45n5sqpp5p840prm9end7tn4zjxrxvzvz42xn9d45tgzus5et00jnhpv90h2qsp5vk4lp8ljwlzcy8xlzdvq7q99gugvhuxay7hfx4hy0wvgw7tltsgshp5ll97hw96eapaw52gcpywhgws0az3svysye9sef43jrf6aahncntqxqrrss9qypqsqcqpfcf8q2cgmdnq07gqpd43tanulep07rtqh2qpve5fattnt7nla3spql9c8f5jydq4ucttczaxp27gr855h49wvxeh5aedw50vv2jtvqeqpkl3tya',
      1000n, '393d12261e599978050519d6476fe9b321de868e6d1aa73b448ebd1a14026fb2', '09eaf08f65ccdbe5cea29186660982aa8d32b6b45a05c8532b7be53b85857dd4', 'ffcbebb8bacf43d75148c048eba1d07f45183090264b0ca6b190d3aef6f3c4d6'],
  ];
  const die = (msg) => { console.error('FAIL: ' + msg); process.exit(1); };
  const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };
  for (const [pr, msat, preimage, ph, dh] of real) {
    const h = invoiceHashes(pr);
    if (h.paymentHash !== ph || h.descriptionHash !== dh || invoiceAmountMsat(pr) !== msat || invoiceHashes(pr.toUpperCase()).paymentHash !== ph) die('hashes or amount of an invoice from an independent library');
    // The proof of payment: the right preimage is accepted, anything else is "unknown", never "paid".
    if (checkPaymentProof({ result_type: 'pay_invoice', result: { preimage } }, pr)?.preimage !== preimage || checkPaymentProof({ result: { preimage: preimage.toUpperCase() } }, pr)?.preimage === undefined) die('a correct proof of payment was not accepted');
    const wrong = [{ result_type: 'pay_invoice', result: { preimage: 'ab'.repeat(32) } }, { result_type: 'pay_invoice', result: { preimage: real[(real.findIndex((r) => r[0] === pr) + 1) % 3][2] } },
      { result_type: 'pay_invoice', result: {} }, { result_type: 'pay_invoice', result: { preimage: '' } }, { result_type: 'pay_invoice', result: { preimage: 42 } }, { result_type: 'pay_invoice', result: { preimage: preimage.slice(2) } },
      { result_type: 'pay_invoice', result: null }, { result_type: 'pay_invoice' }, { result_type: 'get_balance', result: { preimage } }, null, 'paid', {}];
    for (const w of wrong) { const e = throws(() => checkPaymentProof(w, pr)); if (!e || e.uncertain !== true) die('a wallet answer that proves nothing was not reported as unknown: ' + JSON.stringify(w)); }
  }
  // Test invoices built here are read back the same way (they are what the other self-tests pay).
  const dh = 'cd'.repeat(32), ti = testInvoice('lnbc210n', false, { preimage: '11'.repeat(32), descriptionHash: dh });
  const th = invoiceHashes(ti);
  if (th.descriptionHash !== dh || th.paymentHash !== createHash('sha256').update(Buffer.alloc(32, 0x11)).digest('hex') || invoiceHashes(testInvoice('lnbc210n')).descriptionHash !== null) die('test invoice round trip');
  // A plain text description (the 'd' tag, as Wallet of Satoshi uses): no description hash, and the text comes back.
  const wos = testInvoice('lnbc210n', false, { description: 'Wallet of Satoshi: ana' });
  const wh = invoiceHashes(wos);
  if (wh.description !== 'Wallet of Satoshi: ana' || wh.descriptionHash !== null || !/^[0-9a-f]{64}$/.test(wh.paymentHash)) die('test invoice with a plain description');
  // Malformed invoices are rejected, never half-read: cut short, a field running past the end, a hash given twice.
  const reseal = (hrp, data) => { const exp = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)]; const pm = bech32Polymod([...exp, ...data, 0, 0, 0, 0, 0, 0]) ^ 1; return hrp + '1' + [...data, ...[0, 1, 2, 3, 4, 5].map((i) => (pm >>> (5 * (5 - i))) & 31)].map((d) => BECH32[d]).join(''); };
  const body = [...ti.slice(ti.lastIndexOf('1') + 1)].map((c) => BECH32.indexOf(c)).slice(0, -6);
  const pField = body.slice(7, 7 + 55);
  const broken = { 'too short to hold a signature': reseal('lnbc210n', body.slice(0, 60)), 'a field that runs past the end': reseal('lnbc210n', [...body.slice(0, 7), 1, 31, 31, ...body.slice(10)]),
    'the payment hash given twice': reseal('lnbc210n', [...body.slice(0, 7), ...pField, ...pField, ...body.slice(7 + 55)]), 'a bad checksum': testInvoice('lnbc210n', true) };
  for (const [what, inv] of Object.entries(broken)) if (!throws(() => invoiceHashes(inv))) die('accepted an invoice with ' + what);
  // A payment hash of the wrong length is skipped (as the standard says), so the invoice has none: nothing can be proved with it.
  const shortP = reseal('lnbc210n', [...body.slice(0, 7), 1, 0, 10, ...body.slice(10, 20), ...body.slice(7 + 55)]);
  if (invoiceHashes(shortP).paymentHash !== null || !throws(() => checkPaymentProof({ result: { preimage: '11'.repeat(32) } }, shortP))?.uncertain) die('an invoice without a usable payment hash');

  // The lookup of the connection: only public addresses, and exactly the ones that were checked.
  const look = (answers, opts = { all: true }) => new Promise((res) => guardedLookup(async () => answers)('pay.example.org', opts, (err, a, fam) => res({ err, a, fam })));
  const pubA = [{ address: '93.184.216.34', family: 4 }, { address: '2606:2800:220:1::1', family: 6 }];
  let r = await look(pubA);
  if (r.err || JSON.stringify(r.a) !== JSON.stringify(pubA)) die('lookup: public addresses must be handed to the connection as they are');
  r = await look(pubA, {}); if (r.err || r.a !== '93.184.216.34' || r.fam !== 4) die('lookup: single-address form');
  for (const bad of [[{ address: '127.0.0.1', family: 4 }], [...pubA, { address: '10.0.0.5', family: 4 }], [{ address: '::1', family: 6 }], [{ address: '169.254.169.254', family: 4 }], [], null, [{ address: 'not-an-ip' }], [{}]]) {
    r = await look(bad); if (!r.err) die('lookup: must refuse ' + JSON.stringify(bad));
  }
  r = await new Promise((res) => guardedLookup(async () => { throw new Error('ENOTFOUND'); })('x.example.org', {}, (err) => res({ err }))); if (!r.err) die('lookup: a name that does not resolve');

  console.log('SELF-TEST OK: total÷N split, invoice amounts and hashes, proof of payment, payout addresses, private-network guard and connection lookup');
}
