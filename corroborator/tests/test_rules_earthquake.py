"""v0 seismic rules (institutional only) + §2 discriminator (independence).

v0: earthquake = ≥2 independent primaries of the same fact. The press does NOT take
part (it is v1), so it is passed to `evaluate` but ignored: v0 proposals carry no
`press_cited`.
"""
from corroborator.schemas import PROPOSAL_SCHEMA_VERSION
from corroborator.rules import evaluate
from tests import fixtures as fx


def test_two_independent_sources_make_a_proposal():
    props = evaluate([fx.USGS, fx.GEOFON], fx.PRESS, fx.CRITERIA)
    assert len(props) == 1
    p = props[0]
    assert p.schema_version == PROPOSAL_SCHEMA_VERSION
    assert p.crisis_type == fx.EARTHQUAKE
    assert {c.source for c in p.sources_cited} == {"USGS", "GEOFON"}
    assert p.criteria_version == fx.CRITERIA.version
    assert p.threshold_severity == fx.CRITERIA.min_severity
    # The v0 dossier has NO press field.
    assert not hasattr(p, "press_cited")
    # Polygon: 5 points (closed box), all integer.
    assert len(p.zone) == 5
    assert all(isinstance(v, int) for pt in p.zone for v in pt)


def test_proposal_emitted_without_any_press():
    # Key test of the v0 cut: with NO press at all, the earthquake still emits.
    # (If press were still mandatory, Phase B would be born dead.)
    props = evaluate([fx.USGS, fx.GEOFON], [], fx.CRITERIA)
    assert len(props) == 1


def test_aggregator_alone_is_not_independent():
    # USGS + GDACS(recomputes from USGS) => a single independent source => no proposal.
    assert evaluate([fx.USGS, fx.GDACS], fx.PRESS, fx.CRITERIA) == ()


def test_aggregator_does_not_reduce_independence_when_a_real_second_source_exists():
    props = evaluate([fx.USGS, fx.GEOFON, fx.GDACS], fx.PRESS, fx.CRITERIA)
    assert len(props) == 1
    assert {c.source for c in props[0].sources_cited} == {"USGS", "GEOFON", "GDACS"}
