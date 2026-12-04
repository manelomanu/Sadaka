"""Parsing of the OCHA HPC adapter over a REAL fixture (2026 plans, hermetic, no network).

It exercises: published/year filter, table filter (target countries only), the country
box from the table, binary severity (=1) and the active-year window.
"""
import pathlib

from corroborator.config import REGION_BBOX_TABLE, REGION_TABLE_VERSION
from corroborator.schemas import CONFLICT, InstitutionalSignal
from corroborator.sources.ocha import content_hash_of, parse_plans

FIX = pathlib.Path(__file__).resolve().parent / "fixtures_ocha" / "plans_sample.json"
RAW = FIX.read_bytes()


def test_active_target_country_plans_become_country_signals():
    sigs = parse_plans(RAW, content_hash="h", current_year=2026)
    # SDN, AFG, COD (published, 2026, in the table). Filtered out: unpublished, 2019, and UKR
    # (not in the minimal table).
    assert {s.region_code for s in sigs} == {"SDN", "AFG", "COD"}
    for s in sigs:
        assert isinstance(s, InstitutionalSignal)
        assert s.source == "OCHA"
        assert s.crisis_type == CONFLICT
        assert s.severity == 1                      # binary threshold: an active plan exists
        assert s.subregion == ""                    # OCHA is country-level (no province)
        assert s.region_table_version == REGION_TABLE_VERSION
        assert s.box() == REGION_BBOX_TABLE[s.region_code]   # country box from the table
        assert s.event_time < s.time_end            # active-year window


def test_year_filter_selects_only_matching_year():
    # 2019: only Yemen's old plan (published, 2019). Yemen is in the table.
    sigs = parse_plans(RAW, content_hash="h", current_year=2019)
    assert {s.region_code for s in sigs} == {"YEM"}


def test_non_table_country_is_dropped():
    sigs = parse_plans(RAW, content_hash="h", current_year=2026)
    assert "UKR" not in {s.region_code for s in sigs}   # Ukraine is not in the minimal table


def test_content_hash_deterministic():
    assert content_hash_of(RAW) == content_hash_of(RAW)
    assert len(content_hash_of(RAW)) == 64
