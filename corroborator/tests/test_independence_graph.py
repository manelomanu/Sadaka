"""Un grafo, una regla: >=N componentes. Sin regla por-tipo ni excepción para el sismo.

Prueba las DOS clases de arista en el mismo union-find:
  (1) derivación de producto (GDACS -> USGS),
  (2) proceso compartido / entrelazado (IPC / PMA(WFP) / FEWS = un componente).
El sismo (USGS vs GEOFON, sin arista) pasa SIN excepción.
"""
from corroborator.independence import (
    INDEPENDENCE_GRAPH_VERSION,
    SHARED_PROCESS_GROUPS,
    independent_group_count,
)
from corroborator.schemas import SourceCitation


def _cite(source, derives_from=()):
    return SourceCitation(source=source, severity=1, event_time=0,
                          content_hash="x", derives_from=derives_from)


def test_earthquake_two_primaries_are_two_components_no_exception():
    # USGS y GEOFON no tienen arista (formas de onda FDSN = caveat, no dependencia).
    assert independent_group_count([_cite("USGS"), _cite("GEOFON")]) == 2


def test_product_derivation_collapses_to_one_component():
    # GDACS recomputa el producto de USGS => un solo componente.
    assert independent_group_count([_cite("USGS"), _cite("GDACS", ("USGS",))]) == 1


def test_real_second_source_restores_independence():
    cites = [_cite("USGS"), _cite("GEOFON"), _cite("GDACS", ("USGS",))]
    assert independent_group_count(cites) == 2


def test_shared_process_collapses_ipc_cluster():
    # IPC / PMA(WFP) / FEWS comparten el proceso IPC => un solo componente estructural.
    assert independent_group_count([_cite("IPC"), _cite("WFP"), _cite("FEWS")]) == 1
    # Un segundo proceso (p. ej. UCDP para hambruna-en-conflicto) restaura 2 componentes.
    assert independent_group_count([_cite("IPC"), _cite("WFP"), _cite("UCDP")]) == 2


def test_conflict_single_source_is_one_component():
    # Conflicto v0: UCDP solo => 1 componente => no auto-corrobora (necesita OCHA).
    assert independent_group_count([_cite("UCDP")]) == 1


def test_shared_process_is_inert_for_sources_outside_any_group():
    # El seed IPC/WFP/FEWS no toca a fuentes ajenas: sismo intacto.
    assert "USGS" not in set().union(*SHARED_PROCESS_GROUPS)
    assert independent_group_count([_cite("USGS"), _cite("GEOFON")]) == 2


def test_graph_version_is_pinned():
    assert isinstance(INDEPENDENCE_GRAPH_VERSION, str) and INDEPENDENCE_GRAPH_VERSION
