"""A source cannot knock the analysis over: downloads are capped and one unreadable
row/line/entry is skipped instead of discarding everything else.

Skipping can only REMOVE signals (fewer confirmations), never add them."""
import io
import json

import pytest

from corroborator.sources import fdsnws, ocha, ucdp
from corroborator.sources.allowlist import ResponseTooLarge, read_capped

USGS_URL = "https://earthquake.usgs.gov/fdsnws/event/1/query?format=text"


# ---------- download caps ----------

def test_read_capped_returns_the_body_up_to_the_cap():
    assert read_capped(io.BytesIO(b"x" * 100), 100) == b"x" * 100


def test_read_capped_refuses_a_larger_body_instead_of_truncating():
    with pytest.raises(ResponseTooLarge):
        read_capped(io.BytesIO(b"x" * 101), 100)


class _EndlessBody(io.RawIOBase):
    """A body that never ends; counts how much was actually read from it."""

    def __init__(self):
        self.served = 0

    def readable(self):
        return True

    def read(self, n=-1):
        assert n is not None and n >= 0, "the body must never be read without a limit"
        self.served += n
        return b"\0" * n


class _FakeOpener:
    def __init__(self, body):
        self.body = body

    def open(self, url, timeout=None):
        return self.body


@pytest.mark.parametrize("module", [fdsnws, ucdp, ocha])
def test_every_source_stops_reading_an_endless_answer(monkeypatch, module):
    body = _EndlessBody()
    monkeypatch.setattr(module, "build_opener", lambda allowed: _FakeOpener(body))
    with pytest.raises(ResponseTooLarge):
        module.fetch_raw(USGS_URL, max_bytes=1000)
    assert body.served == 1001          # one byte past the cap, to notice; nothing more


def test_caps_are_set_by_default():
    for module in (fdsnws, ucdp, ocha):
        assert 0 < module.MAX_RESPONSE_BYTES <= 64 * 1024 * 1024


# ---------- one bad line does not discard the rest ----------

FDSN_HEADER = "#EventID | Time | Latitude | Longitude | Depth/km | Author | Catalog | Contributor | ContributorID | MagType | Magnitude | MagAuthor | EventLocationName\n"
FDSN_GOOD_1 = "us1|2026-10-01T10:00:00|38.10|-1.20|10|us|us|us|us1|mww|6.4|us|Somewhere\n"
FDSN_GOOD_2 = "us2|2026-10-02T11:30:00.123|-12.50|130.00|35|us|us|us|us2|mww|7.1|us|Elsewhere\n"
FDSN_BAD = [
    "us3|2026-10-03T00:00:00|38.10|-1.20|10|us|us|us|us3|mww|six|us|Bad magnitude\n",
    "us4|not-a-date|38.10|-1.20|10|us|us|us|us4|mww|6.0|us|Bad date\n",
    "us5|2026-10-03T00:00:00|north|-1.20|10|us|us|us|us5|mww|6.0|us|Bad latitude\n",
    "us6|2026-10-03T00:00:00|38.10|-1.20|10|us|us|us|us6|mww|inf|us|Infinite magnitude\n",
    "us7|2026-10-03T00:00:00\n",
]


def test_fdsnws_skips_unreadable_lines_and_keeps_the_rest():
    raw = (FDSN_HEADER + FDSN_GOOD_1 + "".join(FDSN_BAD) + FDSN_GOOD_2).encode()
    sigs = fdsnws.parse_text(raw, source="usgs", content_hash="h")
    assert [s.severity for s in sigs] == [64, 71]


def test_fdsnws_survives_bytes_that_are_not_utf8():
    raw = FDSN_HEADER.encode() + FDSN_GOOD_1.encode() + b"us9|\xff\xfe|1|2|3\n" + FDSN_GOOD_2.encode()
    assert len(fdsnws.parse_text(raw, source="usgs", content_hash="h")) == 2


UCDP_HEADER = "id,conflict_new_id,conflict_name,adm_1,adm_2,country,region,latitude,longitude,where_prec,date_prec,date_start,date_end,best\n"
UCDP_GOOD_1 = "1,309,Sudan: Government,West Kordofan state,X,Sudan,Africa,13.10,29.22,1,4,2026-10-01 00:00:00.000,2026-10-02 00:00:00.000,42\n"
UCDP_GOOD_2 = "2,309,Sudan: Government,North Darfur state,Y,Sudan,Africa,13.60,25.35,2,1,2026-10-05 00:00:00.000,2026-10-05 00:00:00.000,7\n"
UCDP_BAD = [
    "3,309,Sudan: Government,West Kordofan state,X,Sudan,Africa,13.10,29.22,1,4,2026-10-01 00:00:00.000,2026-10-02 00:00:00.000,many\n",
    "4,309,Sudan: Government,West Kordofan state,X,Sudan,Africa,13.10,29.22,1,4,yesterday,2026-10-02 00:00:00.000,3\n",
    "5,309,Sudan: Government,West Kordofan state,X,Sudan,Africa,north,29.22,1,4,2026-10-01 00:00:00.000,2026-10-02 00:00:00.000,3\n",
    "6,309,Sudan: Government,West Kordofan state\n",                      # row cut short
    "7,309,Sudan: Government,West Kordofan state,X,Sudan,Africa,13.10,29.22,1,4,2026-10-01 00:00:00.000,2026-10-02 00:00:00.000,3,extra,columns\n",
]
WINDOW = dict(window_start=1_780_000_000, window_end=1_800_000_000)


def test_ucdp_skips_unreadable_rows_and_keeps_the_rest():
    raw = (UCDP_HEADER + UCDP_GOOD_1 + "".join(UCDP_BAD[:4]) + UCDP_GOOD_2).encode()
    sigs = ucdp.parse_csv(raw, content_hash="h", **WINDOW)
    assert [s.severity for s in sigs] == [42, 7]


def test_ucdp_row_with_extra_columns_is_read_by_its_named_columns():
    raw = (UCDP_HEADER + UCDP_BAD[4]).encode()
    sigs = ucdp.parse_csv(raw, content_hash="h", **WINDOW)
    assert [s.severity for s in sigs] == [3]


def test_ucdp_survives_bytes_that_are_not_utf8():
    raw = UCDP_HEADER.encode() + UCDP_GOOD_1.encode() + b"8,309,\xff\xfe\n" + UCDP_GOOD_2.encode()
    assert len(ucdp.parse_csv(raw, content_hash="h", **WINDOW)) == 2


def _ocha_doc(plans):
    return json.dumps({"data": plans}).encode()


GOOD_PLAN = {"isReleased": True, "years": [{"year": "2026"}],
             "locations": [{"adminLevel": 0, "iso3": "SDN", "name": "Sudan"}]}


def test_ocha_skips_unreadable_plans_and_keeps_the_rest():
    plans = [
        "not a plan", None, 42,
        {"isReleased": True, "years": "2026", "locations": [{"adminLevel": 0, "iso3": "SDN"}]},
        {"isReleased": True, "years": [{"year": "2026"}], "locations": "everywhere"},
        {"isReleased": True, "years": [None, "x", {"year": "2026"}],
         "locations": [None, "x", {"adminLevel": 0, "iso3": 7}, {"adminLevel": 0, "iso3": "SDN", "name": {"odd": 1}}]},
        GOOD_PLAN,
    ]
    sigs = ocha.parse_plans(_ocha_doc(plans), content_hash="h", current_year=2026)
    assert [s.country_iso for s in sigs] == ["SDN", "SDN"]
    assert [s.label for s in sigs] == ["SDN", "Sudan"]      # an odd name falls back to the code


@pytest.mark.parametrize("raw", [b"[]", b'"text"', b'{"data": "nope"}', b"42"])
def test_ocha_rejects_a_document_of_another_shape_cleanly(raw):
    with pytest.raises(ValueError):
        ocha.parse_plans(raw, content_hash="h", current_year=2026)
