// Self-test of the detection reading: node selftest.mjs
import { parseFdsnText, fdsnUrl, sameEvent, mergeByEvent, askFdsn } from './fdsn.mjs';

let failed = 0;
const check = (ok, what) => { if (!ok) { console.error('FAIL  ' + what); failed++; } };

// ---------- the FDSN text format ----------
// A real answer: the header line, then one row per event, 13 fields separated by '|'.
const head = '#EventID|Time|Latitude|Longitude|Depth/km|Author|Catalog|Contributor|ContributorID|MagType|Magnitude|MagAuthor|EventLocationName';
const row = (over = {}) => {
  const f = { id: 'us7000abcd', time: '2026-12-05T18:02:11.123Z', lat: '38.1234', lon: '-117.5', depth: '10.0',
    author: 'us', catalog: 'us', contributor: 'us', contributorId: 'us7000abcd', magType: 'mww', mag: '6.1', magAuthor: 'us', place: '20 km NE of Somewhere', ...over };
  return [f.id, f.time, f.lat, f.lon, f.depth, f.author, f.catalog, f.contributor, f.contributorId, f.magType, f.mag, f.magAuthor, f.place].join('|');
};
{
  const r = parseFdsnText([head, row(), row({ id: 'gfz2026x', mag: '5.9' })].join('\n'));
  check(r.events.length === 2 && !r.problems.length, `fdsn: two rows and a header read as two events (${r.events.length})`);
  const e = r.events[0];
  check(e.id === 'us7000abcd' && e.lat === 38.1234 && e.lon === -117.5 && e.mag === 6.1, 'fdsn: the fields land in the right places');
  check(e.timeMs === Date.parse('2026-12-05T18:02:11.123Z'), 'fdsn: the time is read as an instant');
  check(e.place === '20 km NE of Somewhere', 'fdsn: a place name with spaces survives');
  // Not every network stamps a Z. Reading a bare time as local would move an event by hours.
  const sinZ = parseFdsnText([head, row({ time: '2026-12-05T18:02:11' })].join('\n'));
  check(sinZ.events[0].timeMs === Date.parse('2026-12-05T18:02:11Z'), 'fdsn: a time with no zone is read as UTC, as the standard says');
  // Forgiving about shape, strict about numbers.
  const extra = parseFdsnText([head, row() + '|something new'].join('\n'));
  check(extra.events.length === 1, 'fdsn: a network that adds a column does not cost us the answer');
  const corta = parseFdsnText([head, 'a|b|c'].join('\n'));
  check(!corta.events.length && corta.problems.length === 1, 'fdsn: a row with too few fields is reported, not guessed at');
  const mala = parseFdsnText([head, row({ lat: 'norte' })].join('\n'));
  check(!mala.events.length && mala.problems.length === 1, 'fdsn: a latitude that is not a number is not a latitude');
  const sinMag = parseFdsnText([head, row({ mag: '' })].join('\n'));
  check(sinMag.events.length === 1 && sinMag.events[0].mag === null, 'fdsn: an event with no magnitude is still an event, with no magnitude');
  check(parseFdsnText('').events.length === 0 && parseFdsnText(null).events.length === 0, 'fdsn: an empty answer is empty, not an error');
  check(parseFdsnText([head, '', '  ', row()].join('\n')).events.length === 1, 'fdsn: blank lines are skipped');
}

// ---------- the query ----------
{
  const u = new URL(fdsnUrl('https://x.test/query', { startMs: Date.UTC(2026, 11, 1), endMs: Date.UTC(2026, 11, 4), minLat: -1, maxLat: 2, minLon: 3, maxLon: 4, minMag: 5.5 }));
  check(u.searchParams.get('format') === 'text', 'query: asks for the format every network speaks');
  check(u.searchParams.get('starttime') === '2026-12-01T00:00:00', 'query: the window is in ISO without milliseconds');
  check(u.searchParams.get('minlatitude') === '-1' && u.searchParams.get('maxlongitude') === '4', 'query: the box is passed as it was given');
  check(u.searchParams.get('minmagnitude') === '5.5', 'query: the floor is passed');
  const sinMag = new URL(fdsnUrl('https://x.test/query', { startMs: 0, endMs: 1, minLat: 0, maxLat: 1, minLon: 0, maxLon: 1, minMag: NaN }));
  check(!sinMag.searchParams.has('minmagnitude'), 'query: no floor means no floor, not a floor of NaN');
}

// ---------- one earthquake seen by two networks ----------
{
  const base = { timeMs: Date.UTC(2026, 11, 5, 18, 0, 0), lat: 38.0, lon: -117.0, mag: 6.1, place: 'A' };
  check(sameEvent(base, { ...base, timeMs: base.timeMs + 30_000, lat: 38.4, lon: -117.3, mag: 5.9 }), 'same event: two networks that differ a little are the same earthquake');
  check(!sameEvent(base, { ...base, timeMs: base.timeMs + 600_000 }), 'same event: ten minutes apart is two earthquakes');
  check(!sameEvent(base, { ...base, lat: 45 }), 'same event: seven degrees away is somewhere else');
  // Longitude wraps. Without this, two networks reporting the same event near the date line
  // would be counted as one source each and the rule of two would never be met there.
  check(sameEvent({ ...base, lon: 179.5 }, { ...base, lon: -179.5 }), 'same event: the date line does not split an earthquake in two');
  check(!sameEvent({ ...base, lon: 179.5 }, { ...base, lon: -170 }), 'same event: but the wrap does not make distant places neighbours');
}

// ---------- counting sources, which is what the rule is about ----------
{
  const t = Date.UTC(2026, 11, 5, 18, 0, 0);
  const uno = { timeMs: t, lat: 38, lon: -117, mag: 6.1, place: 'grande' };
  const otro = { timeMs: t + 20_000, lat: 38.2, lon: -117.1, mag: 6.0, place: 'grande' };
  const solo = { timeMs: t + 3600_000, lat: 10, lon: 20, mag: 5.6, place: 'pequeno' };
  const g = mergeByEvent([{ source: 'USGS', events: [uno, solo] }, { source: 'GEOFON', events: [otro] }]);
  check(g.length === 2, `merge: one earthquake seen twice is one earthquake (${g.length})`);
  check(g[0].sources.size === 2 && [...g[0].sources.keys()].join(',') === 'USGS,GEOFON', 'merge: and it carries both networks');
  check(g[1].sources.size === 1, 'merge: the one only USGS saw has one source');
  check(g[0].ref.mag === 6.1 && g[1].ref.mag === 5.6, 'merge: biggest first');
  // The same network reporting twice is still one source: otherwise a single network could
  // satisfy a rule that exists precisely to require two.
  const dup = mergeByEvent([{ source: 'USGS', events: [uno, otro] }]);
  check(dup.length === 1 && dup[0].sources.size === 1, 'merge: one network reporting twice is still ONE source');
  check(mergeByEvent([]).length === 0, 'merge: nothing in, nothing out');
}

// ---------- asking, without a network ----------
{
  const q = { startMs: 0, endMs: 1, minLat: 0, maxLat: 1, minLon: 0, maxLon: 1, minMag: 5 };
  const ok = await askFdsn('https://x.test/query', q, { fetchImpl: async () => ({ ok: true, status: 200, text: async () => [head, row()].join('\n') }) });
  check(ok.ok && ok.events.length === 1 && ok.body.includes('us7000abcd'), 'ask: a good answer is parsed AND kept verbatim');
  // 204 is how FDSN says "nothing matched". It is an answer and must not look like a failure.
  const vacio = await askFdsn('https://x.test/query', q, { fetchImpl: async () => ({ ok: false, status: 204, text: async () => '' }) });
  check(vacio.ok && vacio.events.length === 0, 'ask: "nothing matched" is an answer, not a failure');
  const roto = await askFdsn('https://x.test/query', q, { fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'down' }) });
  check(!roto.ok && /503/.test(roto.problems[0]), 'ask: a server error is a failure, and says so');
  const caido = await askFdsn('https://x.test/query', q, { fetchImpl: async () => { throw new Error('getaddrinfo'); } });
  check(!caido.ok && /getaddrinfo/.test(caido.problems[0]), 'ask: a network that cannot be reached is a failure with its reason');
  check(caido.events.length === 0 && roto.events.length === 0, 'ask: a failure never contributes events');
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('SELF-TEST OK: FDSN text format, the query, one earthquake seen by two networks, counting independent sources, and asking');
