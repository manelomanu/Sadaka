"""Nostr transport over relays. EDGE. Injectable (like the Phase C `fetch`).

The import of `websocket` (websocket-client) is LAZY, inside the methods: that way
importing this module —and the test suite— does not require the dependency, and the
core purity tests are not affected. Several relays, none trusted: it publishes
to several and reads from several (replication).
"""
from __future__ import annotations

import json
from typing import Dict, List, Protocol, Sequence


class Transport(Protocol):
    def publish(self, relays: Sequence[str], event: Dict) -> None: ...
    def fetch(self, relays: Sequence[str], filters: Dict) -> List[Dict]: ...


class WebsocketTransport:
    """Minimal client over websocket-client (optional dep, lazy import)."""

    # No relay is trusted: one that is down, slow, or hostile must not stop the others.
    # Each relay is isolated (its failure is recorded, not raised) and what is read from
    # it is bounded in number of messages and in time.
    def __init__(self, timeout: int = 10, max_messages: int = 5000,
                 max_seconds: float = 60.0) -> None:
        self.timeout = timeout
        self.max_messages = max_messages
        self.max_seconds = max_seconds
        self.errors: Dict[str, str] = {}   # relay url -> last failure (diagnostics)

    def publish(self, relays: Sequence[str], event: Dict) -> None:
        import websocket  # lazy: only here
        ok = 0
        for url in relays:
            try:
                ws = websocket.create_connection(url, timeout=self.timeout)
                try:
                    ws.send(json.dumps(["EVENT", event]))
                    ws.recv()  # OK/NOTICE from the relay
                    ok += 1
                finally:
                    ws.close()
            except Exception as e:  # noqa: BLE001 - any relay failure is isolated
                self.errors[url] = f"{type(e).__name__}: {e}"
        if relays and ok == 0:
            raise ConnectionError("the event could not be published to any relay")

    def fetch(self, relays: Sequence[str], filters: Dict) -> List[Dict]:
        import time
        import websocket  # lazy
        seen: Dict[str, Dict] = {}
        for url in relays:
            try:
                ws = websocket.create_connection(url, timeout=self.timeout)
                try:
                    ws.send(json.dumps(["REQ", "sadaka", filters]))
                    deadline = time.monotonic() + self.max_seconds
                    for _ in range(self.max_messages):
                        if time.monotonic() > deadline:
                            break
                        msg = json.loads(ws.recv())
                        if not isinstance(msg, list) or not msg:
                            continue
                        if msg[0] == "EVENT" and len(msg) >= 3 and isinstance(msg[2], dict):
                            ev = msg[2]
                            if isinstance(ev.get("id"), str):
                                seen[ev["id"]] = ev
                        elif msg[0] == "EOSE":
                            ws.send(json.dumps(["CLOSE", "sadaka"]))
                            break
                finally:
                    ws.close()
            except Exception as e:  # noqa: BLE001 - any relay failure is isolated
                self.errors[url] = f"{type(e).__name__}: {e}"
        return list(seen.values())
