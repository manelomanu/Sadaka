"""Fixtures: terremoto gemelo de Venezuela (24 jun 2026), cerca de Yumare.

Tiempos como constantes (NUNCA reloj). Coordenadas en micro-grados enteros.
Severidad = magnitud x10 (M7.2 -> 72). Umbral v0: M7.0 -> 70.
"""
from corroborator.config import V0_EARTHQUAKE_CRITERIA as CRITERIA  # noqa: F401
from corroborator.schemas import (
    EARTHQUAKE,
    InstitutionalSignal,
    PressReport,
)

_T0 = 1_782_600_000  # Unix s de referencia (constante)

# Yumare ~10.62N, 68.68O
USGS = InstitutionalSignal(
    source="USGS", crisis_type=EARTHQUAKE, event_time=_T0,
    lat_udeg=10_620_000, lon_udeg=-68_680_000, severity=72,
    content_hash="a" * 64,
)
GEOFON = InstitutionalSignal(
    source="GEOFON", crisis_type=EARTHQUAKE, event_time=_T0 + 39,
    lat_udeg=10_640_000, lon_udeg=-68_700_000, severity=75,
    content_hash="b" * 64,
)
# Agregador: recomputa de USGS (§2). NO cuenta como independiente de USGS.
GDACS = InstitutionalSignal(
    source="GDACS", crisis_type=EARTHQUAKE, event_time=_T0 + 50,
    lat_udeg=10_630_000, lon_udeg=-68_690_000, severity=74,
    content_hash="c" * 64, derives_from=("USGS",),
)

PRESS = (
    PressReport(source="Reuters", region="europe", crisis_type=EARTHQUAKE,
                lat_udeg=10_620_000, lon_udeg=-68_680_000,
                content_hash="d" * 64, published_at=_T0 + 3600),
    PressReport(source="AP", region="americas", crisis_type=EARTHQUAKE,
                lat_udeg=10_610_000, lon_udeg=-68_670_000,
                content_hash="e" * 64, published_at=_T0 + 7200),
)

# CRITERIA = los criterios v0 reales (config): M>=6.5, zona 100 km, ventana 60 s.
