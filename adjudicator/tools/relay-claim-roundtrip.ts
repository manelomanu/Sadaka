// ============================================================================
//  Round-trip del RECLAMO por relays (PASO C, etapa 3) — ejercita el listener
//  REAL (src/relay-listener.ts) + el núcleo REAL (issueChallenge/certifyClaim sobre
//  SQLite), no un fake. Es la cobertura honesta de seen-set + idempotencia que los
//  tests de vitest (pool falso, lado cliente) no pueden dar, y además el smoke-test
//  de preparación para la prueba en navegador.
//
//  Uso (desde adjudicator/):   npm run relay:claim
//  Auto-contenido: db TEMPORAL (no toca .data/), relay LOCAL propio en un puerto
//  aparte (lo arranca y lo mata). Siembra guardianes + evento, arranca el listener,
//  y actúa como CLIENTE (wrap → publish → await → unwrap) con cripto NIP-17 real.
// ============================================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { SimplePool } from 'nostr-tools/pool';
import { wrapEvent, unwrapEvent } from 'nostr-tools/nip17';

const PORT = Number(process.env.RELAY_PORT) || 10548; // aparte de 10547 (npm run relay)
const RELAY = `ws://127.0.0.1:${PORT}`;
const EVENT_ID = 'evt_relayclaim_test';
const KIND_GIFT_WRAP = 1059;
const now = () => Math.floor(Date.now() / 1000);
const withTimeout = <T>(p: Promise<T>, ms: number, fb: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fb), ms))]);

let failed = false;
const check = (cond: boolean, msg: string) => { console.log(`  ${cond ? '✅' : '❌'} ${msg}`); if (!cond) failed = true; };

// --- Guardianes + entorno TEMPORAL (antes de importar config/db) -------------
const guardians = Array.from({ length: 3 }, () => { const sk = generateSecretKey(); return { sk, pubkey: getPublicKey(sk) }; });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sadaka-relayclaim-'));
process.env.ADJ_DATA_DIR = tmpDir;
process.env.LOCAL_RELAY_URL = RELAY;
process.env.GUARDIAN_THRESHOLD = '2';
process.env.GUARDIAN_PUBKEYS = guardians.map((g) => g.pubkey).join(',');

// --- Arranca el relay local (tools/relay.mjs) en el puerto aparte ------------
const relayPath = fileURLToPath(new URL('./relay.mjs', import.meta.url));
const relay = spawn('node', [relayPath], { env: { ...process.env, RELAY_PORT: String(PORT) } });
await new Promise<void>((resolve) => {
  const onData = (d: Buffer) => { if (d.toString().includes('escuchando')) { relay.stdout.off('data', onData); resolve(); } };
  relay.stdout.on('data', onData);
  setTimeout(resolve, 1500);
});

// --- Imports dinámicos (ya con el entorno fijado) ----------------------------
const { KIND } = await import('../src/protocol.js');
const { ADJ_SK, ADJ_PK } = await import('../src/config.js');
const { issueChallenge, certifyClaim, ingestAuthorization } = await import('../src/adjudicator.js');
const { startRelayListener } = await import('../src/relay-listener.js');

console.log('\nRound-trip del RECLAMO por relays (listener + núcleo REALES)\n');
console.log('  relay:', RELAY, '  db temporal:', tmpDir);
console.log('  adjudicador:', ADJ_PK.slice(0, 12) + '…\n');

// --- Siembra: autorización del evento firmada 2-de-3 -------------------------
const auth = {
  event_id: EVENT_ID,
  name: { es: 'Test', en: 'Test' },
  geofence: { kind: 'polygon', label: 'Zona', polygon: [[-67.1, 10.4], [-66.75, 10.4], [-66.75, 10.66], [-67.1, 10.66], [-67.1, 10.4]] },
  window: { opensAt: Date.now() - 1e5, closesAt: Date.now() + 1e8 },
  capFiatUsd: 0.1, maxClaimsPerCell: 100, budgetFiatUsd: 50000,
  adjudicators: [ADJ_PK],
  adjudicator: { pubkey: ADJ_PK, http: 'http://localhost:8787', relays: [RELAY] },
};
const content = JSON.stringify(auth);
const authEvents = guardians.map((g) => finalizeEvent({ kind: KIND.EVENT_AUTHORIZATION, created_at: now(), tags: [['d', EVENT_ID]], content }, g.sk));
ingestAuthorization(authEvents);
console.log('  evento sembrado:', EVENT_ID, '\n');

// --- Arranca el listener REAL ------------------------------------------------
const pool = new SimplePool();
const listener = startRelayListener({ pool, relays: [RELAY], adjSk: ADJ_SK, adjPk: ADJ_PK, deps: { issueChallenge, certifyClaim }, log: () => {} });

// --- Helper cliente: wrap → publish → await reply correlada ------------------
const DEVICE_ANCHOR = 'anchor_integration_test';
async function sendAndAwait(reqObj: any, cliSk: Uint8Array, cliPk: string): Promise<any> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: any) => { if (done) return; done = true; try { sub.close(); } catch {} resolve(v); };
    const sub = pool.subscribeMany([RELAY], { kinds: [KIND_GIFT_WRAP], '#p': [cliPk] }, {
      onevent(wrap: any) {
        let rumor; try { rumor = unwrapEvent(wrap, cliSk); } catch { return; }
        if (rumor.pubkey !== ADJ_PK) return; // responder-auth
        let body; try { body = JSON.parse(rumor.content); } catch { return; }
        if (body.request_id !== reqObj.request_id) return;
        finish(body);
      },
    });
    setTimeout(() => finish(null), 4000);
    (async () => { try { await Promise.any(pool.publish([RELAY], wrapEvent(cliSk, { publicKey: ADJ_PK }, JSON.stringify(reqObj)))); } catch {} })();
  });
}

function signClaim(cliSk: Uint8Array, cliPk: string, nonce: string) {
  const c = {
    type: 'claim', event_id: EVENT_ID, nonce, liveness: true,
    location: { insideGeofence: true, coarseCell: 'cell_1_1' },
    device_anchor: DEVICE_ANCHOR, destination: 'demo@example.com', recipient_pubkey: cliPk,
  };
  return finalizeEvent({ kind: KIND.CLAIM, created_at: now(), tags: [['e_ref', EVENT_ID]], content: JSON.stringify(c) }, cliSk);
}

// === RONDA 1: challenge + claim felices → certificado ========================
console.log('── RONDA 1: challenge + claim (ida y vuelta) ──');
const cliSk = generateSecretKey(); const cliPk = getPublicKey(cliSk);
const ch1 = await sendAndAwait({ request_id: 'rid_ch1', type: 'challenge', event_id: EVENT_ID }, cliSk, cliPk);
check(!!ch1 && ch1.ok === true && typeof ch1.nonce === 'string', `challenge por relays → nonce (${ch1?.nonce?.slice(0, 10)}…)`);
const claim1 = signClaim(cliSk, cliPk, ch1.nonce);
const cl1 = await sendAndAwait({ request_id: claim1.id, type: 'claim', claim: claim1 }, cliSk, cliPk);
check(!!cl1 && cl1.ok === true && !!cl1.claim_id && !!cl1.certificate, 'claim por relays → certificado (núcleo real)');

// === RONDA 2: reintento MISMO dispositivo → already_pending (sin doble gasto) =
console.log('\n── RONDA 2: reintento idempotente (mismo device_anchor) ──');
const cliSk2 = generateSecretKey(); const cliPk2 = getPublicKey(cliSk2);
const ch2 = await sendAndAwait({ request_id: 'rid_ch2', type: 'challenge', event_id: EVENT_ID }, cliSk2, cliPk2);
const claim2 = signClaim(cliSk2, cliPk2, ch2.nonce); // mismo DEVICE_ANCHOR → mismo nullifier
const cl2 = await sendAndAwait({ request_id: claim2.id, type: 'claim', claim: claim2 }, cliSk2, cliPk2);
check(!!cl2 && cl2.ok === false && cl2.reason === 'already_pending', `reintento → already_pending (fue: ${cl2?.reason})`);

// === RONDA 3: seen-set → un gift-wrap DUPLICADO no genera 2ª respuesta ========
console.log('\n── RONDA 3: seen-set (sobre duplicado) ──');
const cliSk3 = generateSecretKey(); const cliPk3 = getPublicKey(cliSk3);
const dupReq = { request_id: 'rid_dup', type: 'challenge', event_id: EVENT_ID };
const dupWrap = wrapEvent(cliSk3, { publicKey: ADJ_PK }, JSON.stringify(dupReq));
let replies = 0;
const subDup = pool.subscribeMany([RELAY], { kinds: [KIND_GIFT_WRAP], '#p': [cliPk3] }, {
  onevent(wrap: any) { try { const r = JSON.parse(unwrapEvent(wrap, cliSk3).content); if (r.request_id === 'rid_dup') replies++; } catch {} },
});
await Promise.any(pool.publish([RELAY], dupWrap));
await Promise.any(pool.publish([RELAY], dupWrap)); // MISMO id (duplicado)
await withTimeout(new Promise((r) => setTimeout(r, 1200)), 1300, null); // deja fluir
subDup.close();
check(replies === 1, `sobre duplicado → ${replies} respuesta(s) (esperado 1: seen-set del listener real)`);

// --- Cierre ------------------------------------------------------------------
listener.close();
pool.close([RELAY]);
relay.kill();
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
console.log('\n' + (failed ? '❌ RELAY-CLAIM: algún check falló (ver arriba).' : '✅ RELAY-CLAIM OK: listener real + núcleo real por relays (challenge+claim, idempotencia, seen-set).'));
process.exit(failed ? 1 : 0);
