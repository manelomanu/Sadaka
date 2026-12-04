// ============================================================================
//  Adjudicator HTTP API. The client's direct HTTP fallback (PROTOCOL.md §1.1:
//  "minimal Nostr, HTTP to the adjudicator"). Minimal routes on purpose.
//
//  The PWA connects to this service when VITE_USE_MOCK_ADJUDICATOR=false
//  (see src/lib/adjudicator.js: handshake /challenge → signature → /claim →
//  /settlement). By default the PWA stays on the mock so the demo starts
//  without a backend.
// ============================================================================
import express, { type Request, type Response } from 'express';
import { SimplePool } from 'nostr-tools/pool';
import { PORT, ADJ_PK, ADJ_SK, guardianSet, GUARDIAN_THRESHOLD, RELAY_LISTENER_ENABLED, LISTEN_RELAYS } from './config';
import {
  ingestAuthorization, getAuth, issueChallenge, certifyClaim, settle,
  ingestRevocation, dashboard, HttpError, RejectedError,
} from './adjudicator';
import { startRelayListener, type ListenerHandle } from './relay-listener';
import './db'; // initializes the schema

const app = express();

// CORS: the PWA (another origin: localhost:5173 in dev, static host in prod) calls
// over HTTP. Permissive by default (no credentials); narrow it with CORS_ORIGIN.
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.header('Access-Control-Allow-Headers', 'content-type');
  res.header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
});

app.use(express.json({ limit: '256kb' }));

function handle(e: unknown, res: Response): void {
  if (e instanceof RejectedError) { res.status(422).json({ type: 'claim_rejected', reason: e.reason }); return; }
  if (e instanceof HttpError) { res.status(e.status).json({ error: e.code }); return; }
  console.error('[adjudicator] error interno:', e);
  res.status(500).json({ error: 'internal' });
}
const route = (fn: (req: Request, res: Response) => void) => (req: Request, res: Response) => {
  try { fn(req, res); } catch (e) { handle(e, res); }
};

// Health / adjudicator identity.
app.get('/health', (_req, res) => {
  res.json({
    ok: true, service: 'sadaka-adjudicator', adjudicator_pubkey: ADJ_PK,
    guardians: guardianSet().length, threshold: GUARDIAN_THRESHOLD, time: Date.now(),
  });
});

// Query an event's authorization (read, direct curl).
app.get('/event/:id', route((req, res) => {
  const f = getAuth(req.params.id);
  if (!f) { res.status(404).json({ error: 'unknown_event' }); return; }
  // authorization_events: the SIGNED guardian events (verbatim). The client
  // uses them to verify the m-of-n signatures before trusting anything in the authorization
  // (STEP A.1, CENSORSHIP.md §2). `authorization` (parsed) is kept for
  // compatibility, but the client derives its truth from the signatures, not from that field.
  res.json({
    event_id: req.params.id, revoked: f.revoked, authorization: f.auth,
    authorization_events: f.authEvents, adjudicator_pubkey: ADJ_PK,
  });
}));

// Ingest a signed m-of-n authorization (used by the seed; exposed for convenience).
app.post('/authorization', route((req, res) => {
  res.json({ ok: true, ...ingestAuthorization(req.body?.events) });
}));

// 1) Request a challenge. Unsigned body: the recipient has no prior relationship yet.
app.post('/challenge', route((req, res) => {
  const { event_id, recipient_pubkey } = req.body ?? {};
  const ch = issueChallenge(event_id, recipient_pubkey);
  const content = JSON.parse(ch.content);
  res.json({ challenge: ch, nonce: content.nonce, expiresAt: content.expiresAt });
}));

// 2) Present the signed claim → certificate or rejection (422).
app.post('/claim', route((req, res) => {
  res.json({ ok: true, ...certifyClaim(req.body) });
}));

// 3) Settle: success (preimage → nullifier SPENT) or failure (releases, retriable).
app.post('/settlement', route((req, res) => {
  const { claim_id, result, preimage, sats } = req.body ?? {};
  res.json({ ok: true, ...settle(claim_id, result, preimage, sats) });
}));

// Revoke an event (guardians m-of-n) → the adjudicator stops certifying.
app.post('/revocation', route((req, res) => {
  res.json({ ok: true, ...ingestRevocation(req.body?.events) });
}));

// Transparency.
app.get('/dashboard/:id', route((req, res) => {
  res.json(dashboard(req.params.id));
}));

const server = app.listen(PORT, () => {
  console.log(`[adjudicator] escuchando en http://localhost:${PORT}`);
  console.log(`[adjudicator] pubkey:      ${ADJ_PK}`);
  console.log(`[adjudicator] guardianes:  ${guardianSet().length} (umbral ${GUARDIAN_THRESHOLD})`);
  if (guardianSet().length === 0) console.log('[adjudicator] ⚠️  sin guardianes — corre `npm run seed` primero');
});

// --- Claim listener over relays (STEP C, stage 3) ----------------------------
// It starts AFTER app.listen and inside try/catch: if the relays fail, the HTTP
// server stays up (it must not take it down). Default ON; ADJ_RELAY_LISTENER=off turns it off.
let pool: SimplePool | null = null;
let listener: ListenerHandle | null = null;
if (RELAY_LISTENER_ENABLED) {
  try {
    pool = new SimplePool();
    listener = startRelayListener({
      pool, relays: LISTEN_RELAYS, adjSk: ADJ_SK, adjPk: ADJ_PK,
      deps: { issueChallenge, certifyClaim },
    });
  } catch (e) {
    console.error('[adjudicator] el listener de relays no arrancó (HTTP sigue activo):', (e as Error)?.message || e);
  }
} else {
  console.log('[adjudicator] listener de relays DESACTIVADO (ADJ_RELAY_LISTENER=off) — solo HTTP');
}

// Clean shutdown: tsx-watch restarts on every change → without this, dangling
// subscriptions would pile up on the local relay. Closes listener + pool + HTTP server.
let shuttingDown = false;
function shutdown(sig: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[adjudicator] ${sig} → cerrando listener y servidor…`);
  try { listener?.close(); } catch { /* noop */ }
  try { if (pool) pool.close(LISTEN_RELAYS); } catch { /* noop */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref(); // in case server.close hangs
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
