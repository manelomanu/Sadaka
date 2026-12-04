"""Hard allowlist at the fetch edge. Invariant 3.

A URL off the list —or a redirect pointing off it— is rejected CLEANLY (a defined
exception; the redirect is NEVER followed). Designed against SSRF tricks: the parsed
`hostname` is compared (not substrings), lowercased, by exact equality against a
`frozenset`, and `https` is required (it blocks downgrade by redirect).
"""
from __future__ import annotations

import urllib.request
from typing import FrozenSet
from urllib.parse import urlsplit


class AllowlistViolation(Exception):
    """The URL (initial or from a redirect) is not in the allowlist."""


def is_allowed(url: str, allowed_hosts: FrozenSet[str]) -> bool:
    parts = urlsplit(url)
    if parts.scheme != "https":          # blocks http and downgrades by redirect
        return False
    host = (parts.hostname or "").lower()  # real hostname: stops foo.evil.com and user@evil.com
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
    """Opener that validates each redirect against the allowlist before following it."""
    return urllib.request.build_opener(_AllowlistRedirectHandler(allowed_hosts))
