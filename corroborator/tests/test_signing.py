"""Identity derivation and signing behind the thin interface."""
import secrets

from corroborator.sources import _bip340
from corroborator.sources.signing import Bip340Signer, IDENTITY_LABEL, derive_secret

MASTER = b"clave-maestra-de-prueba-no-usar-en-produccion"


def test_derive_is_deterministic_and_valid():
    a = derive_secret(MASTER)
    b = derive_secret(MASTER)
    assert a == b
    k = int.from_bytes(a, "big")
    assert 1 <= k < _bip340.n


def test_derive_label_changes_identity():
    assert derive_secret(MASTER) != derive_secret(MASTER, b"sadaka:corroborator:nostr:identity:v2")
    assert IDENTITY_LABEL == b"sadaka:corroborator:nostr:identity:v1"


def test_signer_sign_verify_roundtrip():
    signer = Bip340Signer.from_master_key(MASTER)
    pk = signer.pubkey_xonly()
    assert len(pk) == 32
    msg = secrets.token_bytes(32)
    sig = signer.sign(msg)
    assert len(sig) == 64
    assert _bip340.schnorr_verify(msg, pk, sig)


def test_signer_uses_derived_identity():
    assert Bip340Signer.from_master_key(MASTER).pubkey_xonly() == _bip340.pubkey_gen(derive_secret(MASTER))
