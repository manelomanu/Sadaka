// ============================================================================
//  Seed del demo: genera 3 guardianes (persistidos en .data/guardians.json),
//  construye la autorización del evento Venezuela-2026, la firma con los 3
//  (umbral 2-de-3 satisfecho) y la almacena. Idempotente: reutiliza guardianes
//  y clave de adjudicador existentes.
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

// Escribe la RAÍZ DE CONFIANZA DEL CLIENTE (CENSORSHIP.md §2.1). El PWA la lee de
// aquí (src/lib/guardians.js), así re-sembrar nunca desincroniza: sin editar
// VITE_GUARDIAN_PUBKEYS a mano. DEMO: simula distribuir la raíz CON la app
// (IPFS/APK, §5); en producción las pubkeys se empaquetan en el build. Ruta vía
// fileURLToPath (NO .pathname: el espacio en "SADAKA APP" se codificaría como %20).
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
  // Geocerca con polígono real (el cliente lo comprueba ON-DEVICE vía /event).
  // Anillo estilo GeoJSON: pares [lng, lat], cerrado. DEBE coincidir con
  // DEMO_GEOFENCE en src/lib/location.js. Caja demo sobre La Guaira + Caracas.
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
  window: { opensAt: now - 864e5, closesAt: now + 6 * 864e5 }, // abierta: -1d .. +6d
  // Monto por reclamo (decisión #15). Debe coincidir con el VITE_CAP_USD de la
  // PWA para que el importe del recibo y el del dashboard cuadren. Def. $0.10
  // (prueba pagos Lightning reales por céntimos).
  capFiatUsd: Number(process.env.ADJ_CAP_USD) || 0.1,
  maxClaimsPerCell: 100,     // cap por celda de zona (PROTOCOL.md §6)
  budgetFiatUsd: 50000,
  adjudicators: [ADJ_PK],
  // Descriptor del adjudicador NOMBRADO por los guardianes. Va DENTRO del
  // contenido firmado m-de-n → son los guardianes quienes dicen "este
  // adjudicador es el autorizado", y el cliente lo descubre de aquí en vez de
  // una URL hardcodeada (CENSORSHIP.md §2, §3.3). Rotar adjudicador = re-firmar
  // esto con otra pubkey/http. `relays`: dónde el cliente ENVÍA el reclamo por
  // Nostr (PASO C etapa 3, §3.1). = DISCOVERY_RELAYS (relay LOCAL + públicos) →
  // incluye la espina local determinista donde el listener escucha por defecto.
  adjudicator: {
    pubkey: ADJ_PK,
    http: ADJ_HTTP,
    relays: DISCOVERY_RELAYS,
  },
};
const content = JSON.stringify(auth); // string idéntico firmado por los 3 guardianes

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
// La raíz de confianza del cliente se escribió SOLA en guardians.generated.js
// (arriba) → el PWA ya la lee de ahí, sin pegar nada a mano (mata el footgun de
// desincronía). VITE_GUARDIAN_PUBKEYS queda como fallback opcional.
console.log('[seed] raíz del cliente lista: reinicia Vite para que recoja guardians.generated.js');
console.log('');

// --- Publicación en relays (PASO B, CENSORSHIP.md §3.2) ----------------------
// Publica los 3 eventos de guardián para que el cliente los DESCUBRA por relays.
// Best-effort en públicos: si un relay rechaza el kind 31111 o limita, se LOGUEA
// y se sigue (nunca falla el seed). El criterio que importa es el relay LOCAL.
const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

console.log('[seed] publicando eventos de guardián en relays de descubrimiento…');
const pool = new SimplePool();
for (const relay of DISCOVERY_RELAYS) {
  let ok = 0;
  const fails: string[] = [];
  for (const ev of events) {
    try {
      const [p] = pool.publish([relay], ev); // una promesa (un relay)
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
