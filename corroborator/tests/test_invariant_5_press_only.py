"""Invariant 5 — press does not trigger alone. PLACEHOLDER ready for v1.

`PressReports` with no institutional signals => NO proposal. In v0 (earthquakes) the
press is not even consumed, so this holds trivially; the test becomes really
meaningful when v1 registers a vertical with `requires_press=True` (conflict /
hunger). It is kept green from now on so the invariant is not born forgotten.
"""
from corroborator.rules import evaluate
from tests import fixtures as fx


def test_press_without_institutional_yields_nothing():
    assert evaluate([], fx.PRESS, fx.CRITERIA) == ()


def test_institutional_below_threshold_yields_nothing():
    weak = fx.USGS.__class__(
        source="USGS", crisis_type=fx.USGS.crisis_type, event_time=fx.USGS.event_time,
        lat_udeg=fx.USGS.lat_udeg, lon_udeg=fx.USGS.lon_udeg,
        severity=fx.CRITERIA.min_severity - 1, content_hash=fx.USGS.content_hash,
    )
    assert evaluate([weak], fx.PRESS, fx.CRITERIA) == ()
