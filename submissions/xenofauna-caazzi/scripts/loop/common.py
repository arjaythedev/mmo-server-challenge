#!/usr/bin/env python3
"""Shared helpers for the Xenofauna loop harness.

Python 3 standard library only.  The ledger is an append-only JSON Lines file;
every record must be a JSON object with a non-empty string ``type``.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

SUBMISSION_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_LEDGER = SUBMISSION_ROOT / "LOOP_LEDGER.jsonl"
DEFAULT_RUN_ROOT = SUBMISSION_ROOT / "bench-results" / "loop"

_LEDGER_CHUNK = 1024 * 1024


class LedgerError(ValueError):
    """Raised when a ledger record cannot be written or parsed."""


def default_run_root() -> Path:
    """Return the run artifact root, overridable with XF_LOOP_RUN_ROOT."""
    override = os.environ.get("XF_LOOP_RUN_ROOT")
    if override:
        return Path(override)
    return DEFAULT_RUN_ROOT


def canonical_json_bytes(obj: Any) -> bytes:
    """Deterministic compact JSON: sorted keys, no whitespace, UTF-8."""
    text = json.dumps(
        obj,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )
    return text.encode("utf-8")


def sha256_json(obj: Any) -> str:
    """SHA-256 hex digest of the canonical JSON encoding of *obj*."""
    return hashlib.sha256(canonical_json_bytes(obj)).hexdigest()


def sha256_file(path: str | os.PathLike[str]) -> str:
    """SHA-256 hex digest of a file's bytes."""
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(_LEDGER_CHUNK)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def utc_now_iso() -> str:
    """Current UTC time as an ISO-8601 string with a trailing Z."""
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def append_ledger(path: str | os.PathLike[str], record: dict[str, Any]) -> None:
    """Append exactly one compact JSON line to the append-only ledger.

    Uses an exclusive advisory flock plus one write loop on an O_APPEND file
    descriptor so concurrent appenders cannot interleave a record.  Parent
    directories are created if missing.
    """
    if not isinstance(record, dict):
        raise LedgerError("ledger record must be a JSON object")
    record_type = record.get("type")
    if not isinstance(record_type, str) or not record_type:
        raise LedgerError("ledger record must have a non-empty string 'type'")
    try:
        payload = canonical_json_bytes(record) + b"\n"
    except (TypeError, ValueError) as exc:
        raise LedgerError(f"ledger record is not valid canonical JSON: {exc}") from exc

    ledger_path = Path(path)
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    with open(ledger_path, "ab") as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            view = memoryview(payload)
            while view:
                written = handle.write(view)
                if written is None or written <= 0:
                    raise LedgerError(f"short write appending to {ledger_path}")
                view = view[written:]
            handle.flush()
            os.fsync(handle.fileno())
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def read_ledger(path: str | os.PathLike[str]) -> list[dict[str, Any]]:
    """Read a JSON Lines ledger, skipping blank lines.

    A missing file is treated as an empty ledger.  Corrupted JSON raises
    LedgerError with the 1-based line number.
    """
    ledger_path = Path(path)
    if not ledger_path.exists():
        return []
    records: list[dict[str, Any]] = []
    with open(ledger_path, encoding="utf-8") as handle:
        for lineno, line in enumerate(handle, start=1):
            stripped = line.strip()
            if not stripped:
                continue
            try:
                record = json.loads(stripped)
            except json.JSONDecodeError as exc:
                raise LedgerError(f"{ledger_path}:{lineno}: corrupted JSON line: {exc}") from exc
            if not isinstance(record, dict):
                raise LedgerError(f"{ledger_path}:{lineno}: record is not a JSON object")
            records.append(record)
    return records


def load_json(path: str | os.PathLike[str]) -> Any:
    """Load a JSON file with Path support."""
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def write_json(path: str | os.PathLike[str], obj: Any) -> None:
    """Write pretty, sorted JSON with a trailing newline, creating parents."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
