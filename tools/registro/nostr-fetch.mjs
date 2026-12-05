// Downloads ALL the records of an event from the relays, page by page.
//
// Relays cap how many events they return per query (typically a few hundred). A single
// query would silently drop records as soon as an event has more than that — and anyone can
// publish junk with the event's tag to push real records out. So each relay is walked
// backwards in time until it has nothing older, and the results are merged by id.
//
// `pool` only needs `querySync(relays, filter) -> Promise<event[]>` (nostr-tools SimplePool).

/** Cheap filter before any expensive verification: drop what cannot be a record. */
export function looksLikeRecord(ev, { maxContentBytes = 256 * 1024 } = {}) {
  return !!ev && typeof ev.id === 'string' && typeof ev.content === 'string' && ev.content.length <= maxContentBytes
    && Number.isSafeInteger(ev.created_at) && ev.content.startsWith('{');
}

/**
 * `accept(ev)`: what is worth keeping. Applied as events arrive, so junk (oversized, of
 * another event, not a record) is counted and dropped instead of piling up in memory.
 * `connect(relay)`: optional; must throw if the relay cannot be reached. Without it a relay
 * that is down looks exactly like a relay with no records, and the donor would not know.
 * Returns { events, dropped, stats: [{ relay, pages, got (new from this relay), held, error }] }.
 */
export async function fetchAllRecords(pool, relays, filter, { pageSize = 500, maxPerRelay = 50_000, maxPages = 400, accept = () => true, connect = null } = {}) {
  const byId = new Map(); const rejected = new Set();
  const stats = [];
  for (const relay of relays) {
    let until, got = 0, pages = 0, error = null;
    const mine = new Set(); // ids this relay returned (new or already known from another relay)
    try {
      if (connect) { try { await connect(relay); } catch (e) { throw new Error('could not connect (' + (e?.message || e) + ')'); } }
      while (pages < maxPages && got < maxPerRelay) {
        const page = await pool.querySync([relay], { ...filter, limit: pageSize, ...(until !== undefined ? { until } : {}) });
        pages++;
        if (!Array.isArray(page) || page.length === 0) break;
        let fresh = 0, oldest = Infinity;
        for (const ev of page) {
          if (!ev || typeof ev.id !== 'string' || !Number.isSafeInteger(ev.created_at)) continue;
          oldest = Math.min(oldest, ev.created_at);
          if (mine.size < maxPerRelay) mine.add(ev.id);
          if (byId.has(ev.id) || rejected.has(ev.id)) continue;
          fresh++; got++; // junk counts too: it must still advance the paging and hit the cap
          if (accept(ev)) byId.set(ev.id, ev); else rejected.add(ev.id);
        }
        if (oldest === Infinity) break;
        // Next page: everything up to the oldest second seen. If that second gave nothing new
        // (more events share it than the relay returns), step past it instead of stalling.
        const next = fresh > 0 ? oldest : oldest - 1;
        if (until !== undefined && next >= until) until = until - 1; else until = next;
        if (until < 0) break;
      }
    } catch (e) { error = e?.message || String(e); }
    stats.push({ relay, pages, got, error, ids: mine });
  }
  // `held`: how many of the records kept in the end this relay returned. A relay that holds far
  // fewer than the rest is missing records (or hiding them); the merge across relays covers for it.
  for (const s of stats) { s.held = [...s.ids].filter((id) => byId.has(id)).length; delete s.ids; }
  return { events: [...byId.values()], dropped: rejected.size, stats };
}
