"""IMPURE edge of the node: it reads the network (fetch), applies the allowlist and parses.

Dependency direction: **edge → core, never core → edge.** This subpackage may
import `urllib`/`datetime`; the core (`schemas`, `rules`, `zone`, `independence`,
`dossier`, `config`) imports nothing from here (see invariant 1).

NOTE: do not re-export anything network-related from this `__init__` or from the root
package's `__init__` — it would make importing any submodule drag in `urllib` and break
the purity test. Import `corroborator.sources.fdsnws` explicitly.
"""
