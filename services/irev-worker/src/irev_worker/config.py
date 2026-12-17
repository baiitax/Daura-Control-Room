"""Environment-driven configuration for the IReV worker (TRD §3.3).

Every external dependency is explicit and fail-fast: the worker refuses to
start when a required secret for an ENABLED feature is missing, and OCR
engines degrade to clerk review (never to guessed figures) when their keys
are absent.
"""

from functools import lru_cache

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # --- runtime -----------------------------------------------------------
    env: str = Field(default="development", alias="NODE_ENV")
    feature_irev_polling: bool = Field(default=False, alias="FEATURE_IREV_POLLING")

    # --- data plane --------------------------------------------------------
    database_url: str = Field(alias="DATABASE_URL")
    redis_url: str = Field(default="redis://localhost:6379/0", alias="REDIS_URL")

    # --- IReV portal (public JSON backend, no official API) ----------------
    irev_api_base: str = Field(
        default="https://lv001-g.inecelectionresults.ng/api/v1",
        alias="IREV_API_BASE",
    )
    # Download host allowlist: documents are only fetched from INEC-owned
    # hosts (security rule: the docs host was hijacked once — never follow
    # arbitrary URLs from API payloads).
    irev_allowed_hosts: str = Field(
        default="inecelectionresults.ng,inec.gov.ng",
        alias="IREV_ALLOWED_HOSTS",
    )
    irev_http_timeout_sec: float = Field(default=30.0, alias="IREV_HTTP_TIMEOUT_SEC")
    irev_max_document_bytes: int = Field(
        default=15 * 1024 * 1024, alias="IREV_MAX_DOCUMENT_BYTES"
    )
    # Beat cadence: TRD §3.3 mandates 60–120 s with random jitter.
    poll_interval_min_sec: int = Field(default=60, alias="POLL_INTERVAL_MIN_SEC")
    poll_interval_max_sec: int = Field(default=120, alias="POLL_INTERVAL_MAX_SEC")

    # --- private object store (Cloudflare R2 / MinIO) ----------------------
    s3_endpoint: str = Field(default="", alias="S3_ENDPOINT")
    s3_region: str = Field(default="auto", alias="S3_REGION")
    s3_bucket: str = Field(default="daura-ec8a-evidence", alias="S3_BUCKET")
    s3_access_key: str = Field(default="", alias="S3_ACCESS_KEY")
    s3_secret_access_key: str = Field(default="", alias="S3_SECRET_ACCESS_KEY")
    s3_force_path_style: bool = Field(default=True, alias="S3_FORCE_PATH_STYLE")

    # --- Dual-OCR Model A: Gemini Vision (FR-4.3) --------------------------
    gemini_api_key: str = Field(default="", alias="GEMINI_API_KEY")
    gemini_api_base: str = Field(
        default="https://generativelanguage.googleapis.com", alias="GEMINI_API_BASE"
    )
    gemini_model: str = Field(default="gemini-2.5-flash", alias="GEMINI_MODEL")

    # --- Dual-OCR Model B: Azure Document Intelligence (FR-4.3) ------------
    azure_di_endpoint: str = Field(default="", alias="AZURE_DI_ENDPOINT")
    azure_di_key: str = Field(default="", alias="AZURE_DI_KEY")
    azure_di_model: str = Field(default="prebuilt-layout", alias="AZURE_DI_MODEL")
    azure_di_api_version: str = Field(
        default="2024-11-30", alias="AZURE_DI_API_VERSION"
    )

    # --- celery ------------------------------------------------------------
    celery_concurrency: int = Field(default=2, alias="CELERY_CONCURRENCY")

    @property
    def allowed_hosts(self) -> list[str]:
        return [h.strip().lower() for h in self.irev_allowed_hosts.split(",") if h.strip()]

    @field_validator("database_url")
    @classmethod
    def _require_database(cls, value: str) -> str:
        if not value:
            raise ValueError("DATABASE_URL is required — see .env.example")
        return value

    @property
    def gemini_configured(self) -> bool:
        return bool(self.gemini_api_key)

    @property
    def azure_configured(self) -> bool:
        return bool(self.azure_di_endpoint and self.azure_di_key)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


def reset_settings_cache() -> None:
    """Test hook: drop the cached settings after mutating the environment."""
    get_settings.cache_clear()


class _LazySettings:
    """Defers Settings() (and its DATABASE_URL fail-fast) until first
    attribute access, so importing the package never requires an env."""

    def __getattr__(self, name: str):
        return getattr(get_settings(), name)

    def __repr__(self) -> str:
        try:
            return f"<Settings {get_settings().env}>"
        except ValueError:  # pydantic ValidationError (missing DATABASE_URL)
            return "<Settings (uninitialised)>"


settings = _LazySettings()
