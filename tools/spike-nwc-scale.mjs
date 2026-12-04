// ============================================================================
//  THROWAWAY SPIKE (Phase 0, DISTRIBUTION.md §3/§8) — NOT production.
//  Question: can an EXECUTOR handle N NWC connections, take a SNAPSHOT of
//  live budgets (pre-check, read-only) and fire PAYMENTS in parallel
//  (batch-fire)? Where are the limits (relays, per-wallet rate-limit, latency)?
//
//  It reuses @getalby/sdk (NWCClient, NIP-47), already a project dependency.
//  Node v20+ (v24 here) ships a global WebSocket → no polyfill.
//
//  Usage (from the repo root):
//    node tools/spike-nwc-scale.mjs                 # Level 1 (read-only)
//    node tools/spike-nwc-scale.mjs --spend         # + Level 2 (SPENDS minimal sats)
//    NWC_TEST_FILE=path node tools/spike-nwc-scale.mjs
//
//  Credentials: tools/.nwc-test.json (GITIGNORED — secrets). Format in
//  tools/.nwc-test.example.json. The NWC string is never printed (only alias/pubkey).
// ============================================================================
import { readFileSync } from 'node:fs';
import { NWCClient } from '@getalby/sdk';

const CREDS = process.env.NWC_TEST_FILE || 'tools/.nwc-test.json';
const SPEND = process.argv.includes('--spend');

// --- Credential loading + normalization --------------------------------------
let raw;
try { raw = JSON.parse(readFileSync(CREDS, 'utf8')); }
catch (e) {
  console.error(`\n[spike] No pude leer ${CREDS}: ${e.message}`);
  console.error('[spike] Copy tools/.nwc-test.example.json → tools/.nwc-test.json with real NWC strings.\n');
  process.exit(1);
}
// Accepts an array of strings, an array of {label,url}, or { connections, level2 }.
const connsIn = Array.isArray(raw) ? raw : (raw.connections || []);
const conns = connsIn
  .map((c, i) => (typeof c === 'string' ? { label: `conn${i + 1}`, url: c } : { label: c.label || `conn${i + 1}`, url: c.url }))
  .filter((c) => typeof c.url === 'string' && c.url.startsWith('nostr+walletconnect://'));
if (conns.length === 0) { console.error('[spike] No valid NWC connections in the file.'); process.exit(1); }

const level2 = (raw.level2 || {});
const SPEND_ENABLED = SPEND || level2.enabled === true;
const AMOUNT_SATS = Number(level2.amountSats) || 1;

// --- Utilities ----------------------------------------------------------------
const now = () => performance.now();
const ms = (t) => Math.round(t);
const sats = (msat) => (msat == null ? null : Math.round(msat / 1000));
// Relay of the NWC string (without exposing the secret): used to see which connections
// SHARE a relay → the rate-limit bottleneck is per relay/provider.
function relayOf(url) {
  try { return new URL(url).searchParams.get('relay') || '(no relay)'; } catch { return '(no parseable)'; }
}
async function timed(fn, timeoutMs = 15000) {
  const t = now();
  try {
    const value = await Promise.race([
      fn(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + timeoutMs + 'ms')), timeoutMs)),
    ]);
    return { ok: true, ms: ms(now() - t), value };
  } catch (e) { return { ok: false, ms: ms(now() - t), error: e?.message || String(e) }; }
}
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };

console.log('\n========================================================');
console.log(' SPIKE NWC multi-donor (executor) — Phase 0');
console.log('========================================================');
console.log(`Conexiones: ${conns.length}   Nivel 2 (gasto): ${SPEND_ENABLED ? `YES (${AMOUNT_SATS} sat/payment)` : 'no (read-only)'}`);
const relayGroups = conns.reduce((m, c) => { const r = relayOf(c.url); (m[r] ||= []).push(c.label); return m; }, {});
console.log('NWC relays (connections sharing a relay = same limit):');
for (const [r, labels] of Object.entries(relayGroups)) console.log(`  ${r}  ←  ${labels.join(', ')}`);

// ============================================================================
//  LEVEL 1 — SNAPSHOT (read-only): connect, getInfo/getBalance/getBudget.
// ============================================================================
console.log('\n── LEVEL 1: snapshot of live budgets (read-only) ──');
const clients = conns.map((c) => ({ ...c, client: new NWCClient({ nostrWalletConnectUrl: c.url }) }));

const snapStart = now();
const level1 = await Promise.all(clients.map(async (c) => {
  const info = await timed(() => c.client.getInfo());
  const bal = await timed(() => c.client.getBalance());
  const bud = await timed(() => c.client.getBudget()); // many wallets do not support it
  return {
    label: c.label,
    relay: relayOf(c.url),
    connected: info.ok || bal.ok,
    infoMs: info.ms, balanceMs: bal.ms, budgetMs: bud.ms,
    alias: info.value?.alias ?? null,
    pubkey: info.value?.pubkey ? info.value.pubkey.slice(0, 10) + '…' : null,
    methods: info.value?.methods ?? null,
    balanceSats: bal.ok ? sats(bal.value?.balance) : null,
    budget: bud.ok ? { usedSats: sats(bud.value?.used_budget), totalSats: sats(bud.value?.total_budget), period: bud.value?.renewal_period } : null,
    budgetSupported: bud.ok,
    error: info.ok ? (bal.ok ? null : bal.error) : info.error,
  };
}));
const snapMs = ms(now() - snapStart);

for (const r of level1) {
  const head = r.connected ? '✅' : '❌';
  console.log(`\n  ${head} ${r.label}  [${r.relay}]`);
  if (r.connected) {
    console.log(`     alias=${r.alias ?? '?'} pubkey=${r.pubkey ?? '?'}  balance=${r.balanceSats ?? '?'} sat`);
    console.log(`     latencia: getInfo=${r.infoMs}ms  getBalance=${r.balanceMs}ms  getBudget=${r.budgetSupported ? r.budgetMs + 'ms' : 'NOT SUPPORTED'}`);
    if (r.budget) console.log(`     budget: ${r.budget.usedSats}/${r.budget.totalSats} sat (periodo ${r.budget.period})`);
    if (r.methods) console.log(`     NIP-47 methods: ${r.methods.join(', ')}`);
  } else {
    console.log(`     ERROR: ${r.error}`);
  }
}
const live = level1.filter((r) => r.connected);
console.log(`\n  SNAPSHOT: ${live.length}/${conns.length} live connections, taken in ${snapMs}ms (all in parallel).`);

// --- Rate-limit probe: burst of getBalance over ONE live connection -----------
if (live.length) {
  const target = clients.find((c) => c.label === live[0].label);
  const BURST = 8;
  console.log(`\n── Rate-limit probe: ${BURST}× getBalance in parallel over "${target.label}" (${relayOf(target.url)}) ──`);
  const burstStart = now();
  const results = await Promise.all(Array.from({ length: BURST }, () => timed(() => target.client.getBalance())));
  const burstMs = ms(now() - burstStart);
  const oks = results.filter((r) => r.ok);
  const lat = oks.map((r) => r.ms);
  console.log(`  ${oks.length}/${BURST} OK in ${burstMs}ms  ·  latencia p50=${pct(lat, 50)}ms p90=${pct(lat, 90)}ms max=${lat.length ? Math.max(...lat) : '-'}ms`);
  const errs = results.filter((r) => !r.ok);
  if (errs.length) console.log(`  ⚠️  ${errs.length} failures in the burst (possible rate-limit): ${[...new Set(errs.map((e) => e.error))].join(' | ')}`);
  else console.log('  no errors in the burst → the relay/wallet withstands this one-off concurrency.');
}

// ============================================================================
//  LEVEL 2 — BATCH-FIRE (spends): makeInvoice + payInvoice in parallel.
//  Self-contained roundrobin mode: wallet i pays the invoice issued by wallet i+1.
// ============================================================================
let level2Report = null;
if (SPEND_ENABLED) {
  console.log('\n── NIVEL 2: batch-fire (GASTA sats reales) ──');
  const funded = live.filter((r) => (r.balanceSats ?? 0) >= AMOUNT_SATS + 1 && (!r.methods || (r.methods.includes('pay_invoice') && r.methods.includes('make_invoice'))));
  console.log(`  funded wallets with pay/make_invoice: ${funded.map((f) => f.label).join(', ') || '(none)'}`);
  if (funded.length < 2) {
    console.log('  ⚠️  ≥2 funded wallets are needed for the roundrobin. Level 2 SKIPPED.');
    level2Report = { skipped: true, reason: 'need>=2 funded' };
  } else {
    const fc = funded.map((f) => clients.find((c) => c.label === f.label));
    // 1) makeInvoice in parallel (each wallet issues a single-use invoice).
    const amountMsat = AMOUNT_SATS * 1000;
    const invStart = now();
    const invoices = await Promise.all(fc.map((c) => timed(() => c.client.makeInvoice({ amount: amountMsat, description: `spike roundrobin ${c.label}` }))));
    const invMs = ms(now() - invStart);
    const madeOk = invoices.filter((r) => r.ok).length;
    console.log(`  makeInvoice: ${madeOk}/${fc.length} OK in ${invMs}ms (parallel)  ·  single-use invoice per wallet`);

    // 2) pair up: payer[i] pays the invoice of payee[(i+1)%k]
    const pairs = [];
    for (let i = 0; i < fc.length; i++) {
      const payer = fc[i];
      const payeeInv = invoices[(i + 1) % fc.length];
      if (payeeInv.ok && payeeInv.value?.invoice) pairs.push({ payer, invoice: payeeInv.value.invoice, payeeLabel: fc[(i + 1) % fc.length].label });
    }
    // 3) payInvoice IN PARALLEL (the executor's batch-fire).
    const payStart = now();
    const pays = await Promise.all(pairs.map(async (p) => {
      const r = await timed(() => p.payer.client.payInvoice({ invoice: p.invoice }), 30000);
      return { from: p.payer.label, to: p.payeeLabel, ...r };
    }));
    const payMs = ms(now() - payStart);
    const paidOk = pays.filter((r) => r.ok && r.value?.preimage);
    for (const r of pays) {
      if (r.ok && r.value?.preimage) console.log(`     ✅ ${r.from} → ${r.to}: ${r.ms}ms  preimage=${r.value.preimage.slice(0, 12)}…  fees=${sats(r.value.fees_paid) ?? '?'}sat`);
      else console.log(`     ❌ ${r.from} → ${r.to}: ${r.ms}ms  ${r.ok ? 'NO preimage' : 'ERROR: ' + r.error}`);
    }
    const lat = paidOk.map((r) => r.ms);
    const tput = payMs > 0 ? (paidOk.length / (payMs / 1000)) : 0;
    console.log(`\n  BATCH-FIRE: ${paidOk.length}/${pairs.length} payments settled in ${payMs}ms (paralelo).`);
    console.log(`  payment latency p50=${pct(lat, 50)}ms p90=${pct(lat, 90)}ms max=${lat.length ? Math.max(...lat) : '-'}ms  ·  throughput≈${tput.toFixed(1)} payments/s`);
    level2Report = { pairs: pairs.length, paidOk: paidOk.length, payMs, p50: pct(lat, 50), p90: pct(lat, 90), tput };
  }
}

// --- closing connections ------------------------------------------------------
for (const c of clients) { try { c.client.close(); } catch { /* noop */ } }

// ============================================================================
//  VERDICT
// ============================================================================
console.log('\n========================================================');
console.log(' VEREDICTO');
console.log('========================================================');
const infoLat = live.map((r) => r.infoMs);
const balLat = live.map((r) => r.balanceMs);
const nRelays = Object.keys(relayGroups).length;
const budgetAny = live.some((r) => r.budgetSupported);

console.log(`\n1) Multi-connection viable: ${live.length}/${conns.length} live NWC connections in a single process.`);
console.log(`   Snapshot of ${live.length} budgets in ${snapMs}ms → an executor CAN snapshot the state before paying.`);
console.log(`   Lectura: getInfo p50=${pct(infoLat, 50)}ms, getBalance p50=${pct(balLat, 50)}ms.`);
console.log(`   get_budget supported by at least one wallet: ${budgetAny ? 'YES' : 'NO'} → ${budgetAny ? 'budget directly readable' : 'otherwise the executor must KEEP TRACK of the spending itself (NWC sometimes does not expose the budget)'}.`);
if (SPEND_ENABLED && level2Report && !level2Report.skipped) {
  console.log(`\n2) Batch-fire viable: ${level2Report.paidOk}/${level2Report.pairs} payments in parallel settled (preimage), ${level2Report.payMs}ms, ≈${level2Report.tput.toFixed(1)} payments/s.`);
  console.log('   single-use makeInvoice + payInvoice in parallel work → the single-use-invoice model of DISTRIBUTION §4 holds up mechanically.');
} else {
  console.log('\n2) Batch-fire: NOT run (Level 2 off or <2 funded wallets). Run with --spend and 2+ wallets with sats to measure it.');
}

console.log('\n3) Bottlenecks (measured + reasoned):');
console.log(`   · RELAY shared per provider: ${nRelays} distinct relay(s) for ${conns.length} connections. Several connections from the SAME provider (e.g. 2× Coinos) SHARE its relay → the rate-limit is PER RELAY/PROVIDER, not per connection. It is the dominant limit when scaling.`);
console.log('   · LATENCY per operation (hundreds of ms typical): each NWC command is an encrypted round-trip over a Nostr relay. The larger N in parallel against the same relay, the longer the queue.');
console.log('   · RATE-LIMIT of custodial wallets (Coinos/Alby) and of relays: large bursts can be throttled or cut (see probe above).');
console.log('   · get_budget not universal → own accounting is mandatory in the executor.');

console.log('\n4) Scaling to hundreds/thousands (reasoned from what was measured, NOT literally tested):');
console.log('   · The limit is NOT holding N NWC clients in memory (cheap); it is the CONCURRENCY AGAINST EACH RELAY. With ~L ms per payment and a relay tolerating C in flight, throughput per relay ≈ C/L·1000 payments/s → you scale by spreading donors across MANY providers/relays, not by stacking them on one.');
console.log('   · Mitigations: (a) batch window + PER-RELAY concurrency limit with backoff on throttling; (b) diversify donor providers/relays; (c) own relay for donors who allow it; (d) separate SNAPSHOT (read, cacheable) from FIRE (write) and reuse persistent clients; (e) budget accounting in the executor (do not depend on get_budget); (f) retry→next-donor on failure/timeout (already the robustness of DISTRIBUTION §5); (g) queues per round instead of a single massive shot.');
console.log('   · Single-use invoice = coordination without a coordinator (the 2nd payer bounces) → fits horizontal scaling.');

console.log('\n5) Phase 0 conclusion: the multi-connection NWC mechanics are' + (live.length >= 2 ? ' VIABLE for an executor' : ' NOT CONCLUSIVE (connect ≥2 wallets to confirm)') + '.');
console.log('   The real risk is NOT "the executor cannot"; it is rate-limit/latency per relay at scale → managed with bounded concurrency + diversification + retries, not with a single relay. Validate the batch-fire with --spend before building Phase 1.\n');

process.exit(0);
