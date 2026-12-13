"""DeepSeek model metadata and official balance telemetry (stdlib only)."""
from __future__ import annotations

import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from . import config

BALANCE_URL = "https://api.deepseek.com/user/balance"
_MODEL_ALIASES = {"deepseek", "ds-flash", "ds-pro", "v4-pro"}
_PAL_TOOLS = {
    "chat", "thinkdeep", "codereview", "consensus", "debug", "analyze", "refactor",
    "planner", "secaudit", "docgen", "tracer", "testgen", "challenge", "precommit",
}
_ENV_KEYS = {"CUSTOM_API_URL", "CUSTOM_API_KEY", "DEEPSEEK_API_KEY", "CUSTOM_MODEL_NAME", "CUSTOM_MODELS_CONFIG_PATH"}


class RefreshRateLimited(Exception):
    """Raised when a forced balance refresh is inside its cooldown."""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _safe_model_text(value: Any, cap: int = 100) -> str:
    if not isinstance(value, str):
        return ""
    value = value.strip()
    if not value or len(value) > cap or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/+-]*", value):
        return ""
    return config.redact_text(value, cap)


def normalize_balance_endpoint(raw_url: Any) -> str | None:
    """Return the fixed official endpoint only for the narrowly allowed base URL."""
    if not isinstance(raw_url, str) or not raw_url.strip() or len(raw_url) > 2048:
        return None
    value = raw_url.strip().rstrip("/")
    try:
        parsed = urlsplit(value)
        port = parsed.port
        host = parsed.hostname
    except (ValueError, UnicodeError):
        return None
    authority = "api.deepseek.com:443" if port == 443 else "api.deepseek.com"
    if (parsed.scheme.lower() != "https" or (host or "").lower() != "api.deepseek.com"
            or port not in (None, 443) or parsed.username is not None or parsed.password is not None
            or parsed.netloc.lower() != authority or parsed.query or parsed.fragment):
        return None
    path = parsed.path.rstrip("/")
    if path.lower().endswith("/v1"):
        path = path[:-3].rstrip("/")
    if path not in ("", "/"):
        return None
    return BALANCE_URL


class DeepSeekService:
    """Thread-safe non-blocking balance cache with a deduplicated refresh worker."""

    def __init__(self, pal_env: Path = config.PAL_ENV, models_path: Path | None = None,
                 *, request_timeout: float = 4.5):
        self.pal_env = Path(pal_env)
        self.models_path = Path(models_path) if models_path is not None else None
        self.request_timeout = max(0.1, min(float(request_timeout), 4.5))
        self._lock = threading.RLock()
        self._cache: dict[str, Any] = self._empty_balance("loading")
        self._cache_at = 0.0
        self._cache_ttl = 0.0
        self._refresh_event: threading.Event | None = None
        self._balance_revision = 0
        self._last_forced_at = float("-inf")
        self._settings_fingerprint = None

    @staticmethod
    def _empty_balance(status: str, error: str | None = None) -> dict[str, Any]:
        return {
            "status": status, "is_available": False, "currency": "CNY", "total_balance": None,
            "granted_balance": None, "topped_up_balance": None, "balance_infos": [],
            "sampled_at": None, "source": "official_balance_api", "error": error,
        }

    @property
    def balance_revision(self) -> int:
        with self._lock:
            return self._balance_revision

    def _read_env_file(self) -> dict[str, str]:
        values: dict[str, str] = {}
        try:
            with self.pal_env.open("rb") as stream:
                raw = stream.read(65_537)
            if len(raw) > 65_536:
                raw = raw[:65_536]
            content = raw.decode("utf-8-sig", errors="replace")
        except OSError:
            return values
        for line in content.split("\n"):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].lstrip()
            key, sep, value = line.partition("=")
            key = key.strip()
            if not sep or key not in _ENV_KEYS:
                continue
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            elif " #" in value:
                value = value.split(" #", 1)[0].rstrip()
            values[key] = value
        return values

    def _settings(self) -> dict[str, str]:
        try:
            stat = self.pal_env.stat()
            fingerprint = (stat.st_mtime_ns, stat.st_size)
        except OSError:
            fingerprint = None
        values = self._read_env_file()
        for key in _ENV_KEYS:
            env_value = os.environ.get(key)
            if not values.get(key) and isinstance(env_value, str) and env_value:
                values[key] = env_value
        if not values.get("CUSTOM_API_KEY"):
            values["CUSTOM_API_KEY"] = values.get("DEEPSEEK_API_KEY", "")
        with self._lock:
            if fingerprint != self._settings_fingerprint:
                self._settings_fingerprint = fingerprint
                self._cache_at = 0.0
        values["_pal_env_fingerprint"] = repr(fingerprint)
        return values

    def _effective_models_path(self, settings: dict[str, str]) -> Path:
        if self.models_path is not None:
            return self.models_path
        env_path = settings.get("CUSTOM_MODELS_CONFIG_PATH", "").strip()
        if env_path:
            candidate = Path(env_path)
            try:
                if candidate.suffix.lower() == ".json" and candidate.is_file():
                    return candidate
            except OSError:
                pass
        return config.DEEPSEEK_MODELS_PATH

    def load_models(self) -> list[dict[str, Any]]:
        settings = self._settings()
        path = self._effective_models_path(settings)
        try:
            if path.suffix.lower() != ".json" or not path.is_file() or path.stat().st_size > 1_048_576:
                return []
            with path.open("r", encoding="utf-8") as stream:
                raw = json.load(stream)
        except (OSError, ValueError, UnicodeError):
            return []
        entries: Any = raw
        if isinstance(raw, dict):
            entries = raw.get("models", raw.get("custom_models", raw.get("customModels", [])))
        if not isinstance(entries, list):
            return []
        result = []
        for item in entries[:200]:
            if not isinstance(item, dict):
                continue
            name = _safe_model_text(item.get("model_name") or item.get("name") or item.get("id"))
            if not name:
                continue
            aliases = item.get("aliases", [])
            if isinstance(aliases, str):
                aliases = [aliases]
            if not isinstance(aliases, list):
                aliases = []
            clean_aliases = []
            for alias in aliases[:40]:
                clean = _safe_model_text(alias)
                if clean and clean.lower() != name.lower() and clean.lower() not in {v.lower() for v in clean_aliases}:
                    clean_aliases.append(clean)
            window = config.safe_number(item.get("context_window"), 0)
            row = {"model_name": name, "aliases": clean_aliases,
                   "context_window": window if 1 <= window <= 50_000_000 else None,
                   "max_output_tokens": config.safe_number(item.get("max_output_tokens"), 0) or None,
                   "supports_extended_thinking": item.get("supports_extended_thinking") is True}
            result.append(row)
        return result

    def model_identity(self) -> tuple[list[dict[str, Any]], str | None, bool]:
        settings = self._settings()
        models = self.load_models()
        model = _safe_model_text(settings.get("CUSTOM_MODEL_NAME")) or None
        if not model and models:
            model = models[0]["model_name"]
        configured = bool(settings.get("CUSTOM_API_URL") and settings.get("CUSTOM_API_KEY"))
        return models, model, configured

    def models_path_for_signature(self) -> Path:
        return self._effective_models_path(self._settings())

    def _prepare_state(self, settings: dict[str, str]) -> dict[str, Any] | None:
        url = settings.get("CUSTOM_API_URL", "")
        if url and normalize_balance_endpoint(url) is None:
            return self._empty_balance("unsupported_host", "unsupported_host")
        if not settings.get("CUSTOM_API_KEY") or not url:
            return self._empty_balance("unconfigured")
        return None

    def get_balance_snapshot(self, force: bool = False) -> dict[str, Any]:
        if force:
            return self.refresh_balance()
        settings = self._settings()
        preflight = self._prepare_state(settings)
        if preflight is not None:
            return dict(preflight)
        now = time.monotonic()
        wait_event: threading.Event | None = None
        with self._lock:
            if self._cache_at and now - self._cache_at < self._cache_ttl:
                return dict(self._cache)
            cold_start = self._cache_at == 0.0
            if self._refresh_event is None or self._refresh_event.is_set():
                self._start_refresh_locked(settings)
            if cold_start:
                wait_event = self._refresh_event
            else:
                return dict(self._cache)
        if wait_event is not None:
            wait_event.wait(1.2)
        with self._lock:
            return dict(self._cache)

    def refresh_balance(self) -> dict[str, Any]:
        now = time.monotonic()
        settings = self._settings()
        preflight = self._prepare_state(settings)
        with self._lock:
            if now - self._last_forced_at < 5.0:
                raise RefreshRateLimited("rate_limited")
            self._last_forced_at = now
            if preflight is not None:
                self._cache = preflight
                self._cache_at = now
                self._cache_ttl = 15.0
                self._balance_revision += 1
                return dict(self._cache)
            if self._refresh_event is None or self._refresh_event.is_set():
                self._start_refresh_locked(settings)
            event = self._refresh_event
        if event is not None and not event.wait(5.0):
            raise TimeoutError("balance_refresh_timeout")
        with self._lock:
            return dict(self._cache)

    def _start_refresh_locked(self, settings: dict[str, str]) -> None:
        event = threading.Event()
        self._refresh_event = event
        worker = threading.Thread(target=self._refresh_worker, args=(dict(settings), event),
                                  name="acm-deepseek-balance", daemon=True)
        try:
            worker.start()
        except RuntimeError:
            self._refresh_event = None
            self._cache = self._empty_balance("error", "refresh_unavailable")
            self._cache_at = time.monotonic()
            self._cache_ttl = 15.0
            self._balance_revision += 1
            event.set()

    def _refresh_worker(self, settings: dict[str, str], event: threading.Event) -> None:
        try:
            result = self._fetch_balance(settings)
        except Exception:
            result = self._empty_balance("error", "request_failed")
        with self._lock:
            self._cache = result
            self._cache_at = time.monotonic()
            self._cache_ttl = 60.0 if result.get("status") == "ok" else 15.0
            self._balance_revision += 1
            if self._refresh_event is event:
                self._refresh_event = None
            event.set()

    def _fetch_balance(self, settings: dict[str, str]) -> dict[str, Any]:
        endpoint = normalize_balance_endpoint(settings.get("CUSTOM_API_URL"))
        key = settings.get("CUSTOM_API_KEY", "")
        if endpoint is None:
            return self._empty_balance("unsupported_host", "unsupported_host")
        if not key:
            return self._empty_balance("unconfigured")
        request = urllib.request.Request(endpoint, headers={
            "Authorization": "Bearer " + key,
            "Accept": "application/json",
            "User-Agent": "AgentCollabMonitor/2",
        }, method="GET")
        opener = urllib.request.build_opener(_NoRedirect())
        try:
            with opener.open(request, timeout=self.request_timeout) as response:
                raw = response.read(1_048_577)
            if len(raw) > 1_048_576:
                return self._empty_balance("error", "response_too_large")
            payload = json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            code = exc.code if isinstance(getattr(exc, "code", None), int) else 0
            exc.close()
            err = f"http_{code}" if code in (401, 402, 403, 429) else "request_failed"
            return self._empty_balance("error", err)
        except (urllib.error.URLError, TimeoutError, OSError):
            return self._empty_balance("error", "network_error")
        except (UnicodeError, ValueError, json.JSONDecodeError):
            return self._empty_balance("error", "invalid_response")
        if not isinstance(payload, dict) or payload.get("code", 0) not in (0, "0", None):
            return self._empty_balance("error", "invalid_response")
        data = payload.get("data", payload)
        if not isinstance(data, dict):
            return self._empty_balance("error", "invalid_response")
        infos = data.get("balance_infos", [])
        if not isinstance(infos, list):
            infos = []
        clean_infos = []
        for entry in infos[:10]:
            if not isinstance(entry, dict):
                continue
            currency = entry.get("currency", "CNY")
            currency = currency.upper() if isinstance(currency, str) and re.fullmatch(r"[A-Za-z]{3}", currency) else "CNY"
            clean_infos.append({
                "currency": currency,
                "total_balance": self._finite_amount(entry.get("total_balance")),
                "granted_balance": self._finite_amount(entry.get("granted_balance")),
                "topped_up_balance": self._finite_amount(entry.get("topped_up_balance")),
            })
        primary = next((entry for entry in clean_infos if entry["currency"] == "CNY"), clean_infos[0] if clean_infos else None)
        sampled_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        if primary is None and any(key in data for key in ("total_balance", "granted_balance", "topped_up_balance")):
            primary = {"currency": "CNY", "total_balance": self._finite_amount(data.get("total_balance")),
                       "granted_balance": self._finite_amount(data.get("granted_balance")),
                       "topped_up_balance": self._finite_amount(data.get("topped_up_balance"))}
            clean_infos = [primary]
        return {
            "status": "ok", "is_available": data.get("is_available") is True,
            "currency": primary["currency"] if primary else "CNY",
            "total_balance": primary["total_balance"] if primary else None,
            "granted_balance": primary["granted_balance"] if primary else None,
            "topped_up_balance": primary["topped_up_balance"] if primary else None,
            "balance_infos": clean_infos, "sampled_at": sampled_at,
            "source": "official_balance_api", "error": None,
        }

    @staticmethod
    def _finite_amount(value: Any) -> float | None:
        if isinstance(value, bool) or value is None:
            return None
        try:
            number = float(value)
        except (TypeError, ValueError, OverflowError):
            return None
        return number if math.isfinite(number) else None


def deepseek_model_aliases(models_info: list[dict[str, Any]] | None = None) -> set[str]:
    aliases = set(_MODEL_ALIASES)
    for item in models_info or []:
        if not isinstance(item, dict):
            continue
        for value in [item.get("model_name")] + (item.get("aliases") if isinstance(item.get("aliases"), list) else []):
            model = _safe_model_text(value)
            if model:
                aliases.add(model.casefold())
    return aliases


def is_pal_deepseek_call(name: Any, args: Any, models_info: list[dict[str, Any]] | None = None) -> bool:
    if not isinstance(name, str) or not isinstance(args, dict):
        return False
    lowered = name.strip().lower()
    if lowered == "call_mcp_tool":
        server = str(args.get("ServerName") or args.get("server_name") or "").strip().lower()
        tool = str(args.get("ToolName") or args.get("tool_name") or "").strip().lower()
        nested = args.get("Arguments") if isinstance(args.get("Arguments"), dict) else args.get("arguments")
        if server != "pal" or tool not in _PAL_TOOLS or not isinstance(nested, dict):
            return False
        model = nested.get("model")
        return isinstance(model, str) and model.strip().casefold() in deepseek_model_aliases(models_info)
    normalized = re.sub(r"^mcp(?:__pal__|_pal_)?", "", lowered)
    if normalized not in _PAL_TOOLS:
        return False
    model = args.get("model")
    return isinstance(model, str) and model.strip().casefold() in deepseek_model_aliases(models_info)


def context_window_for_model(model: Any, models_info: list[dict[str, Any]] | None, default_window: int) -> int:
    candidate = model.strip().casefold() if isinstance(model, str) else ""
    for item in models_info or []:
        if not isinstance(item, dict):
            continue
        names = [item.get("model_name")] + (item.get("aliases") if isinstance(item.get("aliases"), list) else [])
        if any(isinstance(name, str) and name.strip().casefold() == candidate for name in names):
            window = config.safe_number(item.get("context_window"), 0)
            if 1 <= window <= 50_000_000:
                return window
    return config.safe_number(default_window, 128_000) or 128_000
