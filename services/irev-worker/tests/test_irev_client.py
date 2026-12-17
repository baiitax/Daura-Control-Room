"""Envelope normalisation + host allowlist policy tests."""

import pytest

from irev_worker import irev_client
from irev_worker.config import reset_settings_cache


def test_normalise_bare_list():
    docs = irev_client.normalise_pu_items(
        [
            {"puCode": "20/10/01/004", "documentUrl": "https://x.ng/a.jpg"},
            {"pu_code": "20/10/01/005", "document_url": None},
        ]
    )
    assert docs[0].pu_code == "20/10/01/004"
    assert docs[0].document_url == "https://x.ng/a.jpg"
    assert docs[1].document_url is None


def test_normalise_envelope_variants():
    payload = {"data": [{"code": "20/10/01/004", "url": "https://x.ng/a.jpg"}]}
    docs = irev_client.normalise_pu_items(payload)
    assert docs[0].pu_code == "20/10/01/004"
    assert docs[0].document_url == "https://x.ng/a.jpg"


def test_unrecognised_envelope_raises():
    with pytest.raises(irev_client.IrevError, match="unrecognised"):
        irev_client.normalise_pu_items({"totally": {"unexpected": 1}})


def test_item_without_code_raises():
    with pytest.raises(irev_client.IrevError, match="missing code"):
        irev_client.normalise_pu_items([{"documentUrl": "https://x.ng/a.jpg"}])


def test_allowlist_blocks_foreign_hosts(monkeypatch):
    monkeypatch.setenv("IREV_ALLOWED_HOSTS", "inecelectionresults.ng")
    reset_settings_cache()
    irev_client.assert_allowed_host("https://lv001-g.inecelectionresults.ng/x.jpg")
    irev_client.assert_allowed_host("https://inecelectionresults.ng/x.jpg")
    with pytest.raises(irev_client.IrevError, match="allowlist"):
        irev_client.assert_allowed_host("https://evil.example.com/x.jpg")
    with pytest.raises(irev_client.IrevError, match="allowlist"):
        # suffix trickery: not-inecelectionresults.ng must not pass
        irev_client.assert_allowed_host("https://not-inecelectionresults.ng/x.jpg")
    reset_settings_cache()


def test_redirects_not_followed(monkeypatch):
    # follow_redirects=False is enforced in _client(); assert the flag.
    monkeypatch.setenv("IREV_ALLOWED_HOSTS", "inecelectionresults.ng")
    reset_settings_cache()
    with irev_client._client() as client:
        assert client.follow_redirects is False
    reset_settings_cache()
