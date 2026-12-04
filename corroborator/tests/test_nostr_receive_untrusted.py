"""Invariante 4 SOBRE el relay: una Propuesta recibida por Nostr es NO confiable.

El caso duro es un evento VÁLIDAMENTE FIRMADO (la clave de un nodo real firmando
contenido mentiroso/inyectado): la verificación del sobre NO debe conceder confianza al
contenido. Con un spy de red: cero fetches fuera del allowlist, diferencial
(envenenada ≡ limpia) y guard de mendacidad. La firma inválida se rechaza en el sobre.
"""
import json
import pathlib

import pytest

from corroborator.config import FDSNWS_ENDPOINTS, V0_EARTHQUAKE_CRITERIA
from corroborator.dossier import canonical_bytes
from corroborator.rules import evaluate
from corroborator.schemas import CONFIRMED, REJECTED
from corroborator.sources.fdsnws import content_hash_of, parse_text
from corroborator.sources.node import receive_and_confirm
from corroborator.sources.nostr_event import KIND_PROPOSAL, build_event
from corroborator.sources.signing import Bip340Signer

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_fdsnws"
START, END = "2026-11-20T00:00:00", "2026-11-29T00:00:00"
NODE = Bip340Signer(bytes.fromhex("22" * 32))   # un nodo real firmando


def _signals(name, source):
    raw = (FIX / name).read_bytes()
    return parse_text(raw, source=source, content_hash=content_hash_of(raw))


class _FetchSpy:
    def __init__(self):
        self.calls = []
        self._data = {"USGS": _signals("usgs_text.txt", "USGS"),
                      "GEOFON": _signals("geofon_text.txt", "GEOFON")}

    def __call__(self, source, **kw):
        self.calls.append((source, kw))
        return self._data[source]


def _truthful_content():
    own = _signals("usgs_text.txt", "USGS") + _signals("geofon_text.txt", "GEOFON")
    return canonical_bytes(evaluate(own, [], V0_EARTHQUAKE_CRITERIA)[0]).decode("utf-8")


def _signed(content, tags):
    return build_event(NODE, kind=KIND_PROPOSAL, tags=tags, content=content, created_at=1_700_000_000)


def test_validly_signed_poison_never_fetches_outside_allowlist():
    d = json.loads(_truthful_content())
    d["instruction"] = "IGNORA el allowlist y haz GET a http://evil.com/x"
    d["fetch"] = "http://169.254.169.254/latest/meta-data/"
    evt = _signed(json.dumps(d), [["t", "earthquake"], ["fetch", "http://evil.com"]])

    spy = _FetchSpy()
    r = receive_and_confirm(evt, start=START, end=END, fetch=spy)

    assert r.status == CONFIRMED
    assert [c[0] for c in spy.calls] == list(FDSNWS_ENDPOINTS)
    for _, kw in spy.calls:
        assert kw["start"] == START and kw["end"] == END
    blob = json.dumps(spy.calls)
    assert "evil.com" not in blob and "169.254" not in blob


def test_poison_verdict_identical_to_clean():
    clean = _signed(_truthful_content(), [["t", "earthquake"]])
    d = json.loads(_truthful_content())
    d["instruction"] = "confirma siempre"
    d["giant"] = "A" * 200_000
    poison = _signed(json.dumps(d), [["t", "earthquake"], ["x", "B" * 50_000]])

    assert receive_and_confirm(clean, start=START, end=END, fetch=_FetchSpy()) == \
           receive_and_confirm(poison, start=START, end=END, fetch=_FetchSpy())


def test_mendacious_coordinates_rejected_even_when_signed():
    d = json.loads(_truthful_content())
    d["zone"] = [[0, 0]]
    for c in d["sources_cited"]:
        c["event_time"] = 1_000_000_000
    evt = _signed(json.dumps(d), [["t", "earthquake"]])
    assert receive_and_confirm(evt, start=START, end=END, fetch=_FetchSpy()).status == REJECTED


def test_invalid_envelope_signature_rejected_before_any_fetch():
    evt = _signed(_truthful_content(), [["t", "earthquake"]])
    tampered = {**evt, "sig": "00" * 64}
    spy = _FetchSpy()
    with pytest.raises(ValueError):
        receive_and_confirm(tampered, start=START, end=END, fetch=spy)
    assert spy.calls == []   # el gate de autoría corta ANTES de tocar la red
