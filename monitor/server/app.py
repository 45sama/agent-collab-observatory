"""Loopback-only authenticated dashboard server (Python standard library)."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import webbrowser
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from . import __version__, config, control, deepseek, parsers


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _read_object(path: Path) -> dict:
    try:
        with path.open("r", encoding="utf-8") as stream:
            value = json.load(stream)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError, UnicodeError):
        return {}


class MonitorServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"

    def __init__(self, address, handler, *, token: str, port: int, runtime_dir: Path,
                 antigravity_root: Path, codex_root: Path, codex_archive_root: Path,
                 pal_log: Path, shim_sync_enabled: bool,
                 provider_usage_log: Path = config.PROVIDER_USAGE_LOG,
                 pal_env: Path = config.PAL_ENV,
                 deepseek_models: Path | None = None):
        if str(address[0]).lower() not in {"127.0.0.1", "localhost"}:
            raise ValueError("non_loopback_bind_refused")
        super().__init__(address, handler)
        self.token = token
        self.bootstrap_code = secrets.token_urlsafe(24)
        self.bootstrap_expires = time.monotonic() + 120.0
        self.bootstrap_lock = threading.Lock()
        self.snapshot_lock = threading.RLock()
        self.snapshot_cache = {}
        self.port_number = int(self.server_address[1])
        self.stop_event = threading.Event()
        self.runtime_dir = runtime_dir.resolve()
        self.antigravity_root = antigravity_root
        self.codex_root = codex_root
        self.codex_archive_root = codex_archive_root
        self.pal_log = pal_log
        self.provider_usage_log = provider_usage_log
        self.pal_env = pal_env
        self.deepseek_models = deepseek_models
        self.deepseek_service = deepseek.DeepSeekService(pal_env, deepseek_models)
        self.shim_sync_enabled = shim_sync_enabled
        self.stream_lock = threading.Lock()
        self.stream_clients = 0
        self.signature_lock = threading.Lock()
        self.signature_cache = None
        self.signature_cache_at = 0.0

    def _session_data(self):
        ag_sessions = parsers.discover_antigravity(self.antigravity_root)
        codex_sessions, codex_map = parsers.discover_codex(self.codex_root, self.codex_archive_root)
        return ag_sessions, codex_sessions, codex_map

    def _snapshot(self, query: dict[str, list[str]]) -> tuple[dict, int]:
        raw_limit = (query.get("limit") or [str(config.MAX_TIMELINE_EVENTS)])[0]
        try: normalized_limit = max(1, min(config.MAX_TIMELINE_EVENTS_HARD, int(raw_limit)))
        except (TypeError, ValueError): normalized_limit = config.MAX_TIMELINE_EVENTS
        ag_key = (query.get("ag") or [None])[0]
        codex_key = (query.get("codex") or [None])[0]
        signature = self._source_signature()
        key = (ag_key, codex_key, normalized_limit, signature)
        with self.snapshot_lock:
            cached = self.snapshot_cache.get(key)
            if cached is not None: return json.loads(json.dumps(cached)), cached["total_events_before_cap"]
            result = self._build_snapshot(query)
            self.snapshot_cache[key] = json.loads(json.dumps(result[0]))
            while len(self.snapshot_cache) > 16: self.snapshot_cache.pop(next(iter(self.snapshot_cache)))
            return result

    def _build_snapshot(self, query: dict[str, list[str]]) -> tuple[dict, int]:
        ag_sessions, codex_sessions, codex_map = self._session_data()
        models_info, configured_model, deepseek_configured = self.deepseek_service.model_identity()
        ag_id = (query.get("ag") or [None])[0]
        codex_id = (query.get("codex") or [None])[0]
        if not ag_id and ag_sessions:
            ag_id = ag_sessions[0]["id"]
        if not codex_id and codex_sessions:
            codex_id = codex_sessions[0]["id"]
        state = control.load_state(self.runtime_dir)
        ag = {"available": False, "events": [], "parse_warnings": 0}
        codex = {"available": False, "events": [], "series": [], "parse_warnings": 0}
        warnings = 0
        if ag_id:
            if not any(item["id"] == ag_id for item in ag_sessions):
                raise KeyError("antigravity_session_not_found")
            ag = parsers.parse_antigravity(self.antigravity_root, ag_id, models_info)
            ag["context_window"] = state["budgets"]["gemini_context_window"]
            ag["context_used_percent"] = min(100.0, ag.get("latest_context_tokens", 0) / ag["context_window"] * 100) if ag.get("latest_context_tokens") is not None else None
            warnings += ag.get("parse_warnings", 0)
        if codex_id:
            if codex_id not in codex_map:
                raise KeyError("codex_session_not_found")
            codex = parsers.parse_codex(codex_map[codex_id][0])
            warnings += codex.get("parse_warnings", 0)
        pal = parsers.parse_pal_log(self.pal_log)
        warnings += pal.get("parse_warnings", 0)
        bridge_path = self.runtime_dir / "bridge_runs.jsonl"
        raw_bridge = []; bridge_parse_warnings = 0
        if bridge_path.is_file(): raw_bridge, bridge_parse_warnings, _ = config.read_jsonl(bridge_path)
        bridge_events, bridge_warnings = parsers.parse_bridge_runs(bridge_path, raw_bridge, bridge_parse_warnings)
        warnings += bridge_warnings
        bridge_runs = []
        for row in raw_bridge[-100:]:
            bridge_runs.append(config.redact_value(row))
        deepseek_data = parsers.parse_deepseek_usage(
            self.provider_usage_log, models_info,
            state["budgets"].get("deepseek_context_window", 128_000),
            ag.get("deepseek_inferred_calls", 0),
        )
        deepseek_data["model"] = deepseek_data.get("model") or configured_model
        if deepseek_data.get("latest_context_tokens") is None:
            deepseek_data["context_window"] = deepseek.context_window_for_model(
                configured_model, models_info, state["budgets"].get("deepseek_context_window", 128_000))
        deepseek_data["configured"] = deepseek_configured
        deepseek_data["balance"] = self.deepseek_service.get_balance_snapshot()
        deepseek_data["available"] = bool(deepseek_data.get("available") or deepseek_configured or deepseek_data["balance"].get("status") == "ok")
        warnings += deepseek_data.get("parse_warnings", 0)
        active_run = _read_object(self.runtime_dir / "active_run.json")
        if active_run:
            active_run = {key: config.redact_value(active_run.get(key)) for key in ("run_id", "pid", "started_at", "model", "reasoning_effort", "sandbox_requested", "sandbox_effective", "working_dir_name", "exe_name")}
        interventions = control.list_interventions(self.runtime_dir)
        events = (list(ag.get("events", [])) + list(codex.get("events", []))
                  + list(deepseek_data.get("events", [])) + list(pal.get("events", [])) + bridge_events)
        for item in interventions:
            item_id = item.get("id")
            ev_id = f"intervention:{item_id}" if isinstance(item_id, str) and item_id else None
            events.append(parsers._event("intervention", "intervention", "user", f"指令 · {item.get('target', 'all')}", item.get("message", ""),
                                         item.get("created_at"), len(events) + 1, item.get("message", ""), event_id=ev_id, status=item.get("status", "pending"),
                                         meta_priority=item.get("priority"), meta_action=item.get("action"), meta_id=item_id))
        events.sort(key=lambda event: (event.get("sort_ms", 0), event.get("seq", 0)))
        total_events = len(events)
        agent_counts = {key: 0 for key in ("gemini", "pal", "codex", "deepseek", "user")}
        for event in events:
            agent = event.get("agent")
            if agent in agent_counts: agent_counts[agent] += 1
        agent_counts["total"] = total_events
        raw_limit = (query.get("limit") or [str(config.MAX_TIMELINE_EVENTS)])[0]
        try:
            limit = max(1, min(config.MAX_TIMELINE_EVENTS_HARD, int(raw_limit)))
        except (TypeError, ValueError):
            limit = config.MAX_TIMELINE_EVENTS
        events = events[-limit:]
        snapshot = {
            "generated_at": _now(), "mode": "live", "selected": {"ag": ag_id, "codex": codex_id},
            "sessions": {"antigravity": ag_sessions, "codex": codex_sessions},
            "gemini": {key: value for key, value in ag.items() if key != "events"},
            "codex": {key: value for key, value in codex.items() if key != "events"},
            "deepseek": {key: value for key, value in deepseek_data.items() if key != "events"},
            "pal": {key: value for key, value in pal.items() if key != "events"},
            "bridge_runs": bridge_runs, "active_run": active_run or None,
            "control": {**state, "available_codex_models": sorted(control._valid_models(self.runtime_dir))},
            "shim_sync_enabled": self.shim_sync_enabled,
            "interventions": interventions, "timeline": events,
            "total_events_before_cap": total_events, "agent_counts": agent_counts, "parse_warnings": warnings,
        }
        return snapshot, total_events

    def _health(self) -> dict:
        return {"ok": True, "version": __version__, "server_time": _now(),
                "shim_sync_enabled": self.shim_sync_enabled,
                "sources": {"antigravity": self.antigravity_root.exists(), "codex": self.codex_root.exists(),
                            "pal": self.pal_log.is_file(), "deepseek_env": self.pal_env.is_file(),
                            "provider_usage": self.provider_usage_log.is_file()}}

    def _source_signature(self) -> str:
        with self.signature_lock:
            current = time.monotonic()
            if self.signature_cache is not None and current - self.signature_cache_at < 0.75:
                return self.signature_cache
            self.signature_cache = self._compute_source_signature()
            self.signature_cache_at = time.monotonic()
            return self.signature_cache

    def _compute_source_signature(self) -> str:
        records: list[str] = []
        try:
            if self.antigravity_root.is_dir():
                for entry in self.antigravity_root.iterdir():
                    if entry.is_symlink() or not entry.is_dir() or entry.name == "tempmediaStorage":
                        continue
                    transcript = entry / ".system_generated" / "logs" / "transcript.jsonl"
                    try:
                        stat = transcript.stat()
                        records.append(f"{transcript}:{stat.st_mtime_ns}:{stat.st_size}")
                    except OSError:
                        continue
        except OSError:
            pass
        for root in (self.codex_root, self.codex_archive_root):
            try:
                if root.is_file():
                    stat = root.stat()
                    records.append(f"{root}:{stat.st_mtime_ns}:{stat.st_size}")
                    continue
                count = 0
                for base, dirs, files in os.walk(root, followlinks=False):
                    dirs[:] = [name for name in dirs if not (Path(base) / name).is_symlink()]
                    for name in files:
                        if not name.endswith(".jsonl"):
                            continue
                        path = Path(base) / name
                        try:
                            stat = path.stat()
                            records.append(f"{path}:{stat.st_mtime_ns}:{stat.st_size}")
                            count += 1
                            if count >= 5000:
                                break
                        except OSError:
                            continue
                    if count >= 5000:
                        break
            except OSError:
                continue
        for path in (self.pal_log, self.pal_env, self.provider_usage_log,
                     self.deepseek_service.models_path_for_signature(),
                     self.runtime_dir / "control_state.json", self.runtime_dir / "interventions.jsonl",
                     self.runtime_dir / "active_run.json", self.runtime_dir / "bridge_runs.jsonl"):
            try:
                stat = path.stat()
                records.append(f"{path}:{stat.st_mtime_ns}:{stat.st_size}")
            except OSError:
                records.append(f"{path}:missing")
        records.append(f"deepseek_balance_revision:{self.deepseek_service.balance_revision}")
        records.sort()
        return hashlib.sha256("\n".join(records).encode("utf-8", "replace")).hexdigest()


class Handler(BaseHTTPRequestHandler):
    server_version = "ACM/1"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, _format: str, *args) -> None:
        # Access logs intentionally omit URLs and headers; the session URL carries a token in its fragment.
        return

    def handle_expect_100(self) -> bool:
        if not self._valid_host():
            self.close_connection = True
            return False
        path = urlsplit(getattr(self, "path", "")).path
        if not path.startswith("/api/"):
            self.close_connection = True
            self._error(404, "not_found")
            return False
        if path == "/api/auth/exchange":
            origin = self.headers.get("Origin")
            allowed = {f"http://127.0.0.1:{self.server.port_number}", f"http://localhost:{self.server.port_number}"}
            if origin is not None and origin not in allowed:
                self.close_connection = True
                self._error(403, "origin_rejected")
                return False
        elif not self._api_guard():
            self.close_connection = True
            return False
        raw_length = self.headers.get("Content-Length")
        if raw_length is None or not re.fullmatch(r"[0-9]{1,10}", raw_length.strip()):
            self.close_connection = True
            self._error(411 if raw_length is None else 400, "content_length_required" if raw_length is None else "invalid_content_length")
            return False
        if int(raw_length, 10) > config.MAX_REQUEST_BYTES:
            self.close_connection = True
            self._error(413, "request_too_large")
            return False
        media_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if media_type != "application/json":
            self.close_connection = True
            self._error(415, "application_json_required")
            return False
        self.send_response_only(100)
        self.end_headers()
        return True

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        path = urlsplit(getattr(self, "path", "")).path
        api = path.startswith("/api/")
        if api and hasattr(self.server, "token"):
            self.close_connection = True
            if not self._api_guard():
                return
            self._error(405 if code == 501 else code, "method_not_allowed" if code == 501 else "bad_request")
            return
        status = code if isinstance(code, int) and 400 <= code <= 599 else 500
        body = b"Method not allowed" if status == 501 else b"Bad request"
        self._bytes(405 if status == 501 else status, body, "text/plain; charset=utf-8", api=False, head=getattr(self, "command", "") == "HEAD")

    def _valid_host(self) -> bool:
        host = self.headers.get("Host", "").strip().lower()
        port = self.server.port_number
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}"}
        if port == 80:
            allowed |= {"127.0.0.1", "localhost", "[::1]"}
        if host not in allowed:
            self._json(421, {"error": "host_rejected"})
            return False
        return True

    def _headers(self, api: bool = False) -> None:
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store" if api else "no-cache")

    def _bytes(self, status: int, payload: bytes, content_type: str, *, api: bool = True, head: bool = False) -> None:
        self.send_response(status)
        self._headers(api=api)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        if not head:
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _json(self, status: int, value: dict, *, head: bool = False) -> None:
        payload = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._bytes(status, payload, "application/json; charset=utf-8", api=True, head=head)

    def _error(self, status: int, message: str) -> None:
        self._json(status, {"error": message})

    def _api_guard(self) -> bool:
        origin = self.headers.get("Origin")
        if origin is not None:
            allowed = {f"http://127.0.0.1:{self.server.port_number}", f"http://localhost:{self.server.port_number}"}
            if origin not in allowed:
                self._error(403, "origin_rejected")
                return False
        provided = self.headers.get("X-ACM-Token", "")
        if not hmac.compare_digest(provided.encode("utf-8", "replace"), self.server.token.encode("utf-8")):
            self._error(401, "unauthorized")
            return False
        return True

    def _read_json_body(self) -> dict | None:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            self.close_connection = True
            self._error(411, "content_length_required")
            return None
        try:
            if not re.fullmatch(r"[0-9]{1,10}", raw_length.strip()):
                raise ValueError
            length = int(raw_length, 10)
        except (TypeError, ValueError):
            self.close_connection = True
            self._error(400, "invalid_content_length")
            return None
        if length < 0:
            self.close_connection = True
            self._error(400, "invalid_content_length")
            return None
        if length > config.MAX_REQUEST_BYTES:
            self.close_connection = True
            self._error(413, "request_too_large")
            return None
        media_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if media_type != "application/json":
            self.close_connection = True
            self._error(415, "application_json_required")
            return None
        try:
            raw = self.rfile.read(length)
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeError, ValueError):
            self._error(400, "invalid_json")
            return None
        if not isinstance(value, dict):
            self._error(400, "json_object_required")
            return None
        return value

    def do_GET(self) -> None:
        if not self._valid_host(): return
        split = urlsplit(self.path)
        if split.path.startswith("/api/"):
            if not self._api_guard():
                return
            query = parse_qs(split.query, keep_blank_values=True)
            if split.path == "/api/health":
                self._json(200, self.server._health())
            elif split.path == "/api/sessions":
                ag, codex, _ = self.server._session_data()
                self._json(200, {"antigravity": ag, "codex": codex})
            elif split.path == "/api/snapshot":
                try:
                    snapshot, _ = self.server._snapshot(query)
                    self._json(200, snapshot)
                except KeyError as exc:
                    self._error(404, str(exc).strip("'"))
                except ValueError:
                    self._error(400, "invalid_snapshot_parameters")
            elif split.path == "/api/stream":
                self._stream(query)
            else:
                self._error(404, "not_found")
            return
        self._static(split.path, head=False)

    def do_HEAD(self) -> None:
        if not self._valid_host(): return
        split = urlsplit(self.path)
        if split.path.startswith("/api/"):
            if not self._api_guard():
                return
            self._error(405, "method_not_allowed")
        else:
            self._static(split.path, head=True)

    def do_POST(self) -> None:
        if not self._valid_host(): return
        split = urlsplit(self.path)
        if not split.path.startswith("/api/"):
            self.close_connection = True
            self._error(404, "not_found")
            return
        if split.path != "/api/auth/exchange" and not self._api_guard():
            self.close_connection = True
            return
        if split.path == "/api/auth/exchange":
            origin = self.headers.get("Origin")
            allowed = {f"http://127.0.0.1:{self.server.port_number}", f"http://localhost:{self.server.port_number}"}
            if origin is not None and origin not in allowed:
                self._error(403, "origin_rejected"); return
        body = self._read_json_body()
        if body is None:
            return
        runtime = self.server.runtime_dir
        try:
            if split.path == "/api/auth/exchange":
                code = body.get("code")
                with self.server.bootstrap_lock:
                    valid = isinstance(code, str) and self.server.bootstrap_code is not None and time.monotonic() < self.server.bootstrap_expires and hmac.compare_digest(code, self.server.bootstrap_code)
                    if valid: self.server.bootstrap_code = None
                if not valid:
                    self._error(401, "invalid_or_expired_code")
                else:
                    self._json(200, {"ok": True, "token": self.server.token})
            elif split.path == "/api/deepseek/refresh-balance":
                try:
                    balance = self.server.deepseek_service.get_balance_snapshot(force=True)
                except deepseek.RefreshRateLimited:
                    self._error(429, "rate_limited")
                    return
                except TimeoutError:
                    cached_bal = self.server.deepseek_service.get_balance_snapshot()
                    self._json(504, {"ok": False, "error": "timeout", "balance": cached_bal, "deepseek": cached_bal})
                    return
                if balance.get("status") == "loading":
                    self._json(504, {"ok": False, "error": "timeout", "balance": balance, "deepseek": balance})
                elif balance.get("status") == "error":
                    status = 504 if balance.get("error") in {"network_error", "request_failed"} else 502
                    self._json(status, {"ok": False, "error": balance.get("error"), "balance": balance, "deepseek": balance})
                else:
                    self._json(200, {"ok": True, "balance": balance, "deepseek": balance})
            elif split.path == "/api/control/gate":
                state = control.update_gate(runtime, body)
                self._json(200, {"ok": True, "control": state})
            elif split.path == "/api/control/config":
                state = control.update_config(runtime, body)
                self._json(200, {"ok": True, "control": state})
            elif split.path == "/api/control/stop-codex":
                run_id = body.get("run_id")
                if run_id is not None and not isinstance(run_id, str):
                    raise ValueError("invalid_run_id")
                result = control.stop_active_codex(runtime, run_id)
                self._json(200 if result.get("stopped") else 409, {"ok": result.get("stopped", False), **result})
            elif split.path == "/api/control/sync-shim-override":
                if not self.server.shim_sync_enabled:
                    self._error(403, "shim_sync_disabled")
                    return
                result = control.sync_shim_override(runtime, body)
                self._json(200, {"ok": True, **result})
            elif split.path == "/api/interventions":
                item, pending = control.enqueue_intervention(runtime, body)
                self._json(201, {"ok": True, "intervention": item, "pending_count": pending})
            elif split.path == "/api/interventions/status":
                item, pending = control.transition_intervention(runtime, body)
                self._json(200, {"ok": True, "intervention": item, "pending_count": pending})
            else:
                self._error(404, "not_found")
        except TimeoutError:
            self._error(503, "lock_timeout")
        except ValueError as exc:
            self._error(400, str(exc) or "invalid_request")
        except OverflowError:
            self._error(409, "intervention_queue_full")
        except KeyError as exc:
            self._error(404, str(exc).strip("'"))
        except OSError as exc:
            self._error(500, str(exc) if str(exc) in {"shim_clear_failed"} else "control_write_failed")

    def do_PUT(self) -> None:
        self._api_method_rejected()

    def do_DELETE(self) -> None:
        self._api_method_rejected()

    def do_OPTIONS(self) -> None:
        self._api_method_rejected()

    def _api_method_rejected(self) -> None:
        if not self._valid_host(): return
        self.close_connection = True
        if urlsplit(self.path).path.startswith("/api/"):
            if not self._api_guard():
                return
            self._error(405, "method_not_allowed")
            return
        self._error(404, "not_found")

    def _static(self, raw_path: str, *, head: bool) -> None:
        try:
            decoded = unquote(raw_path, errors="strict")
            if "\x00" in decoded or "\\" in decoded:
                raise ValueError
            relative = decoded.lstrip("/") or "index.html"
            candidate = (config.WEB_ROOT / relative).resolve()
            if not candidate.is_relative_to(config.WEB_ROOT) or not candidate.is_file():
                raise ValueError
            mime = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
                    ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml",
                    ".json": "application/json; charset=utf-8", ".png": "image/png"}.get(candidate.suffix.lower())
            if not mime:
                raise ValueError
            payload = candidate.read_bytes()
            self._bytes(200, payload, mime, api=False, head=head)
        except (OSError, ValueError, UnicodeError, RuntimeError):
            self._bytes(404, b"Not found", "text/plain; charset=utf-8", api=False, head=head)

    def _stream(self, query: dict[str, list[str]]) -> None:
        try:
            signature = self.server._source_signature()
            initial_snapshot, _ = self.server._snapshot(query)
        except KeyError as exc:
            self._error(404, str(exc).strip("'"))
            return
        except ValueError:
            self._error(400, "invalid_snapshot_parameters")
            return
        with self.server.stream_lock:
            if self.server.stream_clients >= 8:
                self._error(503, "stream_capacity_reached")
                return
            self.server.stream_clients += 1
        self.send_response(200)
        self._headers(api=True)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        self.close_connection = True
        try:
            self.wfile.write(("event: snapshot\ndata: " + json.dumps(initial_snapshot, ensure_ascii=False, separators=(",", ":")) + "\n\n").encode("utf-8"))
            self.wfile.flush()
            last_ping = time.monotonic()
            while not self.server.stop_event.wait(1.0):
                current = self.server._source_signature()
                if current != signature:
                    signature = current
                    snapshot, _ = self.server._snapshot(query)
                    frame = "event: snapshot\ndata: " + json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n\n"
                    self.wfile.write(frame.encode("utf-8"))
                    self.wfile.flush()
                elif time.monotonic() - last_ping >= 15:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    last_ping = time.monotonic()
        except (BrokenPipeError, ConnectionResetError, OSError, ValueError, KeyError):
            pass
        finally:
            with self.server.stream_lock:
                self.server.stream_clients = max(0, self.server.stream_clients - 1)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Local Agent Collaboration Monitor")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--open-browser", action="store_true")
    parser.add_argument("--ui", choices=("classic", "solar"), default="classic", help="Default dashboard view to open (classic or solar)")
    parser.add_argument("--enable-shim-sync", action="store_true")
    parser.add_argument("--antigravity-root", type=Path, default=Path(os.environ.get("ACM_ANTIGRAVITY_ROOT", config.ANTIGRAVITY_ROOT)))
    parser.add_argument("--codex-root", type=Path, default=Path(os.environ.get("ACM_CODEX_ROOT", config.CODEX_ROOT)))
    parser.add_argument("--codex-archive-root", type=Path, default=Path(os.environ.get("ACM_CODEX_ARCHIVE_ROOT", config.CODEX_ARCHIVE_ROOT)))
    parser.add_argument("--pal-log", type=Path, default=Path(os.environ.get("ACM_PAL_LOG", config.PAL_LOG)))
    parser.add_argument("--provider-usage-log", type=Path, default=Path(os.environ.get("ACM_PROVIDER_USAGE_LOG", config.PROVIDER_USAGE_LOG)))
    parser.add_argument("--pal-env", type=Path, default=Path(os.environ.get("ACM_PAL_ENV", config.PAL_ENV)))
    deepseek_models_default = os.environ.get("ACM_DEEPSEEK_MODELS")
    parser.add_argument("--deepseek-models", type=Path, default=Path(deepseek_models_default) if deepseek_models_default else None)
    parser.add_argument("--runtime-dir", type=Path, default=Path(os.environ.get("ACM_RUNTIME_DIR", config.RUNTIME_ROOT)))
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.host.lower() not in {"127.0.0.1", "localhost"}:
        print("ACM refuses non-loopback bind addresses; use 127.0.0.1 or localhost.", flush=True)
        return 2
    if not 0 <= args.port <= 65535:
        print("Port must be between 0 and 65535.", flush=True)
        return 2
    token = secrets.token_urlsafe(32)
    try:
        server = MonitorServer(("127.0.0.1", args.port), Handler, token=token, port=args.port,
                               runtime_dir=args.runtime_dir, antigravity_root=args.antigravity_root,
                               codex_root=args.codex_root, codex_archive_root=args.codex_archive_root,
                               pal_log=args.pal_log, shim_sync_enabled=args.enable_shim_sync,
                               provider_usage_log=args.provider_usage_log, pal_env=args.pal_env,
                               deepseek_models=args.deepseek_models)
    except OSError as exc:
        print(f"Unable to start local monitor: {exc}", flush=True)
        return 2
    entry = "solar.html" if args.ui == "solar" else ""
    url = f"http://127.0.0.1:{server.port_number}/{entry}#code={server.bootstrap_code}"
    print(f"ACM_READY {url}", flush=True)
    print(f"ACM_MANUAL_TOKEN {token}", flush=True)
    if args.open_browser and not args.no_browser:
        try:
            webbrowser.open(url, new=2)
        except Exception:
            pass
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        server.stop_event.set()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
