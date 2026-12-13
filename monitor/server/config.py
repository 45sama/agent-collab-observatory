"""Shared paths, bounds, and privacy helpers for the standard-library server."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = (PROJECT_ROOT / "web").resolve()
RUNTIME_ROOT = PROJECT_ROOT / "runtime"
MAX_LOG_BYTES = 16 * 1024 * 1024
MAX_TIMELINE_EVENTS = 300
MAX_TIMELINE_EVENTS_HARD = 600
MAX_REQUEST_BYTES = 65_536

ANTIGRAVITY_ROOT = Path.home() / ".gemini" / "antigravity" / "brain"
CODEX_ROOT = Path.home() / ".codex" / "sessions"
CODEX_ARCHIVE_ROOT = Path.home() / ".codex" / "archived_sessions"


def _default_pal_root() -> Path:
    env_root = os.environ.get("ACM_PAL_ROOT", "").strip()
    if env_root:
        return Path(env_root)
    return (PROJECT_ROOT.parent / "pal-mcp-server").resolve()


PAL_ROOT = _default_pal_root()
PAL_LOG = PAL_ROOT / "logs" / "mcp_activity.log"
SHIM_OVERRIDE = PAL_ROOT / "bin" / "codex_run_override.json"
PAL_ENV = PAL_ROOT / ".env"
DEEPSEEK_MODELS_PATH = PAL_ROOT / "custom_models_deepseek.json"
PROVIDER_USAGE_LOG = PAL_ROOT / "logs" / "provider_usage.jsonl"

_REDACTIONS = (
    (re.compile(r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----"), "-----BEGIN PRIVATE KEY-----***REDACTED***-----END PRIVATE KEY-----"),
    (re.compile(r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----"), "-----BEGIN PRIVATE KEY-----***REDACTED***"),
    (re.compile(r"(\bhttps?://)([^\s/:@]+):([^\s/@]+)@", re.I), r"\1***REDACTED***@"),
    (re.compile(r"(\bBasic\s+)[A-Za-z0-9+/]{8,}={0,2}(?![A-Za-z0-9+/=])", re.I), r"\1***REDACTED***"),
    (re.compile(r"(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}", re.I), r"\1***REDACTED***"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"), "eyJ***REDACTED***"),
    (re.compile(r"\b(A(?:KIA|SIA))[0-9A-Z]{16}\b"), r"\1***REDACTED***"),
    (re.compile(r"sk-[A-Za-z0-9_-]{16,}"), "sk-***REDACTED***"),
    (re.compile(r"AIza[0-9A-Za-z_-]{20,}"), "AIza***REDACTED***"),
    (re.compile(r"github_pat_[A-Za-z0-9_]{20,}"), "github_pat_***REDACTED***"),
    (re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"), "gh*_***REDACTED***"),
    (re.compile(r"xox[baprs]-[A-Za-z0-9-]{10,}"), "xox*-***REDACTED***"),
    (re.compile(r"((?:^|[\s\"'`,;{(\[&?])(?:[A-Za-z0-9_.-]*?)(?:x-antigravity-csrf-token|x-acm-token|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|session[_-]?token|client[_-]?secret|csrf[_-]?token|private[_-]?key|secret|password|passwd))\b([\"']?\s*[:=]\s*[\"']?)([^\s\"',;})\]&]{4,})", re.I), r"\1\2***REDACTED***"),
)


def redact_text(value: Any, cap: int | None = None) -> str:
    """Return bounded display text with common credentials scrubbed."""
    if value is None:
        text = ""
    elif isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        except (TypeError, ValueError):
            text = str(value)
    for pattern, replacement in _REDACTIONS:
        text = pattern.sub(replacement, text)
    if cap is not None and len(text) > cap:
        text = text[: max(0, cap - 1)] + "…"
    return text


def parse_jsonl_bytes(data: bytes) -> tuple[list[dict[str, Any]], int, bool]:
    """Decode a bounded LF-framed JSONL tail; return rows, warnings, and truncation."""
    truncated = len(data) > MAX_LOG_BYTES
    if truncated:
        data = data[-MAX_LOG_BYTES:]
        first_lf = data.find(b"\n")
        if first_lf >= 0:
            data = data[first_lf + 1 :]
        else:
            data = b""
    text = data.decode("utf-8", errors="replace")
    if text.startswith("\ufeff"):
        text = text[1:]
    parts = text.split("\n")
    warnings = 0
    rows: list[dict[str, Any]] = []
    for line in parts:
        if line.endswith("\r"):
            line = line[:-1]
        if not line.strip():
            continue
        try:
            row = json.loads(line)
            if isinstance(row, dict):
                rows.append(row)
            else:
                warnings += 1
        except (json.JSONDecodeError, UnicodeError):
            warnings += 1
    return rows, warnings, truncated


def read_jsonl(path: Path) -> tuple[list[dict[str, Any]], int, bool]:
    try:
        with path.open("rb") as stream:
            stream.seek(0, 2)
            size = stream.tell()
            start = max(0, size - MAX_LOG_BYTES)
            stream.seek(start)
            data = stream.read(MAX_LOG_BYTES)
        if start:
            first_lf = data.find(b"\n")
            data = data[first_lf + 1 :] if first_lf >= 0 else b""
            rows, warnings, _ = parse_jsonl_bytes(data)
            return rows, warnings, True
        rows, warnings, truncated = parse_jsonl_bytes(data)
        return rows, warnings, truncated
    except (OSError, PermissionError):
        return [], 1, False


def redact_value(value: Any, cap: int = 4000, depth: int = 0) -> Any:
    """Recursively bound and redact values before they cross the API/UI boundary."""
    if depth > 12:
        return "[nested value omitted]"
    if isinstance(value, str):
        return redact_text(value, cap)
    if isinstance(value, list):
        return [redact_value(item, cap, depth + 1) for item in value[:100]]
    if isinstance(value, dict):
        return {redact_text(key, 120): redact_value(item, cap, depth + 1) for key, item in list(value.items())[:100]
                if key not in {"__proto__", "constructor", "prototype"}}
    return value


def iso_time(value: Any) -> str | None:
    """Normalize common timestamp strings without inventing a UTC suffix."""
    from datetime import datetime

    if not isinstance(value, str) or not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.isoformat()
    except ValueError:
        return None


def safe_number(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return max(0, number)
