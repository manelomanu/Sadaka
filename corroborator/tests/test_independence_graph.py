"""One graph, one rule: >=N components. No per-type rule and no exception for the quake.

It tests the TWO edge classes in the same union-find:
  (1) product derivation (GDACS -> USGS),
  (2) shared / entangled process (IPC / PMA(WFP) / FEWS = one component).
The quake (USGS vs GEOFON, no edge) passes with NO exception.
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
    # USGS and GEOFON have no edge (FDSN waveforms = caveat, not a dependency).
    assert independent_group_count([_cite("USGS"), _cite("GEOFON")]) == 2


def test_product_derivation_collapses_to_one_component():
    # GDACS recomputes USGS's product => a single component.
    assert independent_group_count([_cite("USGS"), _cite("GDACS", ("USGS",))]) == 1


def test_real_second_source_restores_independence():
    cites = [_cite("USGS"), _cite("GEOFON"), _cite("GDACS", ("USGS",))]
    assert independent_group_count(cites) == 2


def test_shared_process_collapses_ipc_cluster():
    # IPC / PMA(WFP) / FEWS share the IPC process => a single structural component.
    assert independent_group_count([_cite("IPC"), _cite("WFP"), _cite("FEWS")]) == 1
    # A second process (e.g. UCDP for famine-in-conflict) restores 2 components.
    assert independent_group_count([_cite("IPC"), _cite("WFP"), _cite("UCDP")]) == 2


def test_conflict_single_source_is_one_component():
    # Conflict v0: UCDP alone => 1 component => does not self-corroborate (needs OCHA).
    assert independent_group_count([_cite("UCDP")]) == 1


def test_shared_process_is_inert_for_sources_outside_any_group():
    # The IPC/WFP/FEWS seed does not touch unrelated sources: quake intact.
    assert "USGS" not in set().union(*SHARED_PROCESS_GROUPS)
    assert independent_group_count([_cite("USGS"), _cite("GEOFON")]) == 2


def test_graph_version_is_pinned():
    assert isinstance(INDEPENDENCE_GRAPH_VERSION, str) and INDEPENDENCE_GRAPH_VERSION
