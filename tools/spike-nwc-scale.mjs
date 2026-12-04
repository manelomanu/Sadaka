// ============================================================================
//  SPIKE DESECHABLE (Fase 0, DISTRIBUTION.md §3/§8) — NO es producción, NO commitear.
//  Pregunta: ¿puede un EJECUTOR manejar N conexiones NWC, tomar un SNAPSHOT de
//  presupuestos vivos (pre-chequeo, solo lectura) y disparar PAGOS en paralelo
//  (batch-fire)? ¿Dónde están los límites (relays, rate-limit por wallet, latencia)?
//
//  Reutiliza @getalby/sdk (NWCClient, NIP-47) que ya es dependencia del proyecto.
//  Node v20+ (v24 aquí) trae WebSocket global → sin polyfill.
//
//  Uso (desde la raíz del repo):
//    node tools/spike-nwc-scale.mjs                 # Nivel 1 (solo lectura)
//    node tools/spike-nwc-scale.mjs --spend         # + Nivel 2 (GASTA sats mínimos)
//    NWC_TEST_FILE=ruta node tools/spike-nwc-scale.mjs
//
//  Credenciales: tools/.nwc-test.json (GITIGNORED — secretos). Formato en
//  tools/.nwc-test.example.json. Nunca se imprime la cadena NWC (solo alias/pubkey).
// ============================================================================
import { readFileSync } from 'node:fs';
import { NWCClient } from '@getalby/sdk';

const CREDS = process.env.NWC_TEST_FILE || 'tools/.nwc-test.json';
const SPEND = process.argv.includes('--spend');

// --- Carga + normalización de credenciales -----------------------------------
let raw;
try { raw = JSON.parse(readFileSync(CREDS, 'utf8')); }
catch (e) {
  console.error(`\n[spike] No pude leer ${CREDS}: ${e.message}`);
  console.error('[spike] Copia tools/.nwc-test.example.json → tools/.nwc-test.json con cadenas NWC reales.\n');
  process.exit(1);
}
// Acepta array de strings, array de {label,url}, o { connections, level2 }.
const connsIn = Array.isArray(raw) ? raw : (raw.connections || []);
const conns = connsIn
  .map((c, i) => (typeof c === 'string' ? { label: `conn${i + 1}`, url: c } : { label: c.label || `conn${i + 1}`, url: c.url }))
  .filter((c) => typeof c.url === 'string' && c.url.startsWith('nostr+walletconnect://'));
if (conns.length === 0) { console.error('[spike] Sin conexiones NWC válidas en el fichero.'); process.exit(1); }

const level2 = (raw.level2 || {});
const SPEND_ENABLED = SPEND || level2.enabled === true;
const AMOUNT_SATS = Number(level2.amountSats) || 1;

// --- Utilidades ---------------------------------------------------------------
const now = () => performance.now();
const ms = (t) => Math.round(t);
const sats = (msat) => (msat == null ? null : Math.round(msat / 1000));
// Relay de la cadena NWC (sin exponer el secreto): sirve para ver qué conexiones
// COMPARTEN relay → el cuello de botella de rate-limit es por relay/proveedor.
function relayOf(url) {
  try { return new URL(url).searchParams.get('relay') || '(sin relay)'; } catch { return '(no parseable)'; }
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
console.log(' SPIKE NWC multi-donante (ejecutor) — Fase 0');
console.log('========================================================');
console.log(`Conexiones: ${conns.length}   Nivel 2 (gasto): ${SPEND_ENABLED ? `SÍ (${AMOUNT_SATS} sat/pago)` : 'no (solo lectura)'}`);
const relayGroups = conns.reduce((m, c) => { const r = relayOf(c.url); (m[r] ||= []).push(c.label); return m; }, {});
console.log('Relays NWC (conexiones que comparten relay = mismo límite):');
for (const [r, labels] of Object.entries(relayGroups)) console.log(`  ${r}  ←  ${labels.join(', ')}`);

// ============================================================================
//  NIVEL 1 — SNAPSHOT (solo lectura): conectar, getInfo/getBalance/getBudget.
// ============================================================================
console.log('\n── NIVEL 1: snapshot de presupuestos vivos (solo lectura) ──');
const clients = conns.map((c) => ({ ...c, client: new NWCClient({ nostrWalletConnectUrl: c.url }) }));

const snapStart = now();
const level1 = await Promise.all(clients.map(async (c) => {
  const info = await timed(() => c.client.getInfo());
  const bal = await timed(() => c.client.getBalance());
  const bud = await timed(() => c.client.getBudget()); // muchas wallets no lo soportan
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
    console.log(`     latencia: getInfo=${r.infoMs}ms  getBalance=${r.balanceMs}ms  getBudget=${r.budgetSupported ? r.budgetMs + 'ms' : 'NO SOPORTADO'}`);
    if (r.budget) console.log(`     budget: ${r.budget.usedSats}/${r.budget.totalSats} sat (periodo ${r.budget.period})`);
    if (r.methods) console.log(`     métodos NIP-47: ${r.methods.join(', ')}`);
  } else {
    console.log(`     ERROR: ${r.error}`);
  }
}
const live = level1.filter((r) => r.connected);
console.log(`\n  SNAPSHOT: ${live.length}/${conns.length} conexiones vivas, tomado en ${snapMs}ms (todas en paralelo).`);

// --- Sonda de rate-limit: ráfaga de getBalance sobre UNA conexión viva --------
if (live.length) {
  const target = clients.find((c) => c.label === live[0].label);
  const BURST = 8;
  console.log(`\n── Sonda de rate-limit: ${BURST}× getBalance en paralelo sobre "${target.label}" (${relayOf(target.url)}) ──`);
  const burstStart = now();
  const results = await Promise.all(Array.from({ length: BURST }, () => timed(() => target.client.getBalance())));
  const burstMs = ms(now() - burstStart);
  const oks = results.filter((r) => r.ok);
  const lat = oks.map((r) => r.ms);
  console.log(`  ${oks.length}/${BURST} OK en ${burstMs}ms  ·  latencia p50=${pct(lat, 50)}ms p90=${pct(lat, 90)}ms máx=${lat.length ? Math.max(...lat) : '-'}ms`);
  const errs = results.filter((r) => !r.ok);
  if (errs.length) console.log(`  ⚠️  ${errs.length} fallos en ráfaga (posible rate-limit): ${[...new Set(errs.map((e) => e.error))].join(' | ')}`);
  else console.log('  sin errores en ráfaga → el relay/wallet aguanta esta concurrencia puntual.');
}

// ============================================================================
//  NIVEL 2 — BATCH-FIRE (gasta): makeInvoice + payInvoice en paralelo.
//  Modo roundrobin self-contained: wallet i paga la factura emitida por wallet i+1.
// ============================================================================
let level2Report = null;
if (SPEND_ENABLED) {
  console.log('\n── NIVEL 2: batch-fire (GASTA sats reales) ──');
  const funded = live.filter((r) => (r.balanceSats ?? 0) >= AMOUNT_SATS + 1 && (!r.methods || (r.methods.includes('pay_invoice') && r.methods.includes('make_invoice'))));
  console.log(`  wallets financiadas y con pay/make_invoice: ${funded.map((f) => f.label).join(', ') || '(ninguna)'}`);
  if (funded.length < 2) {
    console.log('  ⚠️  Hacen falta ≥2 wallets financiadas para el roundrobin. Nivel 2 OMITIDO.');
    level2Report = { skipped: true, reason: 'need>=2 funded' };
  } else {
    const fc = funded.map((f) => clients.find((c) => c.label === f.label));
    // 1) makeInvoice en paralelo (cada wallet emite una factura de un solo uso).
    const amountMsat = AMOUNT_SATS * 1000;
    const invStart = now();
    const invoices = await Promise.all(fc.map((c) => timed(() => c.client.makeInvoice({ amount: amountMsat, description: `spike roundrobin ${c.label}` }))));
    const invMs = ms(now() - invStart);
    const madeOk = invoices.filter((r) => r.ok).length;
    console.log(`  makeInvoice: ${madeOk}/${fc.length} OK en ${invMs}ms (paralelo)  ·  factura de un solo uso por wallet`);

    // 2) emparejar: payer[i] paga la factura de payee[(i+1)%k]
    const pairs = [];
    for (let i = 0; i < fc.length; i++) {
      const payer = fc[i];
      const payeeInv = invoices[(i + 1) % fc.length];
      if (payeeInv.ok && payeeInv.value?.invoice) pairs.push({ payer, invoice: payeeInv.value.invoice, payeeLabel: fc[(i + 1) % fc.length].label });
    }
    // 3) payInvoice EN PARALELO (el batch-fire del ejecutor).
    const payStart = now();
    const pays = await Promise.all(pairs.map(async (p) => {
      const r = await timed(() => p.payer.client.payInvoice({ invoice: p.invoice }), 30000);
      return { from: p.payer.label, to: p.payeeLabel, ...r };
    }));
    const payMs = ms(now() - payStart);
    const paidOk = pays.filter((r) => r.ok && r.value?.preimage);
    for (const r of pays) {
      if (r.ok && r.value?.preimage) console.log(`     ✅ ${r.from} → ${r.to}: ${r.ms}ms  preimage=${r.value.preimage.slice(0, 12)}…  fees=${sats(r.value.fees_paid) ?? '?'}sat`);
      else console.log(`     ❌ ${r.from} → ${r.to}: ${r.ms}ms  ${r.ok ? 'SIN preimage' : 'ERROR: ' + r.error}`);
    }
    const lat = paidOk.map((r) => r.ms);
    const tput = payMs > 0 ? (paidOk.length / (payMs / 1000)) : 0;
    console.log(`\n  BATCH-FIRE: ${paidOk.length}/${pairs.length} pagos liquidados en ${payMs}ms (paralelo).`);
    console.log(`  latencia de pago p50=${pct(lat, 50)}ms p90=${pct(lat, 90)}ms máx=${lat.length ? Math.max(...lat) : '-'}ms  ·  throughput≈${tput.toFixed(1)} pagos/s`);
    level2Report = { pairs: pairs.length, paidOk: paidOk.length, payMs, p50: pct(lat, 50), p90: pct(lat, 90), tput };
  }
}

// --- cierre de conexiones -----------------------------------------------------
for (const c of clients) { try { c.client.close(); } catch { /* noop */ } }

// ============================================================================
//  VEREDICTO
// ============================================================================
console.log('\n========================================================');
console.log(' VEREDICTO');
console.log('========================================================');
const infoLat = live.map((r) => r.infoMs);
const balLat = live.map((r) => r.balanceMs);
const nRelays = Object.keys(relayGroups).length;
const budgetAny = live.some((r) => r.budgetSupported);

console.log(`\n1) Multi-conexión viable: ${live.length}/${conns.length} conexiones NWC vivas en un solo proceso.`);
console.log(`   Snapshot de ${live.length} presupuestos en ${snapMs}ms → un ejecutor SÍ puede fotografiar el estado antes de pagar.`);
console.log(`   Lectura: getInfo p50=${pct(infoLat, 50)}ms, getBalance p50=${pct(balLat, 50)}ms.`);
console.log(`   get_budget soportado por al menos una wallet: ${budgetAny ? 'SÍ' : 'NO'} → ${budgetAny ? 'presupuesto leíble directo' : 'si no, el ejecutor debe LLEVAR LA CUENTA del gasto él mismo (NWC a veces no expone budget)'}.`);
if (SPEND_ENABLED && level2Report && !level2Report.skipped) {
  console.log(`\n2) Batch-fire viable: ${level2Report.paidOk}/${level2Report.pairs} pagos en paralelo liquidados (preimage), ${level2Report.payMs}ms, ≈${level2Report.tput.toFixed(1)} pagos/s.`);
  console.log('   makeInvoice de un solo uso + payInvoice en paralelo funcionan → el modelo de factura-de-un-solo-uso de DISTRIBUTION §4 se sostiene en la mecánica.');
} else {
  console.log('\n2) Batch-fire: NO ejecutado (Nivel 2 off o <2 wallets financiadas). Corre con --spend y 2+ wallets con sats para medirlo.');
}

console.log('\n3) Cuellos de botella (medidos + razonados):');
console.log(`   · RELAY compartido por proveedor: ${nRelays} relay(s) distinto(s) para ${conns.length} conexiones. Varias conexiones del MISMO proveedor (p.ej. 2× Coinos) COMPARTEN su relay → el rate-limit es POR RELAY/PROVEEDOR, no por conexión. Es el límite dominante al escalar.`);
console.log('   · LATENCIA por operación (cientos de ms típicos): cada comando NWC es un round-trip cifrado por relay Nostr. A mayor N en paralelo contra un mismo relay, la cola crece.');
console.log('   · RATE-LIMIT de wallets custodiales (Coinos/Alby) y de relays: ráfagas grandes pueden ser throttled o cortadas (ver sonda arriba).');
console.log('   · get_budget no universal → contabilidad propia obligatoria en el ejecutor.');

console.log('\n4) Escala a cientos/miles (razonado desde lo medido, NO probado literal):');
console.log('   · El límite NO es tener N clientes NWC en memoria (barato); es la CONCURRENCIA CONTRA CADA RELAY. Con ~L ms por pago y un relay que tolera C en vuelo, el throughput por relay ≈ C/L·1000 pagos/s → se escala repartiendo donantes entre MUCHOS proveedores/relays, no apilándolos en uno.');
console.log('   · Mitigaciones: (a) ventana de batch + límite de concurrencia POR RELAY con backoff ante throttle; (b) diversificar proveedores/relays de donantes; (c) relay propio para los donantes que lo permitan; (d) separar SNAPSHOT (lectura, cacheable) del FIRE (escritura) y reusar clientes persistentes; (e) contabilidad de presupuesto en el ejecutor (no depender de get_budget); (f) reintento→siguiente-donante ante fallo/timeout (ya es la robustez de DISTRIBUTION §5); (g) colas por ronda en vez de un disparo único masivo.');
console.log('   · Factura de un solo uso = coordinación sin coordinador (el 2º pagador rebota) → encaja con escalado horizontal.');

console.log('\n5) Conclusión Fase 0: la mecánica multi-conexión NWC es' + (live.length >= 2 ? ' VIABLE para un ejecutor' : ' NO CONCLUYENTE (conecta ≥2 wallets para confirmar)') + '.');
console.log('   El riesgo real NO es "el ejecutor no puede"; es rate-limit/latencia por relay a escala → se gestiona con concurrencia acotada + diversificación + reintentos, no con un único relay. Validar el batch-fire con --spend antes de construir la Fase 1.\n');

process.exit(0);
