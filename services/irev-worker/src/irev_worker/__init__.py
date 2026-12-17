"""Daura Command — INEC IReV sync, Dual-Vision OCR and reconciliation worker.

Public surface:
    irev_worker.config   — environment settings (fail-fast)
    irev_worker.tasks    — celery app + poll/OCR tasks
    irev_worker.api      — FastAPI health probes
"""

__version__ = "0.1.0"
