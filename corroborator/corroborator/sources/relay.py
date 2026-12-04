"""Transporte Nostr sobre relays. BORDE. Inyectable (como el `fetch` de Fase C).

El import de `websocket` (websocket-client) es PEREZOSO, dentro de los métodos: así
importar este módulo —y la suite de tests— no exige la dependencia, y las pruebas de
pureza del núcleo no se ven afectadas. Varios relays, ninguno de confianza: se publica
a varios y se lee de varios (replicación).
"""
from __future__ import annotations

import json
from typing import Dict, List, Protocol, Sequence


class Transport(Protocol):
    def publish(self, relays: Sequence[str], event: Dict) -> None: ...
    def fetch(self, relays: Sequence[str], filters: Dict) -> List[Dict]: ...


class WebsocketTransport:
    """Cliente mínimo sobre websocket-client (dep opcional, import perezoso)."""

    def __init__(self, timeout: int = 10) -> None:
        self.timeout = timeout

    def publish(self, relays: Sequence[str], event: Dict) -> None:
        import websocket  # perezoso: solo aquí
        for url in relays:
            ws = websocket.create_connection(url, timeout=self.timeout)
            try:
                ws.send(json.dumps(["EVENT", event]))
                ws.recv()  # OK/NOTICE del relay
            finally:
                ws.close()

    def fetch(self, relays: Sequence[str], filters: Dict) -> List[Dict]:
        import websocket  # perezoso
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
