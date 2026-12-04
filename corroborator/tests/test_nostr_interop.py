"""Prueba cruzada contra una impl. INDEPENDIENTE (nostr-tools v2). Hermética.

Dos implementaciones independientes coincidiendo en el id ES la prueba de que el
transporte interopera (si la serialización del id estuviera mal, los relays reales
rechazarían nuestros eventos). Los ids esperados y un evento firmado por nostr-tools
se generaron una vez con nostr-tools v2 y quedan como fixtures; aquí se re-aseguran
sin node. La cripto además está anclada a los vectores oficiales (test_bip340_vectors).
"""
import hashlib
import json
import pathlib

from corroborator.sources.nostr_event import _serialize_for_id, verify_event

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_nostr_interop"
VECTORS = json.loads((FIX / "vectors.json").read_text(encoding="utf-8"))
NT_SIGNED = json.loads((FIX / "signed_by_nostr_tools.json").read_text(encoding="utf-8"))


def test_our_event_id_matches_nostr_tools_for_all_vectors():
    # Casos variados: unicode, comillas, barra, backslash, controles escapables,
    # vacío, tags múltiples, unicode en tag, y un expediente real.
    assert len(VECTORS) >= 7
    for v in VECTORS:
        our = hashlib.sha256(
            _serialize_for_id(v["pubkey"], v["created_at"], v["kind"], v["tags"], v["content"])
        ).hexdigest()
        assert our == v["id"], f"id NIP-01 divergente para content={v['content'][:24]!r}"


def test_we_verify_an_event_signed_by_nostr_tools():
    # their-sign -> our-verify (serialización + schnorr en la dirección contraria).
    assert verify_event(NT_SIGNED)


def test_we_reject_a_tampered_nostr_tools_event():
    assert not verify_event({**NT_SIGNED, "content": NT_SIGNED["content"] + "x"})
