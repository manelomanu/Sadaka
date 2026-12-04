"""Parseo del adaptador UCDP Candidate sobre un fixture REAL (Sudán, conflicto 309).

Ejercita el borde offline (sin red): tipos, cuantización entera, filtro in-window,
y las claves de agrupación (conflict_new_id -> group_id, adm_1 -> subregion).
"""
import pathlib

from corroborator.schemas import CONFLICT, InstitutionalSignal
from corroborator.sources.ucdp import content_hash_of, parse_csv

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_ucdp" / "candidate_sample.csv"
RAW = FIX.read_bytes()

# Octubre 2026 completo (epoch UTC).
OCT_START = 1_790_812_800   # 2026-10-01
OCT_END = 1_793_404_800     # 2026-10-31
WIDE = (OCT_START - 90 * 86_400, OCT_END + 90 * 86_400)


def _parse(window):
    return parse_csv(RAW, content_hash="x", window_start=window[0], window_end=window[1])


def test_parses_incidents_as_typed_point_signals():
    sigs = _parse(WIDE)
    # 8 filas, pero el filtro de precisión descarta 2: un where_prec=5 y un where_prec=6
    # (este último además con adm_1 vacío). Quedan 6.
    assert len(sigs) == 6
    for s in sigs:
        assert isinstance(s, InstitutionalSignal)
        assert s.source == "UCDP"
        assert s.crisis_type == CONFLICT
        assert s.derives_from == ()
        assert s.group_id == "309"           # conflicto Sudán
        assert s.subregion                   # adm_1 nunca vacío tras el filtro
        # todo entero, nada de floats
        assert all(isinstance(v, int) for v in (s.event_time, s.lat_udeg, s.lon_udeg,
                                                s.severity, s.time_end))
        assert s.severity >= 0


def test_precision_filter_drops_coarse_and_empty_adm1():
    # El incidente where_prec=5 (best=12) y el where_prec=6 con adm_1 vacío NO deben estar.
    sigs = _parse(WIDE)
    assert 12 not in [s.severity for s in sigs]     # el where_prec=5 de West Kordofan cayó
    assert all(s.subregion for s in sigs)           # ningún adm_1 vacío (where_prec=6) sobrevive


def test_quantization_and_grouping_keys():
    s = next(s for s in _parse(WIDE) if s.severity == 42)   # 1er incidente West Kordofan
    assert (s.lat_udeg, s.lon_udeg) == (13_101_790, 29_226_030)
    assert s.subregion == "West Kordofan state"
    assert s.country == "Sudan"
    assert s.event_time == OCT_START         # date_start 2026-10-01
    assert s.time_end == 1_792_627_200        # date_end 2026-10-22


def test_in_window_filter_drops_out_of_range():
    # Ventana estrecha: solo los incidentes con date_start el 2026-10-08/09.
    narrow = (1_791_417_600, 1_791_590_400)  # 2026-10-08 .. 2026-10-10
    sigs = _parse(narrow)
    assert sigs                               # hay incidentes esos días
    for s in sigs:
        assert narrow[0] <= s.event_time <= narrow[1]
    assert len(sigs) < 8                       # pero no todos


def test_content_hash_deterministic():
    assert content_hash_of(RAW) == content_hash_of(RAW)
    assert len(content_hash_of(RAW)) == 64
