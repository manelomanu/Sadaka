"""Invariant 3 — hard allowlist + off-list redirect rejected (adversarial)."""
import email.message
import urllib.request

import pytest

from corroborator.config import ALLOWED_HOSTS
from corroborator.sources.allowlist import (
    AllowlistViolation,
    _AllowlistRedirectHandler,
    check_allowed,
    is_allowed,
)

OK = "https://earthquake.usgs.gov/fdsnws/event/1/query?format=text"
OK2 = "https://geofon.gfz.de/fdsnws/event/1/query"


def test_allows_listed_https_hosts():
    assert is_allowed(OK, ALLOWED_HOSTS)
    assert is_allowed(OK2, ALLOWED_HOSTS)


def test_rejects_offlist_and_ssrf_tricks():
    assert not is_allowed("https://evil.com/x", ALLOWED_HOSTS)
    # deceptive subdomain: foo.evil.com is NOT earthquake.usgs.gov
    assert not is_allowed("https://earthquake.usgs.gov.evil.com/x", ALLOWED_HOSTS)
    # userinfo trick: the real host is evil.com
    assert not is_allowed("https://earthquake.usgs.gov@evil.com/x", ALLOWED_HOSTS)
    # downgrade to http
    assert not is_allowed("http://earthquake.usgs.gov/x", ALLOWED_HOSTS)


def test_check_allowed_raises_cleanly_offlist():
    with pytest.raises(AllowlistViolation):
        check_allowed("https://evil.com/x", ALLOWED_HOSTS)


def _redirect(newurl):
    """Invokes the handler's redirect_request as urllib would on a 302."""
    handler = _AllowlistRedirectHandler(ALLOWED_HOSTS)
    req = urllib.request.Request(OK)
    return handler.redirect_request(req, fp=None, code=302, msg="Found",
                                    headers=email.message.Message(), newurl=newurl)


def test_redirect_out_of_allowlist_is_rejected_not_followed():
    with pytest.raises(AllowlistViolation):
        _redirect("https://evil.com/pwn")


def test_redirect_within_allowlist_is_allowed():
    new_req = _redirect("https://geofon.gfz.de/fdsnws/event/1/query")
    assert isinstance(new_req, urllib.request.Request)
