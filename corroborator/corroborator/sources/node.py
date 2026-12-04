"""Orquestación del nodo. BORDE (hace I/O: fetcher de Fase B + transporte Nostr).

NO es un bucle/daemon: `start`/`end` (el "ahora" y la ventana de consulta) y
`created_at` son ENTRADAS INYECTADAS (ops), para que todo sea testeable.

Invariante 4 por CONSTRUCCIÓN: una propuesta entrante (venga de bytes o de un evento
Nostr) solo llega a `parse_incoming_proposal` y a `confirm` (sin red). El fetch SIEMPRE
va a las fuentes del allowlist (`FDSNWS_ENDPOINTS`), nunca a nada de la propuesta ni a
tags/relays. Lo que llega por Nostr pasa por el MISMO camino que en Fase C.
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
    for source in FDSNWS_ENDPOINTS:                          # SIEMPRE el allowlist propio
        own += list(fetch(source, min_magnitude=criteria.min_severity / 10,
                          start=start, end=end))
    return confirm(incoming, evaluate(own, [], criteria), criteria)   # núcleo puro


def _confirm_conflict_against_own(incoming: RegionEventProposal, *,
                                  criteria: Criteria,
                                  ucdp_dataset_file: str,
                                  window_start: int, window_end: int, current_year: int,
                                  ucdp_fetch: Callable[..., Sequence[InstitutionalSignal]],
                                  ocha_fetch: Callable[..., Sequence[InstitutionalSignal]]
                                  ) -> Confirmation:
    # SIEMPRE el allowlist propio (UCDP+OCHA) con la ventana INYECTADA; NADA de la propuesta.
    own: List[InstitutionalSignal] = list(ucdp_fetch(
        ucdp_dataset_file, window_start=window_start, window_end=window_end))
    own += list(ocha_fetch(current_year=current_year))
    own_proposals = evaluate_conflict(own, criteria).proposals        # solo >=2 componentes
    return confirm_conflict(incoming, own_proposals, criteria)        # núcleo puro


def _confirm_incoming(incoming, *,
                      # sismo
                      start: Optional[str], end: Optional[str], criteria: Criteria,
                      fetch: Callable[..., Sequence[InstitutionalSignal]],
                      # conflicto
                      conflict_criteria: Criteria,
                      ucdp_dataset_file: Optional[str],
                      window_start: Optional[int], window_end: Optional[int],
                      current_year: Optional[int],
                      ucdp_fetch: Callable[..., Sequence[InstitutionalSignal]],
                      ocha_fetch: Callable[..., Sequence[InstitutionalSignal]]) -> Confirmation:
    """Despacho por tipo (BORDE). El camino del sismo es el MISMO de siempre (byte-idéntico);
    el de conflicto va al lado. La clase importa: solo (EARTHQUAKE, EventProposal) y
    (CONFLICT, RegionEventProposal) son pares válidos; cualquier otro par (incl. una v1 que
    se dice 'conflict') se rechaza como no soportado."""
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
    incoming = parse_incoming_proposal(raw_proposal)         # dato no confiable -> tipos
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
    """Lee una Propuesta que llega por Nostr. Verifica el SOBRE (firma → autor) ANTES de
    tocar la red; el contenido sigue siendo NO confiable y pasa por el mismo guard de Fase C
    (parse → despacho-por-tipo → fetch del allowlist propio)."""
    if not verify_event(nostr_event):
        raise ValueError("evento Nostr con firma/id inválidos")   # gate de autoría (k-de-n)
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
