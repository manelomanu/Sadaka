"""FDSNWS-event adapter ('text' format). One adapter, two endpoints.

PARSING is pure and testable with saved fixtures; only `fetch_raw` touches the network.
It quantizes AT THE EDGE: coordinates to integer micro-degrees and magnitude x10 as an
integer, with deterministic `round` — so the core and the dossier never see a float.

Times: `fromisoformat(...).replace(tzinfo=utc).timestamp()`. NEVER a naive
`.timestamp()` (it would use the local TZ). FDSNWS times are UTC.
"""
from __future__ import annotations

import hashlib
import urllib.parse
from datetime import datetime, timezone
from typing import FrozenSet, List, Optional

from corroborator.config import ALLOWED_HOSTS, FDSNWS_ENDPOINTS, FDSNWS_FORMAT
from corroborator.schemas import EARTHQUAKE, InstitutionalSignal

from .allowlist import build_opener, check_allowed


def content_hash_of(raw: bytes) -> str:
    """sha256 of the raw body: the 'hash of the content that day'."""
    return hashlib.sha256(raw).hexdigest()


def _iso_to_unix_s(ts: str) -> int:
    return int(datetime.fromisoformat(ts).replace(tzinfo=timezone.utc).timestamp())


def _q_udeg(deg: str) -> int:
    return int(round(float(deg) * 1_000_000))


def _q_mag_x10(mag: str) -> int:
    return int(round(float(mag) * 10))


def parse_text(raw: bytes, *, source: str, content_hash: str) -> List[InstitutionalSignal]:
    """Parses FDSNWS-event 'text' (pipe) by column NAME (not by position):
    it absorbs GEOFON's extra EventType column and empty fields."""
    header: Optional[List[str]] = None
    out: List[InstitutionalSignal] = []
    for line in raw.decode("utf-8").splitlines():
        if not line.strip():
            continue
        if line.startswith("#"):
            header = [c.strip() for c in line[1:].split("|")]
            continue
        if header is None:
            continue
        cols = line.split("|")
        row = dict(zip(header, cols))
        etype = row.get("EventType", "earthquake").strip().lower()
        if etype and etype != "earthquake":
            continue
        mag, lat, lon, t = (row.get(k, "").strip()
                            for k in ("Magnitude", "Latitude", "Longitude", "Time"))
        if not (mag and lat and lon and t):
            continue
        out.append(InstitutionalSignal(
            source=source,
            crisis_type=EARTHQUAKE,
            event_time=_iso_to_unix_s(t),
            lat_udeg=_q_udeg(lat),
            lon_udeg=_q_udeg(lon),
            severity=_q_mag_x10(mag),
            content_hash=content_hash,
            derives_from=(),   # USGS and GEOFON are primaries (§2)
        ))
    return out


def build_query_url(source: str, *, min_magnitude, start: str, end: str,
                    limit: Optional[int] = None) -> str:
    params = {
        "format": FDSNWS_FORMAT,
        "minmagnitude": min_magnitude,
        "starttime": start,
        "endtime": end,
        "orderby": "time",
    }
    if limit is not None:
        params["limit"] = limit
    return FDSNWS_ENDPOINTS[source] + "?" + urllib.parse.urlencode(params)


def fetch_raw(url: str, *, allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS,
              timeout: int = 30) -> bytes:
    check_allowed(url, allowed_hosts)                 # validates the initial URL
    with build_opener(allowed_hosts).open(url, timeout=timeout) as resp:  # validated redirects
        return resp.read()


def fetch_signals(source: str, *, min_magnitude, start: str, end: str,
                  limit: Optional[int] = None,
                  allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS) -> List[InstitutionalSignal]:
    url = build_query_url(source, min_magnitude=min_magnitude, start=start, end=end, limit=limit)
    raw = fetch_raw(url, allowed_hosts=allowed_hosts)
    return parse_text(raw, source=source, content_hash=content_hash_of(raw))
