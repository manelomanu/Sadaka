"""Typed schemas of the detector node (Phase A).

Invariant 2: nothing that goes into the signed dossier is a float. Coordinates
are **integer micro-degrees** and severity (e.g. magnitude) is quantized to an
integer. Quantization happens AT THE EDGE (here), so `rules.py` and `dossier.py`
never touch a float by construction.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

# Crisis types. The core is agnostic; this is just the name registry.
EARTHQUAKE = "earthquake"
CONFLICT = "conflict"   # v1
FAMINE = "famine"       # v1


@dataclass(frozen=True)
class InstitutionalSignal:
    """Signal from an institutional source (USGS, GEOFON; conflict: UCDP).

    Two shapes, ONE structure:
      - POINT (quake, single UCDP incident): `lat_udeg`/`lon_udeg`/`event_time`.
      - BOX+INTERVAL (aggregated conflict event): the `*_min/max_udeg` fields and
        `time_end` are filled in. The quake is the DEGENERATE case (point-box, point-interval):
        `box()` and `interval()` return the point when the box fields are None,
        so the `conflict_*` predicates and the matching are the SAME code.

    The new fields are ADDITIVE with defaults: the quake is built exactly as before
    (invariants 1/2 intact) and a float never gets in (quantization at the edge).
    """

    source: str              # source id, e.g. "USGS"
    crisis_type: str
    event_time: int          # origin time (quake) / date_start (UCDP incident), Unix s
    lat_udeg: int            # latitude in micro-degrees (repr. point: box center if aggregated)
    lon_udeg: int            # longitude in micro-degrees
    severity: int            # published level (quakes: magnitude x10; conflict: `best` deaths)
    content_hash: str        # sha256 hex of the content read that day (sealed)
    derives_from: Tuple[str, ...] = ()   # §2: sources whose PRODUCT it recomputes/republishes
    # --- Conflict (aggregation): box+interval + grouping keys (UCDP) ---
    time_end: Optional[int] = None       # end of the interval; None => point (= event_time)
    group_id: str = ""                   # the source's own key for "a conflict" (UCDP conflict_new_id)
    label: str = ""                      # human name of the conflict (UCDP conflict_name)
    subregion: str = ""                  # the source's administrative division (UCDP adm_1)
    country: str = ""                    # country name (human context)
    country_iso: str = ""                # country ISO3: OCHA corroboration key ("same country")
    lat_min_udeg: Optional[int] = None   # bounding box; None => point
    lon_min_udeg: Optional[int] = None
    lat_max_udeg: Optional[int] = None
    lon_max_udeg: Optional[int] = None
    # --- Region (OCHA): the box comes from the TABLE, not from own coordinates ---
    region_code: str = ""                # admin code from the table (ISO3); "" = coordinate signal
    region_table_version: str = ""       # version of the code->bbox table used (contract)

    def box(self) -> Tuple[int, int, int, int]:
        """(min_lat, min_lon, max_lat, max_lon) µ°. Point-box if not aggregated."""
        if self.lat_min_udeg is None:
            return (self.lat_udeg, self.lon_udeg, self.lat_udeg, self.lon_udeg)
        return (self.lat_min_udeg, self.lon_min_udeg, self.lat_max_udeg, self.lon_max_udeg)

    def interval(self) -> Tuple[int, int]:
        """(start, end) epoch s. Point-interval if not aggregated."""
        return (self.event_time, self.event_time if self.time_end is None else self.time_end)


@dataclass(frozen=True)
class PressReport:
    """Press confirmation. It never triggers alone (invariant 5)."""

    source: str
    region: str              # world region (>=2 distinct ones are required)
    crisis_type: str
    lat_udeg: int
    lon_udeg: int
    content_hash: str
    published_at: int        # Unix s


@dataclass(frozen=True)
class Criteria:
    """Versioned public criteria (the 'criteria version' of the proposal).

    They are a TYPED input to the engine: they keep `rules.py` pure and version the rule.
    """

    version: str
    crisis_type: str
    min_severity: int                        # threshold: minimum severity required
    min_independent_institutional: int = 2   # the first "2" of 2+2
    min_press_regions: int = 2               # the second "2" of 2+2
    window_days: int = 30                    # self-contained window of the citations
    spatial_tol_km: int = 100                # per-type spatial tolerance (inflate-and-overlap)
    temporal_tol_s: int = 60                 # per-type temporal tolerance


@dataclass(frozen=True)
class SourceCitation:
    """Institutional citation inside the dossier (self-verifiable)."""

    source: str
    severity: int
    event_time: int
    content_hash: str
    derives_from: Tuple[str, ...] = ()


# Version of the proposal FORMAT (interop contract between nodes). v0 = 1.
# v1 adds `press_cited` ADDITIVELY (a new field, it doesn't break v0 verifiers)
# and bumps this version for the verticals with press. Fixed now while there are
# still no other nodes. Distinct from `criteria_version` (which thresholds), which goes inside.
PROPOSAL_SCHEMA_VERSION = 1


@dataclass(frozen=True)
class EventProposal:
    """The 'Proposal' of ../../PROTOCOL.md §7.

    v0 (earthquakes): crisis type, zone (polygon), threshold met, institutional
    sources cited with the hash of their content, criteria version.
    NO `press_cited` (press is v1) and NO clock (there is no `generated_at`):
    any node reproduces it at any time from the same signals.
    """

    schema_version: int
    crisis_type: str
    zone: Tuple[Tuple[int, int], ...]        # polygon: points (lat_udeg, lon_udeg)
    threshold_severity: int                  # threshold met (the one required by the criteria)
    sources_cited: Tuple[SourceCitation, ...]
    criteria_version: str


# --- REGION proposal (v2): corroborates with a table source (OCHA) -----------
# ADDITIVE, wire-safe bump: NON-region events (quake, UCDP-point) stay in
# `EventProposal` (schema_version=1), byte-IDENTICAL. Region ones are a SEPARATE type
# with schema_version=2 and two new fields (`region_code`, `region_table_version`).
# `schema_version` is the discriminator; a v2 verifier validates both. The anchored
# interop (BIP340 vectors, nostr-tools cross-val with frozen bytes) is immune.
REGION_PROPOSAL_SCHEMA_VERSION = 2


@dataclass(frozen=True)
class RegionEventProposal:
    """Self-corroborated proposal citing a REGION source (OCHA) whose box came from
    the code->bbox table. The published `zone` is the COORDINATE box (e.g. the UCDP
    province), NEVER the coarse region box: OCHA only corroborates, it does not inflate
    the payout zone (the zone-at-corroboration rule). Region-only (no coordinate
    source) => zone = country box: coarse precision, declared limit.

    PER-CONFLICT IDENTITY (`conflict_id` + `subregion`): it pins WHICH specific conflict it
    is (UCDP's aggregation key), not just the zone. On cross-node confirmation, the match is
    by this EXACT identity (it kills the confusion between sibling conflicts in the same
    province); the box and the window remain as CONSISTENCY checks. Both fields are
    MANDATORY and non-empty in a conflict proposal (the parser rejects if they are missing):
    optional-with-default would reopen the match-by-box-only hole."""

    schema_version: int
    crisis_type: str
    zone: Tuple[Tuple[int, int], ...]        # coordinate box (the fine one), not the region one
    threshold_severity: int
    sources_cited: Tuple[SourceCitation, ...]
    criteria_version: str
    region_code: str                         # corroborating admin code (ISO3)
    region_table_version: str                # version of the code->bbox table (contract)
    conflict_id: str                         # conflict identity (UCDP conflict_new_id)
    subregion: str                           # event province (UCDP adm_1)


# --- Candidate for human review (Phase 2) -----------------------------------
# NOT the `EventProposal` of the Nostr contract: a candidate is NOT signed or published
# (no kind-1314, no bump of `PROPOSAL_SCHEMA_VERSION`). It is the "the detector
# suggests, the human approves" output: the conflict vertical PROPOSES candidates but does
# not self-corroborate until it has >=2 independent components (e.g. UCDP + OCHA) AND,
# being a disputed fact, press (invariant 5). It carries EVERYTHING the human needs
# to decide, including WHY it does not self-corroborate yet.
@dataclass(frozen=True)
class EventCandidate:
    crisis_type: str
    zone: Tuple[Tuple[int, int], ...]        # bbox (closed polygon) of the in-window incidents
    window_start: int                        # epoch s (min date_start of the group)
    window_end: int                          # epoch s (max date_end of the group)
    total_severity: int                      # sum of `best` deaths in the window
    conflict_id: str                         # traceable source id (UCDP conflict_new_id)
    label: str                               # human name of the conflict (UCDP conflict_name)
    subregion: str                           # adm_1 (the event's unit: fine zone, not country)
    country: str
    sources_cited: Tuple[SourceCitation, ...]
    independent_components: int              # §2: number of independent components present
    requires_press: bool                     # disputed fact => requires press (invariant 5)
    auto_corroborable: bool                  # True if it already has >=min independent components
    criteria_version: str
    independence_version: str                # version of the independence graph (contract)
    region_code: str = ""                    # ISO3 if the candidate is a region one (OCHA alone)
    region_table_version: str = ""           # table version if it is a region one


# --- Confirmation (Phase C) -------------------------------------------------
CONFIRMATION_SCHEMA_VERSION = 1
CONFIRMED = "confirmed"
REJECTED = "rejected"


@dataclass(frozen=True)
class Confirmation:
    """A node's PURE verdict on an incoming proposal.

    It is produced as typed DATA; the transport (publishing to Nostr) is deferred.
    The contract between nodes is `criteria_version`: only those sharing the same
    criteria version match.
    """

    schema_version: int
    status: str                              # CONFIRMED | REJECTED
    crisis_type: str
    criteria_version: str
    matched_point: Optional[Tuple[int, int]]  # repr. point of MY matched event
    matched_origin_time: Optional[int]
    ambiguous: bool                          # True if >1 of my events matched
    candidates: int                          # how many of my events matched
