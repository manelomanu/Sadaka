"""End-to-end con DATOS REALES: parse (USGS + GEOFON) -> reglas -> propuestas.

Los dos catálogos reportan de forma independiente los mismos 4 seísmos recientes
(Kamchatka, Vanuatu, Timor/Banda, Perú). La maquinaria debe corroborar los cuatro:
una propuesta por evento, cada una con las dos primarias independientes (§2).
"""
import pathlib

from corroborator.config import V0_EARTHQUAKE_CRITERIA
from corroborator.rules import evaluate
from corroborator.schemas import PROPOSAL_SCHEMA_VERSION
from corroborator.sources.fdsnws import content_hash_of, parse_text

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_fdsnws"


def _signals(name, source):
    raw = (FIX / name).read_bytes()
    return parse_text(raw, source=source, content_hash=content_hash_of(raw))


def test_real_catalogs_corroborate_four_events():
    signals = (_signals("usgs_text.txt", "USGS")
               + _signals("geofon_text.txt", "GEOFON"))
    props = evaluate(signals, [], V0_EARTHQUAKE_CRITERIA)

    assert len(props) == 4
    for p in props:
        assert p.schema_version == PROPOSAL_SCHEMA_VERSION
        assert {c.source for c in p.sources_cited} == {"USGS", "GEOFON"}


def test_single_source_alone_does_not_corroborate():
    # Solo USGS: ninguna segunda primaria independiente => sin propuesta.
    props = evaluate(_signals("usgs_text.txt", "USGS"), [], V0_EARTHQUAKE_CRITERIA)
    assert props == ()
