"""v0 configuration (all tunable; reasoned defaults, to be validated with real fixtures).

CORE module (pure): only constants and a `Criteria`; it imports no network. The source
list lives here as data; the edge (`sources/`) is what reads them.
"""
from __future__ import annotations

from .schemas import Criteria, CONFLICT, EARTHQUAKE

# --- v0 closed list (hard allowlist) ----------------------------------------
# Earthquake = two FDSNWS-event endpoints. Conflict = UCDP (direct Candidate download).
# The full list is v1.
#
# UCDP: verified at build (2026-11-30) that `ucdp.uu.se` serves the Candidate bytes
# DIRECTLY (HTTP 200, text/csv, IIS server), with NO redirect to a CDN/storage =>
# `ucdp.uu.se` in the allowlist is enough. The hard allowlist follows no off-list
# redirects (invariant 3); if a future version redirected, that real host would need pinning.
ALLOWED_HOSTS = frozenset({"earthquake.usgs.gov", "geofon.gfz.de", "ucdp.uu.se",
                           "api.hpc.tools"})

FDSNWS_ENDPOINTS = {
    "USGS": "https://earthquake.usgs.gov/fdsnws/event/1/query",
    "GEOFON": "https://geofon.gfz.de/fdsnws/event/1/query",
}

# UCDP Candidate (monthly GED, near-real-time), CC BY 4.0 (redistributable; ACLED is NOT).
# Direct download (ratified option A): no credential, UCDP doesn't know who queries.
# The file name carries the version (GEDEvent_v26_0_10.csv); it is a caller input.
UCDP_CANDIDATE_BASE = "https://ucdp.uu.se/downloads/candidateged/"

# OCHA HPC (Humanitarian Programme Cycle): active response plans. OCHA's OWN API
# (the one producing the plan), not ReliefWeb (an aggregator). Verified at build (2026-11-30):
# open, NO auth, HTTP 200 JSON. HPC Tools data = Public domain / CC0 (redistributable,
# hard rule). OCHA gives a COUNTRY-level signal (the plan's locations are adminLevel 0).
OCHA_HPC_PLANS_URL = "https://api.hpc.tools/v2/public/plan?planType=1"

# --- Admin-code -> bbox (µ°) table, VERSIONED --------------------------------
# Since OCHA is country-level, the table is ISO3 -> country box (not a province P-code).
# BY HAND, minimal and auditable: only target countries with an active plan. Boxes = the
# country's standard extent (derived from Natural Earth), pinned to integer µ°; precise enough
# because OCHA's box ONLY corroborates (it doesn't pay: the fine zone comes from UCDP). Its
# VERSION enters the contract and gates ONLY region events (it couples neither UCDP nor the quake).
# (To be replaced by a precompute from COD-AB admin0; v1 = hand-made table.)
REGION_TABLE_VERSION = "v0-region-bbox-2026-11-30"
REGION_BBOX_TABLE = {
    # ISO3: (lat_min, lon_min, lat_max, lon_max) in integer micro-degrees
    "SDN": (8_619_730, 21_936_810, 22_000_000, 38_410_090),    # Sudan
    "COD": (-13_257_227, 12_182_337, 5_256_089, 31_174_149),   # D. R. Congo
    "YEM": (12_111_091, 41_608_250, 19_000_000, 54_533_300),   # Yemen
    "AFG": (29_318_572, 60_528_430, 38_486_288, 75_158_028),   # Afghanistan
    "SOM": (-1_683_250, 40_981_050, 12_024_640, 51_133_870),   # Somalia
    "ETH": (3_422_060, 32_997_584, 14_894_054, 47_982_380),    # Ethiopia
}

# UCDP uses ITS own country names (with historical parentheses). Map to ISO3 for the
# corroboration by COUNTRY IDENTITY with OCHA ("same country", not box geometry —
# the rectangular boxes of neighbouring countries overlap at the border and would falsely
# corroborate a conflict in a stable country with the neighbour's plan). Minimal and auditable:
# exactly the countries in REGION_BBOX_TABLE. Names verified against the UCDP dataset.
UCDP_COUNTRY_ISO3 = {
    "Sudan": "SDN",
    "DR Congo (Zaire)": "COD",
    "Yemen (North Yemen)": "YEM",
    "Afghanistan": "AFG",
    "Somalia": "SOM",
    "Ethiopia": "ETH",
}

# Format: USGS supports geojson but GEOFON does NOT (returns 400). The standard FDSNWS
# 'text' is served by BOTH with the same schema (GEOFON adds an EventType column)
# => ONE adapter, two endpoints. (Phase B decision, validated live 2026-11-29.)
FDSNWS_FORMAT = "text"

# --- v0 threshold and predicates (earthquakes) -------------------------------
# Threshold = the magnitude floor BOTH primaries report: M>=6.5 => severity 65.
# PAGER does NOT trigger (a USGS-only product, single source): it would be kept as impact
# context; impact-based triggering is v1.
V0_EARTHQUAKE_CRITERIA = Criteria(
    version="v0-earthquake-2026-11-29",
    crisis_type=EARTHQUAKE,
    min_severity=65,            # M6.5 x10
    min_independent_institutional=2,
    window_days=30,
    spatial_tol_km=100,
    temporal_tol_s=60,
)

# --- Threshold and predicates: armed conflict (UCDP) -------------------------
# Threshold = ABSOLUTE floor of deaths (`best`) summed over the window, per (conflict, adm_1)
# — analogous to the quake's `min_severity`. UCDP "war" ~ >1000 deaths/YEAR; the Candidate is
# monthly and here we split by adm_1, so the per-adm_1-per-window floor is MUCH lower.
# 25 is a reasoned PLACEHOLDER, to be calibrated in the pilot (tunable, not fixed as truth).
#   window_days   = AGGREGATION window (the period the recent footprint comes from).
#   temporal_tol_s= cross-CORROBORATION tolerance (inflate-and-overlap) — ~days (OCHA).
# Do not confuse the two windows.
V0_CONFLICT_CRITERIA = Criteria(
    version="v0-conflict-2026-11-30",
    crisis_type=CONFLICT,
    min_severity=25,                  # deaths summed in-window per adm_1 (placeholder)
    min_independent_institutional=2,  # UCDP alone = 1 component => proposes, does not self-corroborate
    window_days=30,
    spatial_tol_km=50,                # adm_1 boxes; tolerance for the UCDP<->OCHA overlap (v+1)
    temporal_tol_s=7 * 86_400,        # ~7 days
)
