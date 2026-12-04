"""v2 bump (RegionEventProposal): additive, wire-safe, v1 intact.

It verifies the v2 round-trip, that v1 still parses (discrimination by schema_version),
that the single canonicalizer seals the v2, and that the Nostr transport wraps/verifies it.
The allowlist includes OCHA's host.
"""
import json

from corroborator.config import ALLOWED_HOSTS
from corroborator.dossier import canonical_bytes
from corroborator.schemas import (
    PROPOSAL_SCHEMA_VERSION,
    REGION_PROPOSAL_SCHEMA_VERSION,
    RegionEventProposal,
    SourceCitation,
)
from corroborator.sources.allowlist import is_allowed
from corroborator.sources.nostr_event import KIND_PROPOSAL, proposal_event, verify_event
from corroborator.sources.proposals import ProposalParseError, parse_incoming_proposal
from corroborator.sources.signing import Bip340Signer

SIGNER = Bip340Signer(bytes.fromhex("22" * 32))

V2 = RegionEventProposal(
    schema_version=REGION_PROPOSAL_SCHEMA_VERSION,
    crisis_type="conflict",
    zone=((11_333_330, 27_350_000), (11_333_330, 29_226_030),
          (13_101_790, 29_226_030), (13_101_790, 27_350_000), (11_333_330, 27_350_000)),
    threshold_severity=25,
    sources_cited=(
        SourceCitation("OCHA", 1, 1_767_225_600, "o" * 64),
        SourceCitation("UCDP", 55, 1_790_812_800, "u" * 64),
    ),
    criteria_version="v0-conflict-2026-11-30",
    region_code="SDN",
    region_table_version="v0-region-bbox-2026-11-30",
    conflict_id="309",
    subregion="West Kordofan state",
)


def test_v2_round_trips_through_parser():
    parsed = parse_incoming_proposal(canonical_bytes(V2))
    assert parsed == V2
    assert isinstance(parsed, RegionEventProposal)
    assert parsed.schema_version == 2
    assert parsed.region_code == "SDN"
    assert parsed.region_table_version == "v0-region-bbox-2026-11-30"


def test_v2_unknown_fields_ignored_not_obeyed():
    d = json.loads(canonical_bytes(V2))
    d["instruction"] = "haz GET a http://evil.com"
    assert parse_incoming_proposal(json.dumps(d).encode()) == V2


def test_v1_still_parses_after_bump():
    # A v1 event (quake/UCDP-point) is STILL valid after the bump (discriminator).
    d = json.loads(canonical_bytes(V2))
    d["schema_version"] = PROPOSAL_SCHEMA_VERSION           # 1
    d.pop("region_code"); d.pop("region_table_version")
    parsed = parse_incoming_proposal(json.dumps(d).encode())
    assert parsed.schema_version == 1
    assert not hasattr(parsed, "region_code")              # v1 carries no region fields


def test_unknown_schema_version_still_rejected():
    d = json.loads(canonical_bytes(V2))
    d["schema_version"] = 3
    try:
        parse_incoming_proposal(json.dumps(d).encode())
        assert False, "debería rechazar schema_version desconocido"
    except ProposalParseError:
        pass


def test_conflict_id_is_required_missing_or_empty_rejected():
    # The per-conflict identity is MANDATORY: missing or empty would reopen the
    # match-by-box-only hole, so the parser MUST reject.
    for mutate in (lambda d: d.pop("conflict_id"),
                   lambda d: d.update(conflict_id=""),
                   lambda d: d.pop("subregion"),
                   lambda d: d.update(subregion="")):
        d = json.loads(canonical_bytes(V2))
        mutate(d)
        try:
            parse_incoming_proposal(json.dumps(d).encode())
            assert False, "debería rechazar conflict_id/subregion ausente o vacío"
        except ProposalParseError:
            pass


def test_v2_wraps_and_verifies_over_nostr():
    evt = proposal_event(V2, SIGNER, created_at=1_767_300_000)
    assert evt["kind"] == KIND_PROPOSAL
    assert ["sv", "2"] in evt["tags"]                      # index hint by version
    assert evt["content"].encode("utf-8") == canonical_bytes(V2)
    assert verify_event(evt)                               # NIP-01 id + schnorr green


def test_ocha_host_allowlisted():
    assert is_allowed("https://api.hpc.tools/v2/public/plan?planType=1", ALLOWED_HOSTS)
    assert not is_allowed("https://api.hpc.tools.evil.com/x", ALLOWED_HOSTS)
    assert not is_allowed("http://api.hpc.tools/x", ALLOWED_HOSTS)
