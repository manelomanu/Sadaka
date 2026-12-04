"""Corroboración UCDP + OCHA (el corazón del incremento OCHA).

Verifica: 2 componentes (UCDP+OCHA) auto-corrobora -> RegionEventProposal v2; la zona de
pago es la caja FINA de UCDP (no la de país de OCHA); OCHA no fusiona provincias; UCDP en
país sin plan se queda en candidato; OCHA solo propone (candidato de país). Núcleo puro.
"""
import pathlib
from dataclasses import replace

from corroborator.config import (
    REGION_BBOX_TABLE,
    REGION_TABLE_VERSION,
    V0_CONFLICT_CRITERIA as CRITERIA,
)
from corroborator.rules import evaluate_conflict, propose_candidates
from corroborator.schemas import (
    CONFLICT,
    REGION_PROPOSAL_SCHEMA_VERSION,
    InstitutionalSignal,
    RegionEventProposal,
)
from corroborator.sources.ucdp import parse_csv, content_hash_of

UCDP_FIX = pathlib.Path(__file__).resolve().parent / "fixtures_ucdp" / "candidate_sample.csv"
UCDP_RAW = UCDP_FIX.read_bytes()
WIDE = (1_790_812_800 - 90 * 86_400, 1_793_404_800 + 90 * 86_400)

# Ventana del plan OCHA 2026 (ene–dic); cubre los incidentes UCDP de octubre 2026.
Y2026_START, Y2026_END = 1_767_225_600, 1_798_761_599


def _ucdp():
    return parse_csv(UCDP_RAW, content_hash=content_hash_of(UCDP_RAW),
                     window_start=WIDE[0], window_end=WIDE[1])


def _ocha(iso3: str):
    box = REGION_BBOX_TABLE[iso3]
    la = (box[0] + box[2]) // 2
    lo = (box[1] + box[3]) // 2
    return InstitutionalSignal(
        source="OCHA", crisis_type=CONFLICT, event_time=Y2026_START,
        lat_udeg=la, lon_udeg=lo, severity=1, content_hash="o", time_end=Y2026_END,
        group_id=iso3, subregion="", country=iso3, country_iso=iso3,
        lat_min_udeg=box[0], lon_min_udeg=box[1], lat_max_udeg=box[2], lon_max_udeg=box[3],
        region_code=iso3, region_table_version=REGION_TABLE_VERSION,
    )


def test_ucdp_plus_ocha_auto_corroborates_into_v2_region_proposal():
    out = evaluate_conflict(_ucdp() + [_ocha("SDN")], CRITERIA)
    assert len(out.proposals) == 1                 # West Kordofan (>=25) corroborada por OCHA Sudán
    p = out.proposals[0]
    assert isinstance(p, RegionEventProposal)
    assert p.schema_version == REGION_PROPOSAL_SCHEMA_VERSION      # v2
    assert p.region_code == "SDN"
    assert p.region_table_version == REGION_TABLE_VERSION
    assert {c.source for c in p.sources_cited} == {"UCDP", "OCHA"}  # 2 componentes


def test_pay_zone_is_ucdp_fine_box_not_ocha_country_box():
    p = evaluate_conflict(_ucdp() + [_ocha("SDN")], CRITERIA).proposals[0]
    # La zona publicada es la caja fina de West Kordofan, NO la caja de país de Sudán.
    assert p.zone == ((11_333_330, 27_350_000), (11_333_330, 29_226_030),
                      (13_101_790, 29_226_030), (13_101_790, 27_350_000),
                      (11_333_330, 27_350_000))
    la0, lo0 = p.zone[0]
    assert REGION_BBOX_TABLE["SDN"][0] < la0        # estrictamente dentro del país (más fina)


def test_ocha_does_not_merge_distinct_provinces():
    # Umbral bajo: las provincias SUDANESAS (West Kordofan, Blue Nile) se corroboran cada
    # una con el MISMO plan OCHA => propuestas con zonas DISTINTAS, no una caja-país fusionada.
    low = replace(CRITERIA, min_severity=1)
    out = evaluate_conflict(_ucdp() + [_ocha("SDN")], low)
    zones = {p.zone for p in out.proposals}
    assert len(out.proposals) == len(zones) >= 2    # sin fusión: una por provincia
    assert all(p.region_code == "SDN" for p in out.proposals)


def test_cross_border_incident_not_corroborated_by_neighbors_plan():
    # El conflicto 309 (Sudán) tiene un incidente en Wadi Fira, CHAD. Por IDENTIDAD de país
    # (no geometría), el plan de Sudán NO lo corrobora aunque la caja de Sudán lo contenga.
    low = replace(CRITERIA, min_severity=1)
    out = evaluate_conflict(_ucdp() + [_ocha("SDN")], low)
    assert "Wadi Fira province" not in {p.region_code for p in out.proposals}  # no es propuesta
    chad = [c for c in out.candidates if c.subregion == "Wadi Fira province"]
    assert len(chad) == 1 and chad[0].independent_components == 1   # queda candidato, sin OCHA


def test_ucdp_without_active_plan_stays_candidate():
    # Sin señal de OCHA => 1 componente => NO auto-corrobora; queda como candidato.
    out = evaluate_conflict(_ucdp(), CRITERIA)
    assert out.proposals == ()
    assert out.candidates
    assert all(c.independent_components == 1 and not c.auto_corroborable
               for c in out.candidates)


def test_ocha_alone_proposes_country_candidate():
    # Plan OCHA en un país sin evento de UCDP => candidato de país (1 componente, caja gruesa).
    out = evaluate_conflict([_ocha("YEM")], CRITERIA)
    assert out.proposals == ()
    assert len(out.candidates) == 1
    c = out.candidates[0]
    assert c.region_code == "YEM"
    assert c.independent_components == 1
    assert c.zone[2] == (REGION_BBOX_TABLE["YEM"][2], REGION_BBOX_TABLE["YEM"][3])  # caja país


def test_ucdp_in_country_with_plan_elsewhere_not_corroborated():
    # UCDP en Sudán pero el único plan OCHA es de Yemen => no solapan => sin propuesta.
    out = evaluate_conflict(_ucdp() + [_ocha("YEM")], CRITERIA)
    assert out.proposals == ()
    assert out.candidates                          # UCDP Sudán queda como candidato


def test_propose_candidates_wrapper_returns_only_candidates():
    # Compat: el wrapper sigue devolviendo candidatos (no auto-corroborados).
    cands = propose_candidates(_ucdp(), [], CRITERIA)
    assert cands and all(c.independent_components == 1 for c in cands)
