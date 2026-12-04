"""Cross-test against an INDEPENDENT impl. (nostr-tools v2). Hermetic.

Two independent implementations agreeing on the id IS the proof that the transport
interoperates (if the id serialization were wrong, real relays would reject our
events). The expected ids and an event signed by nostr-tools were generated once
with nostr-tools v2 and are kept as fixtures; here they are re-asserted without
node. The crypto is also anchored to the official vectors (test_bip340_vectors).
"""
import hashlib
import json
import pathlib

from corroborator.sources.nostr_event import _serialize_for_id, verify_event

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_nostr_interop"
VECTORS = json.loads((FIX / "vectors.json").read_text(encoding="utf-8"))
NT_SIGNED = json.loads((FIX / "signed_by_nostr_tools.json").read_text(encoding="utf-8"))


def test_our_event_id_matches_nostr_tools_for_all_vectors():
    # Varied cases: unicode, quotes, slash, backslash, escapable controls,
    # empty, multiple tags, unicode in a tag, and a real dossier.
    assert len(VECTORS) >= 7
    for v in VECTORS:
        our = hashlib.sha256(
            _serialize_for_id(v["pubkey"], v["created_at"], v["kind"], v["tags"], v["content"])
        ).hexdigest()
        assert our == v["id"], f"id NIP-01 divergente para content={v['content'][:24]!r}"


def test_we_verify_an_event_signed_by_nostr_tools():
    # their-sign -> our-verify (serialization + schnorr in the opposite direction).
    assert verify_event(NT_SIGNED)


def test_we_reject_a_tampered_nostr_tools_event():
    assert not verify_event({**NT_SIGNED, "content": NT_SIGNED["content"] + "x"})
