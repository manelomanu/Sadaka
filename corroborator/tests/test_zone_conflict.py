"""Conflict predicates (box+interval) + UCDP allowlist.

The same universal code as the quake (boxes_within / intervals_within); here over real
(non-degenerate) boxes and with the conflict tolerances.
"""
from corroborator.config import ALLOWED_HOSTS, V0_CONFLICT_CRITERIA as C
from corroborator.schemas import CONFLICT, InstitutionalSignal
from corroborator.sources.allowlist import is_allowed
from corroborator.zone import conflict_same_window, conflict_same_zone


def _box(la0, lo0, la1, lo1, t0, t1):
    return InstitutionalSignal(
        source="UCDP", crisis_type=CONFLICT, event_time=t0, lat_udeg=(la0 + la1) // 2,
        lon_udeg=(lo0 + lo1) // 2, severity=10, content_hash="x", time_end=t1,
        lat_min_udeg=la0, lon_min_udeg=lo0, lat_max_udeg=la1, lon_max_udeg=lo1,
    )


def test_overlapping_boxes_same_zone():
    a = _box(5_000_000, 30_000_000, 9_000_000, 35_000_000, 0, 10)
    b = _box(8_000_000, 34_000_000, 12_000_000, 40_000_000, 0, 10)   # overlaps a corner
    far = _box(50_000_000, 60_000_000, 55_000_000, 65_000_000, 0, 10)
    assert conflict_same_zone(a, b, C)
    assert not conflict_same_zone(a, far, C)


def test_window_overlap_within_tolerance():
    day = 86_400
    a = _box(0, 0, 1, 1, 0, 10 * day)
    b = _box(0, 0, 1, 1, 15 * day, 25 * day)       # 5-day gap
    assert conflict_same_window(a, b, C)            # tol ~7 days closes it
    c = _box(0, 0, 1, 1, 30 * day, 40 * day)        # 20-day gap
    assert not conflict_same_window(a, c, C)


def test_ucdp_host_allowlisted():
    assert is_allowed("https://ucdp.uu.se/downloads/candidateged/GEDEvent_v26_0_10.csv",
                      ALLOWED_HOSTS)
    assert not is_allowed("https://ucdp.uu.se.evil.com/x", ALLOWED_HOSTS)
    assert not is_allowed("http://ucdp.uu.se/x", ALLOWED_HOSTS)      # no downgrade to http
