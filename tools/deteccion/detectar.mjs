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
import { independencia, salvedades, vigentes } from './fuentes.mjs';

// Each of these PRODUCES its own measurements, from its own instruments, under an open licence.
// An aggregator would raise the count without raising the independence, which is the only thing
// the count is for.
//
// `scope` is not decoration. A regional network that does not report an earthquake on the other
// side of the world is not disagreeing with anybody — it was not looking. Printed as "2 of 3
// sources" that silence reads as a dissent, which is the opposite of what it is, so a source
// whose scope does not cover the zone is not asked and is reported as not covering it.
//
// WHY ONLY TWO GLOBAL ONES. Looked for on 6-dic-2026, and they are the only two open producers
// with global coverage: ISC, EMSC and IRIS compile what the networks contribute, and IPGP's
// catalogue is Réunion, Mayotte and the Antilles. So globally this rule sits exactly on its
// floor of two, and not for want of adding more. The way to get above the floor is REGIONAL
// networks picked for the zone — the Turkish one for Turkey, INGV for Italy, the Chilean one
// for Chile — each of which covers its own ground better than any global network does.
//
// AND THE LIMIT, which has to be said rather than hidden: seismic networks SHARE STATIONS. USGS
// and GEOFON locate events independently, but part of the raw data comes from the same global
// networks. They are independent in the processing, not entirely in the observation. It is the
// same shape of limit as the one on time servers (two domains can be the same people), and a
// regional network with its own instruments is worth more here than it looks.
// `observa` is what the source OBSERVES WITH, and it is what independence is counted on — not
// the name, not the country, not the institution. `propio` says whether it measures from that
// basis or republishes somebody else's product. See fuentes.mjs for why this is a field and not
// a comment. `revocada` removes a source without hiding that it was removed.
//
// COMPROBADO 6-dic-2026 in the FDSN registry (fdsn.org/ws/datacenters/1/query): only fifteen
// data centres worldwide expose an fdsnws-event service, and two of those, ISC and EMSC, compile
// what the networks contribute. Checked one by one and NOT available: Turkey, Japan, Indonesia,
// Chile and Iran expose no public event service; Spain's IGN registers only `station` and
// `dataselect`; Indonesia's BMKG serves a web portal and requires an MoU for waveforms. Which is
// the honest answer to "add regional networks": in the countries with the most earthquakes,
// there is nothing public to add. Not for want of looking.
const GLOBAL = null; // no box = covers everywhere
const SISMO_GLOBAL = 'red-sismica-global';
const COMPARTEN_ESTACIONES = 'USGS and GEOFON locate earthquakes independently, but part of the raw data comes from the same global station networks: independent in the processing, not entirely in the observation';
const SOURCES = [
  { name: 'USGS', channel: 'desastre', scope: GLOBAL, where: 'global', observa: SISMO_GLOBAL, propio: true, comparte: COMPARTEN_ESTACIONES,
    base: 'https://earthquake.usgs.gov/fdsnws/event/1/query', licence: 'public domain (US government)' },
  { name: 'GEOFON', channel: 'desastre', scope: GLOBAL, where: 'global', observa: SISMO_GLOBAL, propio: true, comparte: COMPARTEN_ESTACIONES,
    base: 'https://geofon.gfz.de/fdsnws/event/1/query', licence: 'open (GFZ, Germany)' },
  // Its own instruments, over its own ground: a different observation basis, so it is the one
  // that actually takes the Mediterranean above the floor of two.
  { name: 'INGV', channel: 'desastre', scope: { minLat: 30, maxLat: 52, minLon: 0, maxLon: 40 }, where: 'Italy and the Mediterranean',
    observa: 'red-sismica-ingv', propio: true,
    base: 'https://webservices.ingv.it/fdsnws/event/1/query', licence: 'CC BY 4.0 (INGV, Italy)' },
];

/** Do two boxes overlap at all? A source is asked when its ground touches the zone. */
const overlaps = (a, b) => !b || (a.minLat <= b.maxLat && a.maxLat >= b.minLat && a.minLon <= b.maxLon && a.maxLon >= b.minLon);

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

const zone = { minLat, maxLat, minLon, maxLon };
// A revoked source is never asked. It stays in the list with its date and its reason, because
// removing it quietly would hide that it was removed and why (fuentes.mjs).
const EN_USO = vigentes(SOURCES);
const asked = EN_USO.filter((s) => overlaps(zone, s.scope));
const outside = EN_USO.filter((s) => !overlaps(zone, s.scope));
for (const s of outside) console.log(`  – ${s.name.padEnd(8)} not asked: it covers ${s.where}, which does not reach this zone`);

const answers = [];
for (const s of asked) {
  const r = await askFdsn(s.base, query);
  answers.push({ ...s, ...r });
  // Three outcomes, kept apart on purpose, because a count cannot tell them apart and they
  // mean opposite things: could not ask / asked and saw nothing / asked and saw something.
  if (!r.ok) console.log(`  ✗ ${s.name.padEnd(8)} could not be asked: ${r.problems.join('; ')} (${r.ms} ms)`);
  else console.log(`  ✓ ${s.name.padEnd(8)} ${r.events.length} event(s) above the floor (${r.ms} ms)`
    + (r.problems.length ? ` — ${r.problems.length} row(s) unreadable` : ''));
}

const reached = answers.filter((a) => a.ok);
console.log();
if (reached.length < asked.length) {
  console.log(`⚠️  ${asked.length - reached.length} of the ${asked.length} sources that cover this zone could not be asked. What follows is incomplete, and a source that did not answer is NOT a source that saw nothing.\n`);
}
if (asked.length < 2) {
  console.log(`⚠️  Only ${asked.length} source covers this zone, so the rule of two independent observations cannot be met here at all. That is a gap in the source list, not a fact about the world.\n`);
}

const groups = mergeByEvent(reached.map((a) => ({ source: a.name, events: a.events })));
if (!groups.length) {
  console.log('No earthquake above the floor in that zone and window, among the sources that answered.');
} else {
  console.log(`${groups.length} earthquake(s), and who measured each:\n`);
  for (const g of groups) {
    const names = [...g.sources.keys()];
    const mags = [...g.sources.entries()].map(([n, e]) => `${n} ${e.mag ?? '?'}`).join(', ');
    // Counted on OBSERVATION BASES, not on names. Two institutions reading the same satellites,
    // or one republishing the other's product, is one source however many logos it has.
    const ind = independencia(names, SOURCES);
    const enough = ind.n >= 2;
    console.log(`  ${enough ? '●' : '○'} ${w(g.ref.timeMs)}  ${g.ref.lat.toFixed(2)}, ${g.ref.lon.toFixed(2)}  ${g.ref.place}`);
    console.log(`     reported by: ${mags}`);
    console.log(`     ${ind.n} independent observation(s): ${ind.bases.map((b) => `${b.observa} (${b.names.join(', ')})`).join(' · ') || 'none'}`
      + (enough ? '' : '  ← one observation is not two: the rule is not met'));
    for (const r of ind.repetidos) console.log(`       ${r.name} does not raise the count: ${r.porque}`);
    for (const c of salvedades(names, SOURCES)) console.log(`       caveat: ${c}`);
  }
  const ok = groups.filter((g) => independencia([...g.sources.keys()], SOURCES).n >= 2).length;
  console.log(`\n${ok} of ${groups.length} meet the rule of two independent OBSERVATIONS. That is a FLOOR, not a decision: whether this is a disaster that calls for an event is a judgement, and it is yours.`);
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
      observa: a.observa, propio: a.propio,
      file: name, sha256: createHash('sha256').update(a.body).digest('hex'), bytes: a.body.length });
  }
  const manifest = {
    v: 1, type: 'sadaka-detect', asked_at_ms: endMs,
    query: { zone: { minLat, maxLat, minLon, maxLon }, from_ms: startMs, to_ms: endMs, min_mag: minMag },
    sources: files,
    // Written down as well: who was NOT asked and why. A reader a year from now has to be able
    // to tell "this source saw nothing" from "this source does not cover that place", and from
    // "this source did not exist in the list yet".
    not_asked: outside.map((s) => ({ source: s.name, covers: s.where })),
    // What was concluded, next to what it was concluded from, so that the two cannot drift apart.
    // `sources` is who reported it; `independientes` is how many distinct OBSERVATIONS that is,
    // which is the number the rule is about and is not the same thing. A reader can recheck it
    // from the `observa` and `propio` fields recorded for each source above.
    found: groups.map((g) => ({ time_ms: g.ref.timeMs, lat: g.ref.lat, lon: g.ref.lon, place: g.ref.place,
      sources: [...g.sources.keys()], independientes: independencia([...g.sources.keys()], SOURCES).n,
      salvedades: salvedades([...g.sources.keys()], SOURCES),
      mags: Object.fromEntries([...g.sources.entries()].map(([n, e]) => [n, e.mag])) })),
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
