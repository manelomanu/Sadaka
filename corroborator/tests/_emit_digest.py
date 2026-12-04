"""Emits dossier digests (for the cross-environment determinism test).

It covers BOTH shapes of the contract: the v1 proposal (quake) and the region v2
(RegionEventProposal), so that invariant 2 exercises the new type that will be
compared between nodes, not just the quake."""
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

# region v2: fixed fields (no clock), stable citation order as the core emits it.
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
    subregion="Maï-Ndombe province",     # NON-ASCII adm_1: pins the JCS digest across environments
)
sys.stdout.write(digest(props[0]) + "\n" + digest(region))
