// A minimal Nostr relay that lives inside the test process (127.0.0.1, random port).
// Test helper only: it lets the self-test exercise the real client code (connections,
// subscriptions, paging) without touching the network.
import { WebSocketServer } from 'ws';

const matches = (f, ev) =>
  (!f.kinds || f.kinds.includes(ev.kind)) &&
  (!f.authors || f.authors.includes(ev.pubkey)) &&
  (!f.ids || f.ids.includes(ev.id)) &&
  (f.until === undefined || ev.created_at <= f.until) &&
  (f.since === undefined || ev.created_at >= f.since) &&
  Object.entries(f).every(([k, vals]) => k[0] !== '#' || ev.tags.some((t) => t[0] === k.slice(1) && vals.includes(t[1])));

/** maxPerQuery: how many events the relay returns per query, like real relays cap theirs. */
export async function startTestRelay({ maxPerQuery = 500 } = {}) {
  const events = [];
  const subs = new Map(); // socket -> Map(subId -> filters)
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((res) => wss.once('listening', res));
  wss.on('connection', (ws) => {
    subs.set(ws, new Map());
    ws.on('close', () => subs.delete(ws));
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m[0] === 'EVENT') {
        const ev = m[1]; events.push(ev);
        ws.send(JSON.stringify(['OK', ev.id, true, '']));
        for (const [sock, mine] of subs) for (const [id, filters] of mine) if (filters.some((f) => matches(f, ev))) sock.send(JSON.stringify(['EVENT', id, ev]));
      } else if (m[0] === 'REQ') {
        const [, id, ...filters] = m;
        // Like real relays: a filter that is not a plain object is refused, not guessed.
        if (!filters.length || filters.some((f) => !f || typeof f !== 'object' || Array.isArray(f))) { ws.send(JSON.stringify(['CLOSED', id, 'error: bad filter'])); return; }
        subs.get(ws)?.set(id, filters);
        const out = events.filter((ev) => filters.some((f) => matches(f, ev))).sort((a, b) => b.created_at - a.created_at)
          .slice(0, Math.min(maxPerQuery, ...filters.map((f) => f.limit ?? Infinity)));
        for (const ev of out) ws.send(JSON.stringify(['EVENT', id, ev]));
        ws.send(JSON.stringify(['EOSE', id]));
      } else if (m[0] === 'CLOSE') subs.get(ws)?.delete(m[1]);
    });
  });
  return {
    url: `ws://127.0.0.1:${wss.address().port}`,
    events,
    add: (ev) => events.push(ev),
    close: () => new Promise((res) => { for (const c of wss.clients) c.terminate(); wss.close(() => res()); }),
  };
}
