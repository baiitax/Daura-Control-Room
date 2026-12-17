"""Hashing and image metadata for archived EC8A documents (FR-4.2)."""

from __future__ import annotations

import hashlib
import io
from typing import Any

from PIL import ExifTags, Image


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def extract_exif(data: bytes) -> dict[str, Any]:
    """Best-effort EXIF capture (capture device/time provenance). Missing or
    corrupt EXIF yields an empty dict — never an error, never invented data."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            raw = image.getexif()
            if not raw:
                return {}
            decoded: dict[str, Any] = {}
            for tag_id, value in raw.items():
                name = ExifTags.TAGS.get(tag_id, str(tag_id))
                if isinstance(value, bytes):
                    value = value.decode("utf-8", errors="replace")
                if isinstance(value, (str, int, float)):
                    decoded[name] = value
            return decoded
    except (OSError, ValueError, SyntaxError):
        # Unreadable/corrupt image: provenance is best-effort, never fatal.
        return {}


def looks_like_image(content_type: str | None, data: bytes) -> bool:
    if content_type and content_type.startswith("image/"):
        return True
    # Magic bytes: JPEG / PNG / WebP / GIF / TIFF / PDF (INEC serves both
    # photos and scanned PDFs).
    if data[:3] == b"\xff\xd8\xff":
        return True
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return True
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return True
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return True
    if data[:4] in (b"II*\x00", b"MM\x00*"):
        return True
    return data[:5] == b"%PDF-"
