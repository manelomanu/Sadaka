"""Deterministic dossier. Invariant 2.

Canonicalizes the `EventProposal` to RFC 8785 (JCS) bytes and seals it with sha256.
With our set of types (int / ASCII str in keys / bool / null / array / object,
NO floats), key-sorted `json.dumps` is equivalent to RFC 8785: the keys are ASCII,
so their code-point order == the UTF-16 code-unit order JCS requires. It is
verified that no floats and no non-ASCII keys get in.

Phase A ends here: canonical bytes + digest. The SIGNATURE (Nostr key) and
publication are Phase B/C.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import fields, is_dataclass
from typing import Any, Union

from .schemas import Confirmation, EventProposal, RegionEventProposal

# The SINGLE source of canonicalization (core). The edge must NOT have another: two
# canonicalizers diverge and break verification between nodes.
Canonical = Union[EventProposal, RegionEventProposal, Confirmation]


def _plain(obj: Any) -> Any:
    """Converts to a plain structure and REJECTS whatever would break determinism."""
    if isinstance(obj, bool):            # before int: bool is a subclass of int
        return obj
    if isinstance(obj, int):
        return obj
    if isinstance(obj, float):
        raise TypeError("flotante prohibido en el expediente (invariante 2)")
    if isinstance(obj, str):
        return obj
    if obj is None:
        return None
    if is_dataclass(obj):
        out = {}
        for f in fields(obj):
            if not f.name.isascii():
                raise TypeError(f"clave no-ASCII prohibida: {f.name!r}")
            out[f.name] = _plain(getattr(obj, f.name))
        return out
    if isinstance(obj, (list, tuple)):
        return [_plain(x) for x in obj]
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if not isinstance(k, str) or not k.isascii():
                raise TypeError(f"clave de dict inválida (debe ser str ASCII): {k!r}")
            out[k] = _plain(v)
        return out
    raise TypeError(f"tipo no serializable en el expediente: {type(obj).__name__}")


def canonical_bytes(obj: Canonical) -> bytes:
    plain = _plain(obj)
    text = json.dumps(plain, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, allow_nan=False)
    return text.encode("utf-8")


def digest(obj: Canonical) -> str:
    return hashlib.sha256(canonical_bytes(obj)).hexdigest()
