// ============================================================================
//  Receptor de demo. Hace el handshake completo contra el adjudicador y, además
//  de ejecutarlo, IMPRIME los comandos curl listos para pegar (el claim firmado
//  no se puede componer a mano en curl; esta herramienta te lo da hecho).
//
//  Uso:  npm run demo:claim [event_id] [device_anchor] [destination]
//  Env:  ADJ_URL (def. http://localhost:8787), DEMO_DESTINATION
// ============================================================================
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { KIND } from '../src/protocol';

const BASE = process.env.ADJ_URL || 'http://localhost:8787';
const EVENT_ID = process.argv[2] || 'evt_demo_venezuela_2026';
const DEVICE_ANCHOR = process.argv[3] || 'demo-device-001';
const DESTINATION = process.argv[4] || process.env.DEMO_DESTINATION || 'demo-recipient@example.com';

const sk = generateSecretKey();
const pk = getPublicKey(sk); // pubkey efímera del receptor (PROTOCOL.md §7: por evento)

async function main() {
  // 1) Pedir challenge (sin firma: el receptor no tiene relación previa).
  const chRes = await fetch(`${BASE}/challenge`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event_id: EVENT_ID, recipient_pubkey: pk }),
  });
  const ch = await chRes.json();
  if (!chRes.ok) { console.error('challenge falló:', ch); process.exit(1); }
  console.log('\n== 1) CHALLENGE ==');
  console.log(`# curl -s -X POST ${BASE}/challenge -H 'content-type: application/json' \\`);
  console.log(`#   -d '{"event_id":"${EVENT_ID}","recipient_pubkey":"${pk}"}' | jq`);
  console.log('nonce:', ch.nonce, '| expira:', new Date(ch.expiresAt).toISOString());

  // 2) Construir y firmar el claim. TODO lo que el adjudicador verifica va DENTRO
  //    del contenido firmado (nonce, liveness, ubicación, ancla, destino, pubkey).
  const claimContent = {
    type: 'claim',
    event_id: EVENT_ID,
    nonce: ch.nonce,
    liveness: true,
    location: { insideGeofence: true, coarseCell: 'cell_demo_laguaira_03' },
    device_anchor: DEVICE_ANCHOR,
    destination: DESTINATION,
    recipient_pubkey: pk,
  };
  const claim = finalizeEvent(
    { kind: KIND.CLAIM, created_at: Math.floor(Date.now() / 1000), tags: [['e_ref', EVENT_ID]], content: JSON.stringify(claimContent) },
    sk
  );

  console.log('\n== 2) CLAIM firmado (curl listo para pegar) ==');
  console.log(`curl -s -X POST ${BASE}/claim -H 'content-type: application/json' \\`);
  console.log(`  -d '${JSON.stringify(claim)}' | jq`);

  // 3) Enviarlo y mostrar la respuesta.
  const clRes = await fetch(`${BASE}/claim`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claim),
  });
  const cert = await clRes.json();
  console.log('\n== 3) Respuesta del adjudicador ==');
  console.log(JSON.stringify(cert, null, 2));
  if (!clRes.ok) process.exit(1);

  // 4) Comandos de liquidación (simula la pata de pago Lightning).
  const fakePreimage = 'ff'.repeat(32);
  console.log('\n== 4) Liquidación (simula el preimage del pago) ==');
  console.log('# ÉXITO → nullifier GASTADO, estado "pagado":');
  console.log(`curl -s -X POST ${BASE}/settlement -H 'content-type: application/json' \\`);
  console.log(`  -d '{"claim_id":"${cert.claim_id}","result":"success","preimage":"${fakePreimage}","sats":16000}' | jq`);
  console.log('\n# FALLO → libera el nullifier, reclamo reintentable:');
  console.log(`curl -s -X POST ${BASE}/settlement -H 'content-type: application/json' \\`);
  console.log(`  -d '{"claim_id":"${cert.claim_id}","result":"failure"}' | jq`);
  console.log('\n# Dashboard:');
  console.log(`curl -s ${BASE}/dashboard/${EVENT_ID} | jq`);
}

main().catch((e) => { console.error(e); process.exit(1); });
