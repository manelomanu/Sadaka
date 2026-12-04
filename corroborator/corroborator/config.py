"""Configuración v0 (todo tunable; defaults razonados, a validar con fixtures reales).

Módulo del NÚCLEO (puro): solo constantes y un `Criteria`; no importa red. La lista
de fuentes vive aquí como datos; quien las lee es el borde (`sources/`).
"""
from __future__ import annotations

from .schemas import Criteria, CONFLICT, EARTHQUAKE

# --- Lista cerrada v0 (allowlist dura) --------------------------------------
# Sismo = dos endpoints FDSNWS-event. Conflicto = UCDP (descarga directa del Candidate).
# La lista completa (sadaka-fuentes-eventos.md) es v1.
#
# UCDP: verificado en build (2026-11-30) que `ucdp.uu.se` sirve los bytes del Candidate
# DIRECTAMENTE (HTTP 200, text/csv, server IIS), SIN redirect a CDN/almacenamiento =>
# basta `ucdp.uu.se` en el allowlist. La allowlist dura no sigue redirects fuera
# (invariante 3); si una versión futura redirigiese, habría que fijar ese host real.
ALLOWED_HOSTS = frozenset({"earthquake.usgs.gov", "geofon.gfz.de", "ucdp.uu.se",
                           "api.hpc.tools"})

FDSNWS_ENDPOINTS = {
    "USGS": "https://earthquake.usgs.gov/fdsnws/event/1/query",
    "GEOFON": "https://geofon.gfz.de/fdsnws/event/1/query",
}

# UCDP Candidate (GED mensual, near-real-time), CC BY 4.0 (redistribuible; ACLED NO).
# Descarga directa (opción A ratificada): sin credencial, UCDP no sabe quién consulta.
# El nombre del fichero lleva la versión (GEDEvent_v26_0_10.csv); es entrada del llamador.
UCDP_CANDIDATE_BASE = "https://ucdp.uu.se/downloads/candidateged/"

# OCHA HPC (Humanitarian Programme Cycle): planes de respuesta activos. API PROPIA de
# OCHA (quien produce el plan), no ReliefWeb (agregador). Verificado en build (30-11-2026):
# abierto, SIN auth, HTTP 200 JSON. Datos HPC Tools = Dominio público / CC0 (redistribuible,
# regla dura). OCHA da señal a nivel PAÍS (las localizaciones del plan son adminLevel 0).
OCHA_HPC_PLANS_URL = "https://api.hpc.tools/v2/public/plan?planType=1"

# --- Tabla código-admin -> bbox (µ°), VERSIONADA ----------------------------
# Como OCHA es nivel país, la tabla es ISO3 -> caja de país (no P-code de provincia).
# A MANO, mínima y auditable: solo países objetivo con plan activo. Cajas = extensión
# estándar del país (derivadas de Natural Earth), fijadas a entero µ°; precisión suficiente
# porque la caja de OCHA SOLO corrobora (no paga: la zona fina la pone UCDP). Su VERSIÓN
# entra en el contrato y gatea SOLO eventos de región (no acopla UCDP ni el sismo).
# (A reemplazar por un precómputo desde COD-AB admin0; v1 = tabla a mano.)
REGION_TABLE_VERSION = "v0-region-bbox-2026-11-30"
REGION_BBOX_TABLE = {
    # ISO3: (lat_min, lon_min, lat_max, lon_max) en micro-grados enteros
    "SDN": (8_619_730, 21_936_810, 22_000_000, 38_410_090),    # Sudán
    "COD": (-13_257_227, 12_182_337, 5_256_089, 31_174_149),   # R. D. del Congo
    "YEM": (12_111_091, 41_608_250, 19_000_000, 54_533_300),   # Yemen
    "AFG": (29_318_572, 60_528_430, 38_486_288, 75_158_028),   # Afganistán
    "SOM": (-1_683_250, 40_981_050, 12_024_640, 51_133_870),   # Somalia
    "ETH": (3_422_060, 32_997_584, 14_894_054, 47_982_380),    # Etiopía
}

# UCDP usa SUS propios nombres de país (con paréntesis históricos). Mapa a ISO3 para la
# corroboración por IDENTIDAD DE PAÍS con OCHA ("mismo país", no geometría de cajas —
# las cajas rectangulares de países vecinos se solapan en la frontera y corroborarían
# falsamente un conflicto de un país estable con el plan del vecino). Mínimo y auditable:
# exactamente los países de REGION_BBOX_TABLE. Nombres verificados contra el dataset UCDP.
UCDP_COUNTRY_ISO3 = {
    "Sudan": "SDN",
    "DR Congo (Zaire)": "COD",
    "Yemen (North Yemen)": "YEM",
    "Afghanistan": "AFG",
    "Somalia": "SOM",
    "Ethiopia": "ETH",
}

# Formato: USGS soporta geojson pero GEOFON NO (devuelve 400). El estándar FDSNWS
# 'text' lo sirven AMBOS con el mismo esquema (GEOFON añade una columna EventType)
# => UN adaptador, dos endpoints. (Decisión Fase B, validada en vivo 29-11-2026.)
FDSNWS_FORMAT = "text"

# --- Umbral y predicados v0 (terremotos) ------------------------------------
# Umbral = piso de magnitud que reportan AMBAS primarias: M>=6.5 => severity 65.
# PAGER NO dispara (producto solo de USGS, fuente única): se guardaría como contexto
# de impacto; el disparo por impacto es v1.
V0_EARTHQUAKE_CRITERIA = Criteria(
    version="v0-earthquake-2026-11-29",
    crisis_type=EARTHQUAKE,
    min_severity=65,            # M6.5 x10
    min_independent_institutional=2,
    window_days=30,
    spatial_tol_km=100,
    temporal_tol_s=60,
)

# --- Umbral y predicados: conflicto armado (UCDP) ---------------------------
# Umbral = piso ABSOLUTO de muertos (`best`) sumados en la ventana, por (conflicto, adm_1)
# — análogo a `min_severity` del sismo. UCDP "guerra" ~ >1000 muertos/AÑO; el Candidate es
# mensual y aquí partimos por adm_1, así que el piso por-adm_1-por-ventana es MUCHO menor.
# 25 es un PLACEHOLDER razonado, a calibrar en el piloto (tunable, no fijado como verdad).
#   window_days   = ventana de AGREGACIÓN (periodo del que sale la huella reciente).
#   temporal_tol_s= tolerancia de CORROBORACIÓN cruzada (inflar-y-solapar) — ~días (OCHA).
# No confundir ambas ventanas.
V0_CONFLICT_CRITERIA = Criteria(
    version="v0-conflict-2026-11-30",
    crisis_type=CONFLICT,
    min_severity=25,                  # muertos sumados en-ventana por adm_1 (placeholder)
    min_independent_institutional=2,  # UCDP solo = 1 componente => propone, no auto-corrobora
    window_days=30,
    spatial_tol_km=50,                # cajas adm_1; tolerancia para solape UCDP<->OCHA (v+1)
    temporal_tol_s=7 * 86_400,        # ~7 días
)
