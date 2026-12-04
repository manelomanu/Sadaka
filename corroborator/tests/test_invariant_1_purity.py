"""Invariante 1 — pureza de `rules.py`.

No importa red, ni cliente LLM, ni reloj, ni azar; computa solo desde señales
tipadas. Se comprueba por dos vías:
  (a) escaneo estático (AST) de los imports del paquete;
  (b) qué módulos se cargan REALMENTE al importar `corroborator.rules` (subproceso,
      delta de sys.modules), que atrapa también los imports transitivos.
"""
import ast
import json
import os
import pathlib
import subprocess
import sys

import pytest

PKG_ROOT = pathlib.Path(__file__).resolve().parents[1]
PKG_DIR = PKG_ROOT / "corroborator"

# El NÚCLEO puro (explícito, por intención no por accidente). El borde de red vive en
# corroborator/sources/ y SÍ puede importar urllib/datetime; no se escanea aquí.
CORE_MODULES = ["schemas.py", "rules.py", "zone.py", "independence.py",
                "dossier.py", "config.py", "confirmation.py"]

BANNED = {
    # red
    "socket", "ssl", "http", "httpx", "requests", "urllib", "urllib3",
    "aiohttp", "websocket", "websockets", "ftplib", "telnetlib",
    # clientes LLM
    "ollama", "openai", "anthropic", "llama_cpp", "cohere", "transformers",
    # reloj / azar (fuentes de impureza igual que la red)
    "time", "datetime", "random", "secrets",
}


def _module_components(node):
    """Componentes de los módulos importados por un nodo Import/ImportFrom."""
    if isinstance(node, ast.Import):
        return [alias.name.split(".") for alias in node.names]
    if isinstance(node, ast.ImportFrom):
        return [(node.module or "").split(".")]
    return []


def test_no_banned_imports_in_core_ast():
    for name in CORE_MODULES:
        py = PKG_DIR / name
        tree = ast.parse(py.read_text(encoding="utf-8"), filename=str(py))
        for node in ast.walk(tree):
            for parts in _module_components(node):
                assert parts[0] not in BANNED, f"{py.name}: import prohibido {'.'.join(parts)}"
                # El núcleo NO importa el borde de red (dirección borde->núcleo).
                assert "sources" not in parts, f"{py.name}: el núcleo importa el borde {'.'.join(parts)}"


@pytest.mark.parametrize("module", ["corroborator.rules", "corroborator.confirmation"])
def test_importing_core_loads_no_banned_module(module):
    code = (
        "import sys, json;"
        "base = set(sys.modules);"
        "import importlib;"
        f"importlib.import_module({module!r});"
        "new = {m.split('.')[0] for m in set(sys.modules) - base};"
        "print(json.dumps(sorted(new)))"
    )
    env = dict(os.environ, PYTHONPATH=str(PKG_ROOT))
    out = subprocess.check_output([sys.executable, "-c", code], env=env, text=True)
    loaded = set(json.loads(out.strip().splitlines()[-1]))
    offenders = loaded & BANNED
    assert not offenders, f"{module} carga módulos prohibidos (invariante 1): {sorted(offenders)}"


def test_evaluate_runs_with_network_disabled():
    """Prueba de ejecución: con el socket roto, el motor sigue produciendo la propuesta."""
    import socket

    from corroborator.rules import evaluate
    from tests import fixtures as fx

    original = socket.socket
    socket.socket = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("red prohibida"))
    try:
        props = evaluate([fx.USGS, fx.GEOFON], fx.PRESS, fx.CRITERIA)
    finally:
        socket.socket = original
    assert len(props) == 1
