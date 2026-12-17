"""IReV portal client (TRD §3.3 polling flow).

The IReV backend has no official public API: it is the JSON service behind
the portal's JS bundle. Endpoints are therefore configured (IREV_API_BASE)
and responses are normalised defensively — an unrecognised envelope raises
loudly instead of silently skipping wards.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx

from .config import settings

log = logging.getLogger(__name__)


class IrevError(RuntimeError):
    """Transport, envelope or policy failure talking to IReV."""


@dataclass(frozen=True)
class PuDocument:
    pu_code: str
    document_url: str | None
    uploaded_at: str | None = None


# PU code as served by IReV matches the INEC register (20/XX/XX/XXX).
_CODE_KEYS = ("puCode", "pu_code", "code", "pollingUnitCode", "polling_unit_code")
_URL_KEYS = ("documentUrl", "document_url", "resultSheetUrl", "result_sheet_url", "url")
_TIME_KEYS = ("uploadedAt", "uploaded_at", "updatedAt", "updated_at")
_ENVELOPE_KEYS = ("data", "results", "pus", "pollingUnits", "polling_units", "items")


def _unwrap(payload: object) -> list[dict]:
    if isinstance(payload, list):
        items = payload
    elif isinstance(payload, dict):
        items = None
        for key in _ENVELOPE_KEYS:
            candidate = payload.get(key)
            if isinstance(candidate, list):
                items = candidate
                break
        if items is None:
            raise IrevError(
                f"unrecognised IReV envelope keys: {sorted(payload.keys())[:12]}"
            )
    else:
        raise IrevError(f"unexpected IReV payload type: {type(payload).__name__}")
    return [item for item in items if isinstance(item, dict)]


def normalise_pu_items(payload: object) -> list[PuDocument]:
    """Map raw ward-PU JSON to PuDocument rows; rows without a PU code are
    rejected loudly (a silent drop would hide a changed upstream shape)."""
    documents: list[PuDocument] = []
    for item in _unwrap(payload):
        code = next((item.get(k) for k in _CODE_KEYS if item.get(k)), None)
        if not code:
            raise IrevError(f"PU item missing code field: {sorted(item.keys())[:12]}")
        url = next((item.get(k) for k in _URL_KEYS if item.get(k)), None)
        uploaded = next((item.get(k) for k in _TIME_KEYS if item.get(k)), None)
        documents.append(
            PuDocument(
                pu_code=str(code),
                document_url=str(url) if url else None,
                uploaded_at=str(uploaded) if uploaded else None,
            )
        )
    return documents


def assert_allowed_host(url: str) -> None:
    """Only INEC-owned hosts may be fetched (security rule #5 posture: the
    docs host has been hijacked before — never trust payload URLs)."""
    host = (urlparse(url).hostname or "").lower()
    if not host:
        raise IrevError(f"document URL has no host: {url[:80]}")
    for allowed in settings.allowed_hosts:
        if host == allowed or host.endswith("." + allowed):
            return
    raise IrevError(f"document host not on allowlist: {host}")


def _client() -> httpx.Client:
    return httpx.Client(
        timeout=settings.irev_http_timeout_sec,
        follow_redirects=False,  # redirects could leave the allowlist
        headers={"User-Agent": "daura-command-irev-worker/0.1"},
    )


def fetch_ward_pus(election_id: str, ward_object_id: str) -> list[PuDocument]:
    """GET /elections/{id}/pus?ward={wardId} → per-PU document URLs."""
    url = f"{settings.irev_api_base.rstrip('/')}/elections/{election_id}/pus"
    try:
        with _client() as client:
            response = client.get(url, params={"ward": ward_object_id})
    except httpx.HTTPError as exc:
        raise IrevError(f"ward poll transport failure: {exc}") from exc
    if response.status_code >= 500:
        raise IrevError(f"ward poll HTTP {response.status_code}")
    if response.status_code != 200:
        # 4xx (unknown election/ward) is treated as "nothing to poll" with a
        # loud log — the ward may simply not exist for this election yet.
        log.warning(
            "ward %s poll returned HTTP %s: %s",
            ward_object_id,
            response.status_code,
            response.text[:200],
        )
        return []
    try:
        return normalise_pu_items(response.json())
    except (ValueError, IrevError) as exc:
        raise IrevError(f"ward {ward_object_id} response not parseable: {exc}") from exc


def download_document(url: str) -> tuple[bytes, str | None]:
    """Download one EC8A document; returns (bytes, content_type)."""
    assert_allowed_host(url)
    with _client() as client:
        try:
            with client.stream("GET", url) as response:
                if response.status_code != 200:
                    raise IrevError(f"document HTTP {response.status_code}")
                content_type = response.headers.get("content-type")
                declared = response.headers.get("content-length")
                if declared and int(declared) > settings.irev_max_document_bytes:
                    raise IrevError(f"document too large: {declared} bytes")
                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > settings.irev_max_document_bytes:
                        raise IrevError("document exceeded size cap while streaming")
                    chunks.append(chunk)
                return b"".join(chunks), content_type
        except httpx.HTTPError as exc:
            raise IrevError(f"document download failure: {exc}") from exc
