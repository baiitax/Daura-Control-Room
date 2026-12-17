"""Private object store for archived IReV documents (R2/MinIO, TRD §3.3)."""

from __future__ import annotations

import boto3
from botocore.client import Config
from botocore.exceptions import BotoCoreError, ClientError

from .config import settings


class StorageError(RuntimeError):
    """Object-store failure (configuration, transport or S3 error)."""


def _client():
    if not (settings.s3_endpoint and settings.s3_access_key and settings.s3_secret_access_key):
        raise RuntimeError(
            "S3/R2 storage is not configured (S3_ENDPOINT, S3_ACCESS_KEY, "
            "S3_SECRET_ACCESS_KEY)"
        )
    return boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint,
        region_name=settings.s3_region,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_access_key,
        config=Config(
            s3={"addressing_style": "path" if settings.s3_force_path_style else "auto"},
            signature_version="s3v4",
        ),
    )


def put_object(key: str, body: bytes, content_type: str | None = None) -> None:
    """Upload bytes under the private bucket — never public-read."""
    kwargs = {"Bucket": settings.s3_bucket, "Key": key, "Body": body}
    if content_type:
        kwargs["ContentType"] = content_type
    try:
        _client().put_object(**kwargs)
    except (BotoCoreError, ClientError) as exc:
        raise StorageError(f"put_object {key}: {exc}") from exc


def get_object(key: str) -> bytes:
    try:
        response = _client().get_object(Bucket=settings.s3_bucket, Key=key)
        return response["Body"].read()
    except (BotoCoreError, ClientError) as exc:
        raise StorageError(f"get_object {key}: {exc}") from exc
