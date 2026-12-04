"""Regla de confirmación — NÚCLEO PURO (sin I/O). Corazón del invariante 4.

Propuesta→Confirmación NO se empareja por igualdad de clave/bucket (el redondeo a
rejilla tiene acantilado de borde: un punto junto a una línea de celda cae en celdas
distintas en dos nodos → fallo silencioso). Se empareja por el **mismo predicado de
proximidad de Fase B** (tolerancia centrada en cada evento, sin bordes):

  mismo crisis_type · ≤ spatial_tol_km (caja entera) · ≤ temporal_tol_s · misma
  versión de criterios (el contrato entre nodos).

Un nodo confirma SOLO si SU propia corroboración independiente tiene un evento que
casa. Una propuesta que mienta en las coordenadas no hace confirmar nada falso: ese
es el guard.
"""
from __future__ import annotations

from typing import List, Sequence, Tuple, Union

from .schemas import (
    CONFIRMATION_SCHEMA_VERSION,
    CONFIRMED,
    REJECTED,
    Confirmation,
    Criteria,
    EventProposal,
    RegionEventProposal,
)
from .zone import boxes_within, intervals_within

AnyProposal = Union[EventProposal, RegionEventProposal]


def representative_box(p: AnyProposal) -> Tuple[int, int, int, int]:
    """Zona del evento como CAJA (min_lat, min_lon, max_lat, max_lon) en µ°.

    FORZADO por el esquema: un expediente serializado solo lleva la zona (las citas
    NO tienen coordenadas). El terremoto da una caja diminuta (caso degenerado); una
    región da una caja grande. El emparejamiento es caja-contra-caja.
    """
    lats = [pt[0] for pt in p.zone]
    lons = [pt[1] for pt in p.zone]
    return (min(lats), min(lons), max(lats), max(lons))


def representative_window(p: AnyProposal) -> Tuple[int, int]:
    """Ventana del evento como INTERVALO [min, max] de los `event_time` citados.
    Terremoto → intervalo casi-punto; crisis de región → intervalo ancho."""
    ts = [c.event_time for c in p.sources_cited]
    return (min(ts), max(ts))


def _box_center(box: Tuple[int, int, int, int]) -> Tuple[int, int]:
    return ((box[0] + box[2]) // 2, (box[1] + box[3]) // 2)


def events_match(a: EventProposal, b: EventProposal, criteria: Criteria) -> bool:
    if a.crisis_type != b.crisis_type:
        return False
    return (boxes_within(representative_box(a), representative_box(b), criteria.spatial_tol_km)
            and intervals_within(representative_window(a), representative_window(b),
                                 criteria.temporal_tol_s))


def _sq_dist(pa: Tuple[int, int], pb: Tuple[int, int]) -> int:
    return (pa[0] - pb[0]) ** 2 + (pa[1] - pb[1]) ** 2


def _rejected(incoming: EventProposal, criteria: Criteria, candidates: int) -> Confirmation:
    return Confirmation(
        schema_version=CONFIRMATION_SCHEMA_VERSION,
        status=REJECTED,
        crisis_type=incoming.crisis_type,
        criteria_version=criteria.version,
        matched_point=None,
        matched_origin_time=None,
        ambiguous=False,
        candidates=candidates,
    )


def confirm(incoming: EventProposal, own_events: Sequence[EventProposal],
            criteria: Criteria) -> Confirmation:
    """Confirma la propuesta entrante SOLO si MI corroboración independiente
    (`own_events`) tiene un evento que casa. Si no, rechaza."""
    # Contrato entre nodos: misma versión de criterios.
    if incoming.criteria_version != criteria.version:
        return _rejected(incoming, criteria, candidates=0)

    matches: List[EventProposal] = [e for e in own_events if events_match(incoming, e, criteria)]
    if not matches:
        return _rejected(incoming, criteria, candidates=0)

    pin = _box_center(representative_box(incoming))
    tin = representative_window(incoming)[0]
    # Ambigüedad: confirma contra el MÁS CERCANO en (espacio, luego tiempo); desempate
    # estable por el centro. Se registra `ambiguous`, no se peta.
    best = min(matches, key=lambda e: (
        _sq_dist(pin, _box_center(representative_box(e))),
        abs(tin - representative_window(e)[0]),
        _box_center(representative_box(e)),
    ))
    return Confirmation(
        schema_version=CONFIRMATION_SCHEMA_VERSION,
        status=CONFIRMED,
        crisis_type=incoming.crisis_type,
        criteria_version=criteria.version,
        matched_point=_box_center(representative_box(best)),
        matched_origin_time=representative_window(best)[0],
        ambiguous=len(matches) > 1,
        candidates=len(matches),
    )


def confirm_conflict(incoming: RegionEventProposal,
                     own_events: Sequence[RegionEventProposal],
                     criteria: Criteria) -> Confirmation:
    """Confirma una propuesta v2 de conflicto SOLO si MI re-derivación independiente
    (`own_events`, de evaluate_conflict sobre mi fetch UCDP+OCHA) tiene un evento que casa.

    IDENTIDAD POR-CONFLICTO (NO igualdad de bytes, NO solo zona):
      mismo (`conflict_id`, `subregion`) EXACTO  ∧  solape de la caja de coordenadas (UCDP)
      ∧  solape de ventana  ∧  misma versión de criterios.

    `(conflict_id, subregion)` exacto fija QUÉ conflicto concreto es → un `conflict_id`
    distinto (conflicto hermano en la misma provincia) NO casa; `conflict_id` vacío tampoco
    (los propios siempre lo tienen). La caja queda como CONSISTENCIA: un `conflict_id` real
    colgado de una zona fabricada no casa porque la caja re-derivada del conflicto real no
    solapa esa zona. RECHAZO ESTRICTO: `own_events` solo contiene propuestas (>=2
    componentes), así que un nodo que solo vio UCDP (1 componente) no tiene propuesta que
    case — un CONFIRMED significa "reproduje independientemente ESTE conflicto con >=2
    componentes" (lo que cuenta el k-de-n).
    """
    if incoming.criteria_version != criteria.version:          # contrato entre nodos
        return _rejected(incoming, criteria, candidates=0)

    box_in = representative_box(incoming)
    win_in = representative_window(incoming)
    matches: List[RegionEventProposal] = [
        e for e in own_events
        if e.conflict_id == incoming.conflict_id                       # IDENTIDAD exacta
        and e.subregion == incoming.subregion
        and e.region_code == incoming.region_code                      # consistencia de país
        and boxes_within(box_in, representative_box(e), criteria.spatial_tol_km)  # consistencia zona
        and intervals_within(win_in, representative_window(e), criteria.temporal_tol_s)
    ]
    if not matches:
        return _rejected(incoming, criteria, candidates=0)

    pin = _box_center(box_in)
    tin = win_in[0]
    best = min(matches, key=lambda e: (
        _sq_dist(pin, _box_center(representative_box(e))),
        abs(tin - representative_window(e)[0]),
        _box_center(representative_box(e)),
    ))
    return Confirmation(
        schema_version=CONFIRMATION_SCHEMA_VERSION,
        status=CONFIRMED,
        crisis_type=incoming.crisis_type,
        criteria_version=criteria.version,
        matched_point=_box_center(representative_box(best)),
        matched_origin_time=representative_window(best)[0],
        ambiguous=len(matches) > 1,
        candidates=len(matches),
    )
