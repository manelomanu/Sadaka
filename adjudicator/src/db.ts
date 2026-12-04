// ============================================================================
//  Persistence (SQLite). Stores validated event authorizations, issued
//  challenges (anti-replay), claims and nullifiers. Timestamps in epoch ms.
//
//  The nullifier and the claim are separate tables on purpose (PROTOCOL.md §6):
//   - nullifiers.state: 'reserved' (claim in progress) | 'spent' (payment settled)
//   - claims.state:     'pendiente' | 'pagado' | 'fallido'
//  The nullifier is marked 'spent' ONLY on receiving the preimage.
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

// Idempotent migration: column with the SIGNED guardian events (verbatim).
// The client needs them to verify the m-of-n signatures by itself (STEP A.1,
// CENSORSHIP.md §2). Earlier versions only stored the canonical content
// and discarded the signatures → the client could not verify anything.
const _eventCols = db.prepare('PRAGMA table_info(events)').all() as { name: string }[];
if (!_eventCols.some((c) => c.name === 'auth_events')) {
  db.exec('ALTER TABLE events ADD COLUMN auth_events TEXT');
}
