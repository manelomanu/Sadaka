"""Invariant 2 — byte-identical dossier across distinct environments.

Three checks:
  (a) stability under reordering of the inputs (same result);
  (b) byte-identity across SUBPROCESSES with different PYTHONHASHSEED / LC_ALL / TZ
      (the "two environments" case, not just the same run);
  (c) the anti-float guard rejects a float.
"""
import os
import pathlib
import subprocess
import sys

import pytest

from corroborator.dossier import _plain, canonical_bytes
from corroborator.rules import evaluate
from tests import fixtures as fx

PKG_ROOT = pathlib.Path(__file__).resolve().parents[1]
EMIT = PKG_ROOT / "tests" / "_emit_digest.py"


def test_stable_under_input_reordering():
    a = evaluate([fx.USGS, fx.GEOFON], list(fx.PRESS), fx.CRITERIA)
    b = evaluate([fx.GEOFON, fx.USGS], list(reversed(fx.PRESS)), fx.CRITERIA)
    assert canonical_bytes(a[0]) == canonical_bytes(b[0])


def _digest_in_env(**overrides):
    env = dict(os.environ, PYTHONPATH=str(PKG_ROOT), **overrides)
    return subprocess.check_output([sys.executable, str(EMIT)], env=env, text=True).strip()


def test_byte_identical_across_environments():
    # Two digests per environment: v1 proposal (quake) and region v2 (RegionEventProposal).
    d1 = _digest_in_env(PYTHONHASHSEED="0", LC_ALL="C", TZ="UTC")
    d2 = _digest_in_env(PYTHONHASHSEED="12345", LC_ALL="C.UTF-8", TZ="Asia/Kolkata")
    d3 = _digest_in_env(PYTHONHASHSEED="99991", LC_ALL="C", TZ="America/Caracas")
    assert d1 == d2 == d3
    digests = d1.splitlines()
    assert len(digests) == 2                      # v1 + v2 covered
    assert all(len(h) == 64 for h in digests)     # sha256 hex each


def test_float_rejected_by_guard():
    with pytest.raises(TypeError):
        _plain({"magnitud": 7.2})
