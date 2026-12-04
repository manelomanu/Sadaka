"""schnorr BIP340 contra los VECTORES OFICIALES (bitcoin/bips, bip-0340).

Todas las filas, ambas direcciones: para las que traen clave secreta, la firma debe
coincidir EXACTA con `aux_rand` de esa fila; para TODAS, `schnorr_verify` debe dar el
`verification result` (incluidas las FALSE/malformadas, que devuelven False, no excepción).
"""
import csv
import pathlib

import pytest

from corroborator.sources import _bip340

CSV = pathlib.Path(__file__).resolve().parent / "fixtures_bip340" / "test-vectors.csv"
ROWS = list(csv.DictReader(CSV.open(encoding="utf-8")))


def test_vectors_loaded():
    assert len(ROWS) >= 15  # el set oficial tiene 15+ filas


@pytest.mark.parametrize("row", ROWS, ids=[r["index"] for r in ROWS])
def test_official_bip340_vector(row):
    pub = bytes.fromhex(row["public key"])
    msg = bytes.fromhex(row["message"])
    sig = bytes.fromhex(row["signature"])
    expect_valid = row["verification result"].strip().upper() == "TRUE"

    # Dirección FIRMA (solo filas con clave secreta): debe reproducir la firma exacta.
    sk = row["secret key"].strip()
    if sk:
        produced = _bip340.schnorr_sign(msg, bytes.fromhex(sk), bytes.fromhex(row["aux_rand"]))
        assert produced == sig, f"firma != esperada en vector {row['index']}"
        assert _bip340.pubkey_gen(bytes.fromhex(sk)) == pub

    # Dirección VERIFICA (todas las filas): sin excepción en las malformadas.
    assert _bip340.schnorr_verify(msg, pub, sig) is expect_valid
