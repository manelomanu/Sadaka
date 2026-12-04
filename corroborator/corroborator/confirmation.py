"""Confirmation rule — PURE CORE (no I/O). The heart of invariant 4.

Proposal→Confirmation is NOT matched by key/bucket equality (grid rounding has an
edge cliff: a point next to a cell line falls into different cells on two nodes →
silent failure). It is matched by the **same Phase B proximity predicate**
(tolerance centered on each event, no edges):

  same crisis_type · ≤ spatial_tol_km (integer box) · ≤ temporal_tol_s · same
  criteria version (the contract between nodes).

A node confirms ONLY if ITS own independent corroboration has an event that matches.
A proposal that lies about the coordinates gets nothing false confirmed: that is
the guard.
"""
from __future__ import annotations

from typing import List, Sequence, Tuple, Union

from .schemas import (
    CONFIRMATION_SCHEMA_VERSION,
    CONFIRMED,
    REJECTED,
    Confirmation,
    Criteria,
    EventProposal,
    RegionEventProposal,
)
from .zone import boxes_within, intervals_within

AnyProposal = Union[EventProposal, RegionEventProposal]


def representative_box(p: AnyProposal) -> Tuple[int, int, int, int]:
    """Event zone as a BOX (min_lat, min_lon, max_lat, max_lon) in µ°.

    FORCED by the schema: a serialized dossier carries only the zone (the citations
    have NO coordinates). An earthquake gives a tiny box (degenerate case); a region
    gives a large box. Matching is box-against-box.
    """
    lats = [pt[0] for pt in p.zone]
    lons = [pt[1] for pt in p.zone]
    return (min(lats), min(lons), max(lats), max(lons))


def representative_window(p: AnyProposal) -> Tuple[int, int]:
    """Event window as the INTERVAL [min, max] of the cited `event_time`s.
    Earthquake → near-point interval; region crisis → wide interval."""
    ts = [c.event_time for c in p.sources_cited]
    return (min(ts), max(ts))


def _box_center(box: Tuple[int, int, int, int]) -> Tuple[int, int]:
    return ((box[0] + box[2]) // 2, (box[1] + box[3]) // 2)


def events_match(a: EventProposal, b: EventProposal, criteria: Criteria) -> bool:
    if a.crisis_type != b.crisis_type:
        return False
    return (boxes_within(representative_box(a), representative_box(b), criteria.spatial_tol_km)
            and intervals_within(representative_window(a), representative_window(b),
                                 criteria.temporal_tol_s))


def _sq_dist(pa: Tuple[int, int], pb: Tuple[int, int]) -> int:
    return (pa[0] - pb[0]) ** 2 + (pa[1] - pb[1]) ** 2


def _rejected(incoming: EventProposal, criteria: Criteria, candidates: int) -> Confirmation:
    return Confirmation(
        schema_version=CONFIRMATION_SCHEMA_VERSION,
        status=REJECTED,
        crisis_type=incoming.crisis_type,
        criteria_version=criteria.version,
        matched_point=None,
        matched_origin_time=None,
        ambiguous=False,
        candidates=candidates,
    )


def confirm(incoming: EventProposal, own_events: Sequence[EventProposal],
            criteria: Criteria) -> Confirmation:
    """Confirms the incoming proposal ONLY if MY independent corroboration
    (`own_events`) has an event that matches. Otherwise it rejects."""
    # Contract between nodes: same criteria version.
    if incoming.criteria_version != criteria.version:
        return _rejected(incoming, criteria, candidates=0)

    matches: List[EventProposal] = [e for e in own_events if events_match(incoming, e, criteria)]
    if not matches:
        return _rejected(incoming, criteria, candidates=0)

    pin = _box_center(representative_box(incoming))
    tin = representative_window(incoming)[0]
    # Ambiguity: confirm against the CLOSEST in (space, then time); stable tie-break
    # by the center. `ambiguous` is recorded; it does not crash.
    best = min(matches, key=lambda e: (
        _sq_dist(pin, _box_center(representative_box(e))),
        abs(tin - representative_window(e)[0]),
        _box_center(representative_box(e)),
    ))
    return Confirmation(
        schema_version=CONFIRMATION_SCHEMA_VERSION,
        status=CONFIRMED,
        crisis_type=incoming.crisis_type,
        criteria_version=criteria.version,
        matched_point=_box_center(representative_box(best)),
        matched_origin_time=representative_window(best)[0],
        ambiguous=len(matches) > 1,
        candidates=len(matches),
    )


def confirm_conflict(incoming: RegionEventProposal,
                     own_events: Sequence[RegionEventProposal],
                     criteria: Criteria) -> Confirmation:
    """Confirms a v2 conflict proposal ONLY if MY independent re-derivation
    (`own_events`, from evaluate_conflict over my UCDP+OCHA fetch) has an event that matches.

    PER-CONFLICT IDENTITY (NOT byte equality, NOT zone alone):
      same EXACT (`conflict_id`, `subregion`)  ∧  overlap of the coordinate box (UCDP)
      ∧  window overlap  ∧  same criteria version.

    The exact `(conflict_id, subregion)` pins WHICH specific conflict it is → a different
    `conflict_id` (a sibling conflict in the same province) does NOT match; neither does an
    empty `conflict_id` (own ones always have it). The box remains as CONSISTENCY: a real
    `conflict_id` hung on a fabricated zone does not match because the box re-derived from the
    real conflict does not overlap that zone. STRICT REJECTION: `own_events` only contains
    proposals (>=2 components), so a node that only saw UCDP (1 component) has no proposal
    that matches — a CONFIRMED means "I independently reproduced THIS conflict with >=2
    components" (what the k-of-n counts).
    """
    if incoming.criteria_version != criteria.version:          # contract between nodes
        return _rejected(incoming, criteria, candidates=0)

    box_in = representative_box(incoming)
    win_in = representative_window(incoming)
    matches: List[RegionEventProposal] = [
        e for e in own_events
        if e.conflict_id == incoming.conflict_id                       # exact IDENTITY
        and e.subregion == incoming.subregion
        and e.region_code == incoming.region_code                      # country consistency
        and boxes_within(box_in, representative_box(e), criteria.spatial_tol_km)  # zone consistency
        and intervals_within(win_in, representative_window(e), criteria.temporal_tol_s)
    ]
    if not matches:
        return _rejected(incoming, criteria, candidates=0)

    pin = _box_center(box_in)
    tin = win_in[0]
    best = min(matches, key=lambda e: (
        _sq_dist(pin, _box_center(representative_box(e))),
        abs(tin - representative_window(e)[0]),
        _box_center(representative_box(e)),
    ))
    return Confirmation(
        schema_version=CONFIRMATION_SCHEMA_VERSION,
        status=CONFIRMED,
        crisis_type=incoming.crisis_type,
        criteria_version=criteria.version,
        matched_point=_box_center(representative_box(best)),
        matched_origin_time=representative_window(best)[0],
        ambiguous=len(matches) > 1,
        candidates=len(matches),
    )
