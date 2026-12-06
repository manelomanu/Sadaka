// How far from the earthquake the zone of an event may reach.
//
// THE HOLE THIS CLOSES. abrir-evento.mjs already refuses a zone that does not CONTAIN the
// earthquake it cites. It was not checking how much more than the earthquake the zone contains,
// and that is the whole attack: take a real M6 in Turkey, with its three independent sources and
// its sealed manifest, and open a zone two thousand kilometres wide that happens to include your
// friends in Berlin. Every check passes. The evidence is genuine. The fraud is clean.
//
// Found on 6-dic-2026 by measuring the event we had just opened ourselves: tosya1 cited a
// magnitude 4.9 at Tosya and reached 1147 km from it at its furthest corner. Somebody in Izmir,
// 800 km away and entirely unaffected, would have been paid. The attack above is the same gesture
// with a factor of 1.8 on it. We wrote the containment check in the morning and broke its spirit
// by lunchtime without noticing, which is the useful part of the story: a check that is easy to
// write is not the same as the check that matters.
//
// WHAT THIS IS NOT. It is not a model of damage, and the table below is a CEILING SOMEBODY CHOSE,
// not physics. How far an earthquake hurts people depends on its depth, on the ground underneath
// and on how the houses are built, not on magnitude alone: a magnitude 6 in Turkey kills and a
// magnitude 6 in Japan is a news item. Magnitude measures the earth; Sadaka wants to pay for harm;
// no radius closes that gap. What a radius does is stop the gap from being arbitrarily wide.
//
// THE BETTER ANSWER, written down so it is not forgotten: USGS publishes ShakeMap (contours of
// the intensity actually felt, which do account for depth and ground) and PAGER (an estimate of
// casualties and losses — exactly the Turkey-versus-Japan difference). A ShakeMap contour is the
// real zone. It is a single source, which everywhere else here would be disqualifying, but the
// asymmetry matters: this check can only SHRINK who gets paid, never widen it. A check that only
// excludes is safe with one source; a check that includes needs two. If USGS gets a ShakeMap
// wrong somebody is wrongly left out, which is bad; if USGS invented an earthquake somebody is
// paid for nothing, which is worse. Not done yet.
//
// THE NUMBERS. Chosen 6-dic-2026 as the middle of three options, and generous on purpose: the
// 2023 Kahramanmaraş earthquake (magnitude 7.8) broke some 350 km of fault and the affected
// region measured around 500 km across, so a ceiling of 800 km for that bracket holds a real
// catastrophe without being absurd. They are a ceiling, and an operator who needs more says so
// out loud and in writing (--zona-grande), because the legitimate cases exist: a tsunami crosses
// an ocean, a dam bursts downstream, a population flees 500 km.

/** Great-circle distance in km. */
export function kmBetween(aLat, aLon, bLat, bLon) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---------- WHEN, which is the other half of the same question ----------
//
// Nothing was checking the gap between the disaster and the instant of the challenge. An event
// could be opened thirty seconds after the earthquake, or three years after it, and both pass.
//
// TOO SOON IS THE ONE THAT MATTERS, and for two reasons. The ugly one: in the first days people
// are being pulled out of rubble, and a protocol that asks them to hold a phone with both thumbs
// for thirty-six seconds at a precise minute is a protocol that should be ashamed of itself.
// The one that decides it: in the first days Sadaka would pay THE LEAST AFFECTED. The challenge
// needs a charged phone, a working network and two free hands at an exact time. Forty-eight hours
// after an earthquake that describes the person whose house is still standing — the one whose
// phone is under the rubble is in a sports hall. Running early does not just look bad, it inverts
// what the protocol is for. Waiting is aim, not only decency.
//
// TOO LATE is fraud: a real earthquake from years ago as a pretext for an event today.
//
// THE NUMBERS, decided 6-dic-2026, for the seismic channel only: live rescues concentrate in the
// first 72 hours and search teams typically move from rescue to recovery between day 5 and day
// 10. People have been pulled out alive on day 9 and day 13, but those are the exceptions, not
// what anybody plans around. So seven days. Forty is the ceiling, chosen as a round and memorable
// number rather than a derived one, and it is not pretending to be anything else — the ninety
// that preceded it was just as arbitrary and less memorable. With a floor of 7, a ceiling of 40
// and events repeated weekly, a disaster gets five of them (days 7, 14, 21, 28, 35), which is
// where the five comes from rather than from anybody liking the number.
//
// WHY THIS HANGS OFF THE CHANNEL. An earthquake is an EVENT: a point in time, so "seven days
// after" means something. A famine is a STATE: it does not begin on a Tuesday, and a floor
// measured from an onset that does not exist is nonsense. The humanitarian channel is deliberately
// absent below rather than given invented numbers — when it arrives, IPC and the rest publish
// their own validity windows ("Projection: Oct 2026 – Jan 2027"), so the rule there will be "the
// instant falls inside what the declaration still says is true", with nothing for us to make up.
// Same for the zone: IPC publishes administrative areas, not epicentres, so the radius below does
// not apply there either. The channel decides both rules.
const DAY = 24 * 3600_000;
export const CHANNEL_WINDOW = {
  desastre: { floorMs: 7 * DAY, ceilingMs: 40 * DAY, floorDays: 7, ceilingDays: 40 },
};

/**
 * Is the instant of the challenge a decent distance from what the sources found?
 *
 * Measured from the LATEST finding, not the first: a major aftershock restarts the rescue, and an
 * event opened seven days after the first shock but two days after the second is just as wrong.
 *
 * Returns { ok, problems, when: 'soon'|'late'|null, earliestMs, latestMs, fromMs, channel } —
 * and ok with `when: null` for a channel that has no window yet, which is not a pass, it is an
 * absence, and the caller says so.
 */
export function timeBoundProblems(findings, instantMs, channel = 'desastre') {
  const times = (findings || []).map((f) => Number(f?.time_ms ?? f?.timeMs)).filter((t) => Number.isFinite(t) && t > 0);
  if (!times.length) return { ok: false, problems: ['no finding with a time to measure the instant against'], when: null, channel };
  const w = CHANNEL_WINDOW[channel];
  const fromMs = Math.max(...times);
  if (!w) return { ok: true, problems: [], when: null, earliestMs: null, latestMs: null, fromMs, channel };
  const earliestMs = fromMs + w.floorMs, latestMs = fromMs + w.ceilingMs;
  const days = (ms) => Math.abs(ms) / DAY;
  if (instantMs < earliestMs) {
    return { ok: false, when: 'soon', earliestMs, latestMs, fromMs, channel,
      problems: [`the challenge is ${days(instantMs - fromMs).toFixed(1)} days after the disaster, and the first ${w.floorDays} are for rescue`] };
  }
  if (instantMs > latestMs) {
    return { ok: false, when: 'late', earliestMs, latestMs, fromMs, channel,
      problems: [`the challenge is ${days(instantMs - fromMs).toFixed(0)} days after the disaster, past the ${w.ceilingDays} this channel allows`] };
  }
  return { ok: true, problems: [], when: null, earliestMs, latestMs, fromMs, channel };
}

// Both edges of each bracket matter, so they are written as "below this magnitude, this radius".
const TABLE = [
  { below: 5.5, km: 100 },
  { below: 6.5, km: 200 },
  { below: 7.5, km: 400 },
  { below: Infinity, km: 800 },
];
export const STRICTEST_KM = TABLE[0].km;

// Number(null) is 0, Number('') is 0, Number(false) is 0, and 0 is a perfectly finite number. A
// missing magnitude that arrives as any of those would be read as an earthquake of magnitude
// ZERO rather than as a missing one. Caught twice in this codebase now, both times by a test and
// not by reading the code, which is the argument for the tests.
const num = (v) => (v === null || v === undefined || typeof v === 'boolean' || String(v).trim() === '' ? NaN : Number(v));

/**
 * The radius allowed for a magnitude. A finding with NO usable magnitude gets the strictest
 * bracket, not the most generous one: an unknown must never buy a bigger zone than a known.
 */
export function radiusKm(mag) {
  const m = num(mag);
  if (!Number.isFinite(m)) return STRICTEST_KM;
  return TABLE.find((t) => m < t.below).km;
}

/**
 * The magnitude a finding is judged by: the SMALLEST any source reported for it. Sources
 * disagree by a couple of tenths routinely, and the disagreement must not be worth kilometres to
 * whoever picks which one to quote. Accepts either `mags` ({ USGS: 4.9, GEOFON: 5.1 }, as the
 * detection manifest writes it) or a plain `mag`.
 */
export function magOf(f) {
  const vals = [];
  if (f?.mags && typeof f.mags === 'object') for (const v of Object.values(f.mags)) { const n = num(v); if (Number.isFinite(n)) vals.push(n); }
  const one = num(f?.mag);
  if (Number.isFinite(one)) vals.push(one);
  return vals.length ? Math.min(...vals) : null;
}

const corners = (z) => [[z.minLat, z.minLon], [z.minLat, z.maxLon], [z.maxLat, z.minLon], [z.maxLat, z.maxLon]];

/**
 * Is every corner of the zone within reach of SOME finding?
 *
 * Per finding, not per event: an event citing two earthquakes may cover both, and each one covers
 * only as far as its own magnitude allows. Corners are enough because for a point inside a
 * lat/lon box the furthest point of the box is a corner.
 *
 * Returns { ok, problems, worst, perCorner }, where `worst` is the corner that overreaches most
 * (or, when it fits, the one with the least room to spare), so the message can name a place
 * rather than a verdict.
 */
export function zoneBoundProblems(findings, zone) {
  const fs = (findings || []).filter((f) => Number.isFinite(Number(f?.lat)) && Number.isFinite(Number(f?.lon)));
  if (!fs.length) return { ok: false, problems: ['no finding with a position to measure the zone against'], worst: null, perCorner: [] };
  const perCorner = corners(zone).map(([lat, lon]) => {
    let best = null;
    for (const f of fs) {
      const km = kmBetween(lat, lon, Number(f.lat), Number(f.lon));
      const mag = magOf(f);
      const allowedKm = radiusKm(mag);
      const over = km - allowedKm;
      if (!best || over < best.over) best = { lat, lon, km, mag, allowedKm, over, finding: f };
    }
    return best;
  });
  // The verdict is computed from ALL the corners, not from whichever one `worst` picked. They
  // are two different jobs — deciding, and having something to say — and a mutation test showed
  // that tying them together makes a bug in the reporting silently become a bug in the verdict.
  const fits = perCorner.every((c) => c.over <= 0);
  const worst = perCorner.reduce((a, b) => (b.over > a.over ? b : a));
  if (fits) return { ok: true, problems: [], worst, perCorner };
  return {
    ok: false,
    worst,
    perCorner,
    problems: [`the zone reaches ${worst.km.toFixed(0)} km from the nearest finding at its corner ${worst.lat}, ${worst.lon}, and ${mag_(worst.mag)} allows ${worst.allowedKm} km`],
  };
}

const mag_ = (m) => (m === null ? 'a finding with no magnitude' : `magnitude ${m}`);

// A zone 300 metres too wide printed "← 0 km too far", which tells the operator to narrow it by
// nothing. Found on 6-dic-2026 proposing a zone computed from the coordinates as they appear on
// screen, rounded to two decimals, instead of the ones in the manifest. Small overreaches are the
// common case precisely because somebody was trying to fit, so they are the ones that must read
// clearly: at three in the morning with an earthquake on top, "0 km" costs minutes.
const km_ = (n) => (n < 10 ? `${n.toFixed(1)} km` : `${n.toFixed(0)} km`);

/** One line per corner, for printing. The operator should see the measurement, not just a verdict. */
export function describeBound(r) {
  return r.perCorner.map((c) => `${c.lat}, ${c.lon}: ${km_(c.km)} from the nearest finding (${mag_(c.mag)} reaches ${c.allowedKm} km)${c.over > 0 ? `  ← ${km_(c.over)} too far` : ''}`);
}

/**
 * The zone the operator asked for, shrunk around its own centre until it fits — or null if no
 * amount of shrinking works (the findings are not where the zone is).
 *
 * Saying "too far" without saying "this is what fits" leaves the operator doing trigonometry
 * during a disaster, which is how zones end up guessed. Shrinking around THEIR centre rather than
 * recentring on the earthquake keeps their intent: they may have aimed the zone at a valley or a
 * coastline, and that is not ours to overrule. The result still has to contain a finding, because
 * a zone that fits the radius but holds no earthquake is not an improvement.
 *
 * Two conditions pull in OPPOSITE directions as the zone shrinks: the reach gets better and the
 * containment gets worse (an off-centre earthquake falls out). So "good" is true on a band, not
 * on a prefix, and a binary search over "good" lands wherever it likes. The search runs on the
 * reach alone, which really is monotone, and containment is checked once at the end.
 */
export function largestFitting(findings, zone, { steps = 40 } = {}) {
  const cLat = (zone.minLat + zone.maxLat) / 2, cLon = (zone.minLon + zone.maxLon) / 2;
  const hLat = (zone.maxLat - zone.minLat) / 2, hLon = (zone.maxLon - zone.minLon) / 2;
  if (!(hLat > 0 && hLon > 0)) return null;
  const at = (s) => ({ minLat: cLat - hLat * s, maxLat: cLat + hLat * s, minLon: cLon - hLon * s, maxLon: cLon + hLon * s });
  let lo = 0, hi = 1;
  for (let i = 0; i < steps; i++) { const mid = (lo + hi) / 2; if (zoneBoundProblems(findings, at(mid)).ok) lo = mid; else hi = mid; }
  if (lo === 0) return null; // the centre itself is already out of reach of every finding
  const z = at(lo);
  const holds = (findings || []).some((f) => Number(f?.lat) >= z.minLat && Number(f?.lat) <= z.maxLat && Number(f?.lon) >= z.minLon && Number(f?.lon) <= z.maxLon);
  if (!holds) return null; // shrinking around THIS centre drops the earthquake: recentre instead
  // Rounded to four decimals so it can be typed, and four decimals of a degree is eleven metres —
  // enough to push a zone that just fitted back over the line and hand the operator a suggestion
  // that their own tool then refuses. So the rounded one is checked, and backed off if need be.
  const r = (x) => Number(x.toFixed(4));
  const round = (s) => { const q = at(s); return { minLat: r(q.minLat), maxLat: r(q.maxLat), minLon: r(q.minLon), maxLon: r(q.maxLon) }; };
  let out = round(lo);
  for (let i = 0; i < 8 && !zoneBoundProblems(findings, out).ok; i++) { lo *= 0.995; out = round(lo); }
  return zoneBoundProblems(findings, out).ok ? out : null;
}

/**
 * The biggest zone AROUND THE FINDINGS THEMSELVES that fits — the fallback for when shrinking
 * the operator's own zone cannot work.
 *
 * It usually cannot. A zone stretched to cover somewhere it should not is, by construction,
 * centred away from the earthquake: tosya1's centre sat 275 km from the quake, so every shrunk
 * version of it was still out of reach and `largestFitting` correctly returned nothing. Which
 * made the suggestion useless in exactly the case that needed it. This one starts from the box
 * the findings occupy and grows it outwards until the reach runs out, so there is always
 * something concrete to offer.
 */
export function fittingAround(findings, { steps = 40 } = {}) {
  const fs = (findings || []).filter((f) => Number.isFinite(Number(f?.lat)) && Number.isFinite(Number(f?.lon)));
  if (!fs.length) return null;
  const lats = fs.map((f) => Number(f.lat)), lons = fs.map((f) => Number(f.lon));
  const box = { minLat: Math.min(...lats), maxLat: Math.max(...lats), minLon: Math.min(...lons), maxLon: Math.max(...lons) };
  const midLat = (box.minLat + box.maxLat) / 2;
  const widest = Math.max(...fs.map((f) => radiusKm(magOf(f))));
  // Padding in degrees, north-south and east-west; longitude degrees shrink towards the poles.
  const maxPad = widest / 111;
  const lonScale = 1 / Math.max(0.05, Math.cos((midLat * Math.PI) / 180));
  const at = (p) => ({
    minLat: Math.max(-90, box.minLat - p), maxLat: Math.min(90, box.maxLat + p),
    minLon: Math.max(-180, box.minLon - p * lonScale), maxLon: Math.min(180, box.maxLon + p * lonScale),
  });
  let lo = 0, hi = maxPad;
  for (let i = 0; i < steps; i++) { const mid = (lo + hi) / 2; if (zoneBoundProblems(fs, at(mid)).ok) lo = mid; else hi = mid; }
  const r = (x) => Number(x.toFixed(4));
  const round = (p) => { const q = at(p); return { minLat: r(q.minLat), maxLat: r(q.maxLat), minLon: r(q.minLon), maxLon: r(q.maxLon) }; };
  let out = round(lo);
  for (let i = 0; i < 8 && !zoneBoundProblems(fs, out).ok; i++) { lo *= 0.995; out = round(lo); }
  if (!zoneBoundProblems(fs, out).ok) return null;
  // A box of zero height or width is not a zone anybody can stand in.
  return out.maxLat > out.minLat && out.maxLon > out.minLon ? out : null;
}

/** `--zona=` as it should be typed, from a zone object. */
export const zonaArg = (z) => `${z.minLat},${z.maxLat},${z.minLon},${z.maxLon}`;
