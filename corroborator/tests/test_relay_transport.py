"""Relay transport: no relay is trusted, so one that is down or hostile must not stop the rest.

A fake `websocket` module is injected (the real one is an optional, lazily imported dependency).
"""
import json
import sys
import types

import pytest

from corroborator.sources.relay import WebsocketTransport


class _Conn:
    def __init__(self, script):
        self.script = list(script)
        self.sent = []
        self.closed = False

    def send(self, data):
        self.sent.append(json.loads(data))

    def recv(self):
        if not self.script:
            raise TimeoutError("relay went silent")
        item = self.script.pop(0)
        if isinstance(item, Exception):
            raise item
        return item if isinstance(item, str) else json.dumps(item)

    def close(self):
        self.closed = True


def _install(monkeypatch, behaviours):
    """behaviours: url -> list of messages, or an Exception raised on connect."""
    conns = {}

    def create_connection(url, timeout=None):
        b = behaviours[url]
        if isinstance(b, Exception):
            raise b
        conns[url] = _Conn(b)
        return conns[url]

    monkeypatch.setitem(sys.modules, "websocket", types.SimpleNamespace(create_connection=create_connection))
    return conns


EV = {"id": "aa" * 32, "kind": 1314, "content": "{}"}


def test_fetch_survives_a_dead_relay_and_a_hostile_one(monkeypatch):
    conns = _install(monkeypatch, {
        "wss://down": ConnectionRefusedError("down"),
        "wss://garbage": ["this is not json"],
        "wss://weird": [["EVENT", "sub"], ["EVENT", "sub", "not-a-dict"], ["EVENT", "sub", {"no": "id"}], 7, ["EOSE", "sub"]],
        "wss://good": [["EVENT", "sub", EV], ["EOSE", "sub"]],
    })
    t = WebsocketTransport()
    got = t.fetch(["wss://down", "wss://garbage", "wss://weird", "wss://good"], {"kinds": [1314]})
    assert got == [EV]                                   # the good relay still delivered
    assert set(t.errors) == {"wss://down", "wss://garbage"}
    assert all(c.closed for c in conns.values())         # every opened socket was closed


def test_fetch_is_bounded_when_a_relay_never_sends_eose(monkeypatch):
    endless = [["EVENT", "sub", {"id": f"{i:064x}"}] for i in range(50)]
    _install(monkeypatch, {"wss://endless": endless})
    t = WebsocketTransport(max_messages=10)
    got = t.fetch(["wss://endless"], {})
    assert len(got) == 10                                # stopped at the cap, did not read forever


def test_publish_reaches_the_relays_that_work(monkeypatch):
    conns = _install(monkeypatch, {
        "wss://down": ConnectionRefusedError("down"),
        "wss://good": [["OK", EV["id"], True, ""]],
    })
    t = WebsocketTransport()
    t.publish(["wss://down", "wss://good"], EV)
    assert conns["wss://good"].sent == [["EVENT", EV]]
    assert "wss://down" in t.errors


def test_publish_fails_loudly_if_no_relay_took_the_event(monkeypatch):
    _install(monkeypatch, {"wss://down": ConnectionRefusedError("down")})
    with pytest.raises(ConnectionError):
        WebsocketTransport().publish(["wss://down"], EV)
