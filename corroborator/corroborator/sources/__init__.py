"""Borde IMPURO del nodo: lee la red (fetch), aplica el allowlist y parsea.

Dirección de dependencia: **borde → núcleo, nunca núcleo → borde.** Este subpaquete
puede importar `urllib`/`datetime`; el núcleo (`schemas`, `rules`, `zone`,
`independence`, `dossier`, `config`) no importa nada de aquí (ver invariante 1).

OJO: no re-exportar nada de red desde este `__init__` ni desde el `__init__` del
paquete raíz — haría que importar cualquier submódulo arrastrara `urllib` y rompería
la prueba de pureza. Importar explícitamente `corroborator.sources.fdsnws`.
"""
