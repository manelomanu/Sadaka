"""Emite digests de expedientes (para el test de determinismo entre entornos).

Cubre AMBAS formas del contrato: la propuesta v1 (sismo) y la v2 de región
(RegionEventProposal), para que el invariante 2 ejerza el tipo nuevo que se
comparará entre nodos, no solo el sismo."""
import sys

from corroborator.dossier import digest
from corroborator.rules import evaluate
from corroborator.schemas import (
    REGION_PROPOSAL_SCHEMA_VERSION,
    RegionEventProposal,
    SourceCitation,
)
from tests import fixtures as fx

props = evaluate([fx.USGS, fx.GEOFON], fx.PRESS, fx.CRITERIA)
assert props, "sin propuesta"

# v2 de región: campos fijos (sin reloj), orden de citas estable como lo emite el núcleo.
region = RegionEventProposal(
    schema_version=REGION_PROPOSAL_SCHEMA_VERSION,
    crisis_type="conflict",
    zone=((11_333_330, 27_350_000), (13_101_790, 29_226_030), (11_333_330, 27_350_000)),
    threshold_severity=25,
    sources_cited=(SourceCitation("OCHA", 1, 1_767_225_600, "o" * 64),
                   SourceCitation("UCDP", 55, 1_790_812_800, "u" * 64)),
    criteria_version="v0-conflict-2026-11-30",
    region_code="COD",
    region_table_version="v0-region-bbox-2026-11-30",
    conflict_id="13244",
    subregion="Maï-Ndombe province",     # adm_1 NO-ASCII: pinea el digest JCS entre entornos
)
sys.stdout.write(digest(props[0]) + "\n" + digest(region))
