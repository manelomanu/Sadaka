"""Allowlist dura en el borde del fetch. Invariante 3.

Una URL fuera de la lista —o un redirect que apunte fuera— se rechaza LIMPIAMENTE
(excepción definida, el redirect NUNCA se sigue). Pensado contra trucos SSRF:
se compara el `hostname` parseado (no subcadenas), en minúsculas, por igualdad exacta
contra un `frozenset`, y se exige `https` (bloquea degradación por redirect).
"""
from __future__ import annotations

import urllib.request
from typing import FrozenSet
from urllib.parse import urlsplit


class AllowlistViolation(Exception):
    """La URL (inicial o de un redirect) no está en el allowlist."""


def is_allowed(url: str, allowed_hosts: FrozenSet[str]) -> bool:
    parts = urlsplit(url)
    if parts.scheme != "https":          # bloquea http y degradaciones por redirect
        return False
    host = (parts.hostname or "").lower()  # hostname real: frena foo.evil.com y user@evil.com
    return host in allowed_hosts


def check_allowed(url: str, allowed_hosts: FrozenSet[str]) -> None:
    if not is_allowed(url, allowed_hosts):
        raise AllowlistViolation(f"URL fuera del allowlist (o no-https): {url!r}")


class _AllowlistRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, allowed_hosts: FrozenSet[str]) -> None:
        self.allowed_hosts = allowed_hosts

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not is_allowed(newurl, self.allowed_hosts):
            raise AllowlistViolation(f"redirect hacia fuera del allowlist: {newurl!r}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def build_opener(allowed_hosts: FrozenSet[str]) -> urllib.request.OpenerDirector:
    """Opener que valida cada redirect contra el allowlist antes de seguirlo."""
    return urllib.request.build_opener(_AllowlistRedirectHandler(allowed_hosts))
