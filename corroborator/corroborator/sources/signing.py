"""Node signing and identity. EDGE.

THIN interface (`Signer`) so the implementation can be swapped for `coincurve` later
without touching callers. `Bip340Signer` uses the copied reference schnorr
(`_bip340`). The key derivation (HMAC) is COPIED as code: distinct from the
Vokter assistant's identity (its own versioned label).
"""
from __future__ import annotations

import hmac
import secrets
from hashlib import sha256
from typing import Optional, Protocol

from . import _bip340

# The corroborator's NETWORK identity. Fixed (costly to change). Distinct from Vokter.
IDENTITY_LABEL = b"sadaka:corroborator:nostr:identity:v1"


def derive_secret(master_key: bytes, label: bytes = IDENTITY_LABEL) -> bytes:
    """HMAC_SHA256(master_key, label) → valid secp256k1 secret (1<=k<n).

    If the candidate falls out of range (prob. ~2^-128) it retries with a counter
    suffix; deterministic. `master_key` is INJECTED, it never goes in the repo.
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
    """Reference implementation. Swappable for a coincurve-based one."""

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
