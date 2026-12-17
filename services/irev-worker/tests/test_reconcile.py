"""Variance math + state matrix tests (PRD FR-4.4)."""

from irev_worker.reconcile import compute_variance, state_for

SUBMISSION = {
    "id": "sub-1",
    "valid_votes": 399,
    "party_scores": {"APC": 245, "PDP": 90, "NNPP": 40, "LP": 15, "OTHERS": 9},
}
IREV_SCORES = {"APC": 245, "PDP": 90, "NNPP": 40, "LP": 15, "OTHERS": 9}


def test_matched():
    state, vote, party, _ = state_for(SUBMISSION, 412, dict(IREV_SCORES))
    assert state == "MATCHED"
    assert vote == 0
    assert all(v == 0 for v in party.values())


def test_discrepancy_signed_agent_minus_irev():
    irev = dict(IREV_SCORES)
    irev["APC"] = 257  # IReV shows 12 more APC than the agent
    state, vote, party, _ = state_for(SUBMISSION, 412, irev)
    assert state == "DISCREPANCY_CRITICAL"
    assert party["APC"] == -12
    # valid votes: agent 399 vs irev 245+12+90+40+15+9 = 411 → -12
    assert vote == 399 - 411


def test_irev_ahead_without_submission():
    state, vote, party, _ = state_for(None, 412, dict(IREV_SCORES))
    assert state == "IREV_AHEAD"
    assert vote is None and party is None


def test_variance_pair_rule():
    # chk_variance_pair: vote_variance NULL iff party_variance NULL
    _, vote, party, _ = state_for(None, 412, dict(IREV_SCORES))
    assert (vote is None) == (party is None)
    _, vote2, party2, _ = state_for(SUBMISSION, 412, dict(IREV_SCORES))
    assert (vote2 is None) == (party2 is None)


def test_compute_variance_normalises_missing_parties():
    # Agent filed before LP/OTHERS existed as rows: absent keys count as 0.
    submission = {"valid_votes": 95, "party_scores": {"APC": 60, "PDP": 30, "NNPP": 5}}
    vote, party = compute_variance(
        submission, 100, {"APC": 60, "PDP": 30, "NNPP": 5, "LP": 0, "OTHERS": 0}
    )
    assert vote == 0
    assert party == {"APC": 0, "PDP": 0, "NNPP": 0, "LP": 0, "OTHERS": 0}
