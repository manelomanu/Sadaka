"""Reglas sísmicas v0 (solo institucional) + discriminador §2 (independencia).

v0: terremoto = ≥2 primarias independientes del mismo hecho. La prensa NO interviene
(es v1), así que se pasa a `evaluate` pero se ignora: las propuestas v0 no llevan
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
    # El expediente v0 NO tiene campo de prensa.
    assert not hasattr(p, "press_cited")
    # Polígono: 5 puntos (caja cerrada), todo entero.
    assert len(p.zone) == 5
    assert all(isinstance(v, int) for pt in p.zone for v in pt)


def test_proposal_emitted_without_any_press():
    # Prueba clave del corte v0: sin NINGUNA prensa, el terremoto igualmente emite.
    # (Si la prensa siguiera siendo obligatoria, Fase B nacería muerta.)
    props = evaluate([fx.USGS, fx.GEOFON], [], fx.CRITERIA)
    assert len(props) == 1


def test_aggregator_alone_is_not_independent():
    # USGS + GDACS(recomputa de USGS) => una sola fuente independiente => sin propuesta.
    assert evaluate([fx.USGS, fx.GDACS], fx.PRESS, fx.CRITERIA) == ()


def test_aggregator_does_not_reduce_independence_when_a_real_second_source_exists():
    props = evaluate([fx.USGS, fx.GEOFON, fx.GDACS], fx.PRESS, fx.CRITERIA)
    assert len(props) == 1
    assert {c.source for c in props[0].sources_cited} == {"USGS", "GEOFON", "GDACS"}
