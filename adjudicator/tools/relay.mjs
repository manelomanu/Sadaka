// ============================================================================
//  Relay Nostr MÍNIMO en memoria (NIP-01) — solo para el DEMO (PASO B).
//  La espina DETERMINISTA del descubrimiento por relays: los relays públicos
//  (damus, nos.lol) pueden limitar o rechazar el kind 31111; este local no.
//
//  Arranque (UN comando, desde adjudicator/):   npm run relay
//  Escucha en ws://127.0.0.1:10547 (RELAY_PORT para cambiarlo).
//
//  Alcance a propósito mínimo: guarda eventos en memoria (efímero: el seed los
//  republica en cada run), soporta REQ/EVENT/CLOSE + EOSE y el subconjunto de
//  filtros que usamos (ids, kinds, authors, #<tag>, since/until, limit). NO es un
//  relay de producción; NO verifica firmas (el CLIENTE verifica — esa es la
//  doctrina de Sadaka). Reemplazables (kind 30000–39999) se indexan por
//  (pubkey, kind, d) y se queda el más nuevo.
// ============================================================================
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.RELAY_PORT) || 10547;

// Almacén en memoria. Clave: reemplazable → `${kind}:${pubkey}:${d}`; resto → id.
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
    if (k[0] !== '#') continue; // filtro por tag: #e, #p, #d, …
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
console.log(`[relay] escuchando en ws://127.0.0.1:${PORT}  (demo, en memoria, NO verifica firmas)`);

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
      // Difunde a suscripciones abiertas que casen (no imprescindible para querySync).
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
      console.log(`[relay] REQ ${subId} → ${sent} eventos + EOSE`);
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
