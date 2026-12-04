"""Conflicto v0 (UCDP): agregación pura + candidatos para revisión humana.

Verifica el MEOLLO ratificado: agrupar por (conflict_new_id, adm_1), caja = huella
RECIENTE en-ventana, PARTIR por adm_1 en eventos distintos, umbral = suma de muertos,
y "propone pero NO auto-corrobora" (UCDP solo = 1 componente; además exige prensa).
Núcleo puro: sin red, sin reloj.
"""
import pathlib
from dataclasses import replace

from corroborator.config import V0_CONFLICT_CRITERIA as CRITERIA
from corroborator.rules import propose_candidates
from corroborator.sources.ucdp import parse_csv
from corroborator.zone import conflict_aggregate

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_ucdp" / "candidate_sample.csv"
RAW = FIX.read_bytes()
WIDE = (1_790_812_800 - 90 * 86_400, 1_793_404_800 + 90 * 86_400)


def _incidents():
    return parse_csv(RAW, content_hash="h", window_start=WIDE[0], window_end=WIDE[1])


def test_aggregate_groups_by_conflict_and_adm1():
    agg = conflict_aggregate(_incidents(), CRITERIA)
    # 3 grupos (conflicto 309, partido por adm_1): West Kordofan, Wadi Fira, Blue Nile.
    # El grupo de adm_1 vacío desaparece: lo quita el filtro de precisión en el borde.
    keys = {(s.group_id, s.subregion) for s in agg}
    assert ("309", "West Kordofan state") in keys
    assert ("309", "Wadi Fira province") in keys
    assert ("309", "Blue Nile state") in keys
    assert len(agg) == 3
    assert all(s.subregion for s in agg)          # ningún grupo con adm_1 vacío


def test_west_kordofan_is_one_event_with_summed_deaths_and_recent_bbox():
    agg = {s.subregion: s for s in conflict_aggregate(_incidents(), CRITERIA)}
    wk = agg["West Kordofan state"]
    assert wk.severity == 55                      # 42+4+5+4 (el where_prec=5 de 12 muertos cae)
    assert wk.box() == (11_333_330, 27_350_000, 13_101_790, 29_226_030)   # bbox en-ventana
    assert wk.interval() == (1_790_812_800, 1_792_627_200)                 # [min start, max end]
    assert wk.lat_udeg == 12_217_560 and wk.lon_udeg == 28_288_015         # centro (entero)


def test_adm1_split_yields_separate_candidates_not_one_country_box():
    # Umbral bajo: cada adm_1 por encima del piso es un candidato DISTINTO (zona fina).
    low = replace(CRITERIA, min_severity=1)
    cands = propose_candidates(_incidents(), [], low)
    subs = sorted(c.subregion for c in cands)
    assert "West Kordofan state" in subs
    assert "Blue Nile state" in subs
    # Ninguna zona abarca el país entero: cada candidato es una caja de adm_1.
    for c in cands:
        assert c.crisis_type == "conflict"
        assert len(c.zone) == 5


def test_threshold_is_sum_of_deaths_in_window():
    # Con el piso v0 (25), solo West Kordofan (67) supera; los adm_1 flojos caen.
    cands = propose_candidates(_incidents(), [], CRITERIA)
    assert [c.subregion for c in cands] == ["West Kordofan state"]
    assert cands[0].total_severity == 55


def test_proposes_but_does_not_auto_corroborate():
    # UCDP solo => 1 componente independiente => propone, no auto-corrobora (necesita OCHA).
    # El conflicto ya NO exige prensa: OCHA es el 2º componente (chequeo de realidad).
    cands = propose_candidates(_incidents(), [], CRITERIA)
    c = cands[0]
    assert c.independent_components == 1
    assert c.requires_press is False
    assert c.auto_corroborable is False
    assert c.independence_version                 # el grafo versionado entra en el candidato


def test_candidate_is_traceable_to_named_ucdp_conflict():
    c = propose_candidates(_incidents(), [], CRITERIA)[0]
    assert c.conflict_id == "309"                 # id trazable (conflict_new_id)
    assert c.label                                 # nombre humano (conflict_name) no vacío


def test_sustained_conflict_spanning_more_than_window_is_not_dropped():
    # Incidentes del MISMO (conflicto, adm_1) repartidos en 40 días: es un conflicto
    # SOSTENIDO, justo lo que queremos — no debe caer por "span > window_days".
    from corroborator.schemas import CONFLICT, InstitutionalSignal
    day = 86_400
    base = 1_790_000_000
    inc = [
        InstitutionalSignal(source="UCDP", crisis_type=CONFLICT, event_time=base + k * 10 * day,
                            lat_udeg=1_000_000, lon_udeg=2_000_000, severity=20,
                            content_hash="h", time_end=base + k * 10 * day,
                            group_id="900", label="Test war", subregion="Prov X", country="Z")
        for k in range(5)                          # 0,10,20,30,40 días -> span 40d, suma 100
    ]
    cands = propose_candidates(inc, [], CRITERIA)
    assert len(cands) == 1
    assert cands[0].total_severity == 100
    assert (cands[0].window_end - cands[0].window_start) == 40 * day   # ventana definitoria, no filtro


def test_pure_and_stable_under_input_reordering():
    inc = _incidents()
    a = propose_candidates(inc, [], CRITERIA)
    b = propose_candidates(list(reversed(inc)), [], CRITERIA)
    assert a == b                                 # determinista (orden de salida estable)
