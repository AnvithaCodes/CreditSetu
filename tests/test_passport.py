"""Credit passport helpers: Wilson range, band selection and verification code."""
from datetime import datetime, timezone
from types import SimpleNamespace

from src.passport import (PASSPORT_REASONS, HASHED_COLUMNS, build_passport, canonical_row,
                          verification_code, wilson_interval)

BINS = [
    {"mean_predicted": 0.65, "observed": 0.60, "n": 600},
    {"mean_predicted": 0.75, "observed": 0.71, "n": 600},
    {"mean_predicted": 0.85, "observed": 0.84, "n": 600},
]


def _log(**overrides):
    values = {column: None for column in HASHED_COLUMNS}
    values.update({
        "id": 7,
        "applicant_id": 3,
        "scored_at": datetime(2026, 11, 13, 9, 0, tzinfo=timezone.utc),
        "raw_score": 0.72,
        "calibrated_score": 0.7525,
        "decision": "REFER",
        "approve_threshold": 0.7566,
        "refer_threshold": 0.7491,
        "model_version": "cs-v2-test",
        "shap_values": [{"feature": "transaction_frequency", "value": 3.0, "shap": -0.2}],
        "shap_units": "log-odds",
        "recourse_status": "found",
        "recourse_suggestions": [],
        "notes": '{"explanation": {"contributions": ['
                 '{"feature": "transaction_frequency", "label": "Transaction frequency", '
                 '"reason": "More digital transactions would help.", "effect": "lowers"},'
                 '{"feature": "loan_amount_requested", "label": "Loan amount requested", '
                 '"reason": "A smaller loan would help.", "effect": "lowers"},'
                 '{"feature": "recharge_interval_cv", "label": "Recharge irregularity", '
                 '"reason": "Steady recharges help.", "effect": "raises"},'
                 '{"feature": "business_vintage_months", "label": "Business age", '
                 '"reason": "Fourth reason is not shown.", "effect": "raises"}]}}',
    })
    values.update(overrides)
    return SimpleNamespace(**values)


def test_wilson_interval_brackets_the_rate_and_matches_the_frontend_maths():
    low, high = wilson_interval(0.75, 600)
    assert 0.0 <= low < 0.75 < high <= 1.0
    assert abs(low - 0.7145) < 0.005 and abs(high - 0.7826) < 0.005
    assert wilson_interval(0.5, 0) == (0.0, 1.0)


def test_verification_code_is_stable_and_changes_with_the_row():
    log = _log()
    assert verification_code(log) == verification_code(_log())
    assert len(verification_code(log)) == 64
    assert verification_code(_log(decision="APPROVE")) != verification_code(log)
    # The canonical payload is JSON-safe (datetime serialised, keys complete).
    payload = canonical_row(log)
    # An aware timestamp is normalised to naive UTC, exactly how SQLite returns the stored row.
    assert payload["scored_at"] == "2026-11-13T09:00:00"
    assert set(payload) == set(HASHED_COLUMNS)


def test_build_passport_uses_the_closest_bin_and_three_reasons():
    applicant = SimpleNamespace(id=3, reference="DEMO-3",
                                created_at=datetime(2026, 11, 1, tzinfo=timezone.utc))
    body = build_passport(applicant, _log(), BINS)

    assert body["band"]["mean_predicted"] == 0.75
    assert body["band"]["label"] == "70%–80%"
    assert body["probability_range"]["n"] == 600
    assert body["probability_range"]["low"] < body["probability_range"]["estimate"]
    assert body["probability_range"]["high"] > body["probability_range"]["estimate"]
    assert len(body["reasons"]) == PASSPORT_REASONS == 3
    assert body["reasons"][0]["label"] == "Transaction frequency"
    assert body["consent_at"] == applicant.created_at
    assert body["synthetic"] is True
    assert body["verification_code"] == verification_code(_log())


def test_build_passport_without_reliability_bins_has_no_range():
    applicant = SimpleNamespace(id=3, reference=None, created_at=datetime.now(timezone.utc))
    body = build_passport(applicant, _log(), [])
    assert body["band"] is None and body["probability_range"] is None


# Code for _log() with the HASHED_COLUMNS in force before the `source` provenance column
# existed (slice 9). Pinned so adding a column can never silently re-key old passports.
# _log() uses an AWARE timestamp; since slice 12 aware values are normalised to naive UTC
# (the form SQLite stores), so this is also the code the same row has always had as a
# naive SQLite row. Naive rows -- every real stored row -- hash exactly as before.
PRE_PROVENANCE_CODE = "2460b0041587e45c03e16da76192f8c6e689c035123cb8a48785402c4f3ec783"


def test_passport_code_is_unchanged_by_the_source_column():
    assert "source" not in HASHED_COLUMNS
    assert verification_code(_log()) == PRE_PROVENANCE_CODE
    for source in ("live", "simulation", None):
        row = _log(source=source)
        assert "source" not in canonical_row(row)
        assert verification_code(row) == PRE_PROVENANCE_CODE


def test_a_code_depends_on_the_instant_not_the_drivers_time_zone():
    """SQLite returns naive UTC, PostgreSQL returns timestamptz in the session TimeZone: the
    same recorded instant must give the same code either way (and naive stays as it was)."""
    from datetime import timedelta
    instant = datetime(2026, 11, 13, 9, 0, 1, 234567)
    naive = verification_code(_log(scored_at=instant))
    assert naive == verification_code(_log(scored_at=instant.replace(tzinfo=timezone.utc)))
    ist = timezone(timedelta(hours=5, minutes=30))
    assert naive == verification_code(_log(scored_at=instant.replace(tzinfo=timezone.utc).astimezone(ist)))
    assert canonical_row(_log(scored_at=instant))["scored_at"] == "2026-11-13T09:00:01.234567"
