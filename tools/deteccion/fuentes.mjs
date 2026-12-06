// What counts as two independent sources, made mechanical.
//
// sadaka-fuentes-eventos.md decided on 30-11-2026 that independence is "por derivación de
// producto y por canal": whoever recomputes or republishes somebody else's product is not a
// second source. The rule lived in a document. The code had a COMMENT saying ISC and EMSC are
// aggregators and are therefore left out, and a comment is not a check — it holds exactly until
// somebody adds a source without having read it.
//
// It nearly happened on 6-dic-2026. Looking for a second fire source, EFFIS is the obvious
// candidate: different institution, different country, its own portal. Its own technical
// documentation says it takes its active fire detections from NASA FIRMS. Counting FIRMS and
// EFFIS as two would have satisfied our rule while breaking it, which is the worst place to be —
// and worse than the ISC case, because those two do not merely share a product, they read THE
// SAME SATELLITES. Two readings of one observation.
//
// So a source declares what it OBSERVES WITH, not just who publishes it, and two sources means
// two observation bases. Nobody has to remember anything.
//
// WHAT THIS IS NOT. It is not governance. Today Sadaka is at D0 — curated, the founder decides —
// so this exists to stop the founder fooling himself while reading a list, not to gate anything
// automatically. No k-of-n, no voting, no thresholds beyond the one already decided.

/**
 * A source:
 *   name      what to call it
 *   channel   which kind of disaster it speaks about
 *   observa   WHAT IT OBSERVES WITH. Two sources are independent when these differ.
 *   propio    true  = it produces its own measurement from that basis
 *             false = it republishes or recomputes somebody else's product (an aggregator)
 *   comparte  optional, honest: what it shares with others on the same basis, in words
 *   revocada  optional { desde, motivo }: see below
 *
 * REVOCATION. A source can go bad: silenced politically, taken over, degraded, or simply wrong.
 * FEWS NET is the live example — shut down in January 2025, back in June, and through 2026 it
 * stopped reporting on Afghanistan, Somalia, Yemen and Gaza. A source that can be switched off is
 * a source that must be removable, and removing it quietly would hide why. So a revoked source
 * stays in the list with the date and the reason, is never asked and never counted. The list is
 * versioned and sealed (sadaka-fuentes-eventos.md), so a revocation is a public, dated act.
 */
export const revocada = (f, now = Date.now()) => Boolean(f?.revocada && Date.parse(f.revocada.desde) <= now);

/** The sources that may be asked at all: not revoked. Aggregators ARE still asked — they just do not count. */
export const vigentes = (fuentes, now = Date.now()) => (fuentes || []).filter((f) => !revocada(f, now));

/**
 * How many INDEPENDENT sources are behind a finding, and why.
 *
 * `vistoPor` is the names of the sources that reported it. Returns:
 *   n          distinct observation bases among the producers — THE number the rule is about
 *   bases      those bases, with who reported on each
 *   repetidos  sources that did not raise the count, and the reason, so it can be shown
 */
export function independencia(vistoPor, fuentes, now = Date.now()) {
  const porNombre = new Map((fuentes || []).map((f) => [f.name, f]));
  const bases = new Map();
  const repetidos = [];
  for (const name of vistoPor || []) {
    const f = porNombre.get(name);
    if (!f) { repetidos.push({ name, porque: 'not a source Sadaka knows' }); continue; }
    if (revocada(f, now)) { repetidos.push({ name, porque: `revoked since ${f.revocada.desde}: ${f.revocada.motivo}` }); continue; }
    if (!f.propio) { repetidos.push({ name, porque: `republishes somebody else's product (${f.observa}), so it is not a second observation` }); continue; }
    if (bases.has(f.observa)) { repetidos.push({ name, porque: `observes the same thing as ${bases.get(f.observa).join(', ')} (${f.observa})` }); continue; }
    bases.set(f.observa, [name]);
  }
  // A producer that was NOT the first on its basis still belongs with that basis when shown.
  for (const name of vistoPor || []) {
    const f = porNombre.get(name);
    if (f?.propio && !revocada(f, now) && bases.has(f.observa) && !bases.get(f.observa).includes(name)) bases.get(f.observa).push(name);
  }
  return { n: bases.size, bases: [...bases].map(([observa, names]) => ({ observa, names })), repetidos };
}

/**
 * What the sources on one basis share with each other, in words, for printing.
 *
 * Independence is not a yes or no. USGS and GEOFON locate earthquakes independently, but part of
 * the raw data comes from the same global station networks: independent in the processing, not
 * entirely in the observation. Saying "2 independent sources" and stopping there would be a
 * smaller lie than counting EFFIS, but still a lie.
 */
export function salvedades(vistoPor, fuentes, now = Date.now()) {
  const porNombre = new Map((fuentes || []).map((f) => [f.name, f]));
  const out = [];
  for (const name of vistoPor || []) {
    const f = porNombre.get(name);
    if (f?.comparte && f.propio && !revocada(f, now) && !out.includes(f.comparte)) out.push(f.comparte);
  }
  return out;
}
