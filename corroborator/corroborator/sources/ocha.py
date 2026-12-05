"""OCHA HPC adapter (active response plans). EDGE.

Second INDEPENDENT component for conflict: it does not pinpoint, it acts as a REALITY
CHECK — the humanitarian system recognizes a crisis in this country. OCHA gives a
COUNTRY-level signal (the plan's locations are `adminLevel 0`); the box is built HERE
(at the edge) with the versioned `ISO3 -> bbox` table, and the core receives it ready
(invariant 1). Severity is binary: a published, active plan exists (= 1).

Parsing is pure and testable with a fixture; only `fetch_raw` touches the network. HPC
Tools data = Public domain / CC0 (redistributable, hard rule). OCHA's OWN API, not
ReliefWeb (an aggregator): the independent source is OCHA, which produces the plan.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Dict, FrozenSet, List, Tuple

from corroborator.config import (
    ALLOWED_HOSTS,
    OCHA_HPC_PLANS_URL,
    REGION_BBOX_TABLE,
    REGION_TABLE_VERSION,
)
from corroborator.schemas import CONFLICT, InstitutionalSignal

from .allowlist import build_opener, check_allowed, read_capped

# The list of plans is a few MB; this is a ceiling, not a target.
MAX_RESPONSE_BYTES = 32 * 1024 * 1024

OCHA_SOURCE = "OCHA"


def content_hash_of(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _year_window(year: int) -> Tuple[int, int]:
    """[Jan 1, Dec 31 23:59:59] of the plan's active year, in UTC epoch (OCHA's window)."""
    start = int(datetime(year, 1, 1, tzinfo=timezone.utc).timestamp())
    end = int(datetime(year, 12, 31, 23, 59, 59, tzinfo=timezone.utc).timestamp())
    return start, end


def _plan_years(plan: dict) -> List[int]:
    out: List[int] = []
    years = plan.get("years", [])
    for y in years if isinstance(years, list) else []:
        try:
            out.append(int(y.get("year")))
        except (AttributeError, TypeError, ValueError):
            continue
    return out


def parse_plans(raw: bytes, *, content_hash: str, current_year: int,
                table: Dict[str, Tuple[int, int, int, int]] = REGION_BBOX_TABLE,
                table_version: str = REGION_TABLE_VERSION) -> List[InstitutionalSignal]:
    """Published plans active in `current_year` -> one country signal per `adminLevel 0`
    location whose ISO3 is in the table. `current_year` is a caller input (ops),
    not a clock in the adapter.

    A document that is not the expected JSON object is rejected whole (ValueError). Inside
    it, a plan or a location with an unexpected shape is SKIPPED: one bad entry must not
    discard the rest. Skipping can only remove signals, never add them."""
    doc = json.loads(raw.decode("utf-8"))
    if not isinstance(doc, dict) or not isinstance(doc.get("data", []), list):
        raise ValueError("unexpected OCHA document: a JSON object with a 'data' list was expected")
    start, end = _year_window(current_year)
    out: List[InstitutionalSignal] = []
    for plan in doc.get("data", []):
        if not isinstance(plan, dict) or not isinstance(plan.get("locations", []), list):
            continue                                 # unreadable plan: skipped
        if not plan.get("isReleased"):
            continue
        if current_year not in _plan_years(plan):
            continue
        for loc in plan.get("locations", []):
            if not isinstance(loc, dict) or not isinstance(loc.get("iso3") or "", str):
                continue                             # unreadable location: skipped
            if loc.get("adminLevel") != 0:          # OCHA is country-level in the plan
                continue
            iso = (loc.get("iso3") or "").strip()
            name = loc.get("name") if isinstance(loc.get("name"), str) and loc.get("name") else iso
            box = table.get(iso)
            if box is None:                          # minimal table: target countries only
                continue
            lat_min, lon_min, lat_max, lon_max = box
            out.append(InstitutionalSignal(
                source=OCHA_SOURCE,
                crisis_type=CONFLICT,
                event_time=start,
                lat_udeg=(lat_min + lat_max) // 2,
                lon_udeg=(lon_min + lon_max) // 2,
                severity=1,                          # an active plan exists (binary threshold)
                content_hash=content_hash,
                derives_from=(),                     # OCHA is a primary (it produces the plan)
                time_end=end,
                group_id=iso,                        # one Sadaka conflict per country (OCHA)
                label=name,
                subregion="",                        # no province: OCHA is country-level
                country=name,
                country_iso=iso,                     # "same country" corroboration key
                lat_min_udeg=lat_min, lon_min_udeg=lon_min,
                lat_max_udeg=lat_max, lon_max_udeg=lon_max,
                region_code=iso,                     # box derived from the TABLE (not coordinates)
                region_table_version=table_version,
            ))
    return out


def fetch_raw(url: str, *, allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS,
              timeout: int = 60, max_bytes: int = MAX_RESPONSE_BYTES) -> bytes:
    check_allowed(url, allowed_hosts)
    with build_opener(allowed_hosts).open(url, timeout=timeout) as resp:
        return read_capped(resp, max_bytes)


def fetch_signals(*, current_year: int, url: str = OCHA_HPC_PLANS_URL,
                  allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS) -> List[InstitutionalSignal]:
    raw = fetch_raw(url, allowed_hosts=allowed_hosts)
    return parse_plans(raw, content_hash=content_hash_of(raw), current_year=current_year)
