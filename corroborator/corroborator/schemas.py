"""Esquemas tipados del nodo detector (Fase A).

Invariante 2: nada de lo que entra en el expediente firmado es flotante. Las
coordenadas van en **micro-grados enteros** y la severidad (p. ej. magnitud) va
cuantizada a entero. Se cuantiza EN EL BORDE (aquí), para que `rules.py` y
`dossier.py` no toquen nunca un float por construcción.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

# Tipos de crisis. El núcleo es agnóstico; esto es solo el registro de nombres.
EARTHQUAKE = "earthquake"
CONFLICT = "conflict"   # v1
FAMINE = "famine"       # v1


@dataclass(frozen=True)
class InstitutionalSignal:
    """Señal de una fuente institucional (USGS, GEOFON; conflicto: UCDP).

    Dos formas, UNA estructura:
      - PUNTO (sismo, incidente suelto de UCDP): `lat_udeg`/`lon_udeg`/`event_time`.
      - CAJA+INTERVALO (evento de conflicto agregado): se rellenan los `*_min/max_udeg`
        y `time_end`. El sismo es el caso DEGENERADO (caja-punto, intervalo-punto):
        `box()` e `interval()` devuelven el punto cuando los campos de caja son None,
        así los predicados `conflict_*` y el emparejamiento son el MISMO código.

    Los campos nuevos son ADITIVOS con default: el sismo construye exactamente igual
    que antes (invariante 1/2 intactos) y nunca entra un float (cuantización en el borde).
    """

    source: str              # id de la fuente, p. ej. "USGS"
    crisis_type: str
    event_time: int          # origin time (sismo) / date_start (incidente UCDP), Unix s
    lat_udeg: int            # latitud en micro-grados (punto repr.: centro de caja si agregado)
    lon_udeg: int            # longitud en micro-grados
    severity: int            # nivel publicado (sismos: magnitud x10; conflicto: muertos `best`)
    content_hash: str        # sha256 hex del contenido leído ese día (sellado, §3b)
    derives_from: Tuple[str, ...] = ()   # §2: fuentes cuyo PRODUCTO recomputa/republica
    # --- Conflicto (agregación): caja+intervalo + claves de agrupación (UCDP) ---
    time_end: Optional[int] = None       # fin del intervalo; None => punto (= event_time)
    group_id: str = ""                   # clave de "un conflicto" de la propia fuente (UCDP conflict_new_id)
    label: str = ""                      # nombre humano del conflicto (UCDP conflict_name)
    subregion: str = ""                  # división administrativa de la fuente (UCDP adm_1)
    country: str = ""                    # nombre de país (contexto humano)
    country_iso: str = ""                # ISO3 del país: clave de corroboración OCHA ("mismo país")
    lat_min_udeg: Optional[int] = None   # caja envolvente; None => punto
    lon_min_udeg: Optional[int] = None
    lat_max_udeg: Optional[int] = None
    lon_max_udeg: Optional[int] = None
    # --- Región (OCHA): la caja viene de la TABLA, no de coordenadas propias ---
    region_code: str = ""                # código admin de la tabla (ISO3); "" = señal de coordenadas
    region_table_version: str = ""       # versión de la tabla código->bbox usada (contrato)

    def box(self) -> Tuple[int, int, int, int]:
        """(min_lat, min_lon, max_lat, max_lon) µ°. Caja-punto si no se agregó."""
        if self.lat_min_udeg is None:
            return (self.lat_udeg, self.lon_udeg, self.lat_udeg, self.lon_udeg)
        return (self.lat_min_udeg, self.lon_min_udeg, self.lat_max_udeg, self.lon_max_udeg)

    def interval(self) -> Tuple[int, int]:
        """(inicio, fin) epoch s. Intervalo-punto si no se agregó."""
        return (self.event_time, self.event_time if self.time_end is None else self.time_end)


@dataclass(frozen=True)
class PressReport:
    """Confirmación por prensa. Nunca dispara sola (invariante 5)."""

    source: str
    region: str              # región del mundo (se exigen >=2 distintas)
    crisis_type: str
    lat_udeg: int
    lon_udeg: int
    content_hash: str
    published_at: int        # Unix s


@dataclass(frozen=True)
class Criteria:
    """Criterios públicos versionados (la 'versión de los criterios' del §3b).

    Son entrada TIPADA del motor: mantienen `rules.py` puro y versionan la regla.
    """

    version: str
    crisis_type: str
    min_severity: int                        # umbral: severidad mínima exigida
    min_independent_institutional: int = 2   # el primer "2" de 2+2
    min_press_regions: int = 2               # el segundo "2" de 2+2
    window_days: int = 30                    # ventana auto-contenida de las citas
    spatial_tol_km: int = 100                # tolerancia espacial por-tipo (inflar-y-solapar)
    temporal_tol_s: int = 60                 # tolerancia temporal por-tipo


@dataclass(frozen=True)
class SourceCitation:
    """Cita institucional dentro del expediente (auto-verificable)."""

    source: str
    severity: int
    event_time: int
    content_hash: str
    derives_from: Tuple[str, ...] = ()


# Versión del FORMATO de la propuesta (contrato de interop entre nodos). v0 = 1.
# v1 añade `press_cited` de forma ADITIVA (campo nuevo, no rompe a los verificadores
# v0) y sube esta versión para las verticales con prensa. Fijado ahora que aún no
# hay otros nodos. Distinto de `criteria_version` (qué umbrales), que va dentro.
PROPOSAL_SCHEMA_VERSION = 1


@dataclass(frozen=True)
class EventProposal:
    """La 'Propuesta' de ../sadaka-v2-diseno.md §3b.

    v0 (terremotos): tipo de crisis, zona (polígono), umbral cumplido, fuentes
    institucionales citadas con el hash de su contenido, versión de los criterios.
    SIN `press_cited` (la prensa es v1) y SIN reloj (no hay `generated_at`):
    cualquier nodo la reproduce en cualquier momento a partir de las mismas señales.
    """

    schema_version: int
    crisis_type: str
    zone: Tuple[Tuple[int, int], ...]        # polígono: puntos (lat_udeg, lon_udeg)
    threshold_severity: int                  # umbral cumplido (el exigido por los criterios)
    sources_cited: Tuple[SourceCitation, ...]
    criteria_version: str


# --- Propuesta de REGIÓN (v2): corrobora con una fuente de tabla (OCHA) ------
# Bump ADITIVO y wire-safe: los eventos NO-región (sismo, UCDP-punto) siguen en
# `EventProposal` (schema_version=1), byte-IDÉNTICOS. Las de región son un tipo APARTE
# con schema_version=2 y dos campos nuevos (`region_code`, `region_table_version`).
# `schema_version` es el discriminador; un verificador v2 valida ambos. La interop
# anclada (vectores BIP340, cross-val nostr-tools con bytes congelados) es inmune.
REGION_PROPOSAL_SCHEMA_VERSION = 2


@dataclass(frozen=True)
class RegionEventProposal:
    """Propuesta auto-corroborada que cita una fuente de REGIÓN (OCHA) cuya caja salió
    de la tabla código->bbox. La `zone` publicada es la caja de COORDENADAS (p. ej. la
    provincia de UCDP), NUNCA la caja gruesa de región: OCHA solo corrobora, no infla
    la zona de pago (regla de zona-al-corroborar). Solo-región (sin fuente de
    coordenadas) => zone = caja de país: precisión gruesa, límite declarado.

    IDENTIDAD POR-CONFLICTO (`conflict_id` + `subregion`): fija QUÉ conflicto concreto es
    (la clave de agregación de UCDP), no solo la zona. Al confirmar cross-node, el match es
    por esta identidad EXACTA (mata la confusión entre conflictos hermanos de la misma
    provincia); la caja y la ventana quedan como chequeos de CONSISTENCIA. Ambos campos son
    OBLIGATORIOS y no vacíos en una propuesta de conflicto (el parser rechaza si faltan):
    opcional-con-default reabriría el agujero del match-solo-por-caja."""

    schema_version: int
    crisis_type: str
    zone: Tuple[Tuple[int, int], ...]        # caja de coordenadas (la fina), no la de región
    threshold_severity: int
    sources_cited: Tuple[SourceCitation, ...]
    criteria_version: str
    region_code: str                         # código admin corroborante (ISO3)
    region_table_version: str                # versión de la tabla código->bbox (contrato)
    conflict_id: str                         # identidad del conflicto (UCDP conflict_new_id)
    subregion: str                           # provincia del evento (UCDP adm_1)


# --- Candidato para revisión humana (Fase 2) --------------------------------
# NO es la `EventProposal` del contrato Nostr: un candidato NO se firma ni se publica
# (no hay kind-1314, no sube `PROPOSAL_SCHEMA_VERSION`). Es la salida "el detector
# sugiere, el humano aprueba": la vertical de conflicto PROPONE candidatos pero no
# auto-corrobora hasta tener >=2 componentes independientes (p. ej. UCDP + OCHA) Y,
# por ser hecho disputado, prensa (invariante 5). Lleva TODO lo que el humano necesita
# para decidir, incluido POR QUÉ aún no auto-corrobora.
@dataclass(frozen=True)
class EventCandidate:
    crisis_type: str
    zone: Tuple[Tuple[int, int], ...]        # bbox (polígono cerrado) de los incidentes en-ventana
    window_start: int                        # epoch s (min date_start del grupo)
    window_end: int                          # epoch s (max date_end del grupo)
    total_severity: int                      # suma de muertos `best` en la ventana
    conflict_id: str                         # id trazable de la fuente (UCDP conflict_new_id)
    label: str                               # nombre humano del conflicto (UCDP conflict_name)
    subregion: str                           # adm_1 (la unidad del evento: zona fina, no país)
    country: str
    sources_cited: Tuple[SourceCitation, ...]
    independent_components: int              # §2: nº de componentes independientes presentes
    requires_press: bool                     # hecho disputado => exige prensa (invariante 5)
    auto_corroborable: bool                  # True si ya tiene >=min componentes independientes
    criteria_version: str
    independence_version: str                # versión del grafo de independencia (contrato)
    region_code: str = ""                    # ISO3 si el candidato es de región (OCHA solo)
    region_table_version: str = ""           # versión de la tabla si es de región


# --- Confirmación (Fase C) --------------------------------------------------
CONFIRMATION_SCHEMA_VERSION = 1
CONFIRMED = "confirmed"
REJECTED = "rejected"


@dataclass(frozen=True)
class Confirmation:
    """Veredicto PURO de un nodo ante una propuesta entrante (§3b tipo 2).

    Se produce como DATO tipado; el transporte (publicar en Nostr) queda diferido.
    El contrato entre nodos es `criteria_version`: solo casan los que comparten
    la misma versión de criterios.
    """

    schema_version: int
    status: str                              # CONFIRMED | REJECTED
    crisis_type: str
    criteria_version: str
    matched_point: Optional[Tuple[int, int]]  # punto repr. de MI evento casado
    matched_origin_time: Optional[int]
    ambiguous: bool                          # True si >1 de mis eventos casaba
    candidates: int                          # cuántos de mis eventos casaban
