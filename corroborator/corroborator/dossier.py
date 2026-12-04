"""Expediente determinista. Invariante 2.

Canonicaliza la `EventProposal` a bytes RFC 8785 (JCS) y la sella con sha256.
Con nuestro conjunto de tipos (int / str ASCII en claves / bool / null / array /
object, SIN floats), `json.dumps` ordenado por claves es equivalente a RFC 8785:
las claves son ASCII, así que su orden por punto de código == orden por unidades
UTF-16 que exige JCS. Se verifica que no entren floats ni claves no-ASCII.

Aquí termina la Fase A: bytes canónicos + digest. La FIRMA (clave Nostr) y la
publicación son Fase B/C.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import fields, is_dataclass
from typing import Any, Union

from .schemas import Confirmation, EventProposal, RegionEventProposal

# Fuente ÚNICA de canonicalización (núcleo). El borde NO debe tener otra: dos
# canonicalizadores divergen y rompen la verificación entre nodos.
Canonical = Union[EventProposal, RegionEventProposal, Confirmation]


def _plain(obj: Any) -> Any:
    """Convierte a estructura simple y RECHAZA lo que rompería el determinismo."""
    if isinstance(obj, bool):            # antes que int: bool es subclase de int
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
