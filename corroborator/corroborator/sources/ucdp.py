"""UCDP Candidate adapter (direct download of the monthly GED, CC BY 4.0).

Analogous to `fdsnws.py` for the quake: PARSING is pure and testable with a saved
fixture; only `fetch_raw` touches the network. It quantizes AT THE EDGE (coordinates to
micro-degrees, deaths to an integer) so the core and the dossier never see a float.

It is the EDGE of the conflict channel: it downloads the file, parses it by column NAME,
quantizes and FILTERS TO THE WINDOW (incidents whose `date_start` falls in [window_start,
window_end]) — the "recent footprint" of the fighting. It returns POINT incidents; the
aggregation into events (box+interval per (conflict, adm_1)) is pure core (`zone.conflict_aggregate`).

The Candidate's license is CC BY 4.0 (redistributable); ACLED is EXCLUDED by license
(NC-ND) and is neither used nor cited. Access by direct download, NO credential (option A).
"""
from __future__ import annotations

import csv
import hashlib
import io
from datetime import datetime, timezone
from typing import FrozenSet, List, Optional

from corroborator.config import ALLOWED_HOSTS, UCDP_CANDIDATE_BASE, UCDP_COUNTRY_ISO3
from corroborator.schemas import CONFLICT, InstitutionalSignal

from .allowlist import build_opener, check_allowed, read_capped

# A monthly Candidate file is a few MB; this is a ceiling, not a target.
MAX_RESPONSE_BYTES = 64 * 1024 * 1024

UCDP_SOURCE = "UCDP"

# PRECISION filter (founder's decision, 2026-11-30): only incidents UCDP locates
# to province (ADM1) or finer. `where_prec` from the GED 25.1 codebook (verified):
#   1 exact · 2 ~25 km · 3 ADM2 centroid · 4 ADM1 centroid · 5 linear feature/fuzzy
#   polygon · 6 country only · 7 international waters/space.
# We keep 1–4 AND non-empty `adm_1`; we discard 5/6/7 and empty adm_1: do NOT pay as a
# giant box something located only at country/region level. Conflicts located only
# at country level stay OUT = a DECLARED precision LIMIT (not a bug).
FINE_WHERE_PREC = frozenset({"1", "2", "3", "4"})


def content_hash_of(raw: bytes) -> str:
    """sha256 of the raw body: the 'hash of the content that day'."""
    return hashlib.sha256(raw).hexdigest()


def _date_to_unix_s(ts: str) -> int:
    """UCDP: 'YYYY-MM-DD HH:MM:SS.000' (UTC). Never a naive `.timestamp()` (it would use the local TZ)."""
    return int(datetime.fromisoformat(ts.strip()).replace(tzinfo=timezone.utc).timestamp())


def _q_udeg(deg: str) -> int:
    return int(round(float(deg) * 1_000_000))


def parse_csv(raw: bytes, *, content_hash: str,
              window_start: int, window_end: int,
              source: str = UCDP_SOURCE) -> List[InstitutionalSignal]:
    """Parses the Candidate CSV by column name and FILTERS to the window.

    POINT incident -> `InstitutionalSignal` with `group_id`=conflict_new_id and
    `subregion`=adm_1 (the keys the core uses to group "a conflict" split by
    province). In-window = `date_start` in [window_start, window_end] (epoch s).

    A row that cannot be read (missing columns, a number that is not a number, a broken
    date) is SKIPPED: one bad row must not discard the rest of the file. Skipping can
    only remove signals, never add them.
    """
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8", errors="replace")))

    def field(row, name: str) -> str:
        value = row.get(name)                  # None when the row is shorter than the header
        return value.strip() if isinstance(value, str) else ""
    out: List[InstitutionalSignal] = []
    rows = iter(reader)
    while True:
        try:
            row = next(rows)
        except StopIteration:
            break
        except csv.Error:
            continue                                         # unreadable row: skipped
        adm_1 = field(row, "adm_1")
        where_prec = field(row, "where_prec")
        if where_prec not in FINE_WHERE_PREC or not adm_1:   # precision: ADM1 or finer
            continue
        lat, lon = field(row, "latitude"), field(row, "longitude")
        ds, de = field(row, "date_start"), field(row, "date_end")
        best = field(row, "best")
        if not (lat and lon and ds and de and best):
            continue
        country = field(row, "country")
        try:
            t_start, t_end = _date_to_unix_s(ds), _date_to_unix_s(de)
            lat_udeg, lon_udeg, deaths = _q_udeg(lat), _q_udeg(lon), int(best)
        except (ValueError, OverflowError):
            continue                                         # unreadable row: skipped
        if not (window_start <= t_start <= window_end):   # RECENT footprint (in-window)
            continue
        out.append(InstitutionalSignal(
            source=source,
            crisis_type=CONFLICT,
            event_time=t_start,
            lat_udeg=lat_udeg,
            lon_udeg=lon_udeg,
            severity=deaths,                    # the incident's `best` deaths
            content_hash=content_hash,
            derives_from=(),                    # UCDP is a primary (§2)
            time_end=t_end,
            group_id=field(row, "conflict_new_id"),
            label=field(row, "conflict_name"),
            subregion=adm_1,
            country=country,
            country_iso=UCDP_COUNTRY_ISO3.get(country, ""),   # "" if not a target country (no OCHA)
        ))
    return out


def fetch_raw(url: str, *, allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS,
              timeout: int = 60, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    check_allowed(url, allowed_hosts)                 # validates the initial URL
    with build_opener(allowed_hosts).open(url, timeout=timeout) as resp:  # validated redirects
        return read_capped(resp, max_bytes)


def fetch_incidents(dataset_file: str, *, window_start: int, window_end: int,
                    allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS) -> List[InstitutionalSignal]:
    """Downloads the Candidate file (e.g. 'GEDEvent_v26_0_10.csv') and returns in-window
    incidents. The file name/version and the window are caller INPUTS (ops)."""
    url = UCDP_CANDIDATE_BASE + dataset_file
    raw = fetch_raw(url, allowed_hosts=allowed_hosts)
    return parse_csv(raw, content_hash=content_hash_of(raw),
                     window_start=window_start, window_end=window_end)
