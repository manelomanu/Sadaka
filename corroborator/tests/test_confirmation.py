"""Regla de confirmación pura: tolerancia del predicado, match/reject, ambigüedad."""
from corroborator.config import V0_EARTHQUAKE_CRITERIA as C
from corroborator.confirmation import confirm, events_match
from corroborator.schemas import (
    CONFIRMED,
    EARTHQUAKE,
    EventProposal,
    REJECTED,
    SourceCitation,
)
from corroborator.zone import _km_to_udeg

_T = 1_782_600_000


def _event(lat_udeg, lon_udeg, t=_T, *, version=C.version, ctype=EARTHQUAKE):
    # bbox degenerada: el centro es el propio punto.
    cites = (SourceCitation("USGS", 70, t, "h" * 64, ()),
             SourceCitation("GEOFON", 70, t, "g" * 64, ()))
    return EventProposal(schema_version=1, crisis_type=ctype, zone=((lat_udeg, lon_udeg),),
                         threshold_severity=65, sources_cited=cites, criteria_version=version)


def test_tolerance_twin_matches():
    base = _event(53_704_800, 157_992_800, _T)
    twin = _event(53_704_800 + _km_to_udeg(5), 157_992_800, _T + 40)  # ~5 km / 40 s
    assert events_match(base, twin, C)


def test_tolerance_far_does_not_match():
    base = _event(53_704_800, 157_992_800, _T)
    far = _event(53_704_800 + _km_to_udeg(150), 157_992_800, _T + 90)  # 150 km / 90 s
    assert not events_match(base, far, C)


def test_different_crisis_type_never_matches():
    a = _event(0, 0, _T)
    b = _event(0, 0, _T, ctype="conflict")
    assert not events_match(a, b, C)


def test_confirm_matches_own_event():
    own = [_event(53_704_800, 157_992_800, _T)]
    incoming = _event(53_704_800 + _km_to_udeg(5), 157_992_800, _T + 40)
    r = confirm(incoming, own, C)
    assert r.status == CONFIRMED and r.candidates == 1 and not r.ambiguous
    assert r.matched_point == (53_704_800, 157_992_800)


def test_confirm_rejects_when_no_own_event_matches():
    own = [_event(0, 0, _T)]
    incoming = _event(53_704_800, 157_992_800, _T)  # lejísimos de lo que yo corroboré
    r = confirm(incoming, own, C)
    assert r.status == REJECTED and r.candidates == 0


def test_confirm_rejects_on_criteria_version_mismatch():
    own = [_event(0, 0, _T)]
    incoming = _event(0, 0, _T, version="otra-version")
    assert confirm(incoming, own, C).status == REJECTED


def test_ambiguous_confirms_against_closest():
    # Dos eventos propios separados (~150 km); la entrante casa con AMBOS, más cerca del 1º.
    e1 = _event(0, 0, _T)
    e2 = _event(0, _km_to_udeg(150), _T)
    incoming = _event(0, _km_to_udeg(70), _T)  # 70 km de e1, 80 km de e2
    r = confirm(incoming, [e1, e2], C)
    assert r.status == CONFIRMED and r.candidates == 2 and r.ambiguous
    assert r.matched_point == (0, 0)  # el más cercano (e1)
