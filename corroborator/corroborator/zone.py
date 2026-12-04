"""Pluggable specification per crisis type: predicates + whether it requires press.

Hard design condition (../DESIGN.md): adding a new vertical (conflict, hunger)
must NOT require rewriting the core; only registering its `CrisisSpec` here.

The press requirement is **per crisis type, not global**: an earthquake is not a
disputed fact — USGS + GEOFON in agreement is ALREADY the event, and requiring press
adds nothing. Press corroboration (the 2+2 of PROTOCOL §7) exists for crises where
the fact is denied or silenced (conflict, hunger) = v1.

Everything is INTEGER arithmetic: the grouping decision is identical across nodes
(it protects invariant 2 and re-evaluation), not just the dossier bytes.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Dict, List, Protocol, Sequence

from .schemas import Criteria, InstitutionalSignal, CONFLICT, EARTHQUAKE


def _km_to_udeg(km: int) -> int:
    """km -> micro-degrees (approx: 1 degree of latitude ~ 111 km). Integer."""
    return km * 1_000_000 // 111


class ZonePredicate(Protocol):
    def __call__(self, a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool: ...


class TimePredicate(Protocol):
    def __call__(self, a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool: ...


# --- Universal matching primitives (zone + window) ---------------------------
# Zone = BOX (min_lat, min_lon, max_lat, max_lon) in integer µ°.
# Window = INTERVAL (start, end) in integer epoch seconds.
# All INTEGER and deterministic across nodes: no floats, no polygons, no geocoding.
# The earthquake is the DEGENERATE case (point-box, point-interval).
#   Box      = (min_lat, min_lon, max_lat, max_lon)  in integer µ°
#   Interval = (start, end)                           in integer epoch seconds


def boxes_within(a, b, km_tol: int) -> bool:
    """Do the boxes overlap after inflating the GAP by the tolerance (per-axis gap ≤ tol)?

    The tolerance is applied ONCE to the gap (equivalent to inflating one box by `tol` and
    testing overlap), NOT to each box: that way point-boxes give |Δlat|≤t ∧ |Δlon|≤t, which
    is EXACTLY today's seismic matching. For large boxes = region overlap with slack.
    """
    t = _km_to_udeg(km_tol)
    amnla, amnlo, amxla, amxlo = a
    bmnla, bmnlo, bmxla, bmxlo = b
    lat_ok = (amnla - t <= bmxla) and (bmnla - t <= amxla)
    lon_ok = (amnlo - t <= bmxlo) and (bmnlo - t <= amxlo)
    return lat_ok and lon_ok


def intervals_within(a, b, s_tol: int) -> bool:
    """Overlap of [start, end] intervals after inflating the gap by `s_tol`."""
    return (a[0] - s_tol <= b[1]) and (b[0] - s_tol <= a[1])


# Degenerate (point) wrappers: Phase B clustering stays IDENTICAL.
def within_zone_points(lat_a: int, lon_a: int, lat_b: int, lon_b: int,
                       spatial_tol_km: int) -> bool:
    return boxes_within((lat_a, lon_a, lat_a, lon_a),
                        (lat_b, lon_b, lat_b, lon_b), spatial_tol_km)


def within_origin_window(t_a: int, t_b: int, temporal_tol_s: int) -> bool:
    return intervals_within((t_a, t_a), (t_b, t_b), temporal_tol_s)


def earthquake_same_zone(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return within_zone_points(a.lat_udeg, a.lon_udeg, b.lat_udeg, b.lon_udeg, c.spatial_tol_km)


def earthquake_same_window(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return within_origin_window(a.event_time, b.event_time, c.temporal_tol_s)


# --- Conflict: predicates over BOX+INTERVAL (non-degenerate) ----------------
# The same universal code as the quake: only the inputs change (box/interval instead
# of point) and the per-type tolerances. The quake is NOT touched.

def conflict_same_zone(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return boxes_within(a.box(), b.box(), c.spatial_tol_km)


def conflict_same_window(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return intervals_within(a.interval(), b.interval(), c.temporal_tol_s)


# --- Pluggable aggregation per type -----------------------------------------
# An `AggregateFn` folds RAW signals (point incidents) into event signals
# (box+interval). It lives in the PURE CORE (invariant 1: "aggregation and threshold are
# a pure rule"); the edge only quantizes. The default is identity (the quake is already
# event-level: each quake is its own signal, nothing is aggregated).

AggregateFn = Callable[[Sequence[InstitutionalSignal], Criteria], List[InstitutionalSignal]]


def _identity_aggregate(signals: Sequence[InstitutionalSignal], c: Criteria) -> List[InstitutionalSignal]:
    return list(signals)


def conflict_aggregate(signals: Sequence[InstitutionalSignal], c: Criteria) -> List[InstitutionalSignal]:
    """Folds UCDP incidents into conflict events, DETERMINISTIC and pure.

    Grouping key = (source, group_id=conflict_new_id, subregion=adm_1): the source itself
    decides what "a conflict" is (no arbitrary radius), and it is SPLIT by adm_1 so the
    zone is fine (whoever is "in the zone" gets paid; a country-box would let anyone in
    the country claim). The box is the RECENT footprint: it comes only from the incidents
    the edge already filtered to the window. `severity` = sum of `best` deaths. It is grouped
    by source so as NOT to sum across distinct sources (the UCDP+OCHA cross-corroboration is
    another step, the next increment).

    Declared residual: if an adm_1 is huge, the box inherits that size (UCDP gives nothing
    finer on its own; refining further would need the region->bbox table, which is OCHA's).
    """
    groups: Dict[tuple, List[InstitutionalSignal]] = {}
    for s in signals:
        groups.setdefault((s.source, s.group_id, s.subregion), []).append(s)

    out: List[InstitutionalSignal] = []
    for key in sorted(groups):
        members = groups[key]
        source, group_id, subregion = key
        # Box = UNION of the members' boxes (`.box()`): for UCDP incidents it is
        # point -> bbox of points (as before); for an OCHA signal already brought with its
        # country box (from the table), it PRESERVES that box instead of recomputing it from a centroid.
        boxes = [m.box() for m in members]
        lat_min = min(b[0] for b in boxes)
        lon_min = min(b[1] for b in boxes)
        lat_max = max(b[2] for b in boxes)
        lon_max = max(b[3] for b in boxes)
        t_start = min(m.interval()[0] for m in members)
        t_end = max(m.interval()[1] for m in members)
        out.append(InstitutionalSignal(
            source=source,
            crisis_type=members[0].crisis_type,
            event_time=t_start,
            lat_udeg=(lat_min + lat_max) // 2,       # repr. point = box center (integer)
            lon_udeg=(lon_min + lon_max) // 2,
            severity=sum(m.severity for m in members),   # UCDP: sum of deaths; OCHA: number of plans
            content_hash=members[0].content_hash,         # same file => same hash
            derives_from=members[0].derives_from,
            time_end=t_end,
            group_id=group_id,
            label=members[0].label,
            subregion=subregion,
            country=members[0].country,
            country_iso=members[0].country_iso,
            lat_min_udeg=lat_min, lon_min_udeg=lon_min,
            lat_max_udeg=lat_max, lon_max_udeg=lon_max,
            region_code=members[0].region_code,
            region_table_version=members[0].region_table_version,
        ))
    return out


@dataclass(frozen=True)
class CrisisSpec:
    same_zone: ZonePredicate
    same_window: TimePredicate
    requires_press: bool   # a disputed fact requires press (invariant 5). Conflict: False
                           # since OCHA — OCHA is the 2nd institutional component acting as the
                           # independent reality check, the role the press was going to play.
    aggregate: AggregateFn = _identity_aggregate   # folds incidents->event (identity = quake)
    point_level: bool = True   # True = event-level (quake); False = aggregated (conflict)


# Pluggable registry per crisis type.
REGISTRY: Dict[str, CrisisSpec] = {
    EARTHQUAKE: CrisisSpec(earthquake_same_zone, earthquake_same_window, requires_press=False),
    # Conflict: box+interval, aggregates UCDP incidents; does NOT require press — OCHA (active
    # humanitarian plan) is the 2nd independent component. UCDP alone = 1 component =>
    # proposes; UCDP+OCHA = 2 components => self-corroborates (region EventProposal v2).
    CONFLICT: CrisisSpec(conflict_same_zone, conflict_same_window,
                         requires_press=False, aggregate=conflict_aggregate, point_level=False),
}


def spec_for(crisis_type: str) -> CrisisSpec:
    try:
        return REGISTRY[crisis_type]
    except KeyError:
        raise ValueError(f"sin especificación para el tipo de crisis: {crisis_type!r}")
