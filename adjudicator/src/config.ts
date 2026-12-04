// ============================================================================
//  Configuration and keys. The adjudicator's identity (Nostr keypair) is
//  persisted in .data/ so that certificates remain verifiable after a
//  restart. Guardians are read from .data/guardians.json (created by the seed)
//  or from the GUARDIAN_PUBKEYS environment variable.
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

// Adjudicator key: env > persisted file > generated and persisted.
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

// Public descriptor of the adjudicator that the guardians NAME inside the signed
// event (the basis of replaceability — CENSORSHIP.md §2, §3.3). Only the PUBKEY
// and public endpoints; the secret (ADJ_SK) never leaves here.
//   - ADJ_HTTP:   operational HTTP base (where the client sends /challenge and /claim).
//   - ADJ_RELAYS: Nostr relays SEEDED but INERT in STEP A (used in STEP B,
//                 Nostr transport of the claim — CENSORSHIP.md §3.1). Not read yet.
export const ADJ_HTTP = process.env.ADJ_PUBLIC_URL || `http://localhost:${PORT}`;
export const ADJ_RELAYS = (process.env.ADJ_RELAYS || 'wss://relay.damus.io,wss://nos.lol')
  .split(',').map((s) => s.trim()).filter(Boolean);

// Event DISCOVERY relays (STEP B, CENSORSHIP.md §3.2). The seed publishes the
// guardian events here and the client discovers them here. They are NOT a root of
// trust: a malicious list only degrades to fail-closed (the client
// verifies signatures), it never forges. Composition: LOCAL relay (the demo's
// deterministic spine; public ones may rate-limit/reject kind 31111) + public ones
// (ADJ_RELAYS, best-effort, the real censorship-resistance story).
export const LOCAL_RELAY_URL = process.env.LOCAL_RELAY_URL || 'ws://127.0.0.1:10547';
export const DISCOVERY_RELAYS = [LOCAL_RELAY_URL, ...ADJ_RELAYS];

// --- CLAIM listener over relays (STEP C, stage 3, CENSORSHIP.md §3.1) ----------
// The adjudicator LISTENS for NIP-17 gift-wraps (kind 1059) addressed to its pubkey and
// answers the challenge/claim over the same channel (see relay-listener.ts). It starts
// inside `npm start` alongside the HTTP server; ADJ_RELAY_LISTENER=off disables it.
//
//   LISTEN_RELAYS: where it listens AND where it PUBLISHES the reply. LOCAL relay (the
//   deterministic spine) + public one(s) that ACCEPT 1059 gift-wraps. VERIFIED: nos.lol
//   accepts and serves them; damus REJECTS them (same as kind 31111) → out.
//   WHY the public one is essential here (and not only for discovery): the
//   claim is a bidirectional rendezvous; the browser cannot always reach the local
//   relay (e.g. a phone via LAN IP → 127.0.0.1 is the phone itself), but it DOES reach
//   nos.lol. The client publishes/subscribes on the event's adjudicator.relays
//   (local+public); with the listener also on nos.lol, client and listener have
//   a reachable MEETING relay even if the local one fails — as robust as
//   discovery, which already survives through nos.lol.
//   REPROCESSING (honest): listening on public relays reintroduces the re-delivery of old
//   gift-wraps after a restart (NIP-59 randomizes created_at → you cannot filter by
//   since). It is SAFE by idempotence (nonce burned / nullifier reserved →
//   already_pending, NO double spend), just noisy. Production: PERSISTENT seen-set
//   or a time window. The in-memory seen-set dedups within a single run.
export const RELAY_LISTENER_ENABLED = (process.env.ADJ_RELAY_LISTENER || 'on').toLowerCase() !== 'off';
export const LISTEN_RELAYS = (process.env.ADJ_LISTEN_RELAYS || `${LOCAL_RELAY_URL},wss://nos.lol`)
  .split(',').map((s) => s.trim()).filter(Boolean);

// Set of trusted guardian pubkeys (config, not mutable state).
// Read on every call to reflect whatever the seed has written.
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
