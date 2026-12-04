"""Adaptador OCHA HPC (planes de respuesta activos). BORDE.

Segundo componente INDEPENDIENTE del conflicto: no pinpointea, hace de CHEQUEO DE
REALIDAD — el sistema humanitario reconoce una crisis en este país. OCHA da señal a
nivel PAÍS (las localizaciones del plan son `adminLevel 0`); la caja se construye AQUÍ
(en el borde) con la tabla `ISO3 -> bbox` versionada, y el núcleo la recibe hecha
(invariante 1). La severidad es binaria: existe un plan publicado y activo (= 1).

El parseo es puro y testeable con un fixture; solo `fetch_raw` toca la red. Datos HPC
Tools = Dominio público / CC0 (redistribuible, regla dura). API PROPIA de OCHA, no
ReliefWeb (agregador): la fuente independiente es OCHA, quien produce el plan.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Dict, FrozenSet, List, Tuple

from corroborator.config import (
    ALLOWED_HOSTS,
    OCHA_HPC_PLANS_URL,
    REGION_BBOX_TABLE,
    REGION_TABLE_VERSION,
)
from corroborator.schemas import CONFLICT, InstitutionalSignal

from .allowlist import build_opener, check_allowed

OCHA_SOURCE = "OCHA"


def content_hash_of(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _year_window(year: int) -> Tuple[int, int]:
    """[1 ene, 31 dic 23:59:59] del año activo del plan, en epoch UTC (la ventana de OCHA)."""
    start = int(datetime(year, 1, 1, tzinfo=timezone.utc).timestamp())
    end = int(datetime(year, 12, 31, 23, 59, 59, tzinfo=timezone.utc).timestamp())
    return start, end


def _plan_years(plan: dict) -> List[int]:
    out: List[int] = []
    for y in plan.get("years", []):
        try:
            out.append(int(y.get("year")))
        except (TypeError, ValueError):
            continue
    return out


def parse_plans(raw: bytes, *, content_hash: str, current_year: int,
                table: Dict[str, Tuple[int, int, int, int]] = REGION_BBOX_TABLE,
                table_version: str = REGION_TABLE_VERSION) -> List[InstitutionalSignal]:
    """Planes publicados y activos en `current_year` -> una señal de país por localización
    `adminLevel 0` cuyo ISO3 esté en la tabla. `current_year` es entrada del llamador (ops),
    no un reloj del adaptador."""
    doc = json.loads(raw.decode("utf-8"))
    start, end = _year_window(current_year)
    out: List[InstitutionalSignal] = []
    for plan in doc.get("data", []):
        if not plan.get("isReleased"):
            continue
        if current_year not in _plan_years(plan):
            continue
        for loc in plan.get("locations", []):
            if loc.get("adminLevel") != 0:          # OCHA es nivel país en el plan
                continue
            iso = (loc.get("iso3") or "").strip()
            box = table.get(iso)
            if box is None:                          # tabla mínima: solo países objetivo
                continue
            lat_min, lon_min, lat_max, lon_max = box
            out.append(InstitutionalSignal(
                source=OCHA_SOURCE,
                crisis_type=CONFLICT,
                event_time=start,
                lat_udeg=(lat_min + lat_max) // 2,
                lon_udeg=(lon_min + lon_max) // 2,
                severity=1,                          # existe un plan activo (umbral binario)
                content_hash=content_hash,
                derives_from=(),                     # OCHA es primaria (produce el plan)
                time_end=end,
                group_id=iso,                        # un conflicto Sadaka por país (OCHA)
                label=(loc.get("name") or iso),
                subregion="",                        # sin provincia: OCHA es nivel país
                country=(loc.get("name") or iso),
                country_iso=iso,                     # clave de corroboración "mismo país"
                lat_min_udeg=lat_min, lon_min_udeg=lon_min,
                lat_max_udeg=lat_max, lon_max_udeg=lon_max,
                region_code=iso,                     # caja derivada de la TABLA (no coordenadas)
                region_table_version=table_version,
            ))
    return out


def fetch_raw(url: str, *, allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS,
              timeout: int = 60) -> bytes:
    check_allowed(url, allowed_hosts)
    with build_opener(allowed_hosts).open(url, timeout=timeout) as resp:
        return resp.read()


def fetch_signals(*, current_year: int, url: str = OCHA_HPC_PLANS_URL,
                  allowed_hosts: FrozenSet[str] = ALLOWED_HOSTS) -> List[InstitutionalSignal]:
    raw = fetch_raw(url, allowed_hosts=allowed_hosts)
    return parse_plans(raw, content_hash=content_hash_of(raw), current_year=current_year)
