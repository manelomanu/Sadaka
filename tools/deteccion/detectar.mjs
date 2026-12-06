// What the sources say about a place and a stretch of time — and the evidence, kept.
//
//   node detectar.mjs --zona=<lat_min>,<lat_max>,<lon_min>,<lon_max> [--horas=72] [--mag=5.5]
//                     [--guardar=<folder>] [--sellar]
//
// WHAT THIS IS FOR. Everything else in Sadaka exists so that a donor does not have to trust
// anybody: the chip is attested, the time is proven by third parties, the gestures are tied to a
// Bitcoin block, the payment is non-custodial. And then the event itself — THE FLOOD EXISTS, IT
// WAS HERE, IT WAS THEN — is asserted by whoever runs abrir-evento.mjs, and the donor is asked
// to believe it. That is the largest piece of trust left in the system, and the two audits in
// this repository both put their finger on it.
//
// WHAT THIS IS NOT. It does not open events and it does not decide anything. It asks the
// institutional sources, shows what each one answered, and writes their answers down verbatim so
// they can be checked and sealed. Making the decision auditable comes before making it
// automatic: an automatic decision nobody can check is worse than a human one that is written
// down, because it looks like a fact.
//
// THE RULE IT MEASURES AGAINST (sadaka-fuentes-eventos.md): an event needs at least TWO
// institutional sources that are independent of each other, above the threshold, in the same
// zone and window. Independence is by who PRODUCES the measurement, not by who serves it — an
// aggregator that republishes or recomputes somebody else's product is not a second source, and
// this is why ISC and EMSC are not in the list below although they would be easy to add: both
// compile what the networks contribute. USGS and GEOFON run their own instruments and locate
// events themselves.
//
// This first version covers the seismic channel only, which is the undisputed case: an
// earthquake is measured, not interpreted. Hunger, conflict and displacement (IPC, UCDP, OCHA)
// are judgements about contested facts, and they need more care than a magnitude threshold.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { askFdsn, mergeByEvent } from './fdsn.mjs';

// Both produce their own measurements, from their own networks, under open licences.
// A third PRODUCER would strengthen the rule; a third aggregator would only look like it did.
const SOURCES = [
  { name: 'USGS', channel: 'desastre', base: 'https://earthquake.usgs.gov/fdsnws/event/1/query', licence: 'public domain (US government)' },
  { name: 'GEOFON', channel: 'desastre', base: 'https://geofon.gfz.de/fdsnws/event/1/query', licence: 'open (GFZ)' },
];

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;

const zona = arg('zona', '');
const nums = zona.split(',').map((x) => Number(x.trim()));
if (nums.length !== 4 || nums.some((x) => !Number.isFinite(x))) {
  console.error('usage: node detectar.mjs --zona=<lat_min>,<lat_max>,<lon_min>,<lon_max> [--horas=72] [--mag=5.5] [--guardar=<folder>] [--sellar]');
  process.exit(2);
}
const [minLat, maxLat, minLon, maxLon] = nums;
if (!(minLat < maxLat && minLon < maxLon)) { console.error('--zona: lat_min must be below lat_max, and lon_min below lon_max'); process.exit(2); }
const horas = Number(arg('horas', '72'));
const minMag = Number(arg('mag', '5.5'));
if (!Number.isFinite(horas) || horas <= 0 || horas > 24 * 365) { console.error('--horas must be a number of hours, up to a year'); process.exit(2); }
if (!Number.isFinite(minMag)) { console.error('--mag must be a number'); process.exit(2); }

const endMs = Date.now();
const startMs = endMs - horas * 3600_000;
const query = { startMs, endMs, minLat, maxLat, minLon, maxLon, minMag };
const w = (ms) => new Date(ms).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });

console.log(`Zone:     ${minLat}..${maxLat} N, ${minLon}..${maxLon} E`);
console.log(`Window:   ${w(startMs)} → ${w(endMs)} Madrid (${horas} h)`);
console.log(`Floor:    magnitude ${minMag}\n`);

const answers = [];
for (const s of SOURCES) {
  const r = await askFdsn(s.base, query);
  answers.push({ ...s, ...r });
  // "Could not ask" is printed as that and never as "nothing happened". They are opposite facts
  // and a count cannot tell them apart.
  if (!r.ok) console.log(`  ✗ ${s.name.padEnd(8)} could not be asked: ${r.problems.join('; ')} (${r.ms} ms)`);
  else console.log(`  ✓ ${s.name.padEnd(8)} ${r.events.length} event(s) above the floor (${r.ms} ms)`
    + (r.problems.length ? ` — ${r.problems.length} row(s) unreadable` : ''));
}

const reached = answers.filter((a) => a.ok);
console.log();
if (reached.length < SOURCES.length) {
  console.log(`⚠️  ${SOURCES.length - reached.length} of ${SOURCES.length} sources could not be asked. What follows is incomplete, and a source that did not answer is NOT a source that saw nothing.\n`);
}

const groups = mergeByEvent(reached.map((a) => ({ source: a.name, events: a.events })));
if (!groups.length) {
  console.log('No earthquake above the floor in that zone and window, among the sources that answered.');
} else {
  console.log(`${groups.length} earthquake(s), and who measured each:\n`);
  for (const g of groups) {
    const names = [...g.sources.keys()];
    const mags = [...g.sources.entries()].map(([n, e]) => `${n} ${e.mag ?? '?'}`).join(', ');
    const enough = names.length >= 2;
    console.log(`  ${enough ? '●' : '○'} ${w(g.ref.timeMs)}  ${g.ref.lat.toFixed(2)}, ${g.ref.lon.toFixed(2)}  ${g.ref.place}`);
    console.log(`     ${names.length} independent source(s): ${mags}` + (enough ? '' : '  ← one source is not two: the rule is not met'));
  }
  const ok = groups.filter((g) => g.sources.size >= 2).length;
  console.log(`\n${ok} of ${groups.length} meet the rule of two independent sources. That is a FLOOR, not a decision: whether this is a disaster that calls for an event is a judgement, and it is yours.`);
}

// ---------- the evidence, kept ----------
// A decision taken on what a web page said is only checkable if the page's answer was kept: the
// sources change, and in a year "USGS said so" is unverifiable unless the bytes are here. The
// manifest is what gets sealed into Bitcoin, because it is the one file whose hash covers all of
// them, and the seal proves the answers existed BEFORE the event was opened — which is the thing
// somebody doubting the operator would want to check.
const dir = arg('guardar', '');
if (dir) {
  mkdirSync(dir, { recursive: true });
  const files = [];
  for (const a of answers) {
    const name = `${a.name.toLowerCase()}.txt`;
    writeFileSync(join(dir, name), a.body);
    files.push({ source: a.name, channel: a.channel, licence: a.licence, url: a.url, ok: a.ok, status: a.status,
      file: name, sha256: createHash('sha256').update(a.body).digest('hex'), bytes: a.body.length });
  }
  const manifest = {
    v: 1, type: 'sadaka-detect', asked_at_ms: endMs,
    query: { zone: { minLat, maxLat, minLon, maxLon }, from_ms: startMs, to_ms: endMs, min_mag: minMag },
    sources: files,
    // What was concluded, next to what it was concluded from, so that the two cannot drift apart.
    found: groups.map((g) => ({ time_ms: g.ref.timeMs, lat: g.ref.lat, lon: g.ref.lon, place: g.ref.place,
      sources: [...g.sources.keys()], mags: Object.fromEntries([...g.sources.entries()].map(([n, e]) => [n, e.mag])) })),
  };
  const body = JSON.stringify(manifest, null, 2);
  writeFileSync(join(dir, 'manifiesto.json'), body);
  const digest = createHash('sha256').update(body).digest();
  console.log(`\nKept in ${dir}/: the raw answer of each source and manifiesto.json (sha256 ${digest.toString('hex')}).`);

  if (process.argv.includes('--sellar')) {
    try {
      const { stampDigest } = await import('../registro/ots-stamp.mjs');
      const stamp = await stampDigest(digest);
      writeFileSync(join(dir, 'manifiesto.json.ots'), stamp.ots);
      console.log(`Sealed with OpenTimestamps by ${stamp.calendars.length} calendars (manifiesto.json.ots). Once it is in a block, this proves the sources said this BEFORE the event was opened.`);
    } catch (e) {
      console.log(`⚠️  OpenTimestamps sealing failed: ${e?.message || String(e)}. The answers are kept; what is missing is the proof of when.`);
    }
  } else {
    console.log('(--sellar seals the manifest with OpenTimestamps, which is what proves WHEN the sources said it.)');
  }
}
