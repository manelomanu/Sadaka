// Donor payments v1 — DIRECT PROMISE, non-custodial.
// The donor pays total÷N to each verified person from THEIR OWN wallet over NWC
// (Nostr Wallet Connect, NIP-47). Sadaka/this tool NEVER touches funds:
// it only asks the donor's wallet to pay. If the donor does not execute,
// nothing moves (trivial refund). Prototype: test on signet / small
// amounts. k-of-n / binding locks = future north star (adaptor-sig/DLC), not this.
import { SimplePool } from 'nostr-tools/pool';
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
/** Amount of a BOLT11 invoice in millisatoshis (BigInt). Throws if the invoice is malformed or carries no amount. */
export function invoiceAmountMsat(invoice) {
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
export const isLightningAddress = (s) => typeof s === 'string' && LN_ADDRESS.test(s.toLowerCase());

const getJson = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

// Resolves a payout address to a bolt11 invoice for exactly `msats`.
// v1: Lightning address (user@domain, via LNURL-pay). bolt12 (lno...) is passed
// as is to the wallet (support depends on the wallet). A fixed bolt11 does not fit
// total÷N (fixed amount) → it is rejected.
export async function resolverCobro(cobro, msats) {
  cobro = (cobro || '').trim();
  if (!Number.isSafeInteger(msats) || msats <= 0) throw new Error('invalid amount');
  if (cobro.includes('@')) {
    if (!isLightningAddress(cobro)) throw new Error('malformed Lightning address');
    const [user, dominio] = cobro.toLowerCase().split('@');
    const meta = await getJson(`https://${dominio}/.well-known/lnurlp/${user}`);
    if (meta.tag !== 'payRequest') throw new Error('not LNURL-pay');
    if (!(msats >= Number(meta.minSendable) && msats <= Number(meta.maxSendable))) throw new Error(`amount out of range (${meta.minSendable}-${meta.maxSendable} msat)`);
    const cb = new URL(String(meta.callback));
    if (cb.protocol !== 'https:') throw new Error('the callback is not https');
    cb.searchParams.set('amount', String(msats));
    const inv = await getJson(cb);
    if (typeof inv.pr !== 'string') throw new Error('the server returned no invoice');
    const asked = invoiceAmountMsat(inv.pr);
    if (asked !== BigInt(msats)) throw new Error(`the invoice asks for ${asked} msat, not the ${msats} msat of the split`);
    return { bolt11: inv.pr };
  }
  if (cobro.toLowerCase().startsWith('lno')) return { bolt12: cobro }; // offer: the wallet pays it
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
  const { walletPub, relay, secret } = parseNwc(nwcUri);
  // Last line of defence, right before the wallet is asked to pay: the invoice must be for
  // exactly the agreed amount.
  if (bolt11 && invoiceAmountMsat(bolt11) !== BigInt(amountMsats)) throw new Error('the invoice amount is not the amount of the split');
  const sk = Buffer.from(secret, 'hex');
  getPublicKey(sk); // validates the key
  const params = bolt11 ? { invoice: bolt11 } : { invoice: bolt12, amount: amountMsats };
  const content = await encrypt(sk, walletPub, JSON.stringify({ method: 'pay_invoice', params }));
  const req = finalizeEvent({ kind: 23194, created_at: Math.floor(Date.now() / 1000), tags: [['p', walletPub]], content }, sk);
  const pool = new SimplePool();
  try {
    const res = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { try { sub.close(); } catch {} reject(new Error('NWC timeout (is the wallet awake?)')); }, timeoutMs);
      const sub = pool.subscribeMany([relay], [{ kinds: [23195], '#e': [req.id], authors: [walletPub] }], {
        onevent: async (e) => {
          clearTimeout(t); try { sub.close(); } catch {}
          try { resolve(JSON.parse(await decrypt(sk, walletPub, e.content))); } catch (err) { reject(err); }
        },
      });
      pool.publish([relay], req);
    });
    if (res.error) throw new Error(res.error.message || JSON.stringify(res.error));
    return res.result; // { preimage, ... }
  } finally { pool.close([relay]); }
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
  const mk = (hrp, mangle = false) => {
    const data = Array.from({ length: 40 }, (_, i) => (i * 7 + 3) % 32);
    const exp = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
    const pm = bech32Polymod([...exp, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
    const chk = [0, 1, 2, 3, 4, 5].map((i) => (pm >>> (5 * (5 - i))) & 31);
    if (mangle) chk[0] ^= 1;
    return hrp + '1' + [...data, ...chk].map((d) => BECH32[d]).join('');
  };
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

  console.log('SELF-TEST OK: total÷N split, invoice amounts and payout addresses');
}
