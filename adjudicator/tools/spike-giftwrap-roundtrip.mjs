// ============================================================================
//  SPIKE DESECHABLE (PASO C, etapa 1) — NO es código de producción, NO se wira.
//  Objetivo: retirar la incógnita MEDIO-vs-GRANDE del "reclamo por Nostr" barato,
//  probando el round-trip gift-wrap BIDIRECCIONAL cliente↔adjudicador (NIP-17:
//  NIP-44 + sellado NIP-59) contra el relay LOCAL de B.1. Reutiliza nip17 de
//  nostr-tools (la cripto ya está hecha) y la MISMA fontanería SimplePool que B.
//
//  Uso (desde adjudicator/):   node tools/spike-giftwrap-roundtrip.mjs
//  Auto-contenido: arranca su propio relay local (tools/relay.mjs) en un puerto
//  aparte y lo mata al salir. No toca adjudicator.ts/adjudicator.js ni commitea.
//
//  Qué NO hace (a propósito): no construye el listener de producción, no usa el
//  ADJ_SK real (genera uno de pie-de-foto; la identidad es trivial de cablear —
//  lo que el spike valida es el MECANISMO, no la clave).
// ============================================================================
import { spawn } from 'node:child_process';
import { SimplePool } from 'nostr-tools/pool';
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import { wrapEvent, unwrapEvent } from 'nostr-tools/nip17';

const GIFT_WRAP = 1059;             // NIP-59 (confirmado: nostr-tools kinds.GiftWrap)
const KIND_CLAIM = 1111;            // == KIND.CLAIM del adjudicador real
const PORT = 10599;                 // puerto aparte: no choca con `npm run relay` (10547)
const RELAY = `ws://127.0.0.1:${PORT}`;
const now = () => Math.floor(Date.now() / 1000);
const withTimeout = (p, ms, fb) => Promise.race([p, new Promise((r) => setTimeout(() => r(fb), ms))]);

// --- 0) Arranca el relay local de B.1 como hijo, espera a que escuche ---------
const relay = spawn('node', ['tools/relay.mjs'], { env: { ...process.env, RELAY_PORT: String(PORT) } });
await new Promise((resolve) => {
  const onData = (d) => { if (d.toString().includes('escuchando')) { relay.stdout.off('data', onData); resolve(); } };
  relay.stdout.on('data', onData);
  setTimeout(resolve, 1500); // fallback
});
relay.stdout.on('data', (d) => process.stdout.write('    [relay] ' + d.toString().replace(/\n$/, '') + '\n'));

const pool = new SimplePool();
const publish = async (ev) => { try { await Promise.any(pool.publish([RELAY], ev)); } catch (e) { console.log('  publish err', e?.message); } };
const query = (filter) => withTimeout(pool.querySync([RELAY], filter), 4000, []);
let fail = false;
const check = (cond, msg) => { console.log(`  ${cond ? '✅' : '❌'} ${msg}`); if (!cond) fail = true; };

// --- Identidades -------------------------------------------------------------
const clientSK = generateSecretKey();              // efímera del receptor (una por evento)
const clientPK = getPublicKey(clientSK);
const adjSK = generateSecretKey();                 // PIE DE FOTO del ADJ_SK real (config.ts)
const adjPK = getPublicKey(adjSK);
console.log('\nSPIKE gift-wrap round-trip (NIP-17) contra relay local\n');
console.log('  cliente (efímera):', clientPK.slice(0, 12) + '…');
console.log('  adjudicador:      ', adjPK.slice(0, 12) + '…  (ADJ_SK de pie-de-foto)\n');

// ============================================================================
//  RONDA A — challenge-request (texto JSON) → challenge response
// ============================================================================
console.log('── RONDA A: challenge-request → challenge (ida y vuelta) ──');
const reqA = { request_id: 'req_' + Math.random().toString(36).slice(2, 10), type: 'challenge', event_id: 'evt_demo', recipient_pubkey: clientPK };
const wrapA = wrapEvent(clientSK, { publicKey: adjPK }, JSON.stringify(reqA));   // 1059 → adjPK
check(wrapA.kind === GIFT_WRAP, `el sobre del cliente es kind ${GIFT_WRAP} (gift-wrap)`);
check(wrapA.tags.some((t) => t[0] === 'p' && t[1] === adjPK), 'lleva #p = pubkey del adjudicador (filtrable)');
const skewA = now() - wrapA.created_at;
console.log(`     created_at del sobre: ${skewA}s en el PASADO respecto a ahora (NIP-59 aleatoriza)`);
await publish(wrapA);

// Lado adjudicador: suscribe por #p=adjPK, desenvuelve, procesa, responde.
const inboxAdj = await query({ kinds: [GIFT_WRAP], '#p': [adjPK] });
check(inboxAdj.length >= 1, `el adjudicador recibe ${inboxAdj.length} gift-wrap(s) por #p`);
const rumorA = unwrapEvent(inboxAdj[0], adjSK);
const bodyA = JSON.parse(rumorA.content);
check(bodyA.request_id === reqA.request_id, 'el adjudicador lee el rumor correcto (request_id coincide)');
check(rumorA.pubkey === clientPK, 'correlación: rumor.pubkey === pubkey efímera del cliente (remitente autenticado por el sello)');
// Respuesta → envuelta hacia la efímera del cliente.
const respA = { request_id: reqA.request_id, ok: true, type: 'challenge', nonce: 'nonce_' + Math.random().toString(36).slice(2, 8) };
await publish(wrapEvent(adjSK, { publicKey: clientPK }, JSON.stringify(respA)));

// Lado cliente: suscribe por #p=efímera, desenvuelve la respuesta.
const inboxCli = await query({ kinds: [GIFT_WRAP], '#p': [clientPK] });
const respUnwrapped = inboxCli.map((w) => { try { return JSON.parse(unwrapEvent(w, clientSK).content); } catch { return null; } }).filter(Boolean);
const matchA = respUnwrapped.find((r) => r.request_id === reqA.request_id);
check(!!matchA, 'el cliente recibe y desenvuelve la respuesta correlada (request_id)');
check(matchA?.nonce === respA.nonce, `round-trip A COMPLETO: nonce "${matchA?.nonce}" de vuelta`);

// ============================================================================
//  RONDA B — claim FIRMADO kind 1111 (el mismo evento del flujo real) → cert
// ============================================================================
console.log('\n── RONDA B: claim firmado (kind 1111) → certificado (ida y vuelta) ──');
const claim = finalizeEvent(
  { kind: KIND_CLAIM, created_at: now(), tags: [['e_ref', 'evt_demo']],
    content: JSON.stringify({ type: 'claim', event_id: 'evt_demo', nonce: respA.nonce, liveness: true, recipient_pubkey: clientPK }) },
  clientSK
);
check(verifyEvent(claim), 'el claim kind 1111 está bien firmado ANTES de envolver');
const wrapB = wrapEvent(clientSK, { publicKey: adjPK }, JSON.stringify(claim)); // el claim entero como payload
await publish(wrapB);
const inboxAdj2 = await query({ kinds: [GIFT_WRAP], '#p': [adjPK] });
// Toma el sobre cuyo rumor es un claim (no el challenge-request de la ronda A).
let innerClaim = null;
for (const w of inboxAdj2) { try { const r = JSON.parse(unwrapEvent(w, adjSK).content); if (r.kind === KIND_CLAIM) innerClaim = r; } catch { /* ajeno */ } }
check(!!innerClaim, 'el adjudicador desenvuelve el claim 1111 intacto');
check(innerClaim && verifyEvent(innerClaim), 'la FIRMA del claim sobrevive al gift-wrap (verifyEvent === true tras desenvolver)');
check(innerClaim?.id === claim.id, 'es el MISMO evento (id idéntico) — cero mutación del payload firmado');
const cert = { request_id: claim.id, ok: true, type: 'claim_certificate', claim_id: claim.id };
await publish(wrapEvent(adjSK, { publicKey: clientPK }, JSON.stringify(cert)));
const inboxCli2 = await query({ kinds: [GIFT_WRAP], '#p': [clientPK] });
const gotCert = inboxCli2.map((w) => { try { return JSON.parse(unwrapEvent(w, clientSK).content); } catch { return null; } }).filter(Boolean).find((r) => r.type === 'claim_certificate' && r.claim_id === claim.id);
check(!!gotCert, 'round-trip B COMPLETO: el cliente recibe el certificado correlado al claim');

// ============================================================================
//  SONDAS DE COSTE (lo que decide MEDIO vs GRANDE)
// ============================================================================
console.log('\n── SONDAS DE COSTE ──');
// (1) created_at aleatorizado: un filtro since=ahora PIERDE el evento.
const sinceNow = await query({ kinds: [GIFT_WRAP], '#p': [adjPK], since: now() });
console.log(`  · since=ahora → ${sinceNow.length} eventos (vs ${inboxAdj2.length} sin since). ` +
  `${sinceNow.length < inboxAdj2.length ? 'CONFIRMADO: no filtrar por since; suscribir ancho por #p+kind.' : '(sin efecto aquí)'}`);
// (2) Reproceso: una 2ª query devuelve LOS MISMOS sobres → hace falta seen-set.
const again = await query({ kinds: [GIFT_WRAP], '#p': [adjPK] });
console.log(`  · 2ª query sin dedup → ${again.length} sobres (los mismos). CONFIRMADO: el listener necesita un seen-set por id.`);
// (3) Correlación: no hay RPC nativo; se resuelve con un request_id dentro del rumor
//     + rumor.pubkey (remitente, autenticado por el sello NIP-59). Ya ejercido arriba.
console.log('  · correlación: request_id en el rumor + rumor.pubkey autenticado por el sello. Suficiente, sin RPC nativo.');

// --- Cierre ------------------------------------------------------------------
pool.close([RELAY]);
relay.kill();
console.log('\n' + (fail ? '❌ SPIKE: algún check falló (ver arriba).' : '✅ SPIKE OK: round-trip gift-wrap bidireccional limpio en ambas direcciones.'));
process.exit(fail ? 1 : 0);
