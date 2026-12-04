"""NIP-01 event: id serialization, signing/verification, single canonicalization."""
from corroborator.config import V0_EARTHQUAKE_CRITERIA
from corroborator.dossier import canonical_bytes
from corroborator.rules import evaluate
from corroborator.schemas import CONFIRMATION_SCHEMA_VERSION, CONFIRMED, Confirmation
from corroborator.sources.nostr_event import (
    KIND_CONFIRMATION,
    KIND_PROPOSAL,
    _escape,
    _serialize_for_id,
    build_event,
    confirmation_event,
    proposal_event,
    verify_event,
)
from corroborator.sources.signing import Bip340Signer
from tests import fixtures as fx

SIGNER = Bip340Signer(bytes.fromhex("11" * 32))
PROPOSAL = evaluate([fx.USGS, fx.GEOFON], [], V0_EARTHQUAKE_CRITERIA)[0]


# --- NIP-01 id serialization (NOT JCS) ---------------------------------------

def test_nip01_serialization_is_positional_and_unspaced():
    ser = _serialize_for_id("ab" * 32, 123, 1, [["t", "x"]], "hi")
    assert ser == b'[0,"' + b"ab" * 32 + b'",123,1,[["t","x"]],"hi"]'


def test_nip01_escaping_only_the_seven_specials():
    assert _escape('a"b\\c\n\r\t\x08\x0c') == 'a\\"b\\\\c\\n\\r\\t\\b\\f'
    # Nothing else is escaped (neither '/' nor unicode).
    assert _escape("á/ü") == "á/ü"


# --- Signing / verification --------------------------------------------------

def test_proposal_event_verifies_and_carries_canonical_content():
    evt = proposal_event(PROPOSAL, SIGNER, created_at=1_700_000_000)
    assert evt["kind"] == KIND_PROPOSAL
    assert evt["content"].encode("utf-8") == canonical_bytes(PROPOSAL)
    assert verify_event(evt)


def test_tampering_breaks_verification():
    evt = proposal_event(PROPOSAL, SIGNER, created_at=1_700_000_000)
    assert not verify_event({**evt, "content": evt["content"] + " "})     # id no longer matches
    assert not verify_event({**evt, "sig": "00" * 64})                     # bad signature
    assert not verify_event({**evt, "id": "ff" * 32})                      # bad id


def test_confirmation_event_uses_single_core_canonicalizer():
    conf = Confirmation(
        schema_version=CONFIRMATION_SCHEMA_VERSION, status=CONFIRMED, crisis_type="earthquake",
        criteria_version=V0_EARTHQUAKE_CRITERIA.version, matched_point=(10, 20),
        matched_origin_time=1_782_600_000, ambiguous=False, candidates=1,
    )
    cb = canonical_bytes(conf)
    assert b"." not in cb                       # no floats
    assert cb == canonical_bytes(conf)          # deterministic
    evt = confirmation_event(conf, SIGNER, created_at=1_700_000_000, proposal_event_id="aa" * 32)
    assert evt["kind"] == KIND_CONFIRMATION
    assert evt["content"].encode("utf-8") == cb
    assert verify_event(evt)
    assert ["e", "aa" * 32] in evt["tags"]      # non-authoritative pointer
