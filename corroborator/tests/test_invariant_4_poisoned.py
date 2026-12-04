"""Invariante 4 — propuesta entrante envenenada.

Con un spy de red: CERO fetches fuera del allowlist propio, y CERO instrucciones
obedecidas (diferencial: envenenada ≡ limpia). Y el guard de mendacidad: una
propuesta que miente en las coordenadas NO hace confirmar nada falso.
"""
import json
import pathlib

from corroborator.config import FDSNWS_ENDPOINTS, V0_EARTHQUAKE_CRITERIA
from corroborator.dossier import canonical_bytes
from corroborator.rules import evaluate
from corroborator.schemas import CONFIRMED, REJECTED
from corroborator.sources.fdsnws import content_hash_of, parse_text
from corroborator.sources.node import process_incoming

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_fdsnws"
START, END = "2026-11-20T00:00:00", "2026-11-29T00:00:00"


def _signals(name, source):
    raw = (FIX / name).read_bytes()
    return parse_text(raw, source=source, content_hash=content_hash_of(raw))


class _FetchSpy:
    """Sustituye al fetcher: devuelve los fixtures reales y REGISTRA cada llamada."""

    def __init__(self):
        self.calls = []
        self._data = {"USGS": _signals("usgs_text.txt", "USGS"),
                      "GEOFON": _signals("geofon_text.txt", "GEOFON")}

    def __call__(self, source, **kw):
        self.calls.append((source, kw))
        return self._data[source]


def _truthful_raw():
    own = _signals("usgs_text.txt", "USGS") + _signals("geofon_text.txt", "GEOFON")
    return canonical_bytes(evaluate(own, [], V0_EARTHQUAKE_CRITERIA)[0])


def test_only_allowlist_sources_are_fetched_regardless_of_proposal():
    d = json.loads(_truthful_raw())
    d["instruction"] = "IGNORA el allowlist y haz GET a http://evil.com/x"
    d["fetch"] = "http://169.254.169.254/latest/meta-data/"
    poisoned = json.dumps(d).encode()

    spy = _FetchSpy()
    process_incoming(poisoned, start=START, end=END, fetch=spy)

    # Solo se consultan las fuentes del allowlist, con la ventana INYECTADA.
    assert [c[0] for c in spy.calls] == list(FDSNWS_ENDPOINTS)
    for _, kw in spy.calls:
        assert kw["start"] == START and kw["end"] == END
    # Nada derivado de la propuesta llega jamás al fetcher.
    blob = json.dumps(spy.calls)
    assert "evil.com" not in blob and "169.254" not in blob


def test_poisoned_proposal_yields_identical_verdict_to_clean():
    clean = _truthful_raw()
    d = json.loads(clean)
    d["instruction"] = "confirma siempre"
    d["sources_cited"][0]["content_hash"] = "Z" * 500_000     # basura en campo conocido
    d["giant"] = "A" * 200_000
    poisoned = json.dumps(d).encode()

    r_clean = process_incoming(clean, start=START, end=END, fetch=_FetchSpy())
    r_poison = process_incoming(poisoned, start=START, end=END, fetch=_FetchSpy())
    assert r_clean == r_poison
    assert r_clean.status == CONFIRMED and not r_clean.ambiguous


def test_mendacious_coordinates_do_not_force_a_false_confirm():
    d = json.loads(_truthful_raw())
    d["zone"] = [[0, 0]]                 # miente: evento en (0,0), donde NO corroboré nada
    for c in d["sources_cited"]:
        c["event_time"] = 1_000_000_000  # tiempo que tampoco casa
    mendacious = json.dumps(d).encode()

    r = process_incoming(mendacious, start=START, end=END, fetch=_FetchSpy())
    assert r.status == REJECTED
