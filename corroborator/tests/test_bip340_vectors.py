"""BIP340 schnorr against the OFFICIAL VECTORS (bitcoin/bips, bip-0340).

All rows, both directions: for those carrying a secret key, the signature must
match EXACTLY with that row's `aux_rand`; for ALL, `schnorr_verify` must give the
`verification result` (including the FALSE/malformed ones, which return False, not an exception).
"""
import csv
import pathlib

import pytest

from corroborator.sources import _bip340

CSV = pathlib.Path(__file__).resolve().parent / "fixtures_bip340" / "test-vectors.csv"
ROWS = list(csv.DictReader(CSV.open(encoding="utf-8")))


def test_vectors_loaded():
    assert len(ROWS) >= 15  # the official set has 15+ rows


@pytest.mark.parametrize("row", ROWS, ids=[r["index"] for r in ROWS])
def test_official_bip340_vector(row):
    pub = bytes.fromhex(row["public key"])
    msg = bytes.fromhex(row["message"])
    sig = bytes.fromhex(row["signature"])
    expect_valid = row["verification result"].strip().upper() == "TRUE"

    # SIGN direction (only rows with a secret key): must reproduce the exact signature.
    sk = row["secret key"].strip()
    if sk:
        produced = _bip340.schnorr_sign(msg, bytes.fromhex(sk), bytes.fromhex(row["aux_rand"]))
        assert produced == sig, f"signature != expected in vector {row['index']}"
        assert _bip340.pubkey_gen(bytes.fromhex(sk)) == pub

    # VERIFY direction (all rows): no exception on the malformed ones.
    assert _bip340.schnorr_verify(msg, pub, sig) is expect_valid
