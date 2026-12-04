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
  if (!Number.isInteger(totalSats) || totalSats < 0) throw new Error('total inválido');
  if (!Number.isInteger(n) || n <= 0) throw new Error('N inválido');
  const porCabeza = Math.floor(totalSats / n);
  return { porCabeza, sobra: totalSats - porCabeza * n };
}

// Resolves a payout address to a bolt11 invoice for `msats`.
// v1: Lightning address (user@domain, via LNURL-pay). bolt12 (lno...) is passed
// as is to the wallet (support depends on the wallet). A fixed bolt11 does not fit
// total÷N (fixed amount) → it is rejected.
export async function resolverCobro(cobro, msats) {
  cobro = (cobro || '').trim();
  if (cobro.includes('@')) {
    const [user, dominio] = cobro.split('@');
    const meta = await (await fetch(`https://${dominio}/.well-known/lnurlp/${user}`)).json();
    if (meta.tag !== 'payRequest') throw new Error('no es LNURL-pay');
    if (msats < meta.minSendable || msats > meta.maxSendable) throw new Error(`importe fuera de rango (${meta.minSendable}-${meta.maxSendable} msat)`);
    const sep = meta.callback.includes('?') ? '&' : '?';
    const inv = await (await fetch(`${meta.callback}${sep}amount=${msats}`)).json();
    if (!inv.pr) throw new Error('el servidor no devolvió factura');
    return { bolt11: inv.pr };
  }
  if (cobro.toLowerCase().startsWith('lno')) return { bolt12: cobro }; // offer: the wallet pays it
  throw new Error('cobro no soportado en v1 (usa Lightning address o oferta BOLT12)');
}

// Parses an NWC string: nostr+walletconnect://<pubkey>?relay=<wss>&secret=<hex>
function parseNwc(uri) {
  const u = new URL(uri.replace('nostr+walletconnect://', 'https://'));
  const walletPub = u.host;
  const relay = u.searchParams.get('relay');
  const secret = u.searchParams.get('secret');
  if (!walletPub || !relay || !secret) throw new Error('cadena NWC incompleta');
  return { walletPub, relay, secret };
}

// Pays an invoice over NWC from the donor's wallet. Returns {preimage}.
export async function nwcPagar(nwcUri, { bolt11, bolt12, amountMsats }, { timeoutMs = 60000 } = {}) {
  const { walletPub, relay, secret } = parseNwc(nwcUri);
  const sk = Buffer.from(secret, 'hex');
  getPublicKey(sk); // validates the key
  const params = bolt11 ? { invoice: bolt11 } : { invoice: bolt12, amount: amountMsats };
  const content = await encrypt(sk, walletPub, JSON.stringify({ method: 'pay_invoice', params }));
  const req = finalizeEvent({ kind: 23194, created_at: Math.floor(Date.now() / 1000), tags: [['p', walletPub]], content }, sk);
  const pool = new SimplePool();
  try {
    const res = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { try { sub.close(); } catch {} reject(new Error('timeout NWC (¿cartera despierta?)')); }, timeoutMs);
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
    if (r.porCabeza !== pc || r.sobra !== so) { console.error(`FALLA repartir(${tot},${n}) = ${JSON.stringify(r)}, esperado {${pc},${so}}`); process.exit(1); }
  }
  let err = 0; try { repartir(100, 0); } catch { err++; } try { repartir(-1, 3); } catch { err++; }
  if (err !== 2) { console.error('FALLA: no rechazó entradas inválidas'); process.exit(1); }
  console.log('AUTOTEST OK: reparto total÷N correcto y entradas inválidas rechazadas');
}
