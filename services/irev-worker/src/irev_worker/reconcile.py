"""Cross-source reconciliation (PRD FR-4.4, TRD §3.3).

State matrix (reconciliation_state enum; irev_snapshot_id is NOT NULL, so
every state is anchored to a discovered document):
  IREV_UNREADABLE      document bytes undecodable / both engines errored
  PENDING_OCR_REVIEW   no consensus yet, agent silent     (agentless OK)
  AGENT_AHEAD          agent submission on record while IReV extraction
                       has not reached consensus — the agent's tally is
                       usable now, the IReV side is not yet
  IREV_AHEAD           consensus figures, no agent submission (agentless OK)
  MATCHED              consensus figures == submission
  DISCREPANCY_CRITICAL consensus figures != submission ("vote variance or
                       wrong PU sheet", PRD FR-4.4)

vote_variance / party_variance are agent − irev (signed, like the TRD
example `{ "APC": -12 }`). Rows are replaced on recompute, never edited.
"""

from __future__ import annotations

import logging
from typing import Any

from . import db

log = logging.getLogger(__name__)

PARTY_KEYS = ("APC", "PDP", "NNPP", "LP", "OTHERS")


def _as_int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def party_scores_of(submission: dict[str, Any]) -> dict[str, int]:
    raw = submission.get("party_scores") or {}
    if isinstance(raw, str):
        import json

        try:
            raw = json.loads(raw)
        except ValueError:
            raw = {}
    return {key: _as_int(raw.get(key, 0)) for key in PARTY_KEYS}


def compute_variance(
    submission: dict[str, Any],
    irev_accredited: int,
    irev_scores: dict[str, int],
) -> tuple[int, dict[str, int]]:
    """(vote_variance, party_variance) = agent − irev, per FR-4.4."""
    agent_scores = party_scores_of(submission)
    party_variance = {
        key: agent_scores.get(key, 0) - _as_int(irev_scores.get(key, 0))
        for key in PARTY_KEYS
    }
    agent_valid = _as_int(submission.get("valid_votes"))
    irev_valid = sum(_as_int(irev_scores.get(key, 0)) for key in PARTY_KEYS)
    return agent_valid - irev_valid, party_variance


def state_for(
    submission: dict[str, Any] | None,
    irev_accredited: int | None,
    irev_scores: dict[str, int] | None,
) -> tuple[str, int | None, dict[str, int] | None, str]:
    if irev_accredited is None or irev_scores is None:
        # OCR never produced figures — caller decides PENDING vs UNREADABLE.
        raise ValueError("state_for requires OCR figures; use unreadable/pending paths")
    if submission is None:
        return "IREV_AHEAD", None, None, "IReV document OCR'd; no agent submission"
    vote_variance, party_variance = compute_variance(submission, irev_accredited, irev_scores)
    if vote_variance == 0 and all(v == 0 for v in party_variance.values()):
        return "MATCHED", 0, {k: 0 for k in PARTY_KEYS}, "agent and IReV agree"
    return (
        "DISCREPANCY_CRITICAL",
        vote_variance,
        party_variance,
        "agent figures differ from IReV OCR consensus",
    )


def reconcile_snapshot(
    snapshot_id: str,
    *,
    ocr_accredited: int | None,
    ocr_party_scores: dict[str, int] | None,
    ocr_consensus: bool | None,
    ocr_error: str | None = None,
) -> str:
    """Persist the reconciliation verdict for one snapshot. Returns state."""
    snapshot = db.get_snapshot(snapshot_id)
    if snapshot is None:
        raise KeyError(f"snapshot {snapshot_id} not found")
    pu_code = snapshot["pu_code"]
    submission = db.latest_agent_submission(pu_code)

    if ocr_error:
        state, vote, party, notes = (
            "IREV_UNREADABLE",
            None,
            None,
            f"document unreadable: {ocr_error}",
        )
    elif not ocr_consensus:
        if submission is not None:
            state, vote, party, notes = (
                "AGENT_AHEAD",
                None,
                None,
                ("agent submission on record; IReV extraction not at consensus "
                 "yet — clerk transcription required"),
            )
        else:
            state, vote, party, notes = (
                "PENDING_OCR_REVIEW",
                None,
                None,
                "dual-OCR consensus not reached — clerk transcription required",
            )
    else:
        state, vote, party, notes = state_for(
            submission, ocr_accredited, ocr_party_scores
        )

    db.upsert_reconciliation(
        pu_code=pu_code,
        snapshot_id=snapshot_id,
        agent_submission_id=str(submission["id"]) if submission else None,
        state=state,
        vote_variance=vote,
        party_variance=party,
        notes=notes,
    )
    event = {
        "type": "irev_reconciliation",
        "pu_code": pu_code,
        "snapshot_id": snapshot_id,
        "state": state,
        "vote_variance": vote,
        "party_variance": party,
    }
    db.publish_irev_event(event)
    if state == "DISCREPANCY_CRITICAL":
        # TRD: `irev:discrepancy` fires immediately on variance.
        db.publish_irev_event({"type": "irev:discrepancy", **event})
    log.info("reconcile %s → %s", pu_code, state)
    return state
