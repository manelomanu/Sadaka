"""Especificación enchufable por tipo de crisis: predicados + si exige prensa.

Condición de diseño dura (../DESIGN.md): añadir una vertical nueva (conflicto,
hambre) NO debe requerir reescribir el núcleo; solo registrar aquí su `CrisisSpec`.

El requisito de prensa es **por tipo de crisis, no global** (resuelve el choque con
§3b): un terremoto no es un hecho en disputa — USGS + GEOFON de acuerdo YA es el
evento, y exigir prensa no añade nada. La corroboración por prensa (el 2+2 del §3b)
existe para crisis donde el hecho se niega o se silencia (conflicto, hambre) = v1.

Todo es aritmética ENTERA: la decisión de agrupación es idéntica entre nodos
(protege el invariante 2 y la re-evaluación), no solo los bytes del expediente.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Dict, List, Protocol, Sequence

from .schemas import Criteria, InstitutionalSignal, CONFLICT, EARTHQUAKE


def _km_to_udeg(km: int) -> int:
    """km -> micro-grados (aprox: 1 grado de latitud ~ 111 km). Entero."""
    return km * 1_000_000 // 111


class ZonePredicate(Protocol):
    def __call__(self, a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool: ...


class TimePredicate(Protocol):
    def __call__(self, a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool: ...


# --- Primitivas universales de emparejamiento (zona + ventana) --------------
# Zona = CAJA (min_lat, min_lon, max_lat, max_lon) en µ° enteros.
# Ventana = INTERVALO (inicio, fin) en segundos epoch enteros.
# Todo ENTERO y determinista entre nodos: sin floats, sin polígonos, sin geocoding.
# El terremoto es el caso DEGENERADO (caja-punto, intervalo-punto).
#   Box      = (min_lat, min_lon, max_lat, max_lon)  en µ° enteros
#   Interval = (inicio, fin)                          en segundos epoch enteros


def boxes_within(a, b, km_tol: int) -> bool:
    """¿Se solapan las cajas inflando el HUECO por la tolerancia (gap por-eje ≤ tol)?

    La tolerancia se aplica UNA vez al hueco (equivale a inflar una caja por `tol` y
    testear solape), NO a cada caja: así las cajas-punto dan |Δlat|≤t ∧ |Δlon|≤t, que
    es EXACTAMENTE el emparejamiento sísmico de hoy. Para cajas grandes = solape de
    regiones con holgura.
    """
    t = _km_to_udeg(km_tol)
    amnla, amnlo, amxla, amxlo = a
    bmnla, bmnlo, bmxla, bmxlo = b
    lat_ok = (amnla - t <= bmxla) and (bmnla - t <= amxla)
    lon_ok = (amnlo - t <= bmxlo) and (bmnlo - t <= amxlo)
    return lat_ok and lon_ok


def intervals_within(a, b, s_tol: int) -> bool:
    """Solape de intervalos [inicio, fin] inflando el hueco por `s_tol`."""
    return (a[0] - s_tol <= b[1]) and (b[0] - s_tol <= a[1])


# Envoltorios degenerados (punto): el clustering de Fase B sigue IDÉNTICO.
def within_zone_points(lat_a: int, lon_a: int, lat_b: int, lon_b: int,
                       spatial_tol_km: int) -> bool:
    return boxes_within((lat_a, lon_a, lat_a, lon_a),
                        (lat_b, lon_b, lat_b, lon_b), spatial_tol_km)


def within_origin_window(t_a: int, t_b: int, temporal_tol_s: int) -> bool:
    return intervals_within((t_a, t_a), (t_b, t_b), temporal_tol_s)


def earthquake_same_zone(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return within_zone_points(a.lat_udeg, a.lon_udeg, b.lat_udeg, b.lon_udeg, c.spatial_tol_km)


def earthquake_same_window(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return within_origin_window(a.event_time, b.event_time, c.temporal_tol_s)


# --- Conflicto: predicados sobre CAJA+INTERVALO (no degenerados) -------------
# Mismo código universal que el sismo: solo cambian las entradas (caja/intervalo en
# vez de punto) y las tolerancias por-tipo. El sismo NO se toca.

def conflict_same_zone(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return boxes_within(a.box(), b.box(), c.spatial_tol_km)


def conflict_same_window(a: InstitutionalSignal, b: InstitutionalSignal, c: Criteria) -> bool:
    return intervals_within(a.interval(), b.interval(), c.temporal_tol_s)


# --- Agregación enchufable por tipo -----------------------------------------
# Un `AggregateFn` pliega señales CRUDAS (incidentes punto) en señales de evento
# (caja+intervalo). Vive en el NÚCLEO PURO (invariante 1: "agregación y umbral son
# regla pura"); el borde solo cuantiza. El default es identidad (el sismo ya es
# nivel-evento: cada seísmo es su propia señal, no se agrega).

AggregateFn = Callable[[Sequence[InstitutionalSignal], Criteria], List[InstitutionalSignal]]


def _identity_aggregate(signals: Sequence[InstitutionalSignal], c: Criteria) -> List[InstitutionalSignal]:
    return list(signals)


def conflict_aggregate(signals: Sequence[InstitutionalSignal], c: Criteria) -> List[InstitutionalSignal]:
    """Pliega incidentes de UCDP en eventos de conflicto, DETERMINISTA y puro.

    Clave de agrupación = (source, group_id=conflict_new_id, subregion=adm_1): la propia
    fuente decide qué es "un conflicto" (sin radio arbitrario), y se PARTE por adm_1 para
    que la zona sea fina (quien está "en la zona" cobra; una caja-país dejaría cobrar a
    cualquiera del país). La caja es la huella RECIENTE: sale solo de los incidentes que
    el borde ya filtró a la ventana. `severity` = suma de muertos `best`. Se agrupa por
    fuente para NO sumar entre fuentes distintas (la corroboración cruzada UCDP+OCHA es
    otro paso, el incremento siguiente).

    Residual declarado: si un adm_1 es enorme, la caja hereda ese tamaño (UCDP no da nada
    más fino de forma propia; afinar más necesitaría la tabla región->bbox, que es de OCHA).
    """
    groups: Dict[tuple, List[InstitutionalSignal]] = {}
    for s in signals:
        groups.setdefault((s.source, s.group_id, s.subregion), []).append(s)

    out: List[InstitutionalSignal] = []
    for key in sorted(groups):
        members = groups[key]
        source, group_id, subregion = key
        # Caja = UNIÓN de las cajas de los miembros (`.box()`): para incidentes UCDP es
        # punto -> bbox de puntos (igual que antes); para una señal OCHA ya traída con su
        # caja de país (de la tabla), PRESERVA esa caja en vez de recomputarla de un centroide.
        boxes = [m.box() for m in members]
        lat_min = min(b[0] for b in boxes)
        lon_min = min(b[1] for b in boxes)
        lat_max = max(b[2] for b in boxes)
        lon_max = max(b[3] for b in boxes)
        t_start = min(m.interval()[0] for m in members)
        t_end = max(m.interval()[1] for m in members)
        out.append(InstitutionalSignal(
            source=source,
            crisis_type=members[0].crisis_type,
            event_time=t_start,
            lat_udeg=(lat_min + lat_max) // 2,       # punto repr. = centro de caja (entero)
            lon_udeg=(lon_min + lon_max) // 2,
            severity=sum(m.severity for m in members),   # UCDP: suma de muertos; OCHA: nº de planes
            content_hash=members[0].content_hash,         # mismo fichero => mismo hash
            derives_from=members[0].derives_from,
            time_end=t_end,
            group_id=group_id,
            label=members[0].label,
            subregion=subregion,
            country=members[0].country,
            country_iso=members[0].country_iso,
            lat_min_udeg=lat_min, lon_min_udeg=lon_min,
            lat_max_udeg=lat_max, lon_max_udeg=lon_max,
            region_code=members[0].region_code,
            region_table_version=members[0].region_table_version,
        ))
    return out


@dataclass(frozen=True)
class CrisisSpec:
    same_zone: ZonePredicate
    same_window: TimePredicate
    requires_press: bool   # §3b: hecho disputado exige prensa (invariante 5). Conflicto: False
                           # desde OCHA — OCHA es el 2º componente institucional que hace de
                           # chequeo independiente de realidad, el papel que iba a hacer la prensa.
    aggregate: AggregateFn = _identity_aggregate   # pliega incidentes->evento (identidad = sismo)
    point_level: bool = True   # True = nivel-evento (sismo); False = agregado (conflicto)


# Registro enchufable por tipo de crisis.
REGISTRY: Dict[str, CrisisSpec] = {
    EARTHQUAKE: CrisisSpec(earthquake_same_zone, earthquake_same_window, requires_press=False),
    # Conflicto: caja+intervalo, agrega incidentes de UCDP; NO exige prensa — OCHA (plan
    # humanitario activo) es el 2º componente independiente. UCDP solo = 1 componente =>
    # propone; UCDP+OCHA = 2 componentes => auto-corrobora (EventProposal v2 de región).
    CONFLICT: CrisisSpec(conflict_same_zone, conflict_same_window,
                         requires_press=False, aggregate=conflict_aggregate, point_level=False),
}


def spec_for(crisis_type: str) -> CrisisSpec:
    try:
        return REGISTRY[crisis_type]
    except KeyError:
        raise ValueError(f"sin especificación para el tipo de crisis: {crisis_type!r}")
