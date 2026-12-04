"""Parseo del adaptador FDSNWS 'text' sobre fixtures REALES (capturados 29-11-2026).

Ejercita el parseo offline (sin red): tipos, cuantización entera y el hash del día.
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
            # todo entero, nada de floats
            assert isinstance(s.event_time, int) and s.event_time > 0
            assert isinstance(s.lat_udeg, int) and isinstance(s.lon_udeg, int)
            assert isinstance(s.severity, int) and s.severity >= 65  # el fixture es >=M6.5


def test_quantization_of_the_kamchatka_event():
    # Mismo hecho físico visto por las dos fuentes (primera línea de cada fixture).
    usgs = parse_text(USGS_RAW, source="USGS", content_hash="x")[0]
    geofon = parse_text(GEOFON_RAW, source="GEOFON", content_hash="x")[0]
    # USGS 53.7048 / 157.9928 / M6.7 ; GEOFON 53.743 / 157.978 / M6.66
    assert (usgs.lat_udeg, usgs.lon_udeg, usgs.severity) == (53_704_800, 157_992_800, 67)
    assert (geofon.lat_udeg, geofon.lon_udeg, geofon.severity) == (53_743_000, 157_978_000, 67)


def test_content_hash_is_deterministic():
    assert content_hash_of(USGS_RAW) == content_hash_of(USGS_RAW)
    assert content_hash_of(USGS_RAW) != content_hash_of(GEOFON_RAW)
    assert len(content_hash_of(USGS_RAW)) == 64
