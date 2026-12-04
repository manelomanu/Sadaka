"""NÚCLEO PURO del nodo detector. Invariante 1.

Este módulo NO importa red, ni cliente LLM, ni reloj (`time`/`datetime`), ni azar
(`random`). Computa una (o varias) `EventProposal` SOLO desde `InstitutionalSignal`
tipados más los `Criteria`. El principio heredado de Vokter: el modelo narra, las
reglas deciden; aquí no hay modelo, solo reglas.

Regla v0 (terremotos): **≥2 fuentes institucionales INDEPENDIENTES (§2)** por encima
del umbral que son el MISMO hecho físico, dentro de una ventana auto-contenida.
No hay prensa en v0 (ver `zone.CrisisSpec.requires_press`): la corroboración por
prensa (el 2+2 del §3b) es para las verticales con hecho disputado = v1.

"Mismo hecho" lo deciden los predicados enchufables de `zone.py` por tipo de crisis.
La ventana es AUTO-CONTENIDA (lapso entre las citas), no relativa a un reloj: por eso
cualquier nodo reproduce la misma decisión en cualquier momento.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import List, Sequence, Tuple

from .independence import INDEPENDENCE_GRAPH_VERSION, independent_group_count
from .schemas import (
    PROPOSAL_SCHEMA_VERSION,
    REGION_PROPOSAL_SCHEMA_VERSION,
    Criteria,
    EventCandidate,
    EventProposal,
    InstitutionalSignal,
    PressReport,
    RegionEventProposal,
    SourceCitation,
)
from .zone import spec_for

_SECONDS_PER_DAY = 86_400


def _cluster(signals: Sequence[InstitutionalSignal], same_zone, same_window,
             criteria: Criteria) -> List[List[InstitutionalSignal]]:
    """Agrupa señales que son el MISMO hecho físico. Orden estable => determinista."""
    ordered = sorted(signals, key=lambda s: (s.event_time, s.source, s.lat_udeg, s.lon_udeg))
    clusters: List[List[InstitutionalSignal]] = []
    for s in ordered:
        for cl in clusters:
            if any(same_zone(s, m, criteria) and same_window(s, m, criteria) for m in cl):
                cl.append(s)
                break
        else:
            clusters.append([s])
    return clusters


def _bbox_polygon(cluster: Sequence[InstitutionalSignal]) -> Tuple[Tuple[int, int], ...]:
    """Zona publicada v0: caja envolvente (entera) de los epicentros corroborados."""
    lats = [s.lat_udeg for s in cluster]
    lons = [s.lon_udeg for s in cluster]
    mnla, mxla, mnlo, mxlo = min(lats), max(lats), min(lons), max(lons)
    return ((mnla, mnlo), (mnla, mxlo), (mxla, mxlo), (mxla, mnlo), (mnla, mnlo))


def _within_span(ref_times: Sequence[int], window_days: int) -> bool:
    if not ref_times:
        return False
    return (max(ref_times) - min(ref_times)) <= window_days * _SECONDS_PER_DAY


def evaluate(signals: Sequence[InstitutionalSignal],
             press: Sequence[PressReport],
             criteria: Criteria) -> Tuple[EventProposal, ...]:
    # `press` se reserva para las verticales que exijan prensa (v1); en v0 se ignora.
    spec = spec_for(criteria.crisis_type)
    if not spec.point_level:
        raise NotImplementedError(
            "los tipos agregados (conflicto) usan evaluate_conflict, no evaluate")

    # Umbral: solo fuentes institucionales del tipo pedido por encima de la severidad.
    inst = [s for s in signals
            if s.crisis_type == criteria.crisis_type and s.severity >= criteria.min_severity]

    proposals: List[EventProposal] = []
    for cluster in _cluster(inst, spec.same_zone, spec.same_window, criteria):
        cites = tuple(
            SourceCitation(s.source, s.severity, s.event_time, s.content_hash, s.derives_from)
            for s in cluster
        )

        # ≥2 fuentes institucionales INDEPENDIENTES (§2).
        if independent_group_count(cites) < criteria.min_independent_institutional:
            continue

        # Ventana auto-contenida (sin reloj).
        if not _within_span([s.event_time for s in cluster], criteria.window_days):
            continue

        proposals.append(EventProposal(
            schema_version=PROPOSAL_SCHEMA_VERSION,
            crisis_type=criteria.crisis_type,
            zone=_bbox_polygon(cluster),
            threshold_severity=criteria.min_severity,
            sources_cited=tuple(sorted(cites, key=lambda c: c.source)),
            criteria_version=criteria.version,
        ))

    # Orden de salida determinista.
    proposals.sort(key=lambda pr: (pr.zone, tuple(c.source for c in pr.sources_cited)))
    return tuple(proposals)


def _box_polygon(box: Tuple[int, int, int, int]) -> Tuple[Tuple[int, int], ...]:
    """Polígono cerrado (5 puntos) de una caja (min_lat,min_lon,max_lat,max_lon)."""
    mnla, mnlo, mxla, mxlo = box
    return ((mnla, mnlo), (mnla, mxlo), (mxla, mxlo), (mxla, mnlo), (mnla, mnlo))


def _cite(sig: InstitutionalSignal) -> SourceCitation:
    return SourceCitation(sig.source, sig.severity, sig.event_time,
                          sig.content_hash, sig.derives_from)


def _candidate(sig: InstitutionalSignal, cites: Tuple[SourceCitation, ...],
               components: int, start: int, end: int, criteria: Criteria,
               requires_press: bool) -> EventCandidate:
    return EventCandidate(
        crisis_type=criteria.crisis_type,
        zone=_box_polygon(sig.box()),
        window_start=start,
        window_end=end,
        total_severity=sig.severity,
        conflict_id=sig.group_id,
        label=sig.label,
        subregion=sig.subregion,
        country=sig.country,
        sources_cited=cites,
        independent_components=components,
        requires_press=requires_press,
        auto_corroborable=components >= criteria.min_independent_institutional,
        criteria_version=criteria.version,
        independence_version=INDEPENDENCE_GRAPH_VERSION,
        region_code=sig.region_code,
        region_table_version=sig.region_table_version,
    )


@dataclass(frozen=True)
class ConflictFindings:
    """Salida del camino de conflicto: lo auto-corroborado (>=2 componentes) y lo que
    solo PROPONE (1 componente, revisión humana)."""
    proposals: Tuple[RegionEventProposal, ...]   # auto-corroborado: UCDP+OCHA => v2
    candidates: Tuple[EventCandidate, ...]        # UCDP solo o OCHA solo => candidato


def evaluate_conflict(signals: Sequence[InstitutionalSignal],
                      criteria: Criteria) -> ConflictFindings:
    """Corrobora el conflicto por COMPONENTES independientes (UCDP coordenadas + OCHA región).

    Regla de independencia uniforme (§2): >=2 componentes => auto-corrobora. OCHA es un
    chequeo de realidad PER-EVENTO, no un cluster: se une a cada evento de UCDP por separado
    y NUNCA fusiona provincias distintas (preserva la precisión).

    Emparejamiento OCHA = "mismo país, ventana solapada" por IDENTIDAD de país (`country_iso`),
    NO por geometría de cajas: las cajas rectangulares de países vecinos se solapan en la
    frontera, así que el solape geométrico corroboraría falsamente un conflicto de un país
    estable con el plan del vecino (rompiendo el filtro de "sin plan => no auto-corrobora").

    La zona del evento es SIEMPRE la caja de coordenadas (UCDP), no la de región (regla de
    zona-al-corroborar). Puro: sin red, sin reloj.
    """
    spec = spec_for(criteria.crisis_type)
    inst = [s for s in signals if s.crisis_type == criteria.crisis_type]
    aggregated = spec.aggregate(inst, criteria)

    # Coordenadas (UCDP): pasan el umbral de muertos. Región (OCHA): pasan por EXISTENCIA
    # (un plan activo ES la señal; el umbral de muertos no aplica a una caja de país).
    coord = [s for s in aggregated if not s.region_code and s.severity >= criteria.min_severity]
    region = [s for s in aggregated if s.region_code]

    proposals: List[RegionEventProposal] = []
    candidates: List[EventCandidate] = []
    used_region: set = set()

    for c in coord:
        corrob = [r for r in region
                  if c.country_iso and r.country_iso == c.country_iso
                  and spec.same_window(c, r, criteria)]
        cites = (_cite(c),) + tuple(_cite(r) for r in corrob)
        components = independent_group_count(cites)
        start = min([c.interval()[0]] + [r.interval()[0] for r in corrob])
        end = max([c.interval()[1]] + [r.interval()[1] for r in corrob])
        if components >= criteria.min_independent_institutional:
            for r in corrob:
                used_region.add(id(r))
            rc = min(r.region_code for r in corrob)              # corroborante determinista
            rtv = next(r.region_table_version for r in corrob if r.region_code == rc)
            proposals.append(RegionEventProposal(
                schema_version=REGION_PROPOSAL_SCHEMA_VERSION,
                crisis_type=criteria.crisis_type,
                zone=_box_polygon(c.box()),                       # caja de COORDENADAS (fina)
                threshold_severity=criteria.min_severity,
                sources_cited=tuple(sorted(cites, key=lambda z: z.source)),
                criteria_version=criteria.version,
                region_code=rc,
                region_table_version=rtv,
                conflict_id=c.group_id,                           # identidad del conflicto (UCDP)
                subregion=c.subregion,                            # provincia del evento (adm_1)
            ))
        else:
            candidates.append(_candidate(c, cites, components, start, end, criteria,
                                         spec.requires_press))

    # OCHA solo (plan activo en un país sin evento de UCDP) => propone (1 componente).
    for r in region:
        if id(r) not in used_region:
            candidates.append(_candidate(r, (_cite(r),), 1, r.interval()[0], r.interval()[1],
                                         criteria, spec.requires_press))

    proposals.sort(key=lambda p: (p.zone, tuple(z.source for z in p.sources_cited)))
    candidates.sort(key=lambda c: (c.zone, c.subregion, c.sources_cited[0].source))
    return ConflictFindings(tuple(proposals), tuple(candidates))


def propose_candidates(signals: Sequence[InstitutionalSignal],
                       press: Sequence[PressReport],
                       criteria: Criteria) -> Tuple[EventCandidate, ...]:
    """Compat: los CANDIDATOS del camino de conflicto (lo que PROPONE, no lo auto-corroborado).

    `press` queda reservado (invariante 5, v1); en conflicto OCHA sustituye a la prensa como
    corroboración, así que no se consume aquí."""
    return evaluate_conflict(signals, criteria).candidates
