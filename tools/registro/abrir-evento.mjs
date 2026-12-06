// Opens an event: publishes the signed opening (instant + zone) that the app and the donors read.
//
//   node abrir-evento.mjs --clave-nueva
//       creates the operator key (once) in ~/.sadaka/operador.key and prints its public part,
//       which goes into OPERATOR_PUBKEYS (common.mjs) and into the app (SadakaConfig.kt).
//   node abrir-evento.mjs --event=<name> --instante="YYYY-MM-DD HH:MM:SS" --zona=<lat_min>,<lat_max>,<lon_min>,<lon_max> [--pais=es] [--ventana=<minutos>] [--evidencia=<carpeta>|--sin-evidencia] [--publicar]
//       instant in Madrid time (rounded down to the quarter minute is NOT done for you: it must be
//       :00, :15, :30 or :45 seconds); zone in decimal degrees. Without --publicar it only shows
//       what would be published.
//
// The key signs openings, not money: whoever steals it can announce false events (send people
// to the wrong place or time), not take funds. Even so, keep it off shared machines.
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { newPool } from './nostr-pool.mjs';
import { fetchAllRecords } from './nostr-fetch.mjs';
import { stampDigest } from './ots-stamp.mjs';
import { RELAYS, KIND, arg, OPERATOR_PUBKEYS } from './common.mjs';
import { OPENING_TAG, openingD, checkOpeningContent, madridToMs, EVENT_NAME } from './opening.mjs';
import { zoneBoundProblems, describeBound, magOf, largestFitting, fittingAround, zonaArg, timeBoundProblems } from '../deteccion/alcance.mjs';

const keyDir = join(homedir(), '.sadaka');
const keyFile = join(keyDir, 'operador.key');
const toHex = (b) => Buffer.from(b).toString('hex');

if (process.argv.includes('--clave-nueva')) {
  if (existsSync(keyFile)) {
    const pub = getPublicKey(Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex'));
    console.log(`There is already an operator key (${keyFile}). It is NOT replaced.\nPublic key: ${pub}`);
    process.exit(0);
  }
  mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  const sk = generateSecretKey();
  writeFileSync(keyFile, toHex(sk) + '\n', { mode: 0o600 });
  chmodSync(keyFile, 0o600);
  console.log(`Operator key created in ${keyFile} (only you can read it).`);
  console.log(`Public key: ${getPublicKey(sk)}`);
  console.log('Pass the public key on: it goes into common.mjs and into the app. Never share the file.');
  process.exit(0);
}

const event = arg('event');
const when = arg('instante');
const zona = arg('zona');
if (!event || !when || !zona) {
  console.error('usage: node abrir-evento.mjs --event=<name> --instante="YYYY-MM-DD HH:MM:SS" --zona=<lat_min>,<lat_max>,<lon_min>,<lon_max> [--pais=es] [--ventana=<minutos>] [--evidencia=<carpeta>|--sin-evidencia] [--publicar]');
  process.exit(2);
}
if (!EVENT_NAME.test(event)) { console.error('Event name: lower-case letters, digits and hyphens, up to 64.'); process.exit(2); }
if (!existsSync(keyFile)) { console.error(`No operator key. Create it first: node abrir-evento.mjs --clave-nueva`); process.exit(1); }
const sk = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex');
const pub = getPublicKey(sk);
if (!OPERATOR_PUBKEYS.includes(pub)) console.log(`⚠️  This key (${pub}) is not in OPERATOR_PUBKEYS (common.mjs): donors and the app will ignore its openings.`);

const nums = zona.split(',').map((x) => Number(x.trim()));
if (nums.length !== 4 || nums.some((x) => !Number.isFinite(x))) { console.error('--zona needs four decimal numbers: lat_min,lat_max,lon_min,lon_max'); process.exit(2); }
const udeg = (x) => Math.round(x * 1e6);
const content = {
  v: 1, type: 'sadaka-open', event,
  instant_ms: madridToMs(when),
  zone: { lat_min_udeg: udeg(nums[0]), lat_max_udeg: udeg(nums[1]), lon_min_udeg: udeg(nums[2]), lon_max_udeg: udeg(nums[3]) },
  country: (arg('pais') || '').toLowerCase(),
  // How long records are collected after the instant. It is in the OPENING, signed and fixed
  // before anybody takes part, because it is the only way to tell a record that was LEFT OUT of
  // the closing from one published after the operator had closed. Without a deadline agreed in
  // advance, anybody could publish a record after any closing, claim to have been omitted, and
  // block the payment.
  //
  // A day by default: the phone has to be able to reach a relay within it, and in the places
  // this is for, a phone can easily be without signal for an afternoon. Short values are for
  // testing (--ventana=2).
  window_ms: Math.round(Number(arg('ventana', '1440')) * 60_000),
};

// ---------- why this event is being opened ----------
// Everything else a donor can check without trusting anybody. That the disaster happened at all
// they could not: it was asserted here. --evidencia points at the folder tools/deteccion wrote
// (the verbatim answers of USGS, GEOFON and whoever else covers the zone, their hashes, and a
// manifest sealed with OpenTimestamps). The opening then carries the manifest's hash and a
// summary of what was found, so the donor can check that the manifest they are handed is the
// one this opening named — and can check this zone against where the sources put the quake.
//
// It is optional because the sources only cover some kinds of disaster, and a flood or a siege
// may be perfectly real with nothing to point at. But it is optional LOUDLY: saying there is no
// evidence to show has to be a thing the operator does on purpose, not a thing that happens by
// leaving an option out.
const evidenciaDir = arg('evidencia', '');
if (!evidenciaDir && !process.argv.includes('--sin-evidencia')) {
  console.error('No evidence given. Run tools/deteccion/detectar.mjs for this zone, pass the folder with --evidencia=<folder>, and the opening will carry what the sources said.');
  console.error('If there is nothing to point at — the sources do not cover this kind of disaster — say so on purpose with --sin-evidencia.');
  process.exit(2);
}
if (evidenciaDir) {
  let manifest, body;
  try {
    body = readFileSync(join(evidenciaDir, 'manifiesto.json'), 'utf8');
    manifest = JSON.parse(body);
  } catch (e) {
    console.error(`Cannot read ${join(evidenciaDir, 'manifiesto.json')}: ${e?.message || String(e)}`);
    process.exit(1);
  }
  if (manifest?.type !== 'sadaka-detect' || !Array.isArray(manifest.found)) { console.error('That folder does not hold a detection manifest.'); process.exit(1); }
  // Two sources means two OBSERVATIONS, not two names: two institutions reading the same
  // satellites, or one republishing the other's product, is one (tools/deteccion/fuentes.mjs).
  // Manifests written before that distinction existed only carry the count of names; they are
  // not rejected, because the earlier count is not wrong so much as blunt, but the difference is
  // said out loud rather than quietly papered over.
  const viejo = manifest.found.some((f) => f && f.independientes === undefined);
  if (viejo) {
    console.log('NOTE: this manifest predates counting by observation basis, so "two sources" here means two NAMES.');
    console.log('      Two of those names can be one observation (two institutes reading the same satellites, or one');
    console.log('      republishing the other). Re-run tools/deteccion/detectar.mjs to get the count that the rule means.');
  }
  // Known or not known, kept apart. A manifest that never counted observation bases does not
  // get its count of NAMES relabelled as a count of observations: the gate still uses it, because
  // blunt is not wrong, but nothing prints or signs it under a word it did not earn.
  const observaciones = (f) => (Number.isInteger(f?.independientes) ? f.independientes : null);
  const cuenta = (f) => (observaciones(f) ?? (Array.isArray(f?.sources) ? f.sources.length : 0));
  const firm = manifest.found.filter((f) => Array.isArray(f.sources) && cuenta(f) >= 2);
  if (!firm.length) {
    console.error(`That manifest has nothing with two independent observations behind it (${manifest.found.length} finding(s), none with two). One observation is not two, and the rule exists for a reason.`);
    process.exit(1);
  }
  // Does what the sources found have anything to do with the zone being opened? An event opened
  // 500 km from the earthquake it cites is the mistake this catches, and nobody was checking.
  const inZone = (f) => f.lat >= nums[0] && f.lat <= nums[1] && f.lon >= nums[2] && f.lon <= nums[3];
  const dentro = firm.filter(inZone);
  if (!dentro.length) {
    const d = firm[0];
    console.error(`None of the ${firm.length} finding(s) is inside this zone. The nearest is at ${d.lat.toFixed(2)}, ${d.lon.toFixed(2)} (${d.place || 'no place given'}), and the zone is ${nums[0]}..${nums[1]} N, ${nums[2]}..${nums[3]} E. Either the zone is wrong or the evidence is for another event.`);
    process.exit(1);
  }
  // And how much MORE than the earthquake does this zone contain? Containment was being checked;
  // reach was not, and the gap between the two is the whole attack (alcance.mjs). Measured and
  // printed always, so the operator sees the number and not only the verdict.
  const zone = { minLat: nums[0], maxLat: nums[1], minLon: nums[2], maxLon: nums[3] };
  const reach = zoneBoundProblems(dentro, zone);
  const wide = arg('zona-grande', '');
  if (!reach.ok && !wide) {
    console.error(`This zone reaches further than the evidence supports.`);
    for (const l of describeBound(reach)) console.error(`  ${l}`);
    // "Too far" alone leaves the operator doing trigonometry during a disaster. Two concrete
    // zones are offered: theirs shrunk around its own centre (which keeps whatever they were
    // aiming at) and, when that cannot reach, one built around the earthquake itself.
    const shrunk = largestFitting(dentro, zone);
    const around = fittingAround(dentro);
    if (shrunk) console.error(`\nYour zone, shrunk around its own centre until it fits:\n  --zona=${zonaArg(shrunk)}`);
    if (around && (!shrunk || zonaArg(around) !== zonaArg(shrunk))) {
      console.error(`${shrunk ? 'Or a zone' : '\nA zone'} built around the finding(s) instead:\n  --zona=${zonaArg(around)}`);
    }
    console.error(`\nThe limit is a CEILING somebody chose, not a model of damage: how far an earthquake hurts people`);
    console.error(`depends on depth, ground and how the houses are built, not on magnitude alone.`);
    console.error(`Either narrow the zone, or say why it has to be this wide with --zona-grande="<reason>".`);
    console.error(`The reason is written into the signed opening and every donor reads it, which is the point of saying it.`);
    process.exit(1);
  }
  if (wide.length > 300) { console.error('--zona-grande: keep the reason under 300 characters'); process.exit(2); }

  // WHEN, which is the other half of the same question. The first days belong to rescue, and an
  // event run then would pay the least affected — the challenge needs a charged phone, a network
  // and two free hands at an exact minute, which describes the person whose house is standing.
  const canales = [...new Set((manifest.sources || []).map((s) => s.channel).filter(Boolean))];
  if (canales.length > 1) { console.error(`This manifest mixes channels (${canales.join(', ')}) and they do not share a rule. Detect one channel at a time.`); process.exit(1); }
  const canal = canales[0] || 'desastre';
  const when = timeBoundProblems(dentro, content.instant_ms, canal);
  const early = arg('pronto', ''), late = arg('tarde', '');
  const excuse = when.when === 'soon' ? early : when.when === 'late' ? late : '';
  if (!when.ok && !excuse) {
    console.error(`${when.problems[0]}.`);
    if (when.earliestMs) {
      const fmt = (ms) => new Date(ms).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
      console.error(`For channel "${canal}" the window runs from ${fmt(when.earliestMs)} to ${fmt(when.latestMs)} (Madrid).`);
    }
    if (when.when === 'soon') {
      console.error(`\nThe first days are for pulling people out of rubble, not for a dexterity test. And an event run`);
      console.error(`then pays THE LEAST AFFECTED: whoever still has a charged phone, a network and two free hands is`);
      console.error(`whoever still has a house. Waiting is aim, not only decency.`);
      console.error(`If this disaster is not like that — people displaced but safe, phones working — say so with --pronto="<reason>".`);
    } else {
      console.error(`\nA real disaster from long ago is a pretext for an event today. Reconstruction does last years, so`);
      console.error(`if this is genuinely still the same emergency, say so with --tarde="<reason>".`);
    }
    console.error(`Either way the reason is signed into the opening and every donor reads it.`);
    process.exit(1);
  }
  if (excuse.length > 300) { console.error('--pronto/--tarde: keep the reason under 300 characters'); process.exit(2); }

  content.evidence = {
    sha256: createHash('sha256').update(body).digest('hex'),
    // `mag` travels with the finding so a donor can redo this very check from the opening alone,
    // without being handed the manifest. The smallest magnitude any source reported for it: the
    // disagreement between sources must not be worth kilometres to whoever picks which to quote.
    // `sources` is how many reported it; `independientes` is how many distinct OBSERVATIONS that
    // is, which is the number the rule is about. Both travel, because a donor should be able to
    // see when three names turned out to be two observations.
    found: dentro.map((f) => ({ time_ms: f.time_ms, lat: f.lat, lon: f.lon, sources: f.sources.length,
      // Only when the manifest actually counted it. Absent means "not known", which a donor can
      // act on; a guess written here would be a wrong number signed into a permanent record.
      ...(observaciones(f) === null ? {} : { independientes: observaciones(f) }),
      mag: magOf(f) })),
    // The channel decides both rules — how far the zone may reach and how long after the disaster
    // the challenge may be — so a donor cannot check either without knowing which one this is.
    channel: canal,
    ...(wide ? { wide_zone: wide } : {}),
    ...(when.when === 'soon' && early ? { early } : {}),
    ...(when.when === 'late' && late ? { late } : {}),
  };
  console.log(`Evidence: ${dentro.length} of ${manifest.found.length} finding(s) inside this zone, each with at least two ${viejo ? 'sources (names, not observations — see the note above)' : 'independent observations'}`);
  for (const f of dentro) {
    console.log(`          ${new Date(f.time_ms).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })}  ${f.lat.toFixed(2)}, ${f.lon.toFixed(2)}  M${magOf(f) ?? '?'}  ${f.place || ''}`);
    console.log(observaciones(f) === null
      ? `            reported by ${f.sources.join(', ')} — ${f.sources.length} NAME(S); this manifest did not record what each observes, so how many of them are one observation is not known`
      : `            reported by ${f.sources.join(', ')} — ${observaciones(f)} independent observation(s)`);
    for (const c of f.salvedades || []) console.log(`            caveat: ${c}`);
  }
  console.log(`          manifest sha256 ${content.evidence.sha256}`);
  console.log(`Reach:    ${reach.ok ? 'within what the evidence supports' : 'BEYOND what the evidence supports, declared on purpose'}`);
  for (const l of describeBound(reach)) console.log(`          ${l}`);
  if (wide) console.log(`          declared reason: ${wide}`);
  const fmt = (ms) => new Date(ms).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
  if (!when.earliestMs) console.log(`Timing:   channel "${canal}" has no window stated yet, so nothing is checked about when this is run`);
  else if (when.ok) console.log(`Timing:   ${((content.instant_ms - when.fromMs) / 86_400_000).toFixed(1)} days after the disaster (channel "${canal}" allows ${fmt(when.earliestMs)} to ${fmt(when.latestMs)})`);
  else console.log(`Timing:   ${when.problems[0]} — declared on purpose: ${excuse}`);
}
if (!Number.isFinite(Number(arg('ventana', '1440')))) { console.error('--ventana must be a number of minutes'); process.exit(2); }
const problems = checkOpeningContent(content);
if (problems.length) { console.error('Not valid: ' + problems.join('; ')); process.exit(2); }
const minutesAway = (content.instant_ms - Date.now()) / 60_000;
// The app needs about 90 s before the instant to check the time and ask for the block, plus the
// time it takes the person to load the event and press the button: three minutes is the floor.
if (minutesAway < 3) { console.error('The instant must be at least 3 minutes from now (the app needs ~90 s before it to check the time and get the block).'); process.exit(2); }

const madrid = new Date(content.instant_ms).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
const z = content.zone;
const kmNS = ((z.lat_max_udeg - z.lat_min_udeg) / 1e6) * 111.2;
const kmEW = ((z.lon_max_udeg - z.lon_min_udeg) / 1e6) * 111.2 * Math.cos(((z.lat_min_udeg + z.lat_max_udeg) / 2e6) * Math.PI / 180);
console.log(`Event:    ${event}`);
console.log(`Instant:  ${madrid} (Madrid), in ${minutesAway.toFixed(0)} min`);
console.log(`Zone:     ${nums[0]}..${nums[1]} N, ${nums[2]}..${nums[3]} E  (about ${kmNS.toFixed(1)} × ${kmEW.toFixed(1)} km)`);
console.log(`Country:  ${content.country || '(not checked)'}`);
{
  const mins = content.window_ms / 60_000;
  const cierra = new Date(content.instant_ms + content.window_ms).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' });
  console.log(`Window:   ${mins >= 60 ? `${mins / 60} h` : `${mins} min`} after the instant — records are collected until ${cierra} Madrid, and the event cannot be closed before that`);
}
console.log(`Operator: ${pub}`);

// On a regular Nostr kind nothing published can be replaced or taken back (see KIND in
// common.mjs). That is what stops an operator changing the terms of an event after the fact, and
// it also means a typo here cannot be fixed: a second, different opening makes BOTH invalid and
// every record of the event unpayable. The way out of a mistake is another event name.
console.log('\nOnce published, this cannot be changed or taken back. Check the instant and the zone:');
console.log('a second, different opening of this event would make every record of it unpayable.');
if (!process.argv.includes('--publicar')) { console.log('\nNot published (add --publicar).'); process.exit(0); }

const pool = newPool();
// An event is opened once: a second, different opening would make every record of it unpayable.
const existing = await fetchAllRecords(pool, RELAYS, { kinds: [KIND], authors: [pub], '#d': [openingD(event)] },
  { connect: (r) => pool.ensureRelay(r, { connectionTimeout: 8000 }) });
if (existing.events.length) { console.error(`\nThis event already has an opening on the relays (${existing.events[0].id}). Choose another name.`); pool.close(RELAYS); process.exit(1); }
if (existing.stats.every((s) => s.error)) { console.error('\nNo relay could be reached.'); pool.close(RELAYS); process.exit(1); }

const ev = finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000), tags: [['d', openingD(event)], ['t', OPENING_TAG]], content: JSON.stringify(content) }, sk);
const res = await Promise.allSettled(pool.publish(RELAYS, ev));
res.forEach((r, i) => console.log(`  ${RELAYS[i]}: ${r.status === 'fulfilled' ? 'published' : 'failed (' + (r.reason?.message || r.reason) + ')'}`));
pool.close(RELAYS);
if (!res.some((r) => r.status === 'fulfilled')) { console.error('Not published anywhere.'); process.exit(1); }
const out = `apertura-${event}.json`;
writeFileSync(out, JSON.stringify(ev, null, 1));
try {
  const stamp = await stampDigest(Buffer.from(ev.id, 'hex'));
  writeFileSync(`${out}.ots`, stamp.ots);
  console.log(`Sealed with OpenTimestamps by ${stamp.calendars.length} calendars (${out}.ots).`);
} catch (e) { console.log('OpenTimestamps sealing failed: ' + e.message); }
console.log(`\nOpening ${ev.id} published. Saved ${out}.`);
console.log(`On the phone: event "${event}" → "Cargar evento". Donors: node donante.mjs --event=${event}`);
process.exit(0);
