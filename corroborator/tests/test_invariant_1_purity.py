"""Invariant 1 — purity of `rules.py`.

It imports no network, no LLM client, no clock and no randomness; it computes only
from typed signals. Checked two ways:
  (a) static (AST) scan of the package's imports;
  (b) which modules are ACTUALLY loaded when importing `corroborator.rules` (subprocess,
      sys.modules delta), which also catches transitive imports.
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

# The pure CORE (explicit, by intent not by accident). The network edge lives in
# corroborator/sources/ and CAN import urllib/datetime; it is not scanned here.
CORE_MODULES = ["schemas.py", "rules.py", "zone.py", "independence.py",
                "dossier.py", "config.py", "confirmation.py"]

BANNED = {
    # network
    "socket", "ssl", "http", "httpx", "requests", "urllib", "urllib3",
    "aiohttp", "websocket", "websockets", "ftplib", "telnetlib",
    # LLM clients
    "ollama", "openai", "anthropic", "llama_cpp", "cohere", "transformers",
    # clock / randomness (sources of impurity just like the network)
    "time", "datetime", "random", "secrets",
}


def _module_components(node):
    """Components of the modules imported by an Import/ImportFrom node."""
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
                assert parts[0] not in BANNED, f"{py.name}: forbidden import {'.'.join(parts)}"
                # The core does NOT import the network edge (direction edge->core).
                assert "sources" not in parts, f"{py.name}: the core imports the edge {'.'.join(parts)}"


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
    assert not offenders, f"{module} loads forbidden modules (invariant 1): {sorted(offenders)}"


def test_evaluate_runs_with_network_disabled():
    """Runtime proof: with the socket broken, the engine still produces the proposal."""
    import socket

    from corroborator.rules import evaluate
    from tests import fixtures as fx

    original = socket.socket
    socket.socket = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("network forbidden"))
    try:
        props = evaluate([fx.USGS, fx.GEOFON], fx.PRESS, fx.CRITERIA)
    finally:
        socket.socket = original
    assert len(props) == 1
