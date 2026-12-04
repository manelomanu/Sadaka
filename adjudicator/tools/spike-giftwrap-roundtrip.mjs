// ============================================================================
//  THROWAWAY SPIKE (STEP C, stage 1) — NOT production code, NOT wired in.
//  Goal: retire the MEDIUM-vs-LARGE unknown of the cheap "claim over Nostr",
//  by testing the BIDIRECTIONAL client↔adjudicator gift-wrap round-trip (NIP-17:
//  NIP-44 + NIP-59 sealing) against B.1's LOCAL relay. It reuses nip17 from
//  nostr-tools (the crypto is already done) and the SAME SimplePool plumbing as B.
//
//  Usage (from adjudicator/):   node tools/spike-giftwrap-roundtrip.mjs
//  Self-contained: it starts its own local relay (tools/relay.mjs) on a separate
//  port and kills it on exit. It touches neither adjudicator.ts/adjudicator.js nor commits.
//
//  What it does NOT do (on purpose): it does not build the production listener, it does not
//  use the real ADJ_SK (it generates a stand-in; the identity is trivial to wire —
//  what the spike validates is the MECHANISM, not the key).
// ============================================================================
import { spawn } from 'node:child_process';
import { SimplePool } from 'nostr-tools/pool';
import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent } from 'nostr-tools/pure';
import { wrapEvent, unwrapEvent } from 'nostr-tools/nip17';

const GIFT_WRAP = 1059;             // NIP-59 (confirmed: nostr-tools kinds.GiftWrap)
const KIND_CLAIM = 1111;            // == KIND.CLAIM of the real adjudicator
const PORT = 10599;                 // separate port: does not clash with `npm run relay` (10547)
const RELAY = `ws://127.0.0.1:${PORT}`;
const now = () => Math.floor(Date.now() / 1000);
const withTimeout = (p, ms, fb) => Promise.race([p, new Promise((r) => setTimeout(() => r(fb), ms))]);

// --- 0) Starts B.1's local relay as a child, waits until it listens -----------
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

// --- Identities --------------------------------------------------------------
const clientSK = generateSecretKey();              // recipient's ephemeral key (one per event)
const clientPK = getPublicKey(clientSK);
const adjSK = generateSecretKey();                 // STAND-IN for the real ADJ_SK (config.ts)
const adjPK = getPublicKey(adjSK);
console.log('\nSPIKE gift-wrap round-trip (NIP-17) contra relay local\n');
console.log('  cliente (efímera):', clientPK.slice(0, 12) + '…');
console.log('  adjudicador:      ', adjPK.slice(0, 12) + '…  (ADJ_SK de pie-de-foto)\n');

// ============================================================================
//  ROUND A — challenge-request (JSON text) → challenge response
// ============================================================================
console.log('── RONDA A: challenge-request → challenge (ida y vuelta) ──');
const reqA = { request_id: 'req_' + Math.random().toString(36).slice(2, 10), type: 'challenge', event_id: 'evt_demo', recipient_pubkey: clientPK };
const wrapA = wrapEvent(clientSK, { publicKey: adjPK }, JSON.stringify(reqA));   // 1059 → adjPK
check(wrapA.kind === GIFT_WRAP, `el sobre del cliente es kind ${GIFT_WRAP} (gift-wrap)`);
check(wrapA.tags.some((t) => t[0] === 'p' && t[1] === adjPK), 'lleva #p = pubkey del adjudicador (filtrable)');
const skewA = now() - wrapA.created_at;
console.log(`     created_at del sobre: ${skewA}s en el PASADO respecto a ahora (NIP-59 aleatoriza)`);
await publish(wrapA);

// Adjudicator side: subscribes by #p=adjPK, unwraps, processes, replies.
const inboxAdj = await query({ kinds: [GIFT_WRAP], '#p': [adjPK] });
check(inboxAdj.length >= 1, `el adjudicador recibe ${inboxAdj.length} gift-wrap(s) por #p`);
const rumorA = unwrapEvent(inboxAdj[0], adjSK);
const bodyA = JSON.parse(rumorA.content);
check(bodyA.request_id === reqA.request_id, 'el adjudicador lee el rumor correcto (request_id coincide)');
check(rumorA.pubkey === clientPK, 'correlación: rumor.pubkey === pubkey efímera del cliente (remitente autenticado por el sello)');
// Reply → wrapped to the client's ephemeral key.
const respA = { request_id: reqA.request_id, ok: true, type: 'challenge', nonce: 'nonce_' + Math.random().toString(36).slice(2, 8) };
await publish(wrapEvent(adjSK, { publicKey: clientPK }, JSON.stringify(respA)));

// Client side: subscribes by #p=ephemeral, unwraps the reply.
const inboxCli = await query({ kinds: [GIFT_WRAP], '#p': [clientPK] });
const respUnwrapped = inboxCli.map((w) => { try { return JSON.parse(unwrapEvent(w, clientSK).content); } catch { return null; } }).filter(Boolean);
const matchA = respUnwrapped.find((r) => r.request_id === reqA.request_id);
check(!!matchA, 'el cliente recibe y desenvuelve la respuesta correlada (request_id)');
check(matchA?.nonce === respA.nonce, `round-trip A COMPLETO: nonce "${matchA?.nonce}" de vuelta`);

// ============================================================================
//  ROUND B — SIGNED claim kind 1111 (the same event as the real flow) → cert
// ============================================================================
console.log('\n── RONDA B: claim firmado (kind 1111) → certificado (ida y vuelta) ──');
const claim = finalizeEvent(
  { kind: KIND_CLAIM, created_at: now(), tags: [['e_ref', 'evt_demo']],
    content: JSON.stringify({ type: 'claim', event_id: 'evt_demo', nonce: respA.nonce, liveness: true, recipient_pubkey: clientPK }) },
  clientSK
);
check(verifyEvent(claim), 'el claim kind 1111 está bien firmado ANTES de envolver');
const wrapB = wrapEvent(clientSK, { publicKey: adjPK }, JSON.stringify(claim)); // the whole claim as payload
await publish(wrapB);
const inboxAdj2 = await query({ kinds: [GIFT_WRAP], '#p': [adjPK] });
// Takes the envelope whose rumor is a claim (not round A's challenge-request).
let innerClaim = null;
for (const w of inboxAdj2) { try { const r = JSON.parse(unwrapEvent(w, adjSK).content); if (r.kind === KIND_CLAIM) innerClaim = r; } catch { /* foreign */ } }
check(!!innerClaim, 'el adjudicador desenvuelve el claim 1111 intacto');
check(innerClaim && verifyEvent(innerClaim), 'la FIRMA del claim sobrevive al gift-wrap (verifyEvent === true tras desenvolver)');
check(innerClaim?.id === claim.id, 'es el MISMO evento (id idéntico) — cero mutación del payload firmado');
const cert = { request_id: claim.id, ok: true, type: 'claim_certificate', claim_id: claim.id };
await publish(wrapEvent(adjSK, { publicKey: clientPK }, JSON.stringify(cert)));
const inboxCli2 = await query({ kinds: [GIFT_WRAP], '#p': [clientPK] });
const gotCert = inboxCli2.map((w) => { try { return JSON.parse(unwrapEvent(w, clientSK).content); } catch { return null; } }).filter(Boolean).find((r) => r.type === 'claim_certificate' && r.claim_id === claim.id);
check(!!gotCert, 'round-trip B COMPLETO: el cliente recibe el certificado correlado al claim');

// ============================================================================
//  COST PROBES (what decides MEDIUM vs LARGE)
// ============================================================================
console.log('\n── SONDAS DE COSTE ──');
// (1) randomized created_at: a since=now filter MISSES the event.
const sinceNow = await query({ kinds: [GIFT_WRAP], '#p': [adjPK], since: now() });
console.log(`  · since=ahora → ${sinceNow.length} eventos (vs ${inboxAdj2.length} sin since). ` +
  `${sinceNow.length < inboxAdj2.length ? 'CONFIRMADO: no filtrar por since; suscribir ancho por #p+kind.' : '(sin efecto aquí)'}`);
// (2) Reprocessing: a 2nd query returns THE SAME envelopes → a seen-set is needed.
const again = await query({ kinds: [GIFT_WRAP], '#p': [adjPK] });
console.log(`  · 2ª query sin dedup → ${again.length} sobres (los mismos). CONFIRMADO: el listener necesita un seen-set por id.`);
// (3) Correlation: there is no native RPC; it is solved with a request_id inside the rumor
//     + rumor.pubkey (sender, authenticated by the NIP-59 seal). Already exercised above.
console.log('  · correlación: request_id en el rumor + rumor.pubkey autenticado por el sello. Suficiente, sin RPC nativo.');

// --- Shutdown ----------------------------------------------------------------
pool.close([RELAY]);
relay.kill();
console.log('\n' + (fail ? '❌ SPIKE: algún check falló (ver arriba).' : '✅ SPIKE OK: round-trip gift-wrap bidireccional limpio en ambas direcciones.'));
process.exit(fail ? 1 : 0);
