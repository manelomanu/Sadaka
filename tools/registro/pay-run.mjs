// The paying loop of the donor tool, kept apart so it can be tested without a wallet.
//
// Rules it enforces:
//  - nobody is paid twice: a record with a receipt (preimage) from a previous run is skipped;
//  - a payment whose outcome is UNKNOWN (the wallet never answered, or the tool was
//    interrupted while it was out) is never repeated blindly: the donor checks the wallet
//    first and then asks for it explicitly;
//  - the receipts file is written BEFORE each payment leaves and after every result, so an
//    interruption at any point leaves a trace.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { show } from './safe-text.mjs'; // addresses and error texts come from strangers

const prefix = (event) => `comprobantes-${event}-`;
// A recipient is identified by the KEY of the phone that did the challenge, not by the Nostr
// event that carries the record: anyone can publish the same record again under a new event
// id, and that must not look like a new recipient. (The event id + address form is kept only
// to recognise receipts written by earlier versions.)
const idsOf = (r) => [r.key ? `key:${r.key}` : null, `${r.nostr}|${r.cobro}`].filter(Boolean);

/** What previous runs of this event left on disk: who was paid, and whose payment is in doubt. */
export function loadPreviousReceipts(dir, event) {
  const paid = new Set(), uncertain = new Set();
  for (const f of readdirSync(dir).filter((f) => f.startsWith(prefix(event)) && f.endsWith('.json'))) {
    try {
      for (const c of JSON.parse(readFileSync(join(dir, f), 'utf8')).comprobantes || []) {
        if (c.preimage && !c.uncertain) idsOf(c).forEach((id) => paid.add(id)); else if (c.uncertain) idsOf(c).forEach((id) => uncertain.add(id));
      }
    } catch {}
  }
  for (const id of paid) uncertain.delete(id);
  return { paid, uncertain };
}

/**
 * rows: the verified records ({ key, nostr, cobro }). resolve(cobro, msats) -> invoice data;
 * payInvoice(dest, msats) -> { preimage }. An error with `.uncertain === true` means "it may
 * have been paid". Returns { paid, unknown, failed, file }.
 */
export async function payAll({ rows, event, totalSats, perHead, dir, resolve, payInvoice, retryUncertain = false, log = console.log, now = Date.now }) {
  const before = loadPreviousReceipts(dir, event);
  const msats = perHead * 1000;
  const file = join(dir, `${prefix(event)}${now()}.json`);
  const comprobantes = [];
  let paid = 0, unknown = 0, failed = 0;
  const flush = () => writeFileSync(file, JSON.stringify({ event, totalSats, porCabeza: perHead, pagados: paid, de: rows.length, comprobantes }, null, 2));
  for (const r of rows) {
    const ids = idsOf(r);
    if (ids.some((id) => before.paid.has(id))) { log(`  ⏭  ${show(r.cobro, 120)}  already paid in a previous run`); paid++; continue; }
    if (ids.some((id) => before.uncertain.has(id)) && !retryUncertain) {
      log(`  ⚠️  ${show(r.cobro, 120)}  a previous run sent this payment and never learnt the outcome: NOT paying again. Check your wallet; if it did not go out, repeat with --reintentar-dudosos`);
      unknown++; continue;
    }
    let entry = null;
    try {
      const dest = await resolve(r.cobro, msats);
      // From here on money may move: leave a trace BEFORE asking the wallet.
      entry = { cobro: r.cobro, sats: perHead, preimage: null, uncertain: true, nostr: r.nostr, key: r.key };
      comprobantes.push(entry); flush();
      const res = await payInvoice(dest, msats);
      if (res?.preimage) {
        entry.preimage = res.preimage; delete entry.uncertain; paid++;
        log(`  ✅ ${show(r.cobro, 120)}  preimage ${show(res.preimage, 16)}…`);
      } else {
        // The wallet answered without a proof of payment: do not count it, do not repeat it blindly.
        entry.error = 'the wallet answered without a preimage'; unknown++;
        log(`  ⚠️  ${show(r.cobro, 120)}  the wallet answered without a proof of payment — outcome UNKNOWN. Check your wallet before repeating.`);
      }
    } catch (e) {
      const msg = e?.message || String(e);
      if (entry && e?.uncertain) {
        entry.error = msg; unknown++;
        log(`  ⚠️  ${show(r.cobro, 120)}  ${show(msg)} — outcome UNKNOWN: it may have been paid. Check your wallet before repeating.`);
      } else {
        failed++;
        if (entry) { delete entry.uncertain; entry.error = msg; } else comprobantes.push({ cobro: r.cobro, sats: perHead, error: msg, nostr: r.nostr, key: r.key });
        log(`  ❌ ${show(r.cobro, 120)}  ${show(msg)}`);
      }
    }
    flush();
  }
  flush();
  return { paid, unknown, failed, file };
}
