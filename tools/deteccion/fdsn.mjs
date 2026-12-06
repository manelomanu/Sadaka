// Reading earthquakes from the seismic networks, in the one format they all speak.
//
// The FDSN standard defines `format=text` for its event service: one header line beginning with
// '#', then one row per event with 13 fields separated by '|'. USGS also offers geojson, and it
// is tempting because it is JSON — but it is a USGS extension that GEOFON, ISC, EMSC and IRIS do
// not serve. Parsing the standard instead means every one of them is read by this same code, and
// adding a fourth network later costs a line in the list rather than a new parser. Independence
// between sources is the whole point of the rule (two institutional sources above the threshold
// before an event is opened), so making sources cheap to add is not a detail.
//
// Nothing here decides anything. It fetches, parses and reports what each network says, and the
// caller writes down the raw answers. What it is all for is at the top of detectar.mjs.

/** The 13 columns of FDSN `format=text`, in order, as the standard fixes them. */
const COLUMNS = ['id', 'time', 'lat', 'lon', 'depthKm', 'author', 'catalog', 'contributor',
  'contributorId', 'magType', 'mag', 'magAuthor', 'place'];

/**
 * Parses an FDSN `format=text` body. Returns { events, problems }.
 *
 * Deliberately forgiving about the shape of a row and strict about its numbers: a network that
 * adds a column must not make us lose the whole answer, but a latitude that is not a number is
 * not a latitude and the row is reported rather than guessed at.
 */
export function parseFdsnText(body) {
  const events = [], problems = [];
  const lines = String(body ?? '').split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('|');
    if (parts.length < COLUMNS.length) { problems.push(`row with ${parts.length} fields, expected ${COLUMNS.length}`); continue; }
    const ev = {};
    COLUMNS.forEach((k, i) => { ev[k] = parts[i].trim(); });
    // Number('') is 0 in JavaScript, not NaN. Read naively, a network that leaves the magnitude
    // blank would report an earthquake of magnitude ZERO — a missing measurement dressed up as a
    // tiny tremor, in front of the person deciding whether a disaster happened. Empty means
    // unknown and says so.
    const num = (x) => (String(x).trim() === '' ? NaN : Number(x));
    const lat = num(ev.lat), lon = num(ev.lon), mag = num(ev.mag);
    const timeMs = Date.parse(ev.time.endsWith('Z') || /[+-]\d\d:?\d\d$/.test(ev.time) ? ev.time : ev.time + 'Z');
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(timeMs)) {
      problems.push(`row with no usable time or position: ${line.slice(0, 80)}`);
      continue;
    }
    events.push({ ...ev, lat, lon, mag: Number.isFinite(mag) ? mag : null, timeMs, depthKm: Number.isFinite(num(ev.depthKm)) ? num(ev.depthKm) : null });
  }
  return { events, problems };
}

/** Builds the query URL. Same parameters at every FDSN network: that is what the standard is for. */
export function fdsnUrl(base, { startMs, endMs, minLat, maxLat, minLon, maxLon, minMag, limit = 200 }) {
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, '');
  const q = new URLSearchParams({
    format: 'text', starttime: iso(startMs), endtime: iso(endMs),
    minlatitude: String(minLat), maxlatitude: String(maxLat),
    minlongitude: String(minLon), maxlongitude: String(maxLon),
    orderby: 'time', limit: String(limit),
  });
  if (Number.isFinite(minMag)) q.set('minmagnitude', String(minMag));
  return `${base}?${q}`;
}

/**
 * Asks one network. Returns { ok, status, body, events, problems, url, ms }.
 *
 * An empty answer and a failed one are NOT the same thing and are never merged: "no earthquake"
 * and "could not ask" look identical in a count and mean opposite things. HTTP 204 is what FDSN
 * returns for "nothing matched", and it is an answer.
 */
export async function askFdsn(base, query, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  const url = fdsnUrl(base, query);
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { signal: ctl.signal, headers: { accept: 'text/plain' } });
    const body = res.status === 204 ? '' : await res.text();
    if (!res.ok && res.status !== 204) {
      return { ok: false, status: res.status, body, events: [], problems: [`HTTP ${res.status}`], url, ms: Date.now() - t0 };
    }
    const { events, problems } = parseFdsnText(body);
    return { ok: true, status: res.status, body, events, problems, url, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, status: 0, body: '', events: [], problems: [e?.name === 'AbortError' ? `no answer in ${timeoutMs / 1000} s` : (e?.message || String(e))], url, ms: Date.now() - t0 };
  } finally { clearTimeout(timer); }
}

/**
 * The same earthquake seen by two networks is never the same row: different ids, and positions,
 * times and magnitudes that differ a little because they were measured by different stations.
 * Two reports are treated as the same event when they are close in time AND in space — the
 * tolerances are generous on purpose, because the question being answered is "did two
 * independent networks see this", not "where exactly was it".
 */
export const SAME_EVENT_MS = 90_000;      // 90 s: two networks rarely disagree by more
export const SAME_EVENT_DEG = 2.0;        // ~200 km, which is small next to a disaster zone

export function sameEvent(a, b, { ms = SAME_EVENT_MS, deg = SAME_EVENT_DEG } = {}) {
  return Math.abs(a.timeMs - b.timeMs) <= ms
    && Math.abs(a.lat - b.lat) <= deg
    && Math.abs(((a.lon - b.lon + 540) % 360) - 180) <= deg; // the long way round the date line
}

/**
 * Groups what several networks reported into one list of earthquakes, each carrying WHICH
 * networks saw it. That count is the thing the rule is about: one network reporting something
 * is one network, however certain it sounds.
 */
export function mergeByEvent(perSource) {
  const groups = [];
  for (const { source, events } of perSource) {
    for (const ev of events) {
      const g = groups.find((x) => sameEvent(x.ref, ev));
      if (g) { if (!g.sources.has(source)) g.sources.set(source, ev); }
      else groups.push({ ref: ev, sources: new Map([[source, ev]]) });
    }
  }
  // Biggest first, and within that the most recent: what a person looking at this wants on top.
  groups.sort((a, b) => (b.ref.mag ?? 0) - (a.ref.mag ?? 0) || b.ref.timeMs - a.ref.timeMs);
  return groups;
}
