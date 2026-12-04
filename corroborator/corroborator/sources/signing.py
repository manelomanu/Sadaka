"""Firma e identidad del nodo. BORDE.

Interfaz FINA (`Signer`) para poder sustituir la implementación por `coincurve` más
adelante sin tocar a los llamadores. `Bip340Signer` usa el schnorr de referencia
copiado (`_bip340`). La derivación de clave (HMAC) va COPIADA como código (§3b):
distinta de la identidad del asistente Vokter (etiqueta propia, versionada).
"""
from __future__ import annotations

import hmac
import secrets
from hashlib import sha256
from typing import Optional, Protocol

from . import _bip340

# Identidad de RED del corroborador. Fijada (cuesta cambiarla). Distinta de Vokter.
IDENTITY_LABEL = b"sadaka:corroborator:nostr:identity:v1"


def derive_secret(master_key: bytes, label: bytes = IDENTITY_LABEL) -> bytes:
    """HMAC_SHA256(master_key, label) → secreto secp256k1 válido (1<=k<n).

    Si el candidato cae fuera de rango (prob. ~2^-128) se reintenta con sufijo de
    contador; determinista. `master_key` es INYECTADA, nunca va en el repo.
    """
    counter = 0
    while True:
        msg = label if counter == 0 else label + b":" + str(counter).encode()
        cand = hmac.new(master_key, msg, sha256).digest()
        k = int.from_bytes(cand, "big")
        if 1 <= k < _bip340.n:
            return cand
        counter += 1


class Signer(Protocol):
    def pubkey_xonly(self) -> bytes: ...   # 32 bytes (BIP340 x-only)
    def sign(self, msg32: bytes) -> bytes: ...  # 64 bytes (schnorr)


class Bip340Signer:
    """Implementación de referencia. Sustituible por una basada en coincurve."""

    def __init__(self, secret32: bytes) -> None:
        self._sk = secret32
        self._pk = _bip340.pubkey_gen(secret32)

    @classmethod
    def from_master_key(cls, master_key: bytes, label: bytes = IDENTITY_LABEL) -> "Bip340Signer":
        return cls(derive_secret(master_key, label))

    def pubkey_xonly(self) -> bytes:
        return self._pk

    def sign(self, msg32: bytes, aux_rand: Optional[bytes] = None) -> bytes:
        if aux_rand is None:
            aux_rand = secrets.token_bytes(32)
        return _bip340.schnorr_sign(msg32, self._sk, aux_rand)
