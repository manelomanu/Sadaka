"""Nostr events (NIP-01). EDGE: wraps/signs the core's CANONICAL content.

The signed `content` is the core's JCS bytes (single source: `dossier`). The NIP-01
id is NOT JCS: it is sha256 of NIP-01's own serialization of the array
[0, pubkey, created_at, kind, tags, content] — no spaces, positional, and with only
these escapes in strings: \\n \\" \\\\ \\r \\t \\b \\f. They are TWO distinct
serializations (JCS for the payload, NIP-01 for the id); the NIP-01 one is implemented here.

REGULAR (append-only) events: Proposal and Confirmation with distinct kinds so that
a consumer can subscribe by type. Tags are index/filter hints; a reader matches
Proposal↔Confirmation by the Phase C proximity predicate, NEVER by tag equality.
"""
from __future__ import annotations

import hashlib
from typing import Dict, List, Union

from corroborator.dossier import canonical_bytes
from corroborator.schemas import Confirmation, EventProposal, RegionEventProposal

from . import _bip340
from .signing import Signer

# Kinds (regular range 1000–9999, provisional; fixed at the checkpoint).
KIND_PROPOSAL = 1314
KIND_CONFIRMATION = 1315


def _escape(s: str) -> str:
    """NIP-01 string escaping: ONLY these characters, nothing else."""
    out: List[str] = []
    for ch in s:
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        elif ch == "\x08":
            out.append("\\b")
        elif ch == "\x0c":
            out.append("\\f")
        else:
            out.append(ch)
    return "".join(out)


def _quote(s: str) -> str:
    return '"' + _escape(s) + '"'


def _serialize_for_id(pubkey_hex: str, created_at: int, kind: int,
                      tags: List[List[str]], content: str) -> bytes:
    tags_ser = "[" + ",".join(
        "[" + ",".join(_quote(x) for x in tag) + "]" for tag in tags
    ) + "]"
    arr = ("[0," + _quote(pubkey_hex) + "," + str(created_at) + ","
           + str(kind) + "," + tags_ser + "," + _quote(content) + "]")
    return arr.encode("utf-8")


def build_event(signer: Signer, *, kind: int, tags: List[List[str]],
                content: str, created_at: int) -> Dict:
    pubkey_hex = signer.pubkey_xonly().hex()
    eid = hashlib.sha256(_serialize_for_id(pubkey_hex, created_at, kind, tags, content)).hexdigest()
    sig = signer.sign(bytes.fromhex(eid)).hex()
    return {"id": eid, "pubkey": pubkey_hex, "created_at": created_at,
            "kind": kind, "tags": tags, "content": content, "sig": sig}


def verify_event(evt: Dict) -> bool:
    """Verifies id (NIP-01 serialization) + schnorr signature. It authenticates THE AUTHOR;
    it does NOT say the content is true (that is decided by the Phase C confirmation)."""
    try:
        ser = _serialize_for_id(evt["pubkey"], evt["created_at"], evt["kind"],
                                evt["tags"], evt["content"])
        if hashlib.sha256(ser).hexdigest() != evt["id"]:
            return False
        return _bip340.schnorr_verify(bytes.fromhex(evt["id"]),
                                      bytes.fromhex(evt["pubkey"]),
                                      bytes.fromhex(evt["sig"]))
    except (KeyError, ValueError, TypeError):
        return False


def proposal_event(proposal: Union[EventProposal, RegionEventProposal], signer: Signer,
                   *, created_at: int) -> Dict:
    # Same kind for v1 and v2 (append-only); `sv` as an index hint to subscribe by
    # version. The real contract goes in the `content` (schema_version), never in the tag.
    return build_event(
        signer, kind=KIND_PROPOSAL, created_at=created_at,
        tags=[["t", proposal.crisis_type], ["v", proposal.criteria_version],
              ["sv", str(proposal.schema_version)]],
        content=canonical_bytes(proposal).decode("utf-8"),
    )


def confirmation_event(conf: Confirmation, signer: Signer, *, created_at: int,
                       proposal_event_id: str = "", proposer_pubkey: str = "") -> Dict:
    tags = [["t", conf.crisis_type], ["v", conf.criteria_version]]
    if proposal_event_id:   # NON-authoritative pointer to the proposal (thread/discovery)
        tags.append(["e", proposal_event_id])
    if proposer_pubkey:
        tags.append(["p", proposer_pubkey])
    return build_event(
        signer, kind=KIND_CONFIRMATION, created_at=created_at,
        tags=tags, content=canonical_bytes(conf).decode("utf-8"),
    )
