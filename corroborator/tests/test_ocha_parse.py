"""Parseo del adaptador OCHA HPC sobre un fixture REAL (planes 2026, hermético, sin red).

Ejercita: filtro de publicado/año, filtro por tabla (solo países objetivo), la caja de
país desde la tabla, severidad binaria (=1) y la ventana del año activo.
"""
import pathlib

from corroborator.config import REGION_BBOX_TABLE, REGION_TABLE_VERSION
from corroborator.schemas import CONFLICT, InstitutionalSignal
from corroborator.sources.ocha import content_hash_of, parse_plans

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_ocha" / "plans_sample.json"
RAW = FIX.read_bytes()


def test_active_target_country_plans_become_country_signals():
    sigs = parse_plans(RAW, content_hash="h", current_year=2026)
    # SDN, AFG, COD (publicados, 2026, en la tabla). Se filtran: no-publicado, 2019, y UKR
    # (no está en la tabla mínima).
    assert {s.region_code for s in sigs} == {"SDN", "AFG", "COD"}
    for s in sigs:
        assert isinstance(s, InstitutionalSignal)
        assert s.source == "OCHA"
        assert s.crisis_type == CONFLICT
        assert s.severity == 1                      # umbral binario: existe plan activo
        assert s.subregion == ""                    # OCHA es nivel país (sin provincia)
        assert s.region_table_version == REGION_TABLE_VERSION
        assert s.box() == REGION_BBOX_TABLE[s.region_code]   # caja de país desde la tabla
        assert s.event_time < s.time_end            # ventana del año activo


def test_year_filter_selects_only_matching_year():
    # 2019: solo el plan viejo de Yemen (publicado, 2019). Yemen está en la tabla.
    sigs = parse_plans(RAW, content_hash="h", current_year=2019)
    assert {s.region_code for s in sigs} == {"YEM"}


def test_non_table_country_is_dropped():
    sigs = parse_plans(RAW, content_hash="h", current_year=2026)
    assert "UKR" not in {s.region_code for s in sigs}   # Ucrania no está en la tabla mínima


def test_content_hash_deterministic():
    assert content_hash_of(RAW) == content_hash_of(RAW)
    assert len(content_hash_of(RAW)) == 64
