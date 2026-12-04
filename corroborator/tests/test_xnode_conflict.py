"""Confirmación cross-node de conflicto (v2): un segundo nodo re-deriva de SUS fuentes.

Un nodo confirma la RegionEventProposal v2 de otro SOLO si su propia re-derivación
independiente (fetch UCDP+OCHA, ventana inyectada) produce un evento de >=2 componentes
que casa por identidad (mismo país + solape de caja UCDP + ventana). Rechazo ESTRICTO si
solo alcanza 1 componente.
"""
import json
import pathlib
from dataclasses import replace

from corroborator.confirmation import confirm_conflict
from corroborator.config import REGION_BBOX_TABLE, REGION_TABLE_VERSION, V0_CONFLICT_CRITERIA as CC
from corroborator.dossier import canonical_bytes
from corroborator.rules import evaluate_conflict
from corroborator.schemas import CONFIRMED, CONFLICT, REJECTED, InstitutionalSignal
from corroborator.sources.node import process_incoming
from corroborator.sources.ocha import content_hash_of as oh, parse_plans
from corroborator.sources.ucdp import content_hash_of as uh, parse_csv

FIX = pathlib.Path(__file__).resolve().parent
UCDP_RAW = (FIX / "fixtures_ucdp" / "candidate_sample.csv").read_bytes()
OCHA_RAW = (FIX / "fixtures_ocha" / "plans_sample.json").read_bytes()
WIN = (1_790_812_800 - 90 * 86_400, 1_793_404_800 + 90 * 86_400)
YEAR = 2026


def _own_signals(ucdp_window=WIN, ocha_year=YEAR):
    return (parse_csv(UCDP_RAW, content_hash=uh(UCDP_RAW),
                      window_start=ucdp_window[0], window_end=ucdp_window[1])
            + parse_plans(OCHA_RAW, content_hash=oh(OCHA_RAW), current_year=ocha_year))


def _a_conflict_proposal_raw():
    props = evaluate_conflict(_own_signals(), CC).proposals
    assert props, "el fixture debe producir al menos una propuesta v2 (Sudán)"
    return canonical_bytes(props[0])


# --- Stubs de fetch (allowlist propio) — devuelven los fixtures con la ventana dada ---
def _ucdp_stub(dataset_file, *, window_start, window_end):
    return parse_csv(UCDP_RAW, content_hash=uh(UCDP_RAW),
                     window_start=window_start, window_end=window_end)


def _ocha_stub(*, current_year):
    return parse_plans(OCHA_RAW, content_hash=oh(OCHA_RAW), current_year=current_year)


def _ocha_empty(*, current_year):
    return []


def _confirm(raw, *, ocha_fetch=_ocha_stub, ucdp_window=WIN, ocha_year=YEAR):
    return process_incoming(
        raw, ucdp_dataset_file="GEDEvent.csv",
        window_start=ucdp_window[0], window_end=ucdp_window[1], current_year=ocha_year,
        ucdp_fetch=_ucdp_stub, ocha_fetch=ocha_fetch)


def test_second_node_with_same_fetch_confirms():
    r = _confirm(_a_conflict_proposal_raw())
    assert r.status == CONFIRMED
    assert r.crisis_type == "conflict"
    assert not r.ambiguous


def test_node_without_ocha_plan_rejects_strict():
    # Ve el conflicto en UCDP pero NO el plan OCHA => 1 componente => no es propuesta propia
    # => rechazo estricto (un CONFIRMED exige reproducir los >=2 componentes).
    r = _confirm(_a_conflict_proposal_raw(), ocha_fetch=_ocha_empty)
    assert r.status == REJECTED


def test_mendacious_zone_does_not_force_confirm():
    d = json.loads(_a_conflict_proposal_raw())
    d["zone"] = [[0, 0]]                       # miente: provincia donde no corroboré nada
    r = _confirm(json.dumps(d).encode())
    assert r.status == REJECTED


def test_mendacious_country_rejected():
    d = json.loads(_a_conflict_proposal_raw())
    d["region_code"] = "YEM"                   # miente el país (mi evento Sudán no casa YEM)
    r = _confirm(json.dumps(d).encode())
    assert r.status == REJECTED


def test_criteria_version_mismatch_rejected():
    d = json.loads(_a_conflict_proposal_raw())
    d["criteria_version"] = "otra-version"
    r = _confirm(json.dumps(d).encode())
    assert r.status == REJECTED


# --- Regresión: el agujero cross-event que cierra este incremento ------------
def _ocha_sdn():
    box = REGION_BBOX_TABLE["SDN"]
    return InstitutionalSignal(
        source="OCHA", crisis_type=CONFLICT, event_time=1_767_225_600,
        lat_udeg=(box[0] + box[2]) // 2, lon_udeg=(box[1] + box[3]) // 2, severity=1,
        content_hash="o", time_end=1_798_761_599, group_id="SDN", subregion="",
        country="SDN", country_iso="SDN", lat_min_udeg=box[0], lon_min_udeg=box[1],
        lat_max_udeg=box[2], lon_max_udeg=box[3], region_code="SDN",
        region_table_version=REGION_TABLE_VERSION,
    )


def test_sibling_conflict_in_same_province_does_not_confirm():
    """EL agujero: un nodo que derivó un conflicto HERMANO (otro conflict_id, misma
    provincia/país/caja) NO debe confirmar la propuesta del conflicto objetivo."""
    ucdp = parse_csv(UCDP_RAW, content_hash=uh(UCDP_RAW),
                     window_start=WIN[0], window_end=WIN[1])
    wk = [s for s in ucdp if s.subregion == "West Kordofan state"]   # conflicto real 309
    assert wk
    # Propuesta OBJETIVO: conflicto 309 en West Kordofan (+ OCHA Sudán).
    target = evaluate_conflict(wk + [_ocha_sdn()], CC).proposals
    assert target and target[0].conflict_id == "309"
    # Nodo que SOLO vio un conflicto HERMANO 777 en la MISMA provincia (misma caja).
    sibling = [replace(s, group_id="777") for s in wk]
    own = evaluate_conflict(sibling + [_ocha_sdn()], CC).proposals
    assert own and own[0].conflict_id == "777"
    # Antes (match por país+caja) confirmaba; ahora la identidad por-conflicto RECHAZA.
    assert confirm_conflict(target[0], own, CC).status == REJECTED
    # Sanity: el conflicto CORRECTO (own = 309) sí confirma.
    assert confirm_conflict(target[0], target, CC).status == CONFIRMED
