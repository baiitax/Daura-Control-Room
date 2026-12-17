"""Dual-Vision OCR adapters + consensus (PRD FR-4.3, TRD §3.3).

Model A — Gemini Vision (structured JSON via generateContent REST)
Model B — Azure Document Intelligence (analyzeDocument REST)

Both adapters speak plain REST over httpx so endpoints are overridable for
testing and no vendor SDK pins the runtime. When a key is missing the engine
reports `available=False` — the snapshot then stays ocr_needs_human_review
(default TRUE) and reconciliation runs as PENDING_OCR_REVIEW / clerk
transcription. The worker NEVER invents figures to fill a gap.
"""

from __future__ import annotations

import base64
import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any

import httpx

from .config import settings

log = logging.getLogger(__name__)

PARTY_KEYS = ("APC", "PDP", "NNPP", "LP", "OTHERS")


class OcrEngineError(RuntimeError):
    """Engine unavailable, HTTP failure or unparsable structured output."""


@dataclass
class OcrReading:
    engine: str
    available: bool
    accredited_voters: int | None = None
    party_scores: dict[str, int] | None = None
    raw: dict[str, Any] = field(default_factory=dict)
    error: str | None = None

    def to_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "engine": self.engine,
            "available": self.available,
            "raw": self.raw,
        }
        if self.accredited_voters is not None:
            payload["accredited_voters"] = self.accredited_voters
        if self.party_scores is not None:
            payload["party_scores"] = self.party_scores
        if self.error:
            payload["error"] = self.error
        return payload


def _coerce_figures(payload: dict[str, Any]) -> tuple[int | None, dict[str, int] | None]:
    """Pull accredited + party scores out of a structured engine payload."""
    accredited = payload.get("accredited_voters")
    if accredited is None:
        accredited = payload.get("accredited")
    try:
        accredited_i = int(accredited) if accredited is not None else None
    except (TypeError, ValueError):
        accredited_i = None

    scores_raw = payload.get("party_scores") or payload.get("scores") or {}
    scores: dict[str, int] = {}
    if isinstance(scores_raw, dict):
        for key in PARTY_KEYS:
            if key in scores_raw:
                try:
                    scores[key] = int(scores_raw[key])
                except (TypeError, ValueError):
                    return accredited_i, None
    return accredited_i, (scores if len(scores) == len(PARTY_KEYS) else None)


# ---------------------------------------------------------------------------
# Model A — Gemini Vision
# ---------------------------------------------------------------------------

_GEMINI_SCHEMA = {
    "type": "object",
    "properties": {
        "accredited_voters": {"type": "integer"},
        "party_scores": {
            "type": "object",
            "properties": {k: {"type": "integer"} for k in PARTY_KEYS},
            "required": list(PARTY_KEYS),
        },
    },
    "required": ["accredited_voters", "party_scores"],
}


def run_gemini(image_bytes: bytes) -> OcrReading:
    if not settings.gemini_configured:
        return OcrReading(
            engine="gemini",
            available=False,
            error="GEMINI_API_KEY not configured — clerk transcription required",
        )
    body = {
        "contents": [
            {
                "parts": [
                    {
                        "text": (
                            "Extract from this Nigerian INEC Form EC8A: the "
                            "accredited voters total and the party scores for "
                            "APC, PDP, NNPP, LP and OTHERS. Respond with JSON "
                            "matching the schema exactly; use 0 when a party "
                            "row is blank."
                        )
                    },
                    {
                        "inline_data": {
                            "mime_type": "image/jpeg",
                            "data": base64.b64encode(image_bytes).decode("ascii"),
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": _GEMINI_SCHEMA,
        },
    }
    url = (
        f"{settings.gemini_api_base.rstrip('/')}/v1beta/models/"
        f"{settings.gemini_model}:generateContent"
    )
    try:
        response = httpx.post(
            url,
            params={"key": settings.gemini_api_key},
            json=body,
            timeout=60.0,
        )
    except httpx.HTTPError as exc:
        return OcrReading(engine="gemini", available=True, error=str(exc))
    if response.status_code != 200:
        return OcrReading(
            engine="gemini",
            available=True,
            error=f"HTTP {response.status_code}: {response.text[:200]}",
        )
    try:
        payload = response.json()
        text = payload["candidates"][0]["content"]["parts"][0]["text"]
        structured = json.loads(text)
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        return OcrReading(
            engine="gemini", available=True, error=f"unparsable response: {exc}"
        )
    accredited, scores = _coerce_figures(structured)
    if accredited is None or scores is None:
        return OcrReading(
            engine="gemini",
            available=True,
            raw=structured if isinstance(structured, dict) else {},
            error="structured output missing accredited/party figures",
        )
    return OcrReading(
        engine="gemini",
        available=True,
        accredited_voters=accredited,
        party_scores=scores,
        raw=structured if isinstance(structured, dict) else {},
    )


# ---------------------------------------------------------------------------
# Model B — Azure Document Intelligence
# ---------------------------------------------------------------------------

_AZURE_PARTY_PATTERNS = {
    "APC": re.compile(r"\bAPC\b\s*[:\-]?\s*(\d{1,6})"),
    "PDP": re.compile(r"\bPDP\b\s*[:\-]?\s*(\d{1,6})"),
    "NNPP": re.compile(r"\bNNPP\b\s*[:\-]?\s*(\d{1,6})"),
    "LP": re.compile(r"\bLP\b\s*[:\-]?\s*(\d{1,6})"),
    "OTHERS": re.compile(r"\bOTHERS?\b\s*[:\-]?\s*(\d{1,6})"),
}
_AZURE_ACCREDITED = re.compile(
    r"\b(?:ACCREDITED(?:\s+VOTERS)?|TOTAL\s+ACCREDITED)\b\s*[:\-]?\s*(\d{1,6})",
    re.IGNORECASE,
)


def _figures_from_azure_content(content: str) -> tuple[int | None, dict[str, int] | None]:
    """Parse party/accredited figures from DI's JSON content string. EC8A
    layouts vary, so patterns are anchored on the party abbreviations the
    form itself prints."""
    scores: dict[str, int] = {}
    for key, pattern in _AZURE_PARTY_PATTERNS.items():
        match = pattern.search(content)
        if not match:
            return None, None
        scores[key] = int(match.group(1))
    acc_match = _AZURE_ACCREDITED.search(content)
    if not acc_match:
        return None, None
    return int(acc_match.group(1)), scores


def run_azure(image_bytes: bytes) -> OcrReading:
    if not settings.azure_configured:
        return OcrReading(
            engine="azure_di",
            available=False,
            error="AZURE_DI_ENDPOINT/KEY not configured — clerk transcription required",
        )
    endpoint = settings.azure_di_endpoint.rstrip("/")
    url = (
        f"{endpoint}/formrecognizer/documentModels/{settings.azure_di_model}"
        f":analyzeDocument?api-version={settings.azure_di_api_version}"
        "&outputContentFormat=json"
    )
    try:
        response = httpx.post(
            url,
            headers={
                "Ocp-Apim-Subscription-Key": settings.azure_di_key,
                "Content-Type": "application/jpeg",
                "Accept": "application/json",
            },
            content=image_bytes,
            timeout=90.0,
        )
    except httpx.HTTPError as exc:
        return OcrReading(engine="azure_di", available=True, error=str(exc))

    # Long-running operation: poll Operation-Location until finished.
    if response.status_code in (202, 201):
        operation = response.headers.get("operation-location")
        if not operation:
            return OcrReading(
                engine="azure_di", available=True, error="missing Operation-Location"
            )
        import time

        for _ in range(30):
            time.sleep(2)
            try:
                poll = httpx.get(
                    operation,
                    headers={"Ocp-Apim-Subscription-Key": settings.azure_di_key},
                    timeout=30.0,
                )
            except httpx.HTTPError as exc:
                return OcrReading(engine="azure_di", available=True, error=str(exc))
            if poll.status_code != 200:
                return OcrReading(
                    engine="azure_di",
                    available=True,
                    error=f"poll HTTP {poll.status_code}",
                )
            status = poll.json().get("status")
            if status == "succeeded":
                response = poll
                break
            if status == "failed":
                return OcrReading(
                    engine="azure_di",
                    available=True,
                    error=f"analyze failed: {poll.text[:200]}",
                )
        else:
            return OcrReading(
                engine="azure_di", available=True, error="analyze poll timed out"
            )
    elif response.status_code != 200:
        return OcrReading(
            engine="azure_di",
            available=True,
            error=f"HTTP {response.status_code}: {response.text[:200]}",
        )

    try:
        payload = response.json()
        content = json.dumps(payload)
        content_match = re.search(r'"content"\s*:\s*"((?:[^"\\]|\\.)*)"', content)
        text = json.loads(f'"{content_match.group(1)}"') if content_match else content
    except (ValueError, TypeError) as exc:
        return OcrReading(
            engine="azure_di", available=True, error=f"unparsable response: {exc}"
        )
    accredited, scores = _figures_from_azure_content(text)
    if accredited is None or scores is None:
        return OcrReading(
            engine="azure_di",
            available=True,
            error="could not locate accredited/party figures in document text",
        )
    return OcrReading(
        engine="azure_di",
        available=True,
        accredited_voters=accredited,
        party_scores=scores,
        raw={"content_chars": len(text)},
    )


# ---------------------------------------------------------------------------
# Consensus (FR-4.3: 100% agreement on accredited + every party score)
# ---------------------------------------------------------------------------

def consensus(
    a: OcrReading, b: OcrReading
) -> tuple[bool, int | None, dict[str, int] | None, str | None]:
    """Returns (agreed, accredited, party_scores, reason)."""
    if not a.available or a.error or a.accredited_voters is None or a.party_scores is None:
        return False, None, None, f"engine A unavailable: {a.error or 'no reading'}"
    if not b.available or b.error or b.accredited_voters is None or b.party_scores is None:
        return False, None, None, f"engine B unavailable: {b.error or 'no reading'}"
    if a.accredited_voters != b.accredited_voters:
        return (
            False,
            None,
            None,
            f"accredited mismatch: A={a.accredited_voters} B={b.accredited_voters}",
        )
    for key in PARTY_KEYS:
        if (a.party_scores or {}).get(key) != (b.party_scores or {}).get(key):
            return (
                False,
                None,
                None,
                (f"{key} mismatch: A={(a.party_scores or {}).get(key)} "
                 f"B={(b.party_scores or {}).get(key)}"),
            )
    return True, a.accredited_voters, dict(a.party_scores or {}), None
