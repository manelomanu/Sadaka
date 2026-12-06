// The paying loop of the donor tool, kept apart so it can be tested without a wallet.
//
// Rules it enforces:
//  - nobody is paid twice: a record with a receipt (preimage) from a previous run is skipped;
//  - a payment whose outcome is UNKNOWN (the wallet never answered, or the tool was
//    interrupted while it was out) is never repeated blindly: the donor checks the wallet
//    first and then asks for it explicitly;
//  - the receipts file is written BEFORE each payment leaves and after every result, so an
//    interruption at any point leaves a trace.
//  - only ONE paying run at a time for an event. Every rule above is about runs that follow one
//    another, where the later one reads what the earlier one wrote; two at the same time read the
//    same receipts and both pay everybody. A lock file holds the whole read-then-pay.
//  - the split is decided ONCE: the first paying run freezes the total, the amount per person
//    and who is in it (reparto-<event>.json). Later runs pay that list, that amount. Without
//    this, every run would divide the whole total again among whoever is there at that moment:
//    records published after the first payments would be paid on top, beyond the total;
//  - a payment in doubt is retried with THE SAME invoice, never a fresh one: a recipient's
//    server can hold a payment unsettled, wait for the retry and then collect both;
//  - before any of that, a payment in doubt is put to the donor's OWN wallet: if the wallet
//    produces the preimage of that invoice, the payment is closed as paid and no money moves.
//    This is for the case that happens in practice — the wallet is asked to pay, never answers,
//    and the money has left. Only a proof closes it. A wallet that says "still on its way" stops
//    the retry outright, even when the donor insists, because paying over a payment in flight is
//    exactly how one person gets paid twice; a wallet that says "failed", or cannot answer, is
//    reported and left for the donor to decide.
import { readFileSync, writeFileSync, readdirSync, existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { show } from './safe-text.mjs'; // addresses and error texts come from strangers

const prefix = (event) => `comprobantes-${event}-`;

// ---------- one paying run at a time ----------
// Everything above protects against runs that follow one another: a later run reads the receipts
// the earlier one left. Two runs at the SAME TIME read the same receipts — none, usually — and
// both pay everybody. Nothing in the receipts, the split or the invoices catches it, because each
// run is doing exactly what it should with the facts it had when it started.
//
// It is not a far-fetched way to use this tool. A run can sit for minutes on a wallet that is not
// answering, and the obvious thing for someone who thinks it has hung is another terminal.
//
// So the whole read-then-pay is held under an exclusive file, created with 'wx' (the creation
// fails if it already exists; the check and the creation are one operation in the kernel, which
// is what makes it a lock and not a race of its own).
export const lockFile = (dir, event) => join(dir, `pagando-${event}.lock`);
export function takePayLock(dir, event, { now = Date.now } = {}) {
  const f = lockFile(dir, event);
  try {
    writeFileSync(f, JSON.stringify({ pid: process.pid, host: hostname(), desde: new Date(now()).toISOString() }, null, 1), { flag: 'wx' });
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    let quien = '';
    try { const d = JSON.parse(readFileSync(f, 'utf8')); quien = ` (started ${show(String(d.desde), 40)} by pid ${show(String(d.pid), 12)} on ${show(String(d.host), 60)})`; } catch {}
    // A stale lock is NOT cleared on its own. Deciding "that run must be dead by now" from its age
    // is a guess, and the one way it can be wrong — a slow run that is still alive — pays everyone
    // twice. A crashed run has already left payments in doubt that have to be looked at anyway.
    throw new Error(`another paying run for "${show(event, 60)}" holds ${f}${quien}. Only one may pay at a time, or everybody gets paid twice. If you are sure no such run is alive, check your wallet first and then delete that file by hand.`);
  }
  return () => { try { rmSync(f); } catch {} };
}
// A recipient is identified by the KEY of the phone that did the challenge, not by the Nostr
// event that carries the record: anyone can publish the same record again under a new event
// id, and that must not look like a new recipient. (The event id + address form is kept only
// to recognise receipts written by earlier versions.)
const idsOf = (r) => [r.key ? `key:${r.key}` : null, `${r.nostr}|${r.cobro}`].filter(Boolean);

/**
 * What previous runs of this event left on disk: who was paid, whose payment is in doubt, and
 * the invoice each doubtful payment was sent to (`invoices`: id -> { bolt11, sats }).
 */
export function loadPreviousReceipts(dir, event) {
  const paid = new Set(), uncertain = new Set(), invoices = new Map();
  for (const f of readdirSync(dir).filter((f) => f.startsWith(prefix(event)) && f.endsWith('.json')).sort()) {
    try {
      for (const c of JSON.parse(readFileSync(join(dir, f), 'utf8')).comprobantes || []) {
        if (c.preimage && !c.uncertain) idsOf(c).forEach((id) => paid.add(id));
        else if (c.uncertain) idsOf(c).forEach((id) => { uncertain.add(id); if (typeof c.bolt11 === 'string') invoices.set(id, { bolt11: c.bolt11, sats: c.sats }); });
      }
    } catch {}
  }
  for (const id of paid) uncertain.delete(id);
  return { paid, uncertain, invoices };
}

// ---------- the split, decided once ----------
const planFile = (dir, event) => join(dir, `reparto-${event}.json`);
/** The splits already decided for this event: [{ creado, totalSats, porCabeza, keys }], oldest first. */
export function loadSplits(dir, event) {
  const f = planFile(dir, event);
  if (!existsSync(f)) return [];
  const doc = JSON.parse(readFileSync(f, 'utf8')); // a damaged file must stop the run, not look like "no split yet"
  if (!doc || !Array.isArray(doc.repartos)) throw new Error(`unreadable split file ${f}`);
  return doc.repartos;
}
function saveSplits(dir, event, repartos) {
  const f = planFile(dir, event), tmp = f + '.tmp';
  writeFileSync(tmp, JSON.stringify({ event, repartos }, null, 2));
  renameSync(tmp, f); // all or nothing
}
/**
 * Who is paid how much in this run. Pure: reads nothing, writes nothing.
 *  - no split yet: everyone verified now shares `totalSats` (this becomes the first split);
 *  - a split exists: its people keep its amount; whoever appeared later is NOT in it;
 *  - newSplit: `totalSats` is NEW money, shared among those who are in no split yet.
 * Returns { splits (to save), amounts: Map key -> sats, late: rows left out, problem }.
 */
export function planSplit(splits, rows, totalSats, { newSplit = false, now = Date.now } = {}) {
  const amounts = new Map();
  for (const sp of splits) for (const k of sp.keys) if (!amounts.has(k)) amounts.set(k, sp.porCabeza);
  const outside = rows.filter((r) => !amounts.has(r.key));
  const add = (people) => {
    const porCabeza = Math.floor(totalSats / people.length);
    if (porCabeza <= 0) return { splits, amounts, late: outside, problem: 'the total is less than the number of people to share it among' };
    const sp = { creado: new Date(now()).toISOString(), totalSats, porCabeza, keys: people.map((r) => r.key) };
    for (const k of sp.keys) amounts.set(k, porCabeza);
    return { splits: [...splits, sp], amounts, late: [], problem: null };
  };
  if (rows.some((r) => typeof r.key !== 'string' || !r.key)) return { splits, amounts, late: [], problem: 'a record without a key cannot be put in a split' };
  if (!splits.length) return rows.length ? add(rows) : { splits, amounts, late: [], problem: null };
  if (newSplit) return outside.length ? add(outside) : { splits, amounts, late: [], problem: 'there is nobody new to share a new split among' };
  const last = splits.at(-1);
  if (totalSats !== last.totalSats) return { splits, amounts, late: outside, problem: `this event was already split (${last.totalSats} sats, ${last.porCabeza} each, on ${last.creado}). Repeat with --total=${last.totalSats} to finish paying that split, or add --nuevo-reparto to share NEW money among those who came later` };
  return { splits, amounts, late: outside, problem: null };
}

/**
 * rows: the verified records ({ key, nostr, cobro }). resolve(cobro, msats) -> invoice data;
 * payInvoice(dest, msats) -> { preimage }. An error with `.uncertain === true` means "it may
 * have been paid". `totalSats` is shared as planSplit says (the split is frozen on disk before
 * anything is paid). Returns { paid, unknown, failed, late, file, refused }.
 */
export async function payAll({ rows, event, totalSats, dir, resolve, payInvoice, lookupInvoice = null, retryUncertain = false, newSplit = false, log = console.log, now = Date.now }) {
  // Held for the whole thing: reading who was already paid and then paying is one decision, and
  // two runs making it at the same time pay everybody twice.
  const releaseLock = takePayLock(dir, event, { now });
  try {
    return await payAllLocked({ rows, event, totalSats, dir, resolve, payInvoice, lookupInvoice, retryUncertain, newSplit, log, now });
  } finally { releaseLock(); }
}

async function payAllLocked({ rows, event, totalSats, dir, resolve, payInvoice, lookupInvoice, retryUncertain, newSplit, log, now }) {
  const plan = planSplit(loadSplits(dir, event), rows, totalSats, { newSplit, now });
  if (plan.problem) { log(`  NOT PAYING: ${plan.problem}`); return { paid: 0, unknown: 0, failed: 0, late: plan.late.length, file: null, refused: plan.problem }; }
  saveSplits(dir, event, plan.splits); // before any money moves
  for (const r of plan.late) log(`  ⏳ ${show(r.cobro, 120)}  appeared after the split was made: not in it (a new split needs --nuevo-reparto and new money)`);
  const todo = rows.filter((r) => plan.amounts.has(r.key));
  const before = loadPreviousReceipts(dir, event);
  const file = join(dir, `${prefix(event)}${now()}.json`);
  const comprobantes = [];
  let paid = 0, unknown = 0, failed = 0;
  const flush = () => writeFileSync(file, JSON.stringify({ event, pagados: paid, de: todo.length, comprobantes }, null, 2));
  for (const r of todo) {
    const ids = idsOf(r), sats = plan.amounts.get(r.key), msats = sats * 1000;
    if (ids.some((id) => before.paid.has(id))) { log(`  ⏭  ${show(r.cobro, 120)}  already paid in a previous run`); paid++; continue; }
    const doubtful = ids.some((id) => before.uncertain.has(id));
    const keptInvoice = doubtful ? ids.map((id) => before.invoices.get(id)).find(Boolean) : null;
    // A payment left in doubt can often be settled without moving any money: ask the donor's own
    // wallet what became of the invoice. Only a proof — the preimage of THIS invoice's payment
    // hash — closes it as paid; anything else is reported and the payment stays in doubt.
    if (doubtful && lookupInvoice && keptInvoice?.bolt11) {
      const seen = await lookupInvoice(keptInvoice.bolt11).catch((e) => ({ state: 'unknown', why: e?.message || String(e) }));
      if (seen?.state === 'settled') {
        comprobantes.push({ cobro: r.cobro, sats, preimage: seen.preimage, nostr: r.nostr, key: r.key, bolt11: keptInvoice.bolt11, resuelto: 'lookup_invoice' });
        paid++; flush();
        log(`  ✅ ${show(r.cobro, 120)}  ${sats} sats  your wallet proves the earlier payment went through (preimage ${show(seen.preimage, 16)}…)`);
        continue;
      }
      if (seen?.state === 'pending') {
        // Deliberately not overridable: paying over a payment that is still in flight is the one
        // way to pay the same person twice, so --reintentar-dudosos does not get past this.
        log(`  ⏳ ${show(r.cobro, 120)}  the earlier payment is still on its way, by your wallet's own account: nothing to do but wait (not even with --reintentar-dudosos). Run this again later.`);
        unknown++; continue;
      }
      if (seen?.state === 'failed' && !retryUncertain) {
        log(`  ⚠️  ${show(r.cobro, 120)}  your wallet says the earlier payment FAILED. If its history confirms that, repeat with --reintentar-dudosos (the same invoice is reused, so a payment cannot be collected twice).`);
        unknown++; continue;
      }
      if (seen?.state === 'unknown' && !retryUncertain) {
        log(`  ⚠️  ${show(r.cobro, 120)}  the earlier payment could not be settled by asking your wallet (${show(seen.why || 'no reason given', 160)}). NOT paying again.`);
        unknown++; continue;
      }
    }
    if (doubtful && !retryUncertain) {
      log(`  ⚠️  ${show(r.cobro, 120)}  a previous run sent this payment and never learnt the outcome: NOT paying again. Check your wallet; ONLY if it shows that payment as FAILED (not pending), repeat with --reintentar-dudosos`);
      unknown++; continue;
    }
    let entry = null;
    try {
      // A doubtful payment goes to the invoice it was sent to the first time: the same payment
      // cannot be collected twice. A fresh invoice would be a second, independent payment.
      const kept = keptInvoice;
      if (kept && kept.sats !== sats) throw new Error('the invoice kept from the earlier attempt is for another amount');
      const dest = kept ? { bolt11: kept.bolt11 } : await resolve(r.cobro, msats);
      // From here on money may move: leave a trace BEFORE asking the wallet.
      entry = { cobro: r.cobro, sats, preimage: null, uncertain: true, nostr: r.nostr, key: r.key, ...(dest.bolt11 ? { bolt11: dest.bolt11 } : {}) };
      comprobantes.push(entry); flush();
      const res = await payInvoice(dest, msats);
      if (res?.preimage) {
        entry.preimage = res.preimage; delete entry.uncertain; paid++;
        log(`  ✅ ${show(r.cobro, 120)}  ${sats} sats  preimage ${show(res.preimage, 16)}…`);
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
      } else if (entry && entry.bolt11 && before.invoices.size && ids.some((id) => before.invoices.has(id))) {
        // The retry of a doubtful payment failed outright (expired invoice, or the wallet says it is
        // already paid or still in flight). It stays in doubt: asking for a new invoice now could pay twice.
        entry.error = msg; unknown++;
        log(`  ⚠️  ${show(r.cobro, 120)}  ${show(msg)} — the earlier payment is still in doubt and no new invoice is requested. Settle it by hand from your wallet's history.`);
      } else {
        failed++;
        if (entry) { delete entry.uncertain; entry.error = msg; } else comprobantes.push({ cobro: r.cobro, sats, error: msg, nostr: r.nostr, key: r.key });
        log(`  ❌ ${show(r.cobro, 120)}  ${show(msg)}`);
      }
    }
    flush();
  }
  flush();
  return { paid, unknown, failed, late: plan.late.length, file, refused: null };
}
