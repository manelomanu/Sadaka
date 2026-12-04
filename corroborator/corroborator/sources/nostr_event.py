"""Eventos Nostr (NIP-01). BORDE: envuelve/firma el contenido CANÓNICO del núcleo.

El `content` firmado son los bytes JCS del núcleo (fuente única: `dossier`). El id de
NIP-01 NO es JCS: es sha256 de la serialización propia de NIP-01 del array
[0, pubkey, created_at, kind, tags, content] — sin espacios, posicional, y con solo
estos escapes en las cadenas: \\n \\" \\\\ \\r \\t \\b \\f. Son DOS serializaciones
distintas (JCS para el payload, NIP-01 para el id); aquí se implementa la de NIP-01.

Eventos REGULARES (append-only): Propuesta y Confirmación con kinds distintos para que
un consumidor pueda suscribirse por tipo. Los tags son pistas de índice/filtrado; un
lector casa Propuesta↔Confirmación por el predicado de proximidad de Fase C, NUNCA por
igualdad de tag.
"""
from __future__ import annotations

import hashlib
from typing import Dict, List, Union

from corroborator.dossier import canonical_bytes
from corroborator.schemas import Confirmation, EventProposal, RegionEventProposal

from . import _bip340
from .signing import Signer

# Kinds (rango regular 1000–9999, provisionales; se fijan en el checkpoint).
KIND_PROPOSAL = 1314
KIND_CONFIRMATION = 1315


def _escape(s: str) -> str:
    """Escape de cadenas de NIP-01: SOLO estos caracteres, nada más."""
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
    """Verifica id (serialización NIP-01) + firma schnorr. Autentica AL AUTOR;
    NO dice que el contenido sea verdad (eso lo decide la confirmación de Fase C)."""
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
    # Mismo kind para v1 y v2 (append-only); `sv` como pista de índice para suscribir por
    # versión. El contrato real va en el `content` (schema_version), nunca en el tag.
    return build_event(
        signer, kind=KIND_PROPOSAL, created_at=created_at,
        tags=[["t", proposal.crisis_type], ["v", proposal.criteria_version],
              ["sv", str(proposal.schema_version)]],
        content=canonical_bytes(proposal).decode("utf-8"),
    )


def confirmation_event(conf: Confirmation, signer: Signer, *, created_at: int,
                       proposal_event_id: str = "", proposer_pubkey: str = "") -> Dict:
    tags = [["t", conf.crisis_type], ["v", conf.criteria_version]]
    if proposal_event_id:   # puntero NO-autoritativo a la propuesta (hilo/descubrimiento)
        tags.append(["e", proposal_event_id])
    if proposer_pubkey:
        tags.append(["p", proposer_pubkey])
    return build_event(
        signer, kind=KIND_CONFIRMATION, created_at=created_at,
        tags=tags, content=canonical_bytes(conf).decode("utf-8"),
    )
