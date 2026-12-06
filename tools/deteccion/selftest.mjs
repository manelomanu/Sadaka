// Self-test of the detection reading: node selftest.mjs
import { parseFdsnText, fdsnUrl, sameEvent, mergeByEvent, askFdsn } from './fdsn.mjs';
import { independencia, salvedades, vigentes, revocada } from './fuentes.mjs';
import { kmBetween, radiusKm, magOf, zoneBoundProblems, describeBound, largestFitting, fittingAround, zonaArg, timeBoundProblems, CHANNEL_WINDOW, STRICTEST_KM } from './alcance.mjs';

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

// ---------- how far the zone may reach from the earthquake ----------
{
  // Barcelona to Madrid is about 505 km, which is the kind of number a wrong formula gets wrong
  // by a factor, not by a rounding.
  const d = kmBetween(41.39, 2.17, 40.42, -3.70);
  check(d > 495 && d < 515, `km: a known distance comes out right (${d.toFixed(0)} km, expected ~505)`);
  check(kmBetween(0, 0, 0, 0) === 0, 'km: no distance to yourself');
  // The date line, where a subtraction of longitudes gives 359 degrees instead of 1.
  check(kmBetween(0, 179.5, 0, -179.5) < 120, 'km: the date line is one degree wide, not 359');

  check(radiusKm(4.9) === 100 && radiusKm(6.0) === 200 && radiusKm(7.0) === 400 && radiusKm(7.8) === 800, 'radius: the four brackets');
  check(radiusKm(5.5) === 200 && radiusKm(6.5) === 400 && radiusKm(7.5) === 800, 'radius: a magnitude exactly on a boundary goes to the bracket above');
  // An unknown must never buy a bigger zone than a known. This is the one that would be a
  // silent hole: an event whose sources reported no magnitude getting the most generous reach.
  check(radiusKm(null) === STRICTEST_KM && radiusKm(undefined) === STRICTEST_KM && radiusKm('') === STRICTEST_KM && radiusKm('grande') === STRICTEST_KM,
    'radius: no usable magnitude gets the STRICTEST bracket, never the laxest');

  check(magOf({ mags: { USGS: 5.1, GEOFON: 4.9, INGV: 5.0 } }) === 4.9, 'magnitude: when sources disagree, the smallest one counts');
  check(magOf({ mags: { USGS: null, GEOFON: 6.2 } }) === 6.2, 'magnitude: a source that reported none does not count as zero');
  check(magOf({ mags: { USGS: null } }) === null && magOf({}) === null, 'magnitude: none at all is none, not zero');
  check(magOf({ mag: 5.4 }) === 5.4, 'magnitude: a plain mag is read too');

  const tosya = [{ lat: 40.91, lon: 34.26, mags: { USGS: 4.9, GEOFON: 4.9, INGV: 4.8 } }];
  // The event we actually opened on 6-dic-2026, which this check exists because of.
  const real = zoneBoundProblems(tosya, { minLat: 35, maxLat: 42, minLon: 25, maxLon: 45 });
  check(!real.ok && /too far|allows/.test(real.problems[0]), 'zone: the event we opened ourselves is refused');
  check(real.worst.km > 1100 && real.worst.allowedKm === 100, `zone: and the message names the real overreach (${real.worst.km.toFixed(0)} km against ${real.worst.allowedKm})`);
  // A zone the size the evidence actually supports.
  check(zoneBoundProblems(tosya, { minLat: 40.3, maxLat: 41.5, minLon: 33.5, maxLon: 35.0 }).ok, 'zone: a zone the earthquake supports is accepted');
  // The attack: a real earthquake, real sources, and a zone stretching to Berlin.
  check(!zoneBoundProblems(tosya, { minLat: 35, maxLat: 53, minLon: 13, maxLon: 45 }).ok, 'zone: the real-evidence-huge-zone attack is refused');

  // Two earthquakes may cover more ground than either alone, each only as far as its own reach.
  const dos = [{ lat: 40.9, lon: 34.3, mags: { a: 7.8, b: 7.7 } }, { lat: 37.0, lon: 28.0, mags: { a: 7.6, b: 7.6 } }];
  check(zoneBoundProblems(dos, { minLat: 36, maxLat: 42, minLon: 27, maxLon: 36 }).ok, 'zone: two big earthquakes cover the ground between them');
  check(!zoneBoundProblems([dos[0]], { minLat: 36, maxLat: 42, minLon: 27, maxLon: 36 }).ok, 'zone: and one of them alone does not');
  // The same two positions with no magnitude anywhere must NOT buy that zone.
  check(!zoneBoundProblems(dos.map((f) => ({ lat: f.lat, lon: f.lon })), { minLat: 36, maxLat: 42, minLon: 27, maxLon: 36 }).ok,
    'zone: strip the magnitudes and the same zone is refused');

  check(!zoneBoundProblems([], { minLat: 0, maxLat: 1, minLon: 0, maxLon: 1 }).ok, 'zone: nothing to measure against is a refusal, not a pass');
  check(!zoneBoundProblems([{ lat: 'x', lon: 2 }], { minLat: 0, maxLat: 1, minLon: 0, maxLon: 1 }).ok, 'zone: a finding with no usable position is not a finding');
  check(describeBound(real).length === 4 && describeBound(real).some((l) => /too far/.test(l)), 'zone: all four corners are reported, with the offending ones marked');

  // A zone a few hundred metres too wide used to print "0 km too far", which tells the operator
  // to narrow it by nothing. Small overreaches are the common case: somebody was trying to fit.
  const apenas = zoneBoundProblems(tosya, { minLat: 40.27, maxLat: 41.55, minLon: 33.41, maxLon: 35.11 });
  check(!apenas.ok, 'zone: a zone a touch too wide is still refused');
  check(!describeBound(apenas).some((l) => /← 0 km too far/.test(l)), 'zone: and nobody is ever told to narrow it by "0 km"');
  check(describeBound(apenas).some((l) => /← \d+\.\d km too far/.test(l)), 'zone: a small overreach is given to the tenth of a km');
  check(describeBound(real).some((l) => /← \d{3} km too far/.test(l)), 'zone: a big one is not cluttered with decimals');

  // Telling the operator "too far" without telling them what fits leaves them doing trigonometry
  // during a disaster, which is how zones end up guessed.
  // Shrinking the operator's own zone around its own centre: works when the centre is near the
  // quake, and must refuse rather than mislead when it is not.
  const yaCabe = { minLat: 40.6, maxLat: 41.2, minLon: 34.0, maxLon: 34.5 };
  check(zoneBoundProblems(tosya, largestFitting(tosya, yaCabe)).ok, 'fit: a zone that already fits is not broken by being asked to fit');
  const grandeCentrada = largestFitting(tosya, { minLat: 38.9, maxLat: 42.9, minLon: 32.3, maxLon: 36.3 });
  check(grandeCentrada && zoneBoundProblems(tosya, grandeCentrada).ok, 'fit: an oversized zone centred on the quake is shrunk to one that fits');
  check(grandeCentrada && Math.abs((grandeCentrada.minLat + grandeCentrada.maxLat) / 2 - 40.9) < 0.01, 'fit: and it keeps the operator\'s centre, it does not recentre');
  // tosya1's real zone: its centre is 275 km from the quake, so NO amount of shrinking reaches.
  // Returning a wrong suggestion here would be worse than returning none.
  check(largestFitting(tosya, { minLat: 35, maxLat: 42, minLon: 25, maxLon: 45 }) === null, 'fit: a zone whose centre is out of reach is not shrunk, because shrinking cannot save it');
  check(largestFitting(tosya, { minLat: 40.9, maxLat: 40.9, minLon: 34.2, maxLon: 34.3 }) === null, 'fit: a zone with no height is not a zone');

  // Which is why there is a fallback that starts from the earthquake instead of from the zone:
  // otherwise the suggestion is missing in exactly the case that needed it.
  const alrededor = fittingAround(tosya);
  check(alrededor && zoneBoundProblems(tosya, alrededor).ok, 'around: the zone built around the quake is one its own tool accepts');
  check(alrededor && alrededor.minLat < 40.91 && alrededor.maxLat > 40.91 && alrededor.minLon < 34.26 && alrededor.maxLon > 34.26, 'around: and it contains the quake');
  check(alrededor && zonaArg(alrededor).split(',').length === 4, 'around: it comes out as something that can be typed after --zona=');
  const dosSismos = [{ lat: 40.9, lon: 34.3, mags: { a: 7.8 } }, { lat: 37.0, lon: 28.0, mags: { a: 7.6 } }];
  const ambos = fittingAround(dosSismos);
  check(ambos && zoneBoundProblems(dosSismos, ambos).ok, 'around: two earthquakes get one zone that fits both');
  check(ambos && ambos.minLat < 37.0 && ambos.maxLat > 40.9 && ambos.minLon < 28.0 && ambos.maxLon > 34.3, 'around: and it contains both of them');
  check(fittingAround([]) === null, 'around: nothing to build around is nothing');

  // ---------- and WHEN, which is the other half of the same question ----------
  const t0 = Date.UTC(2026, 11, 3, 13, 1, 41);
  const dia = 24 * 3600_000;
  const uno = [{ time_ms: t0, lat: 40.91, lon: 34.26, mags: { a: 4.9 } }];
  const en = (d) => timeBoundProblems(uno, t0 + d * dia);
  check(!en(0.5).ok && en(0.5).when === 'soon', 'when: half a day after the earthquake is refused');
  check(!en(6.9).ok && en(6.9).when === 'soon', 'when: the day before the floor is still too soon');
  check(en(7).ok && en(20).ok && en(40).ok, 'when: from day 7 to day 40 is the window');
  check(!en(41).ok && en(41).when === 'late', 'when: the day after the ceiling is too late');
  check(!en(900).ok && en(900).when === 'late', 'when: an earthquake from years ago as a pretext is refused');
  check(/rescue/.test(en(1).problems[0]) && /\d+\.\d days/.test(en(1).problems[0]), 'when: too soon says how soon, and why the floor exists');
  // A major aftershock restarts the rescue: the floor runs from the LATEST finding, not the first.
  const conReplica = [{ time_ms: t0, lat: 40.9, lon: 34.3, mags: { a: 6.1 } }, { time_ms: t0 + 5 * dia, lat: 40.8, lon: 34.4, mags: { a: 5.6 } }];
  check(!timeBoundProblems(conReplica, t0 + 8 * dia).ok, 'when: 8 days after the quake but 3 after the aftershock is too soon');
  check(timeBoundProblems(conReplica, t0 + 12 * dia).ok, 'when: 7 days after the aftershock is fine');
  // A channel with no window yet is an ABSENCE, not a pass, and says so rather than inventing days.
  const hambruna = timeBoundProblems(uno, t0 + 900 * dia, 'humanitaria');
  check(hambruna.ok && hambruna.when === null && hambruna.earliestMs === null, 'when: a channel with no window stated yet is not given invented days');
  check(!timeBoundProblems([{ lat: 1, lon: 1 }], t0).ok, 'when: a finding with no time cannot date anything');
  check(!timeBoundProblems([], t0).ok, 'when: nothing to measure against is a refusal');
}

// ---------- what counts as two independent sources ----------
{
  const F = [
    { name: 'USGS',   channel: 'desastre', observa: 'red-sismica-global', propio: true,
      comparte: 'USGS and GEOFON locate earthquakes independently but draw part of their raw data from the same global station networks: independent in the processing, not entirely in the observation' },
    { name: 'GEOFON', channel: 'desastre', observa: 'red-sismica-global', propio: true,
      comparte: 'USGS and GEOFON locate earthquakes independently but draw part of their raw data from the same global station networks: independent in the processing, not entirely in the observation' },
    { name: 'INGV',   channel: 'desastre', observa: 'red-sismica-ingv', propio: true },
    { name: 'ISC',    channel: 'desastre', observa: 'red-sismica-global', propio: false },
    { name: 'FIRMS',  channel: 'incendio', observa: 'modis-viirs', propio: true },
    { name: 'EFFIS',  channel: 'incendio', observa: 'modis-viirs', propio: false },
    { name: 'VIEJA',  channel: 'desastre', observa: 'otra-cosa', propio: true,
      revocada: { desde: '2026-01-01', motivo: 'stopped publishing for four countries without saying why' } },
  ];

  // The case this exists for: two institutions, two countries, two portals, ONE satellite.
  const fuego = independencia(['FIRMS', 'EFFIS'], F);
  check(fuego.n === 1, `independence: FIRMS + EFFIS is ONE source, not two (${fuego.n})`);
  const porque = (r, name) => r.repetidos.find((x) => x.name === name)?.porque || '';
  check(/republishes/.test(porque(fuego, 'EFFIS')), 'independence: and it says EFFIS republishes somebody else\'s product');

  // Two producers on the same basis are also one, even with nobody republishing anybody.
  const F2 = F.map((f) => (f.name === 'EFFIS' ? { ...f, propio: true } : f));
  const fuego2 = independencia(['FIRMS', 'EFFIS'], F2);
  check(fuego2.n === 1, 'independence: two producers reading the SAME satellites are still one observation');
  check(/same thing as FIRMS/.test(porque(fuego2, 'EFFIS')), 'independence: and it names what they share');

  check(independencia(['USGS', 'GEOFON'], F).n === 1, 'independence: USGS + GEOFON share the global station networks, so they count as one basis');
  check(independencia(['USGS', 'GEOFON', 'INGV'], F).n === 2, 'independence: adding INGV, with its own instruments, makes it two');
  check(independencia(['USGS', 'ISC'], F).n === 1, 'independence: an aggregator never raises the count');
  check(independencia(['ISC'], F).n === 0, 'independence: an aggregator alone is zero, not one');
  check(independencia(['USGS', 'VIEJA'], F).n === 1 && /revoked since 2026-01-01/.test(porque(independencia(['USGS', 'VIEJA'], F), 'VIEJA')),
    'independence: a revoked source is not counted, and the reason is given');
  // A revocation dated in the future has not happened yet.
  const futura = [{ name: 'X', channel: 'desastre', observa: 'x', propio: true, revocada: { desde: '2099-01-01', motivo: 'not yet' } }];
  check(independencia(['X'], futura).n === 1, 'independence: a revocation dated in the future is not in force yet');
  check(independencia(['INVENTADA'], F).n === 0, 'independence: a name Sadaka does not know counts for nothing');
  check(independencia([], F).n === 0 && independencia(null, F).n === 0, 'independence: nothing seen is nothing');

  // The honest caveat has to survive, or "2 independent sources" becomes a smaller lie.
  check(salvedades(['USGS', 'GEOFON'], F).length === 1, 'caveats: the shared-stations caveat is reported once, not twice');
  check(!salvedades(['USGS', 'ISC'], F).some((s) => /ISC/.test(s)), 'caveats: an aggregator contributes no caveat because it contributes nothing');
  check(salvedades(['INGV'], F).length === 0, 'caveats: a source with nothing to disclose discloses nothing');

  check(vigentes(F).length === F.length - 1, 'revocation: a revoked source is dropped from the ones to ask');
  check(vigentes(F).every((f) => f.name !== 'VIEJA'), 'revocation: and it is the right one that is dropped');
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('SELF-TEST OK: FDSN text format, the query, one earthquake seen by two networks, counting independent sources, asking, and how far a zone may reach');

