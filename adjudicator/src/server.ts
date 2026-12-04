// ============================================================================
//  API HTTP del adjudicador. Fallback HTTP directo del cliente (PROTOCOL.md §1.1:
//  "Nostr mínimo, HTTP al adjudicador"). Rutas mínimas a propósito.
//
//  La PWA se conecta a este servicio cuando VITE_USE_MOCK_ADJUDICATOR=false
//  (ver src/lib/adjudicator.js: handshake /challenge → firma → /claim →
//  /settlement). Por defecto la PWA sigue con el mock para que el demo arranque
//  sin backend.
// ============================================================================
import express, { type Request, type Response } from 'express';
import { SimplePool } from 'nostr-tools/pool';
import { PORT, ADJ_PK, ADJ_SK, guardianSet, GUARDIAN_THRESHOLD, RELAY_LISTENER_ENABLED, LISTEN_RELAYS } from './config';
import {
  ingestAuthorization, getAuth, issueChallenge, certifyClaim, settle,
  ingestRevocation, dashboard, HttpError, RejectedError,
} from './adjudicator';
import { startRelayListener, type ListenerHandle } from './relay-listener';
import './db'; // inicializa el esquema

const app = express();

// CORS: la PWA (otro origen: localhost:5173 en dev, host estático en prod) llama
// por HTTP. Permisivo por defecto (sin credenciales); acota con CORS_ORIGIN.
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

// Salud / identidad del adjudicador.
app.get('/health', (_req, res) => {
  res.json({
    ok: true, service: 'sadaka-adjudicator', adjudicator_pubkey: ADJ_PK,
    guardians: guardianSet().length, threshold: GUARDIAN_THRESHOLD, time: Date.now(),
  });
});

// Consultar la autorización de un evento (lectura, curl directo).
app.get('/event/:id', route((req, res) => {
  const f = getAuth(req.params.id);
  if (!f) { res.status(404).json({ error: 'unknown_event' }); return; }
  // authorization_events: los eventos de guardianes FIRMADOS (verbatim). El cliente
  // verifica con ellos las firmas m-de-n antes de confiar en nada del authorization
  // (PASO A.1, CENSORSHIP.md §2). `authorization` (parseado) se mantiene por
  // compatibilidad, pero el cliente deriva su verdad de las firmas, no de ese campo.
  res.json({
    event_id: req.params.id, revoked: f.revoked, authorization: f.auth,
    authorization_events: f.authEvents, adjudicator_pubkey: ADJ_PK,
  });
}));

// Ingerir una autorización firmada m-de-n (lo usa el seed; expuesto por utilidad).
app.post('/authorization', route((req, res) => {
  res.json({ ok: true, ...ingestAuthorization(req.body?.events) });
}));

// 1) Pedir challenge. Cuerpo sin firma: el receptor aún no tiene relación previa.
app.post('/challenge', route((req, res) => {
  const { event_id, recipient_pubkey } = req.body ?? {};
  const ch = issueChallenge(event_id, recipient_pubkey);
  const content = JSON.parse(ch.content);
  res.json({ challenge: ch, nonce: content.nonce, expiresAt: content.expiresAt });
}));

// 2) Presentar el reclamo firmado → certificado o rechazo (422).
app.post('/claim', route((req, res) => {
  res.json({ ok: true, ...certifyClaim(req.body) });
}));

// 3) Liquidar: éxito (preimage → nullifier GASTADO) o fallo (libera, reintentable).
app.post('/settlement', route((req, res) => {
  const { claim_id, result, preimage, sats } = req.body ?? {};
  res.json({ ok: true, ...settle(claim_id, result, preimage, sats) });
}));

// Revocar un evento (guardianes m-de-n) → el adjudicador deja de certificar.
app.post('/revocation', route((req, res) => {
  res.json({ ok: true, ...ingestRevocation(req.body?.events) });
}));

// Transparencia.
app.get('/dashboard/:id', route((req, res) => {
  res.json(dashboard(req.params.id));
}));

const server = app.listen(PORT, () => {
  console.log(`[adjudicator] escuchando en http://localhost:${PORT}`);
  console.log(`[adjudicator] pubkey:      ${ADJ_PK}`);
  console.log(`[adjudicator] guardianes:  ${guardianSet().length} (umbral ${GUARDIAN_THRESHOLD})`);
  if (guardianSet().length === 0) console.log('[adjudicator] ⚠️  sin guardianes — corre `npm run seed` primero');
});

// --- Listener del reclamo por relays (PASO C, etapa 3) -----------------------
// Arranca DESPUÉS de app.listen y en try/catch: si los relays fallan, el servidor
// HTTP sigue en pie (no debe tumbarlo). Default ON; ADJ_RELAY_LISTENER=off lo apaga.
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

// Cierre limpio: tsx-watch reinicia en cada cambio → sin esto, se acumularían
// suscripciones colgadas en el relay local. Cierra listener + pool + servidor HTTP.
let shuttingDown = false;
function shutdown(sig: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[adjudicator] ${sig} → cerrando listener y servidor…`);
  try { listener?.close(); } catch { /* noop */ }
  try { if (pool) pool.close(LISTEN_RELAYS); } catch { /* noop */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref(); // por si server.close cuelga
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
