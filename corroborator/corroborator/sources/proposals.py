"""Parseo de una propuesta ENTRANTE. BORDE (dato no confiable → tipos).

No hace I/O, no sigue URLs, no ejecuta nada. **Ignora los campos desconocidos**:
ahí se esconderían las "instrucciones" incrustadas, e ignorarlas = no obedecerlas.
Exige enteros (rechaza floats y bools) donde el esquema pide enteros: la disciplina
del invariante 2 se aplica también a la entrada.
"""
from __future__ import annotations

import json
from typing import Any, List, Tuple, Union

from corroborator.schemas import (
    PROPOSAL_SCHEMA_VERSION,
    REGION_PROPOSAL_SCHEMA_VERSION,
    EventProposal,
    RegionEventProposal,
    SourceCitation,
)


class ProposalParseError(Exception):
    """La propuesta entrante está malformada o es de un esquema desconocido."""


IncomingProposal = Union[EventProposal, RegionEventProposal]


def _as_int(v: Any, field: str) -> int:
    if isinstance(v, bool) or not isinstance(v, int):   # bool es subclase de int
        raise ProposalParseError(f"campo {field!r} debe ser entero, no {type(v).__name__}")
    return v


def _as_str(v: Any, field: str) -> str:
    if not isinstance(v, str):
        raise ProposalParseError(f"campo {field!r} debe ser str")
    return v


def _as_nonempty_str(v: Any, field: str) -> str:
    """Campo obligatorio NO vacío. Vacío reabriría el agujero del match-solo-por-caja."""
    s = _as_str(v, field)
    if not s:
        raise ProposalParseError(f"campo {field!r} es obligatorio y no puede ir vacío")
    return s


def parse_incoming_proposal(raw: bytes) -> IncomingProposal:
    try:
        doc = json.loads(raw)
    except (ValueError, TypeError) as e:
        raise ProposalParseError(f"JSON inválido: {e}")
    if not isinstance(doc, dict):
        raise ProposalParseError("la propuesta debe ser un objeto JSON")

    # Discriminación por versión: v1 = EventProposal (sismo/UCDP-punto); v2 =
    # RegionEventProposal (corrobora con fuente de tabla, OCHA). Otro valor => desconocido.
    sv = _as_int(doc.get("schema_version"), "schema_version")
    if sv not in (PROPOSAL_SCHEMA_VERSION, REGION_PROPOSAL_SCHEMA_VERSION):
        raise ProposalParseError(f"schema_version desconocido: {sv}")

    zone_raw = doc.get("zone")
    if not isinstance(zone_raw, list) or not zone_raw:
        raise ProposalParseError("zone debe ser una lista no vacía de puntos")
    zone: List[Tuple[int, int]] = []
    for pt in zone_raw:
        if not isinstance(pt, list) or len(pt) != 2:
            raise ProposalParseError("cada punto de zone debe ser [lat, lon]")
        zone.append((_as_int(pt[0], "zone.lat"), _as_int(pt[1], "zone.lon")))

    src_raw = doc.get("sources_cited")
    if not isinstance(src_raw, list) or not src_raw:
        raise ProposalParseError("sources_cited debe ser una lista no vacía")
    sources: List[SourceCitation] = []
    for c in src_raw:
        if not isinstance(c, dict):
            raise ProposalParseError("cada cita debe ser un objeto")
        df = c.get("derives_from", [])
        if not isinstance(df, list) or not all(isinstance(x, str) for x in df):
            raise ProposalParseError("derives_from debe ser lista de str")
        sources.append(SourceCitation(
            source=_as_str(c.get("source"), "source"),
            severity=_as_int(c.get("severity"), "severity"),
            event_time=_as_int(c.get("event_time"), "event_time"),
            content_hash=_as_str(c.get("content_hash"), "content_hash"),
            derives_from=tuple(df),
        ))

    # Campos desconocidos del objeto se IGNORAN deliberadamente (no se obedecen).
    crisis_type = _as_str(doc.get("crisis_type"), "crisis_type")
    threshold_severity = _as_int(doc.get("threshold_severity"), "threshold_severity")
    criteria_version = _as_str(doc.get("criteria_version"), "criteria_version")

    if sv == REGION_PROPOSAL_SCHEMA_VERSION:
        return RegionEventProposal(
            schema_version=sv,
            crisis_type=crisis_type,
            zone=tuple(zone),
            threshold_severity=threshold_severity,
            sources_cited=tuple(sources),
            criteria_version=criteria_version,
            region_code=_as_str(doc.get("region_code"), "region_code"),
            region_table_version=_as_str(doc.get("region_table_version"), "region_table_version"),
            # OBLIGATORIOS: la identidad por-conflicto. Si faltan/van vacíos -> rechazo
            # (si no, un atacante los omite y se cae al match solo-por-caja = el agujero).
            conflict_id=_as_nonempty_str(doc.get("conflict_id"), "conflict_id"),
            subregion=_as_nonempty_str(doc.get("subregion"), "subregion"),
        )
    return EventProposal(
        schema_version=sv,
        crisis_type=crisis_type,
        zone=tuple(zone),
        threshold_severity=threshold_severity,
        sources_cited=tuple(sources),
        criteria_version=criteria_version,
    )
