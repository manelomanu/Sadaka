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

    def __init__(self, timeout: int = 10) -> None:
        self.timeout = timeout

    def publish(self, relays: Sequence[str], event: Dict) -> None:
        import websocket  # lazy: only here
        for url in relays:
            ws = websocket.create_connection(url, timeout=self.timeout)
            try:
                ws.send(json.dumps(["EVENT", event]))
                ws.recv()  # OK/NOTICE from the relay
            finally:
                ws.close()

    def fetch(self, relays: Sequence[str], filters: Dict) -> List[Dict]:
        import websocket  # lazy
        seen: Dict[str, Dict] = {}
        for url in relays:
            ws = websocket.create_connection(url, timeout=self.timeout)
            try:
                ws.send(json.dumps(["REQ", "sadaka", filters]))
                while True:
                    msg = json.loads(ws.recv())
                    if msg[0] == "EVENT":
                        ev = msg[2]
                        seen[ev["id"]] = ev
                    elif msg[0] == "EOSE":
                        ws.send(json.dumps(["CLOSE", "sadaka"]))
                        break
            finally:
                ws.close()
        return list(seen.values())
