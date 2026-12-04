"""Node orchestration. EDGE (does I/O: Phase B fetcher + Nostr transport).

It is NOT a loop/daemon: `start`/`end` (the "now" and the query window) and
`created_at` are INJECTED INPUTS (ops), so everything is testable.

Invariant 4 by CONSTRUCTION: an incoming proposal (whether from bytes or from a Nostr
event) only reaches `parse_incoming_proposal` and `confirm` (no network). The fetch ALWAYS
goes to the allowlist sources (`FDSNWS_ENDPOINTS`), never to anything in the proposal or
to tags/relays. What arrives over Nostr goes through the SAME path as in Phase C.
"""
from __future__ import annotations

from typing import Callable, Dict, List, Optional, Sequence

from corroborator.config import (
    FDSNWS_ENDPOINTS,
    V0_CONFLICT_CRITERIA,
    V0_EARTHQUAKE_CRITERIA,
)
from corroborator.confirmation import confirm, confirm_conflict
from corroborator.rules import evaluate, evaluate_conflict
from corroborator.schemas import (
    CONFLICT,
    EARTHQUAKE,
    Confirmation,
    Criteria,
    EventProposal,
    InstitutionalSignal,
    RegionEventProposal,
)

from .fdsnws import fetch_signals
from .nostr_event import confirmation_event, proposal_event, verify_event
from .ocha import fetch_signals as ocha_fetch_signals
from .proposals import parse_incoming_proposal
from .relay import Transport
from .signing import Signer
from .ucdp import fetch_incidents as ucdp_fetch_incidents


def _confirm_against_own(incoming: EventProposal, *, start: str, end: str,
                         criteria: Criteria,
                         fetch: Callable[..., Sequence[InstitutionalSignal]]) -> Confirmation:
    own: List[InstitutionalSignal] = []
    for source in FDSNWS_ENDPOINTS:                          # ALWAYS the node's own allowlist
        own += list(fetch(source, min_magnitude=criteria.min_severity / 10,
                          start=start, end=end))
    return confirm(incoming, evaluate(own, [], criteria), criteria)   # pure core


def _confirm_conflict_against_own(incoming: RegionEventProposal, *,
                                  criteria: Criteria,
                                  ucdp_dataset_file: str,
                                  window_start: int, window_end: int, current_year: int,
                                  ucdp_fetch: Callable[..., Sequence[InstitutionalSignal]],
                                  ocha_fetch: Callable[..., Sequence[InstitutionalSignal]]
                                  ) -> Confirmation:
    # ALWAYS the node's own allowlist (UCDP+OCHA) with the INJECTED window; NOTHING from the proposal.
    own: List[InstitutionalSignal] = list(ucdp_fetch(
        ucdp_dataset_file, window_start=window_start, window_end=window_end))
    own += list(ocha_fetch(current_year=current_year))
    own_proposals = evaluate_conflict(own, criteria).proposals        # only >=2 components
    return confirm_conflict(incoming, own_proposals, criteria)        # pure core


def _confirm_incoming(incoming, *,
                      # quake
                      start: Optional[str], end: Optional[str], criteria: Criteria,
                      fetch: Callable[..., Sequence[InstitutionalSignal]],
                      # conflict
                      conflict_criteria: Criteria,
                      ucdp_dataset_file: Optional[str],
                      window_start: Optional[int], window_end: Optional[int],
                      current_year: Optional[int],
                      ucdp_fetch: Callable[..., Sequence[InstitutionalSignal]],
                      ocha_fetch: Callable[..., Sequence[InstitutionalSignal]]) -> Confirmation:
    """Dispatch by type (EDGE). The quake path is the SAME as always (byte-identical);
    the conflict one sits beside it. The class matters: only (EARTHQUAKE, EventProposal) and
    (CONFLICT, RegionEventProposal) are valid pairs; any other pair (incl. a v1 that
    claims to be 'conflict') is rejected as unsupported."""
    if isinstance(incoming, RegionEventProposal) and incoming.crisis_type == CONFLICT:
        return _confirm_conflict_against_own(
            incoming, criteria=conflict_criteria, ucdp_dataset_file=ucdp_dataset_file,
            window_start=window_start, window_end=window_end, current_year=current_year,
            ucdp_fetch=ucdp_fetch, ocha_fetch=ocha_fetch)
    if isinstance(incoming, EventProposal) and incoming.crisis_type == EARTHQUAKE:
        return _confirm_against_own(incoming, start=start, end=end, criteria=criteria, fetch=fetch)
    raise ValueError(f"tipo/esquema de propuesta no soportado: {incoming.crisis_type!r}")


def process_incoming(raw_proposal: bytes, *,
                     start: Optional[str] = None, end: Optional[str] = None,
                     criteria: Criteria = V0_EARTHQUAKE_CRITERIA,
                     fetch: Callable[..., Sequence[InstitutionalSignal]] = fetch_signals,
                     conflict_criteria: Criteria = V0_CONFLICT_CRITERIA,
                     ucdp_dataset_file: Optional[str] = None,
                     window_start: Optional[int] = None, window_end: Optional[int] = None,
                     current_year: Optional[int] = None,
                     ucdp_fetch: Callable[..., Sequence[InstitutionalSignal]] = ucdp_fetch_incidents,
                     ocha_fetch: Callable[..., Sequence[InstitutionalSignal]] = ocha_fetch_signals
                     ) -> Confirmation:
    incoming = parse_incoming_proposal(raw_proposal)         # untrusted data -> types
    return _confirm_incoming(
        incoming, start=start, end=end, criteria=criteria, fetch=fetch,
        conflict_criteria=conflict_criteria, ucdp_dataset_file=ucdp_dataset_file,
        window_start=window_start, window_end=window_end, current_year=current_year,
        ucdp_fetch=ucdp_fetch, ocha_fetch=ocha_fetch)


def receive_and_confirm(nostr_event: Dict, *,
                        start: Optional[str] = None, end: Optional[str] = None,
                        criteria: Criteria = V0_EARTHQUAKE_CRITERIA,
                        fetch: Callable[..., Sequence[InstitutionalSignal]] = fetch_signals,
                        conflict_criteria: Criteria = V0_CONFLICT_CRITERIA,
                        ucdp_dataset_file: Optional[str] = None,
                        window_start: Optional[int] = None, window_end: Optional[int] = None,
                        current_year: Optional[int] = None,
                        ucdp_fetch: Callable[..., Sequence[InstitutionalSignal]] = ucdp_fetch_incidents,
                        ocha_fetch: Callable[..., Sequence[InstitutionalSignal]] = ocha_fetch_signals
                        ) -> Confirmation:
    """Reads a Proposal arriving over Nostr. It verifies the ENVELOPE (signature → author) BEFORE
    touching the network; the content remains UNtrusted and goes through the same Phase C guard
    (parse → dispatch-by-type → fetch from the node's own allowlist)."""
    if not verify_event(nostr_event):
        raise ValueError("evento Nostr con firma/id inválidos")   # authorship gate (k-of-n)
    incoming = parse_incoming_proposal(nostr_event["content"].encode("utf-8"))
    return _confirm_incoming(
        incoming, start=start, end=end, criteria=criteria, fetch=fetch,
        conflict_criteria=conflict_criteria, ucdp_dataset_file=ucdp_dataset_file,
        window_start=window_start, window_end=window_end, current_year=current_year,
        ucdp_fetch=ucdp_fetch, ocha_fetch=ocha_fetch)


def publish_proposal(proposal: EventProposal, signer: Signer, transport: Transport,
                     relays: Sequence[str], *, created_at: int) -> Dict:
    evt = proposal_event(proposal, signer, created_at=created_at)
    transport.publish(relays, evt)
    return evt


def publish_confirmation(conf: Confirmation, signer: Signer, transport: Transport,
                         relays: Sequence[str], *, created_at: int,
                         proposal_event_id: str = "", proposer_pubkey: str = "") -> Dict:
    evt = confirmation_event(conf, signer, created_at=created_at,
                             proposal_event_id=proposal_event_id, proposer_pubkey=proposer_pubkey)
    transport.publish(relays, evt)
    return evt
