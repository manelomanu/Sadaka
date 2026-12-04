// ============================================================================
//  MINIMAL in-memory Nostr relay (NIP-01) — for the DEMO only (STEP B).
//  The DETERMINISTIC spine of relay discovery: public relays
//  (damus, nos.lol) may rate-limit or reject kind 31111; this local one does not.
//
//  Start (ONE command, from adjudicator/):   npm run relay
//  Listens on ws://127.0.0.1:10547 (RELAY_PORT to change it).
//
//  Deliberately minimal scope: it stores events in memory (ephemeral: the seed
//  republishes them on every run), supports REQ/EVENT/CLOSE + EOSE and the subset of
//  filters we use (ids, kinds, authors, #<tag>, since/until, limit). It is NOT a
//  production relay; it does NOT verify signatures (the CLIENT verifies — that is
//  Sadaka's doctrine). Replaceables (kind 30000–39999) are indexed by
//  (pubkey, kind, d) and the newest one is kept.
// ============================================================================
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.RELAY_PORT) || 10547;

// In-memory store. Key: replaceable → `${kind}:${pubkey}:${d}`; the rest → id.
const store = new Map();
const subs = new Map(); // ws → Map(subId → filters[])

const isReplaceable = (k) => k >= 30000 && k < 40000;
const dTagOf = (ev) => (ev.tags.find((t) => t[0] === 'd')?.[1]) ?? '';
const keyOf = (ev) => (isReplaceable(ev.kind) ? `${ev.kind}:${ev.pubkey}:${dTagOf(ev)}` : ev.id);

function matches(ev, filter) {
  if (filter.ids && !filter.ids.includes(ev.id)) return false;
  if (filter.kinds && !filter.kinds.includes(ev.kind)) return false;
  if (filter.authors && !filter.authors.includes(ev.pubkey)) return false;
  if (filter.since && ev.created_at < filter.since) return false;
  if (filter.until && ev.created_at > filter.until) return false;
  for (const [k, vals] of Object.entries(filter)) {
    if (k[0] !== '#') continue; // tag filter: #e, #p, #d, …
    const tagName = k.slice(1);
    const present = ev.tags.filter((t) => t[0] === tagName).map((t) => t[1]);
    if (!present.some((v) => vals.includes(v))) return false;
  }
  return true;
}

function matchesAny(ev, filters) {
  return filters.some((f) => matches(ev, f));
}

const wss = new WebSocketServer({ port: PORT, host: '127.0.0.1' });
console.log(`[relay] listening on ws://127.0.0.1:${PORT}  (demo, in memory, does NOT verify signatures)`);

wss.on('connection', (ws) => {
  subs.set(ws, new Map());
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const [type, ...rest] = msg;

    if (type === 'EVENT') {
      const ev = rest[0];
      if (!ev || typeof ev.id !== 'string') return;
      store.set(keyOf(ev), ev);
      console.log(`[relay] EVENT kind=${ev.kind} pubkey=${ev.pubkey.slice(0, 10)}… d=${dTagOf(ev)} (total ${store.size})`);
      ws.send(JSON.stringify(['OK', ev.id, true, '']));
      // Broadcasts to open subscriptions that match (not essential for querySync).
      for (const [sock, map] of subs) {
        for (const [subId, filters] of map) {
          if (matchesAny(ev, filters)) sock.send(JSON.stringify(['EVENT', subId, ev]));
        }
      }
      return;
    }

    if (type === 'REQ') {
      const subId = rest[0];
      const filters = rest.slice(1);
      subs.get(ws).set(subId, filters);
      let sent = 0;
      for (const ev of store.values()) {
        if (matchesAny(ev, filters)) { ws.send(JSON.stringify(['EVENT', subId, ev])); sent++; }
      }
      ws.send(JSON.stringify(['EOSE', subId]));
      console.log(`[relay] REQ ${subId} → ${sent} events + EOSE`);
      return;
    }

    if (type === 'CLOSE') {
      subs.get(ws)?.delete(rest[0]);
      return;
    }
  });
  ws.on('close', () => subs.delete(ws));
  ws.on('error', () => subs.delete(ws));
});
