// ============================================================================
//  Configuración y claves. La identidad del adjudicador (keypair Nostr) se
//  persiste en .data/ para que los certificados sigan siendo verificables tras
//  reiniciar. Los guardianes se leen de .data/guardians.json (los crea el seed)
//  o de la variable de entorno GUARDIAN_PUBKEYS.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';

export const PORT = Number(process.env.PORT) || 8787;
export const DATA_DIR = process.env.ADJ_DATA_DIR || path.resolve('.data');
export const DB_PATH = process.env.ADJ_DB_PATH || path.join(DATA_DIR, 'adjudicator.db');
export const GUARDIAN_THRESHOLD = Number(process.env.GUARDIAN_THRESHOLD) || 2;
export const CHALLENGE_TTL_MS = Number(process.env.CHALLENGE_TTL_MS) || 2 * 60_000;
export const CERT_TTL_MS = Number(process.env.CERT_TTL_MS) || 10 * 60_000;

fs.mkdirSync(DATA_DIR, { recursive: true });

// Clave del adjudicador: env > fichero persistido > generada y persistida.
function loadAdjudicatorKey(): Uint8Array {
  if (process.env.ADJ_SECRET_KEY) return Buffer.from(process.env.ADJ_SECRET_KEY.trim(), 'hex');
  const p = path.join(DATA_DIR, 'adjudicator.key');
  if (fs.existsSync(p)) return Buffer.from(fs.readFileSync(p, 'utf8').trim(), 'hex');
  const sk = generateSecretKey();
  fs.writeFileSync(p, Buffer.from(sk).toString('hex'), { mode: 0o600 });
  return sk;
}

export const ADJ_SK = loadAdjudicatorKey();
export const ADJ_PK = getPublicKey(ADJ_SK);

// Descriptor público del adjudicador que los guardianes NOMBRAN dentro del evento
// firmado (base de la reemplazabilidad — CENSORSHIP.md §2, §3.3). Solo la PUBKEY
// y endpoints públicos; el secreto (ADJ_SK) nunca sale de aquí.
//   - ADJ_HTTP:   base HTTP operativa (a dónde el cliente manda /challenge y /claim).
//   - ADJ_RELAYS: relays Nostr SEMBRADOS pero INERTES en PASO A (se usan en PASO B,
//                 transporte Nostr del reclamo — CENSORSHIP.md §3.1). No se leen aún.
export const ADJ_HTTP = process.env.ADJ_PUBLIC_URL || `http://localhost:${PORT}`;
export const ADJ_RELAYS = (process.env.ADJ_RELAYS || 'wss://relay.damus.io,wss://nos.lol')
  .split(',').map((s) => s.trim()).filter(Boolean);

// Relays de DESCUBRIMIENTO del evento (PASO B, CENSORSHIP.md §3.2). El seed publica
// aquí los eventos de guardián y el cliente los descubre aquí. NO son raíz de
// confianza: una lista maliciosa solo degrada a fallo-en-cerrado (el cliente
// verifica firmas), nunca forja. Composición: relay LOCAL (espina determinista del
// demo; los públicos pueden limitar/rechazar el kind 31111) + públicos (ADJ_RELAYS,
// best-effort, historia real de censura-resistencia).
export const LOCAL_RELAY_URL = process.env.LOCAL_RELAY_URL || 'ws://127.0.0.1:10547';
export const DISCOVERY_RELAYS = [LOCAL_RELAY_URL, ...ADJ_RELAYS];

// --- Listener del RECLAMO por relays (PASO C, etapa 3, CENSORSHIP.md §3.1) -----
// El adjudicador ESCUCHA gift-wraps NIP-17 (kind 1059) dirigidos a su pubkey y
// responde el challenge/claim por el mismo canal (ver relay-listener.ts). Arranca
// dentro de `npm start` junto al servidor HTTP; ADJ_RELAY_LISTENER=off lo desactiva.
//
//   LISTEN_RELAYS: dónde escucha Y dónde PUBLICA la respuesta. Relay LOCAL (espina
//   determinista) + público(s) que ACEPTAN gift-wraps 1059. VERIFICADO: nos.lol los
//   acepta y los sirve; damus los RECHAZA (igual que el kind 31111) → fuera.
//   POR QUÉ el público es imprescindible aquí (y no solo en el descubrimiento): el
//   reclamo es un rendez-vous bidireccional; el navegador no siempre alcanza el relay
//   local (p.ej. móvil por IP de LAN → 127.0.0.1 es el propio móvil), pero SÍ alcanza
//   nos.lol. El cliente publica/suscribe en adjudicator.relays del evento
//   (local+públicos); con el listener también en nos.lol, cliente y listener tienen
//   un relay de ENCUENTRO alcanzable aunque el local falle — igual de robusto que el
//   descubrimiento, que ya sobrevive por nos.lol.
//   REPROCESO (honesto): escuchar en públicos reintroduce el re-tirado de gift-wraps
//   viejos tras reiniciar (NIP-59 aleatoriza created_at → no se puede filtrar por
//   since). Es SEGURO por idempotencia (nonce quemado / nullifier reservado →
//   already_pending, SIN doble gasto), solo ruidoso. Producción: seen-set PERSISTENTE
//   o ventana temporal. El seen-set en memoria dedup dentro de una misma ejecución.
export const RELAY_LISTENER_ENABLED = (process.env.ADJ_RELAY_LISTENER || 'on').toLowerCase() !== 'off';
export const LISTEN_RELAYS = (process.env.ADJ_LISTEN_RELAYS || `${LOCAL_RELAY_URL},wss://nos.lol`)
  .split(',').map((s) => s.trim()).filter(Boolean);

// Conjunto de pubkeys de guardianes de confianza (config, no estado mutable).
// Se lee en cada llamada para reflejar lo que el seed haya escrito.
export function guardianSet(): string[] {
  if (process.env.GUARDIAN_PUBKEYS) {
    return process.env.GUARDIAN_PUBKEYS.split(',').map((s) => s.trim()).filter(Boolean);
  }
  const p = path.join(DATA_DIR, 'guardians.json');
  if (fs.existsSync(p)) {
    const j = JSON.parse(fs.readFileSync(p, 'utf8')) as { guardians: { pubkey: string }[] };
    return j.guardians.map((g) => g.pubkey);
  }
  return [];
}
