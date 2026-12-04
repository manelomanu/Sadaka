// ============================================================================
//  Persistencia (SQLite). Guarda autorizaciones de evento validadas, challenges
//  emitidos (anti-replay), reclamos y nullifiers. Timestamps en ms epoch.
//
//  El nullifier y el reclamo son tablas separadas a propósito (PROTOCOL.md §6):
//   - nullifiers.state: 'reserved' (reclamo en curso) | 'spent' (pago liquidado)
//   - claims.state:     'pendiente' | 'pagado' | 'fallido'
//  El nullifier se marca 'spent' SOLO al recibir el preimage.
// ============================================================================
import Database from 'better-sqlite3';
import { DB_PATH } from './config';

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS events (
  event_id    TEXT PRIMARY KEY,
  auth_json   TEXT NOT NULL,
  revoked     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS challenges (
  nonce            TEXT PRIMARY KEY,
  event_id         TEXT NOT NULL,
  recipient_pubkey TEXT NOT NULL,
  issued_at        INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  used             INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS claims (
  claim_id        TEXT PRIMARY KEY,
  event_id        TEXT NOT NULL,
  nullifier       TEXT NOT NULL,
  destination     TEXT NOT NULL,
  amount_fiat_usd REAL NOT NULL,
  coarse_cell     TEXT,
  state           TEXT NOT NULL,           -- 'pendiente' | 'pagado' | 'fallido'
  created_at      INTEGER NOT NULL,
  cert_expires_at INTEGER NOT NULL,
  preimage        TEXT,
  sats            INTEGER,
  settled_at      INTEGER
);

CREATE TABLE IF NOT EXISTS nullifiers (
  nullifier   TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL,
  state       TEXT NOT NULL,               -- 'reserved' | 'spent'
  claim_id    TEXT NOT NULL,
  reserved_at INTEGER NOT NULL,
  expires_at  INTEGER,
  spent_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_claims_event ON claims(event_id, state);
CREATE INDEX IF NOT EXISTS idx_claims_cell  ON claims(event_id, coarse_cell, state);
`);

// Migración idempotente: columna con los eventos de guardianes FIRMADOS (verbatim).
// El cliente los necesita para verificar las firmas m-de-n por sí mismo (PASO A.1,
// CENSORSHIP.md §2). Las versiones anteriores solo guardaban el contenido canónico
// y descartaban las firmas → el cliente no podía verificar nada.
const _eventCols = db.prepare('PRAGMA table_info(events)').all() as { name: string }[];
if (!_eventCols.some((c) => c.name === 'auth_events')) {
  db.exec('ALTER TABLE events ADD COLUMN auth_events TEXT');
}
