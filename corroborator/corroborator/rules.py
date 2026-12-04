"""PURE CORE of the detector node. Invariant 1.

This module imports NO network, no LLM client, no clock (`time`/`datetime`) and no
randomness (`random`). It computes one (or several) `EventProposal`s ONLY from typed
`InstitutionalSignal`s plus the `Criteria`. The principle inherited from Vokter: the
model narrates, the rules decide; here there is no model, only rules.

v0 rule (earthquakes): **≥2 INDEPENDENT institutional sources (§2)** above the
threshold that are the SAME physical fact, within a self-contained window.
There is no press in v0 (see `zone.CrisisSpec.requires_press`): press corroboration
(the 2+2 of PROTOCOL §7) is for the verticals with a disputed fact = v1.

"Same fact" is decided by the pluggable predicates in `zone.py` per crisis type.
The window is SELF-CONTAINED (the span between the citations), not relative to a clock:
that is why any node reproduces the same decision at any time.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import List, Sequence, Tuple

from .independence import INDEPENDENCE_GRAPH_VERSION, independent_group_count
from .schemas import (
    PROPOSAL_SCHEMA_VERSION,
    REGION_PROPOSAL_SCHEMA_VERSION,
    Criteria,
    EventCandidate,
    EventProposal,
    InstitutionalSignal,
    PressReport,
    RegionEventProposal,
    SourceCitation,
)
from .zone import spec_for

_SECONDS_PER_DAY = 86_400


def _cluster(signals: Sequence[InstitutionalSignal], same_zone, same_window,
             criteria: Criteria) -> List[List[InstitutionalSignal]]:
    """Groups signals that are the SAME physical fact. Stable order => deterministic."""
    ordered = sorted(signals, key=lambda s: (s.event_time, s.source, s.lat_udeg, s.lon_udeg))
    clusters: List[List[InstitutionalSignal]] = []
    for s in ordered:
        for cl in clusters:
            if any(same_zone(s, m, criteria) and same_window(s, m, criteria) for m in cl):
                cl.append(s)
                break
        else:
            clusters.append([s])
    return clusters


def _bbox_polygon(cluster: Sequence[InstitutionalSignal]) -> Tuple[Tuple[int, int], ...]:
    """Published zone v0: (integer) bounding box of the corroborated epicenters."""
    lats = [s.lat_udeg for s in cluster]
    lons = [s.lon_udeg for s in cluster]
    mnla, mxla, mnlo, mxlo = min(lats), max(lats), min(lons), max(lons)
    return ((mnla, mnlo), (mnla, mxlo), (mxla, mxlo), (mxla, mnlo), (mnla, mnlo))


def _within_span(ref_times: Sequence[int], window_days: int) -> bool:
    if not ref_times:
        return False
    return (max(ref_times) - min(ref_times)) <= window_days * _SECONDS_PER_DAY


def evaluate(signals: Sequence[InstitutionalSignal],
             press: Sequence[PressReport],
             criteria: Criteria) -> Tuple[EventProposal, ...]:
    # `press` is reserved for the verticals that require press (v1); in v0 it is ignored.
    spec = spec_for(criteria.crisis_type)
    if not spec.point_level:
        raise NotImplementedError(
            "los tipos agregados (conflicto) usan evaluate_conflict, no evaluate")

    # Threshold: only institutional sources of the requested type above the severity.
    inst = [s for s in signals
            if s.crisis_type == criteria.crisis_type and s.severity >= criteria.min_severity]

    proposals: List[EventProposal] = []
    for cluster in _cluster(inst, spec.same_zone, spec.same_window, criteria):
        cites = tuple(
            SourceCitation(s.source, s.severity, s.event_time, s.content_hash, s.derives_from)
            for s in cluster
        )

        # ≥2 INDEPENDENT institutional sources (§2).
        if independent_group_count(cites) < criteria.min_independent_institutional:
            continue

        # Self-contained window (no clock).
        if not _within_span([s.event_time for s in cluster], criteria.window_days):
            continue

        proposals.append(EventProposal(
            schema_version=PROPOSAL_SCHEMA_VERSION,
            crisis_type=criteria.crisis_type,
            zone=_bbox_polygon(cluster),
            threshold_severity=criteria.min_severity,
            sources_cited=tuple(sorted(cites, key=lambda c: c.source)),
            criteria_version=criteria.version,
        ))

    # Deterministic output order.
    proposals.sort(key=lambda pr: (pr.zone, tuple(c.source for c in pr.sources_cited)))
    return tuple(proposals)


def _box_polygon(box: Tuple[int, int, int, int]) -> Tuple[Tuple[int, int], ...]:
    """Closed polygon (5 points) of a box (min_lat,min_lon,max_lat,max_lon)."""
    mnla, mnlo, mxla, mxlo = box
    return ((mnla, mnlo), (mnla, mxlo), (mxla, mxlo), (mxla, mnlo), (mnla, mnlo))


def _cite(sig: InstitutionalSignal) -> SourceCitation:
    return SourceCitation(sig.source, sig.severity, sig.event_time,
                          sig.content_hash, sig.derives_from)


def _candidate(sig: InstitutionalSignal, cites: Tuple[SourceCitation, ...],
               components: int, start: int, end: int, criteria: Criteria,
               requires_press: bool) -> EventCandidate:
    return EventCandidate(
        crisis_type=criteria.crisis_type,
        zone=_box_polygon(sig.box()),
        window_start=start,
        window_end=end,
        total_severity=sig.severity,
        conflict_id=sig.group_id,
        label=sig.label,
        subregion=sig.subregion,
        country=sig.country,
        sources_cited=cites,
        independent_components=components,
        requires_press=requires_press,
        auto_corroborable=components >= criteria.min_independent_institutional,
        criteria_version=criteria.version,
        independence_version=INDEPENDENCE_GRAPH_VERSION,
        region_code=sig.region_code,
        region_table_version=sig.region_table_version,
    )


@dataclass(frozen=True)
class ConflictFindings:
    """Output of the conflict path: what is self-corroborated (>=2 components) and what
    only PROPOSES (1 component, human review)."""
    proposals: Tuple[RegionEventProposal, ...]   # self-corroborated: UCDP+OCHA => v2
    candidates: Tuple[EventCandidate, ...]        # UCDP alone or OCHA alone => candidate


def evaluate_conflict(signals: Sequence[InstitutionalSignal],
                      criteria: Criteria) -> ConflictFindings:
    """Corroborates the conflict by independent COMPONENTS (UCDP coordinates + OCHA region).

    Uniform independence rule (§2): >=2 components => self-corroborates. OCHA is a
    PER-EVENT reality check, not a cluster: it is joined to each UCDP event separately
    and NEVER merges distinct provinces (it preserves precision).

    OCHA matching = "same country, overlapping window" by country IDENTITY (`country_iso`),
    NOT by box geometry: the rectangular boxes of neighbouring countries overlap at the
    border, so the geometric overlap would falsely corroborate a conflict in a stable
    country with the neighbour's plan (breaking the "no plan => no self-corroboration" filter).

    The event zone is ALWAYS the coordinate box (UCDP), not the region one (the
    zone-at-corroboration rule). Pure: no network, no clock.
    """
    spec = spec_for(criteria.crisis_type)
    inst = [s for s in signals if s.crisis_type == criteria.crisis_type]
    aggregated = spec.aggregate(inst, criteria)

    # Coordinates (UCDP): they pass the death threshold. Region (OCHA): they pass by EXISTENCE
    # (an active plan IS the signal; the death threshold does not apply to a country box).
    coord = [s for s in aggregated if not s.region_code and s.severity >= criteria.min_severity]
    region = [s for s in aggregated if s.region_code]

    proposals: List[RegionEventProposal] = []
    candidates: List[EventCandidate] = []
    used_region: set = set()

    for c in coord:
        corrob = [r for r in region
                  if c.country_iso and r.country_iso == c.country_iso
                  and spec.same_window(c, r, criteria)]
        cites = (_cite(c),) + tuple(_cite(r) for r in corrob)
        components = independent_group_count(cites)
        start = min([c.interval()[0]] + [r.interval()[0] for r in corrob])
        end = max([c.interval()[1]] + [r.interval()[1] for r in corrob])
        if components >= criteria.min_independent_institutional:
            for r in corrob:
                used_region.add(id(r))
            rc = min(r.region_code for r in corrob)              # deterministic corroborator
            rtv = next(r.region_table_version for r in corrob if r.region_code == rc)
            proposals.append(RegionEventProposal(
                schema_version=REGION_PROPOSAL_SCHEMA_VERSION,
                crisis_type=criteria.crisis_type,
                zone=_box_polygon(c.box()),                       # COORDINATE box (fine)
                threshold_severity=criteria.min_severity,
                sources_cited=tuple(sorted(cites, key=lambda z: z.source)),
                criteria_version=criteria.version,
                region_code=rc,
                region_table_version=rtv,
                conflict_id=c.group_id,                           # conflict identity (UCDP)
                subregion=c.subregion,                            # event province (adm_1)
            ))
        else:
            candidates.append(_candidate(c, cites, components, start, end, criteria,
                                         spec.requires_press))

    # OCHA alone (an active plan in a country with no UCDP event) => proposes (1 component).
    for r in region:
        if id(r) not in used_region:
            candidates.append(_candidate(r, (_cite(r),), 1, r.interval()[0], r.interval()[1],
                                         criteria, spec.requires_press))

    proposals.sort(key=lambda p: (p.zone, tuple(z.source for z in p.sources_cited)))
    candidates.sort(key=lambda c: (c.zone, c.subregion, c.sources_cited[0].source))
    return ConflictFindings(tuple(proposals), tuple(candidates))


def propose_candidates(signals: Sequence[InstitutionalSignal],
                       press: Sequence[PressReport],
                       criteria: Criteria) -> Tuple[EventCandidate, ...]:
    """Compat: the CANDIDATES of the conflict path (what it PROPOSES, not the self-corroborated).

    `press` stays reserved (invariant 5, v1); in conflict OCHA replaces the press as
    corroboration, so it is not consumed here."""
    return evaluate_conflict(signals, criteria).candidates
