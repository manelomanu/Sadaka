// Downloads ALL the records of an event from the relays, page by page.
//
// Relays cap how many events they return per query (typically a few hundred). A single
// query would silently drop records as soon as an event has more than that — and anyone can
// publish junk with the event's tag to push real records out. So each relay is walked
// backwards in time until it has nothing older, and the results are merged by id.
//
// `pool` only needs `querySync(relays, filter) -> Promise<event[]>` (nostr-tools SimplePool).

/** Cheap filter before any expensive verification: drop what cannot be a record. */
// 64 KB. A real record measured 23,891 bytes on 5-dic-2026 (certificate chain 4,511, transcript
// 10,766, Roughtime answers 7,749, signature 96), so this is almost three times one, with room for
// a longer chain or more time answers. The cap matters because anything accepted is held in
// memory: at 256 KB, which is what this used to be, a flood of junk with an event's tag could ask
// for gigabytes.
import { MAX_RECORD_BYTES } from './common.mjs';

export function looksLikeRecord(ev, { maxContentBytes = 64 * 1024 } = {}) {
  return !!ev && typeof ev.id === 'string' && typeof ev.content === 'string' && ev.content.length <= maxContentBytes
    && Number.isSafeInteger(ev.created_at) && ev.content.startsWith('{');
}

/**
 * `accept(ev)`: what is worth keeping, applied as events arrive, so junk (oversized, of another
 * event, not a record) is counted and dropped instead of piling up in memory. It may return a
 * promise: the operator closing an event verifies each entry here, which is the difference
 * between holding the genuine records and holding whatever anyone published with the tag.
 * `connect(relay)`: optional; must throw if the relay cannot be reached. Without it a relay
 * that is down looks exactly like a relay with no records, and the donor would not know.
 *
 * A relay can only be walked by time (NIP-01 has no cursor), which leaves two ways of losing
 * records WITHOUT any error, and anyone who can publish to the relay can provoke both:
 *  - more events in one second than the relay returns per query: the rest of that second
 *    cannot be reached (flood the second of someone's record and that record disappears);
 *  - more events than the caps here (`maxPerRelay`, `maxPages`): the walk stops early (bury
 *    the honest records under junk and only the newest are read).
 * Neither can be solved from here, so both are REPORTED: that relay's stats carry `truncated`.
 * It answered, but it has not shown everything it holds, so the caller must not take its view
 * for the whole event (the donor refuses to pay on it, rather than paying a reduced set).
 *
 * Returns { events, dropped, stats: [{ relay, pages, got (new from this relay), held, error
 * (could not be reached), truncated (answered, but not everything) }] }.
 */
// A page with this many events, ALL of them in the same second, is taken as "the relay is giving
// its maximum for that second and may hold more of it". It cannot be told apart from a second
// that just happens to have that many, so it errs on the side of not paying. (At the scale where
// many honest records share a second, enumeration by time stops being reliable anyway: that is
// what a signed closing of the event, listing the records, is for.)
const SATURATION_MIN = 20;
export async function fetchAllRecords(pool, relays, filter, { pageSize = 500, maxPerRelay = 50_000, maxPages = 400, accept = () => true, connect = null } = {}) {
  const byId = new Map(); const rejected = new Set();
  const stats = [];
  for (const relay of relays) {
    let until, got = 0, pages = 0, error = null, truncated = null, finished = false;
    const mine = new Set(); // ids this relay returned (new or already known from another relay)
    try {
      if (connect) { try { await connect(relay); } catch (e) { throw new Error('could not connect (' + (e?.message || e) + ')'); } }
      while (pages < maxPages && mine.size < maxPerRelay) {
        const page = await pool.querySync([relay], { ...filter, limit: pageSize, ...(until !== undefined ? { until } : {}) });
        pages++;
        if (!Array.isArray(page) || page.length === 0) { finished = true; break; }
        let fresh = 0, oldest = Infinity, newest = -Infinity, valid = 0;
        for (const ev of page) {
          if (!ev || typeof ev.id !== 'string' || !Number.isSafeInteger(ev.created_at)) continue;
          valid++;
          oldest = Math.min(oldest, ev.created_at); newest = Math.max(newest, ev.created_at);
          // "New" is judged per relay: what another relay already gave says nothing about
          // whether THIS relay has been read to the end of that second.
          if (mine.has(ev.id)) continue;
          mine.add(ev.id); fresh++;
          if (byId.has(ev.id) || rejected.has(ev.id)) continue;
          got++; // junk counts too: it must still advance the paging and hit the cap
          const keep = accept(ev);
          if (keep && typeof keep.then === 'function' ? await keep : keep) byId.set(ev.id, ev); else rejected.add(ev.id);
        }
        if (oldest === Infinity) { finished = true; break; }
        // A whole page inside one second: whatever else the relay holds of that second is out of reach.
        if (oldest === newest && valid >= SATURATION_MIN) truncated = truncated || `a whole page of ${valid} events in one second (${oldest}): the relay may hold more of that second than it returns`;
        // Next page: everything up to the oldest second seen; if that gives nothing new, step past it.
        const next = fresh > 0 ? oldest : oldest - 1;
        if (until !== undefined && next >= until) until = until - 1; else until = next;
        if (until < 0) { finished = true; break; }
      }
      if (!finished) truncated = truncated || (mine.size >= maxPerRelay ? `more than ${maxPerRelay} entries` : `more than ${maxPages} pages`);
    } catch (e) { error = e?.message || String(e); }
    stats.push({ relay, pages, got, error, truncated, ids: mine });
  }
  // `held`: how many of the records kept in the end this relay returned. A relay that holds far
  // fewer than the rest is missing records (or hiding them); the merge across relays covers for it.
  for (const s of stats) { s.held = [...s.ids].filter((id) => byId.has(id)).length; delete s.ids; }
  return { events: [...byId.values()], dropped: rejected.size, stats };
}

/**
 * Fetches events BY ID from every relay and merges them. Asking for ids is the one request a
 * relay cannot drown: there is no time window to flood and no paging to cut short, so what the
 * closing of an event lists can always be reached as long as one relay still holds it.
 * Returns { events, missing (ids nobody returned), stats }.
 */
export async function fetchByIds(pool, relays, ids, { batch = 200, accept = () => true, connect = null } = {}) {
  const want = new Set(ids);
  const byId = new Map();
  const stats = [];
  for (const relay of relays) {
    let got = 0, error = null;
    try {
      if (connect) { try { await connect(relay); } catch (e) { throw new Error('could not connect (' + (e?.message || e) + ')'); } }
      for (let i = 0; i < ids.length; i += batch) {
        const slice = ids.slice(i, i + batch);
        const page = await pool.querySync([relay], { ids: slice, limit: slice.length });
        if (!Array.isArray(page)) continue;
        for (const ev of page) {
          // A relay may answer with anything: only what was asked for, and only once, is kept.
          if (!ev || typeof ev.id !== 'string' || !want.has(ev.id) || byId.has(ev.id)) continue;
          if (!accept(ev)) continue;
          byId.set(ev.id, ev); got++;
        }
      }
    } catch (e) { error = e?.message || String(e); }
    stats.push({ relay, got, error });
  }
  return { events: [...byId.values()], missing: ids.filter((id) => !byId.has(id)), stats };
}

// ---------- records from a folder, for when the relays no longer have them ----------
// Relays are a transport, not an archive. Measured on 6-dic-2026: records published the evening
// before were served by two relays of four the next morning, and one of those had reported the
// publish as accepted. A record that falls off every relay is still perfectly valid and, with
// nowhere to read it from, unpayable.
//
// Reading one from a file changes WHERE the bytes come from and nothing else. The id of a Nostr
// event is the hash of its content, so a file can only supply a record that already has that id:
// a closing names ids, and a tampered copy has a different one and matches nothing. The id and
// the signature are checked here; everything that makes a record VALID — chip, time, gestures,
// location, block header — is checked afterwards by exactly the same code as for a relay.
//
// So a folder is never trusted, only read, and anyone's copy will do: the operator's
// (cerrar-evento.mjs writes registros-<event>/), the phone's, or a donor's from last time.
//
// `verify` is nostr-tools' verifyEvent, passed in so this stays testable without it.
export function readRecordsFrom(dir, { readdir, readFile, verify, kind }) {
  const events = [], problems = [];
  let names;
  try { names = readdir(dir).filter((n) => typeof n === 'string' && n.endsWith('.json')); }
  catch (e) { return { events, problems, fatal: e?.message || String(e) }; }
  for (const name of names) {
    let ev;
    try { ev = JSON.parse(readFile(name)); }
    catch (e) { problems.push({ name, why: `cannot be read as JSON (${e?.message || String(e)})` }); continue; }
    if (!ev || typeof ev !== 'object' || ev.kind !== kind) { problems.push({ name, why: `not a kind ${kind} event` }); continue; }
    let ok = false;
    try { ok = verify(ev) === true; } catch (e) { problems.push({ name, why: `could not be checked (${e?.message || String(e)})` }); continue; }
    // An id that does not match the content, or a signature that does not match the id, means
    // this file is not the event it claims to be. There is no degree of this: it is out.
    if (!ok) { problems.push({ name, why: 'the id or the signature does not check out' }); continue; }
    events.push(ev);
  }
  return { events, problems, fatal: null };
}
