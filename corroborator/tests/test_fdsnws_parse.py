"""Parsing of the FDSNWS 'text' adapter over REAL fixtures (captured 2026-11-29).

It exercises offline parsing (no network): types, integer quantization and the day's hash.
"""
import pathlib

from corroborator.schemas import EARTHQUAKE, InstitutionalSignal
from corroborator.sources.fdsnws import content_hash_of, parse_text

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_fdsnws"
USGS_RAW = (FIX / "usgs_text.txt").read_bytes()
GEOFON_RAW = (FIX / "geofon_text.txt").read_bytes()


def test_parses_all_events_as_typed_signals():
    for raw, source in ((USGS_RAW, "USGS"), (GEOFON_RAW, "GEOFON")):
        sigs = parse_text(raw, source=source, content_hash=content_hash_of(raw))
        assert len(sigs) == 4
        for s in sigs:
            assert isinstance(s, InstitutionalSignal)
            assert s.source == source
            assert s.crisis_type == EARTHQUAKE
            assert s.derives_from == ()
            # all integer, no floats
            assert isinstance(s.event_time, int) and s.event_time > 0
            assert isinstance(s.lat_udeg, int) and isinstance(s.lon_udeg, int)
            assert isinstance(s.severity, int) and s.severity >= 65  # the fixture is >=M6.5


def test_quantization_of_the_kamchatka_event():
    # The same physical fact seen by the two sources (first line of each fixture).
    usgs = parse_text(USGS_RAW, source="USGS", content_hash="x")[0]
    geofon = parse_text(GEOFON_RAW, source="GEOFON", content_hash="x")[0]
    # USGS 53.7048 / 157.9928 / M6.7 ; GEOFON 53.743 / 157.978 / M6.66
    assert (usgs.lat_udeg, usgs.lon_udeg, usgs.severity) == (53_704_800, 157_992_800, 67)
    assert (geofon.lat_udeg, geofon.lon_udeg, geofon.severity) == (53_743_000, 157_978_000, 67)


def test_content_hash_is_deterministic():
    assert content_hash_of(USGS_RAW) == content_hash_of(USGS_RAW)
    assert content_hash_of(USGS_RAW) != content_hash_of(GEOFON_RAW)
    assert len(content_hash_of(USGS_RAW)) == 64
