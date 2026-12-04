"""§2 — ONE independence graph, ONE rule: >=N independent components.

A single union-find graph with TWO edge classes; the rule is uniform (no per-type
rule and no exception for the quake):

  (1) PRODUCT DERIVATION — A recomputes or republishes B's published PRODUCT
      (e.g. GDACS.derives_from=("USGS",)). It goes through `SourceCitation.derives_from`
      and is specific to the fact being cited.
  (2) SHARED / ENTANGLED PROCESS — sources that share the production process
      ALWAYS count as a single component (e.g. IPC / PMA(WFP) / FEWS share the IPC
      process). It goes through `SHARED_PROCESS_GROUPS` and is structural (it does
      not depend on the fact). "Channel" is just the human label for these groups;
      here it is ENCODED as edges, not as a separate axis.

The rule = number of components after joining by BOTH classes. The quake passes with NO
exception: USGS and GEOFON have no edge (sharing FDSN waveforms is a caveat, not a
dependency) => 2 components => passes. Conflict: UCDP and OCHA with no edge => 2 components.
Hunger: IPC/PMA/FEWS = 1 component => needs a second one (remote sensing or press).

The set of structural edges is VERSIONED (`INDEPENDENCE_GRAPH_VERSION`) and enters
the contract between nodes, just like `criteria_version`.
"""
from __future__ import annotations

from typing import Dict, FrozenSet, Iterable, Tuple

from .schemas import SourceCitation

# Version of the structural edge set (contract between nodes).
INDEPENDENCE_GRAPH_VERSION = "v0-2026-11-30"

# SHARED PROCESS groups: each frozenset collapses to ONE component. Seed for the
# verticals with an entangled process (hunger: the IPC consensus). Inert for the quake and
# for conflict v0 (UCDP is a standalone primary): it touches neither USGS/GEOFON nor UCDP.
SHARED_PROCESS_GROUPS: Tuple[FrozenSet[str], ...] = (
    frozenset({"IPC", "WFP", "FEWS"}),   # IPC consensus (hunger) = a single process
)


class _UnionFind:
    def __init__(self) -> None:
        self.parent: Dict[str, str] = {}

    def find(self, x: str) -> str:
        self.parent.setdefault(x, x)
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        # Path compression.
        while self.parent[x] != root:
            self.parent[x], x = root, self.parent[x]
        return root

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            # Deterministic root: the smallest in lexicographic order.
            lo, hi = (ra, rb) if ra < rb else (rb, ra)
            self.parent[hi] = lo


def independent_group_count(
    cites: Iterable[SourceCitation],
    shared_process_groups: Tuple[FrozenSet[str], ...] = SHARED_PROCESS_GROUPS,
) -> int:
    """Number of independent components among the cited sources (both edge classes)."""
    cites = list(cites)
    uf = _UnionFind()
    # (1) Product derivation (specific to the cited fact).
    for cz in cites:
        uf.find(cz.source)
        for derived in cz.derives_from:
            uf.union(cz.source, derived)
    # (2) Shared process (structural): collapses each group to one component.
    for group in shared_process_groups:
        members = sorted(group)
        for other in members[1:]:
            uf.union(members[0], other)
    # Only the components of sources ACTUALLY present in the citations count.
    return len({uf.find(cz.source) for cz in cites})
