"""Invariante 5 — la prensa no dispara sola. PLACEHOLDER preparado para v1.

`PressReports` sin señales institucionales => NO hay propuesta. En v0 (terremotos) la
prensa ni siquiera se consume, así que esto se cumple trivialmente; el test cobra
sentido real cuando v1 registre una vertical con `requires_press=True` (conflicto /
hambre). Se deja verde desde ahora para que el invariante no nazca olvidado.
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
