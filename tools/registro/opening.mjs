// The event opening: the signed Nostr event that fixes, for one event, the instant of the
// challenge and the zone where the affected people are (decided 2026-12-05, design §3b
// "Apertura del evento"). In the pilot it is signed by the operator's key; later by the
// confirming nodes. The app reads it (and checks the signature) to know where and when;
// the donor tool reads it to check that every record was made for THIS event, at ITS instant,
// against ITS zone.
//
// Format (content of a kind-2178 event, tags ['d', 'sadaka-open:<event>'], ['t', 'sadaka-open']):
//   { "v": 1, "type": "sadaka-open", "event": "<name>", "instant_ms": <ms, a multiple of 15 s>,
//     "zone": { "lat_min_udeg", "lat_max_udeg", "lon_min_udeg", "lon_max_udeg" }   (integers, millionths of a degree)
//     "country": "<two-letter code of the phone network, lower case>" or "" (no check),
//     "window_ms": <how long records are collected after the instant>  (optional),
//     "evidence": { "sha256": "<the detection manifest>",                (optional)
//                   "found": [ { time_ms, lat, lon, sources, mag } ],
//                   "wide_zone": "<why the zone reaches past what the evidence supports>" } }
//
// THE COLLECTION WINDOW is what makes an omission arguable. A closing lists the records the
// operator saw; whether a record that is missing from it was LEFT OUT or simply published after
// the operator had closed cannot be told apart unless the deadline was fixed in advance — and
// the opening is the only thing fixed in advance and signed. Without it, anybody could publish a
// record after any closing and claim to have been omitted, which would block every payment.
//
// It is optional because the openings that already exist do not have it, and an opening without
// one is still perfectly valid: it simply has no deadline, so no omission can be judged in it.
// New openings always carry one (abrir-evento.mjs).
import { verifyEvent } from 'nostr-tools/pure';
import { KIND } from './common.mjs';

export const OPENING_TAG = 'sadaka-open';
export const openingD = (event) => `sadaka-open:${event}`;
export const EVENT_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

const int = (x) => Number.isSafeInteger(x);

/** Checks the content of an opening; returns a list of problems (empty if it is well formed). */
export function checkOpeningContent(c) {
  const p = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['the opening is not an object'];
  if (c.v !== 1 || c.type !== 'sadaka-open') p.push('not an opening (v/type)');
  if (typeof c.event !== 'string' || !EVENT_NAME.test(c.event)) p.push('bad event name');
  if (!int(c.instant_ms) || c.instant_ms <= 0 || c.instant_ms % 15_000 !== 0) p.push('the instant is not a whole quarter minute');
  const z = c.zone;
  if (!z || typeof z !== 'object') p.push('zone missing');
  else {
    const ks = ['lat_min_udeg', 'lat_max_udeg', 'lon_min_udeg', 'lon_max_udeg'];
    if (!ks.every((k) => int(z[k]))) p.push('zone: the four limits must be integers (millionths of a degree)');
    else {
      if (!(z.lat_min_udeg >= -90e6 && z.lat_max_udeg <= 90e6 && z.lat_min_udeg < z.lat_max_udeg)) p.push('zone: bad latitudes');
      if (!(z.lon_min_udeg >= -180e6 && z.lon_max_udeg <= 180e6 && z.lon_min_udeg < z.lon_max_udeg)) p.push('zone: bad longitudes (a zone crossing the 180° meridian is not supported)');
    }
    if (Object.keys(z).some((k) => !ks.includes(k))) p.push('zone: unknown fields');
  }
  if (typeof c.country !== 'string' || !/^([a-z]{2})?$/.test(c.country)) p.push('bad country code');
  // WHY THE EVENT WAS OPENED, committed to in the opening itself.
  //
  // Everything else here is checkable by a donor without trusting anybody. That the disaster
  // happened at all was not: the operator asserted it. `evidence` is the hash of the manifest
  // that tools/deteccion/detectar.mjs writes — the verbatim answers of the institutional
  // sources, with their own hashes — plus a summary of what was found, so that a donor who is
  // handed the manifest can check that it is the one this opening names, and can check the
  // event's zone against where the sources say the earthquake actually was.
  //
  // Optional, like the window: the openings that already exist have none, and one without it is
  // valid and simply says nothing about why it was opened.
  if (c.evidence !== undefined) {
    const e = c.evidence;
    if (!e || typeof e !== 'object' || Array.isArray(e)) p.push('evidence: not an object');
    else {
      if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) p.push('evidence: sha256 must be 64 lower-case hex characters');
      if (!Array.isArray(e.found) || !e.found.length) p.push('evidence: it must say what was found');
      else if (e.found.length > 50) p.push('evidence: too many findings for one opening');
      else for (const f of e.found) {
        if (!f || typeof f !== 'object' || !int(f.time_ms) || typeof f.lat !== 'number' || typeof f.lon !== 'number'
            || !Number.isFinite(f.lat) || !Number.isFinite(f.lon) || !int(f.sources) || f.sources < 1) {
          p.push('evidence: a finding needs a time, a position and how many sources saw it'); break;
        }
        if (f.lat < -90 || f.lat > 90 || f.lon < -180 || f.lon > 180) { p.push('evidence: a finding is off the map'); break; }
        // Optional, and null means "the sources gave none" — which is a real answer and must be
        // distinguishable from a small magnitude, because an unknown is judged by the STRICTEST
        // reach and a small number by its own. The openings published before this field existed
        // have no `mag` at all and stay valid; a donor reading one falls back to the manifest.
        if (f.mag !== undefined && f.mag !== null && (typeof f.mag !== 'number' || !Number.isFinite(f.mag) || f.mag < -2 || f.mag > 12)) {
          p.push('evidence: a magnitude must be a number on the scale, or null for none'); break;
        }
        // How many distinct OBSERVATIONS saw it, which is never more than how many sources
        // reported it: two names can be one observation, one name can never be two.
        if (f.independientes !== undefined && (!int(f.independientes) || f.independientes < 1 || f.independientes > f.sources)) {
          p.push('evidence: the independent observations must be a whole number, at least one and never more than the sources'); break;
        }
      }
      // Why a zone wider than the evidence supports was opened anyway. There are real reasons —
      // a tsunami crosses an ocean, a dam bursts downstream, a population flees 500 km — and the
      // point of the field is that the reason is SIGNED and every donor reads it, instead of the
      // zone quietly being large.
      // Three reasons of the same shape: a zone that reaches past what the evidence supports, a
      // challenge run before the rescue is over, and one run long after the disaster. All three
      // have legitimate cases, all three are refused by default, and all three are allowed only
      // by SAYING WHY into the signed opening, where every donor reads it.
      for (const k of ['wide_zone', 'early', 'late']) {
        if (e[k] !== undefined && (typeof e[k] !== 'string' || !e[k].trim() || e[k].length > 300)) {
          p.push(`evidence: ${k} must be a reason in words, under 300 characters`);
        }
      }
      // Which channel the finding came from: it decides how far the zone may reach AND how long
      // after the disaster the challenge may be, so a donor cannot check either without it.
      if (e.channel !== undefined && (typeof e.channel !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(e.channel))) {
        p.push('evidence: channel must be a short lower-case name');
      }
      const known = ['sha256', 'found', 'channel', 'wide_zone', 'early', 'late'];
      if (Object.keys(e).some((k) => !known.includes(k))) p.push('evidence: unknown fields');
    }
  }
  // Optional, and whole seconds so that two people reading the same opening compute the same
  // deadline. The floor is a minute (below that a phone on a bad connection has no chance of
  // publishing in time); the ceiling is thirty days, because a deadline nobody will wait for is
  // not a deadline, and money held that long stops being disaster relief.
  if (c.window_ms !== undefined) {
    if (!int(c.window_ms) || c.window_ms < 60_000 || c.window_ms > 30 * 24 * 3600_000 || c.window_ms % 1000 !== 0) {
      p.push('the collection window must be a whole number of seconds, between a minute and thirty days');
    }
  }
  return p;
}

/**
 * Validates a Nostr event as an opening for `event` signed by one of `operators` (hex keys).
 * Returns { ok, problems, opening } with opening = { id, pubkey, event, instantMs, zone, country }.
 */
export function parseOpening(ev, event, operators) {
  const bad = (...problems) => ({ ok: false, problems, opening: null });
  if (!ev || typeof ev !== 'object') return bad('not an event');
  if (!operators.includes(ev.pubkey)) return bad('not signed by an operator key');
  if (ev.kind !== KIND) return bad('wrong kind');
  if (!Array.isArray(ev.tags) || !ev.tags.some((t) => Array.isArray(t) && t[0] === 'd' && t[1] === openingD(event))) return bad('not the opening of this event');
  // Checked on a clean copy: the library remembers "already verified" on the object itself,
  // and that mark would survive a copy whose content was changed afterwards.
  const { id, pubkey, created_at, kind, tags, content, sig } = ev;
  if (!verifyEvent({ id, pubkey, created_at, kind, tags, content, sig })) return bad('bad signature');
  let c;
  try { c = JSON.parse(ev.content); } catch { return bad('unreadable content'); }
  const problems = checkOpeningContent(c);
  if (!problems.length && c.event !== event) problems.push('the opening names another event');
  if (problems.length) return bad(...problems);
  return { ok: true, problems: [], opening: { id: ev.id, pubkey: ev.pubkey, event: c.event, instantMs: c.instant_ms, zone: { ...c.zone }, country: c.country,
    // null = this opening fixed no deadline, so no omission can be argued against it.
    windowMs: c.window_ms === undefined ? null : c.window_ms,
    // null = this opening says nothing about why the event was opened.
    evidence: c.evidence === undefined ? null : c.evidence,
    closesAtMs: c.window_ms === undefined ? null : c.instant_ms + c.window_ms } };
}

/**
 * Picks THE opening of `event` among what the relays returned. Exactly one valid opening is
 * required: if the operator published two different ones (a changed instant or zone), donors
 * on different relays could disagree, so nothing is accepted (and that is a public fact).
 */
export function pickOpening(events, event, operators) {
  const valid = new Map();
  const rejected = [];
  for (const ev of events) {
    const r = parseOpening(ev, event, operators);
    if (r.ok) valid.set(r.opening.id, r.opening); else if (operators.includes(ev?.pubkey)) rejected.push(r.problems.join(', '));
  }
  if (valid.size === 0) return { opening: null, problems: [rejected.length ? `no valid opening (${rejected.join('; ')})` : 'no opening found for this event'] };
  if (valid.size > 1) return { opening: null, problems: [`the operator published ${valid.size} different openings for this event: none is accepted`] };
  return { opening: [...valid.values()][0], problems: [] };
}

// The record-versus-opening comparison lives with the verifier (no dependencies there).
export { compareWithOpening } from '../attest-verify/verify-challenge.mjs';

/** Madrid local date-time "YYYY-MM-DD HH:MM[:SS]" → epoch ms. */
export function madridToMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(s).trim());
  if (!m) throw new Error('expected "YYYY-MM-DD HH:MM:SS" (Madrid time)');
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => Number(x || 0));
  const wall = Date.UTC(y, mo - 1, d, h, mi, se);
  const offsetAt = (ms) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - ms;
  };
  let ms = wall - offsetAt(wall);
  ms = wall - offsetAt(ms);
  if (wall - offsetAt(ms) !== ms) throw new Error('that time does not exist or is ambiguous in Madrid (clock change)');
  return ms;
}
