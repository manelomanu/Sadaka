// ============================================================================
//  Demo seed: generates 3 guardians (persisted in .data/guardians.json),
//  builds the authorization of the Venezuela-2026 event, signs it with all 3
//  (2-of-3 threshold satisfied) and stores it. Idempotent: it reuses existing
//  guardians and adjudicator key.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools/pure';
import { SimplePool } from 'nostr-tools/pool';
import { DATA_DIR, ADJ_PK, ADJ_HTTP, DISCOVERY_RELAYS, GUARDIAN_THRESHOLD } from './config';
import { KIND } from './protocol';
import { ingestAuthorization } from './adjudicator';
import './db';

const gpath = path.join(DATA_DIR, 'guardians.json');

interface Guardian { name: string; sk: string; pubkey: string; }
let guardians: Guardian[];
if (fs.existsSync(gpath)) {
  guardians = (JSON.parse(fs.readFileSync(gpath, 'utf8')) as { guardians: Guardian[] }).guardians;
  console.log('[seed] guardianes reutilizados de .data/guardians.json');
} else {
  guardians = Array.from({ length: 3 }, (_, i) => {
    const sk = generateSecretKey();
    return { name: `guardian_${i + 1}`, sk: Buffer.from(sk).toString('hex'), pubkey: getPublicKey(sk) };
  });
  fs.writeFileSync(gpath, JSON.stringify({ threshold: GUARDIAN_THRESHOLD, guardians }, null, 2), { mode: 0o600 });
  console.log('[seed] 3 guardianes generados y guardados en .data/guardians.json');
}

// Writes the CLIENT'S ROOT OF TRUST (CENSORSHIP.md §2.1). The PWA reads it from
// here (src/lib/guardians.js), so re-seeding never desyncs: no editing
// VITE_GUARDIAN_PUBKEYS by hand. DEMO: it simulates distributing the root WITH the app
// (IPFS/APK, §5); in production the pubkeys are packaged in the build. Path via
// fileURLToPath (NOT .pathname: the space in "SADAKA APP" would be encoded as %20).
const generatedPath = fileURLToPath(new URL('../../src/lib/guardians.generated.js', import.meta.url));
const generated =
  `// AUTOGENERADO por \`npm run seed\` (adjudicator/src/seed.ts). NO EDITAR A MANO.\n` +
  `// Raíz de confianza del cliente: pubkeys de guardianes del backend. gitignored.\n` +
  `// DEMO: simula la distribución de la raíz CON la app (CENSORSHIP.md §2.1 / §5).\n` +
  `export const GUARDIAN_PUBKEYS = ${JSON.stringify(guardians.map((g) => g.pubkey))};\n` +
  `export const GUARDIAN_THRESHOLD = ${GUARDIAN_THRESHOLD};\n` +
  `export const KIND_EVENT_AUTHORIZATION = ${KIND.EVENT_AUTHORIZATION};\n` +
  `\n` +
  `// PISTA DE RED, NO RAÍZ DE CONFIANZA. Dónde DESCUBRIR el evento (PASO B). Una\n` +
  `// lista maliciosa solo degrada a fallo-en-cerrado (el cliente verifica firmas\n` +
  `// contra GUARDIAN_PUBKEYS), nunca forja. Separada a propósito de la raíz.\n` +
  `export const discoveryRelays = ${JSON.stringify(DISCOVERY_RELAYS)};\n`;
fs.writeFileSync(generatedPath, generated);
console.log('[seed] raíz de confianza del cliente escrita en src/lib/guardians.generated.js');

const now = Date.now();
const auth = {
  event_id: 'evt_demo_venezuela_2026',
  name: { es: 'Terremoto de Venezuela (demo)', en: 'Venezuela earthquake (demo)' },
  // Geofence with a real polygon (the client checks it ON-DEVICE via /event).
  // GeoJSON-style ring: [lng, lat] pairs, closed. It MUST match
  // DEMO_GEOFENCE in src/lib/location.js. Demo box over La Guaira + Caracas.
  geofence: {
    kind: 'polygon',
    label: 'La Guaira / Caracas',
    polygon: [
      [-67.10, 10.40],
      [-66.75, 10.40],
      [-66.75, 10.66],
      [-67.10, 10.66],
      [-67.10, 10.40],
    ],
  },
  window: { opensAt: now - 864e5, closesAt: now + 6 * 864e5 }, // open: -1d .. +6d
  // Amount per claim. It must match the PWA's VITE_CAP_USD so that the
  // receipt amount and the dashboard amount agree. Default $0.10
  // (tests real Lightning payments for cents).
  capFiatUsd: Number(process.env.ADJ_CAP_USD) || 0.1,
  maxClaimsPerCell: 100,     // cap per zone cell (PROTOCOL.md §6)
  budgetFiatUsd: 50000,
  adjudicators: [ADJ_PK],
  // Descriptor of the adjudicator NAMED by the guardians. It goes INSIDE the
  // m-of-n signed content → it is the guardians who say "this
  // adjudicator is the authorized one", and the client discovers it from here instead of
  // a hardcoded URL (CENSORSHIP.md §2, §3.3). Rotating the adjudicator = re-signing
  // this with another pubkey/http. `relays`: where the client SENDS the claim over
  // Nostr (STEP C stage 3, §3.1). = DISCOVERY_RELAYS (LOCAL relay + public ones) →
  // includes the deterministic local spine where the listener listens by default.
  adjudicator: {
    pubkey: ADJ_PK,
    http: ADJ_HTTP,
    relays: DISCOVERY_RELAYS,
  },
};
const content = JSON.stringify(auth); // identical string signed by the 3 guardians

const events = guardians.map((g) =>
  finalizeEvent(
    { kind: KIND.EVENT_AUTHORIZATION, created_at: Math.floor(now / 1000), tags: [['d', auth.event_id]], content },
    Buffer.from(g.sk, 'hex')
  )
);

const out = ingestAuthorization(events);
console.log('');
console.log('[seed] ✅ evento autorizado y almacenado:', out.event_id);
console.log('[seed] adjudicador pubkey:', ADJ_PK);
console.log('[seed] guardianes:', guardians.map((g) => g.pubkey).join(', '));
console.log('');
// The client's root of trust was written BY ITSELF to guardians.generated.js
// (above) → the PWA already reads it from there, nothing pasted by hand (kills the
// desync footgun). VITE_GUARDIAN_PUBKEYS remains as an optional fallback.
console.log('[seed] raíz del cliente lista: reinicia Vite para que recoja guardians.generated.js');
console.log('');

// --- Publishing to relays (STEP B, CENSORSHIP.md §3.2) -----------------------
// Publishes the 3 guardian events so that the client DISCOVERS them over relays.
// Best-effort on public ones: if a relay rejects kind 31111 or rate-limits, it is LOGGED
// and we carry on (the seed never fails). The criterion that matters is the LOCAL relay.
const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

console.log('[seed] publicando eventos de guardián en relays de descubrimiento…');
const pool = new SimplePool();
for (const relay of DISCOVERY_RELAYS) {
  let ok = 0;
  const fails: string[] = [];
  for (const ev of events) {
    try {
      const [p] = pool.publish([relay], ev); // one promise (one relay)
      await withTimeout(p, 4000);
      ok++;
    } catch (e) {
      fails.push(String((e as Error)?.message || e));
    }
  }
  const local = relay.startsWith('ws://127.0.0.1') || relay.startsWith('ws://localhost');
  const tag = local ? ' (LOCAL — criterio del demo)' : ' (público — best-effort)';
  const detail = fails.length ? ` — ${fails.length} rechazados/timeout: ${fails[0]}` : '';
  console.log(`[seed]   ${ok}/${events.length} aceptados  ${relay}${tag}${detail}`);
}
pool.close(DISCOVERY_RELAYS);
console.log('');
console.log('[seed] prueba:  curl -s http://localhost:8787/event/' + out.event_id + ' | jq');
console.log('[seed] round-trip relays:  npm run relay:roundtrip');
