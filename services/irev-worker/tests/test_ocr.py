"""Dual-OCR consensus rules (FR-4.3: 100% agreement or human review)."""

from irev_worker.ocr import OcrReading, consensus


def _reading(accredited, scores, engine="x", available=True, error=None):
    return OcrReading(
        engine=engine,
        available=available,
        accredited_voters=accredited,
        party_scores=scores,
        error=error,
    )


SCORES = {"APC": 245, "PDP": 90, "NNPP": 40, "LP": 15, "OTHERS": 9}


def test_full_agreement():
    agreed, acc, scores, reason = consensus(
        _reading(412, dict(SCORES), "a"), _reading(412, dict(SCORES), "b")
    )
    assert agreed is True
    assert acc == 412
    assert scores == SCORES
    assert reason is None


def test_single_party_mismatch_blocks_consensus():
    other = dict(SCORES)
    other["NNPP"] = 41
    agreed, _, _, reason = consensus(
        _reading(412, dict(SCORES), "a"), _reading(412, other, "b")
    )
    assert agreed is False
    assert "NNPP mismatch" in reason


def test_accredited_mismatch_blocks_consensus():
    agreed, _, _, reason = consensus(
        _reading(412, dict(SCORES), "a"), _reading(411, dict(SCORES), "b")
    )
    assert agreed is False
    assert "accredited mismatch" in reason


def test_unavailable_engine_blocks_consensus():
    agreed, _, _, reason = consensus(
        _reading(412, dict(SCORES), "a"),
        _reading(None, None, "b", available=False, error="no key"),
    )
    assert agreed is False
    assert "unavailable" in reason


def test_engine_error_blocks_consensus():
    agreed, _, _, _ = consensus(
        _reading(412, dict(SCORES), "a", error="HTTP 500"),
        _reading(412, dict(SCORES), "b"),
    )
    assert agreed is False
