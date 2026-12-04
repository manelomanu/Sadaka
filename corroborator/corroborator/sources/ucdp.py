"""Adaptador UCDP Candidate (descarga directa del GED mensual, CC BY 4.0).

Análogo a `fdsnws.py` para el sismo: el PARSEO es puro y testeable con un fixture
guardado; solo `fetch_raw` toca la red. Cuantiza EN EL BORDE (coordenadas a micro-grados,
muertos a entero) para que el núcleo y el expediente nunca vean un float.

Es el BORDE del canal de conflicto: baja el fichero, lo parsea por NOMBRE de columna,
cuantiza y FILTRA A LA VENTANA (incidentes cuyo `date_start` cae en [window_start,
window_end]) — la "huella reciente" del combate. Devuelve incidentes PUNTO; la agregación
a eventos (caja+intervalo por (conflicto, adm_1)) es núcleo puro (`zone.conflict_aggregate`).

La licencia del Candidate es CC BY 4.0 (redistribuible); ACLED queda EXCLUIDA por licencia
(NC-ND) y no se usa ni se cita. Acceso por descarga directa, SIN credencial (opción A).
"""
from __future__ import annotations

import csv
import hashlib
import io
from datetime import datetime, timezone
from typing import FrozenSet, List, Optional

from corroborator.config import ALLOWED_HOSTS, UCDP_CANDIDATE_BASE, UCDP_COUNTRY_ISO3
from corroborator.schemas import CONFLICT, InstitutionalSignal

from .allowlist import build_opener, check_allowed

UCDP_SOURCE = "UCDP"

# Filtro de PRECISIÓN (decisión del fundador, 30-11-2026): solo incidentes que UCDP
# localiza a provincia (ADM1) o más fino. `where_prec` del codebook GED 25.1 (verificado):
#   1 exacto · 2 ~25 km · 3 centroide ADM2 · 4 centroide ADM1 · 5 feature lineal/polígono
#   difuso · 6 solo país · 7 aguas/espacio internacional.
# Conservamos 1–4 Y `adm_1` no vacío; descartamos 5/6/7 y adm_1 vacío: NO pagar como una
# caja gigante algo que solo se ubica a nivel país/región. Los conflictos que solo se
# localizan a nivel país quedan FUERA = LÍMITE DECLARADO de precisión (no un fallo).
FINE_WHERE_PREC = frozenset({"1", "2", "3", "4"})


def content_hash_of(raw: bytes) -> str:
    """sha256 del cuerpo crudo: el 'hash del contenido ese día' del §3b."""
    return hashlib.sha256(raw).hexdigest()


def _date_to_unix_s(ts: str) -> int:
    """UCDP: 'YYYY-MM-DD HH:MM:SS.000' (UTC). Nunca `.timestamp()` ingenuo (usaría TZ local)."""
    return int(datetime.fromisoformat(ts.strip()).replace(tzinfo=timezone.utc).timestamp())


def _q_udeg(deg: str) -> int:
    return int(round(float(deg) * 1_000_000))


def parse_csv(raw: bytes, *, content_hash: str,
              window_start: int, window_end: int,
              source: str = UCDP_SOURCE) -> List[InstitutionalSignal]:
    """Parsea el CSV del Candidate por nombre de columna y FILTRA a la ventana.

    Incidente PUNTO -> `InstitutionalSignal` con `group_id`=conflict_new_id y
    `subregion`=adm_1 (las claves con las que el núcleo agrupa "un conflicto" partido por
    provincia). In-window = `date_start` en [window_start, window_end] (epoch s).
    """
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8")))
    out: List[InstitutionalSignal] = []
    for row in reader:
        adm_1 = row.get("adm_1", "").strip()
        where_prec = row.get("where_prec", "").strip()
        if where_prec not in FINE_WHERE_PREC or not adm_1:   # precisión: ADM1 o más fino
            continue
        lat, lon = row.get("latitude", "").strip(), row.get("longitude", "").strip()
        ds, de = row.get("date_start", "").strip(), row.get("date_end", "").strip()
        best = row.get("best", "").strip()
        if not (lat and lon and ds and de and best):
            continue
        country = row.get("country", "").strip()
        t_start = _date_to_unix_s(ds)
        if not (window_start <= t_start <= window_end):   # huella RECIENTE (in-window)
            continue
        out.append(InstitutionalSignal(
            source=source,
            crisis_type=CONFLICT,
            event_time=t_start,
            lat_udeg=_q_udeg(lat),
            lon_udeg=_q_udeg(lon),
            severity=int(best),                 # muertos `best` del incidente
            content_hash=content_hash,
            derives_from=(),                    # UCDP es primaria (§2)
            time_end=_date_to_unix_s(de),
            group_id=row.get("conflict_new_id", "").strip(),
            label=row.get("conflict_name", "").strip(),
            subregion=adm_1,
            country=country,
            country_iso=UCDP_COUNTRY_ISO3.get(country, ""),   # "" si no es país objetivo (sin OCHA)
        ))
    return out


def fetch_raw(url: str, *, allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS,
              timeout: int = 60) -> bytes:
    check_allowed(url, allowed_hosts)                 # valida la URL inicial
    with build_opener(allowed_hosts).open(url, timeout=timeout) as resp:  # redirects validados
        return resp.read()


def fetch_incidents(dataset_file: str, *, window_start: int, window_end: int,
                    allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS) -> List[InstitutionalSignal]:
    """Baja el fichero Candidate (p. ej. 'GEDEvent_v26_0_10.csv') y devuelve incidentes
    in-window. El nombre/versión del fichero y la ventana son ENTRADAS del llamador (ops)."""
    url = UCDP_CANDIDATE_BASE + dataset_file
    raw = fetch_raw(url, allowed_hosts=allowed_hosts)
    return parse_csv(raw, content_hash=content_hash_of(raw),
                     window_start=window_start, window_end=window_end)
