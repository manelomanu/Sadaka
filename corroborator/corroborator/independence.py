"""§2 — UN grafo de independencia, UNA regla: >=N componentes independientes.

Un solo grafo union-find con DOS clases de arista; la regla es uniforme (sin regla
por-tipo ni excepción para el sismo):

  (1) DERIVACIÓN DE PRODUCTO — A recomputa o republica el PRODUCTO publicado de B
      (p. ej. GDACS.derives_from=("USGS",)). Va por `SourceCitation.derives_from`,
      es específica del hecho que se cita.
  (2) PROCESO COMPARTIDO / ENTRELAZADO — fuentes que comparten el proceso de
      producción cuentan como un solo componente SIEMPRE (p. ej. IPC / PMA(WFP) /
      FEWS comparten el proceso IPC). Va por `SHARED_PROCESS_GROUPS`, es estructural
      (no depende del hecho). "Canal" es solo la etiqueta humana de estos grupos;
      aquí se CODIFICA como aristas, no como un eje aparte.

La regla =  nº de componentes tras unir por AMBAS clases. El sismo sale SIN excepción:
USGS y GEOFON no tienen arista (compartir formas de onda FDSN es caveat, no dependencia)
=> 2 componentes => pasa. Conflicto: UCDP y OCHA sin arista => 2 componentes. Hambre:
IPC/PMA/FEWS = 1 componente => necesita un segundo (teledetección o prensa).

El conjunto de aristas estructurales va VERSIONADO (`INDEPENDENCE_GRAPH_VERSION`) y
entra en el contrato entre nodos, igual que `criteria_version`.
"""
from __future__ import annotations

from typing import Dict, FrozenSet, Iterable, Tuple

from .schemas import SourceCitation

# Versión del conjunto de aristas estructurales (contrato entre nodos).
INDEPENDENCE_GRAPH_VERSION = "v0-2026-11-30"

# Grupos de PROCESO COMPARTIDO: cada frozenset colapsa a UN componente. Seed para las
# verticales con proceso entrelazado (hambre: el consenso IPC). Inerte para sismo y
# para conflicto v0 (UCDP es primaria suelta): no toca a USGS/GEOFON ni a UCDP.
SHARED_PROCESS_GROUPS: Tuple[FrozenSet[str], ...] = (
    frozenset({"IPC", "WFP", "FEWS"}),   # consenso IPC (hambre) = un solo proceso
)


class _UnionFind:
    def __init__(self) -> None:
        self.parent: Dict[str, str] = {}

    def find(self, x: str) -> str:
        self.parent.setdefault(x, x)
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        # Compresión de camino.
        while self.parent[x] != root:
            self.parent[x], x = root, self.parent[x]
        return root

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            # Raíz determinista: la menor por orden lexicográfico.
            lo, hi = (ra, rb) if ra < rb else (rb, ra)
            self.parent[hi] = lo


def independent_group_count(
    cites: Iterable[SourceCitation],
    shared_process_groups: Tuple[FrozenSet[str], ...] = SHARED_PROCESS_GROUPS,
) -> int:
    """Nº de componentes independientes entre las fuentes citadas (ambas clases de arista)."""
    cites = list(cites)
    uf = _UnionFind()
    # (1) Derivación de producto (específica del hecho citado).
    for cz in cites:
        uf.find(cz.source)
        for derived in cz.derives_from:
            uf.union(cz.source, derived)
    # (2) Proceso compartido (estructural): colapsa cada grupo a un componente.
    for group in shared_process_groups:
        members = sorted(group)
        for other in members[1:]:
            uf.union(members[0], other)
    # Solo cuentan los componentes de fuentes REALMENTE presentes en las citas.
    return len({uf.find(cz.source) for cz in cites})
