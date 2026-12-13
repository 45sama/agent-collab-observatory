"""Validated local control store and verified managed-process termination."""
from __future__ import annotations

import ctypes
import contextlib
import json
import math
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import config

_LOCK = threading.RLock()
_STILL_ACTIVE = 259
_CODEX_MODELS_CACHE = Path.home() / ".codex" / "models_cache.json"


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
MODELS = {"gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-reserve"}
EFFORTS = {"low", "medium", "high", "xhigh", "max"}
SANDBOXES = {"read-only", "workspace-write"}
TARGETS = {"all", "gemini", "codex", "deepseek"}
PRIORITIES = {"normal", "urgent", "blocker"}
ACTIONS = {"note", "redirect", "approve", "reject"}
STATUSES = {"pending", "acknowledged", "applied", "dismissed"}


def default_state() -> dict[str, Any]:
    return {
        "gate": "running", "gate_reason": "",
        "next_codex": {"model": "gpt-6-luna", "reasoning_effort": "high", "sandbox": "workspace-write"},
        "budgets": {"gemini_context_window": 1_000_000, "gemini_session_budget": 1_000_000,
                    "codex_call_budget": 100, "codex_token_budget": 1_000_000,
                    "deepseek_context_window": 128_000},
        "revision": 0, "updated_at": None,
    }


def _atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_name = None
    try:
        with tempfile.NamedTemporaryFile(mode="wb", dir=path.parent, prefix=".acm-", suffix=".tmp", delete=False) as stream:
            temp_name = stream.name
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        for attempt in range(5):
            try:
                os.replace(temp_name, path)
                temp_name = None
                break
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.01 * (2 ** attempt))
    finally:
        if temp_name:
            try:
                os.unlink(temp_name)
            except OSError:
                pass


def _atomic_json(path: Path, value: Any) -> None:
    _atomic_write(path, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


@contextlib.contextmanager
def _file_lock(runtime_dir: Path, filename: str, *, symlink_error: str, timeout_error: str, timeout: float = 30.0):
    runtime_dir.mkdir(parents=True, exist_ok=True)
    path = runtime_dir / filename
    if path.is_symlink():
        raise OSError(symlink_error)
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags, 0o600)
    stream = os.fdopen(fd, "r+b", buffering=0)
    locked = False
    try:
        if os.fstat(stream.fileno()).st_size == 0:
            stream.write(b"\0")
        stream.seek(0)
        deadline = time.monotonic() + timeout
        if os.name == "nt":
            import msvcrt
            while True:
                stream.seek(0)
                try:
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                    locked = True
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(timeout_error)
                    time.sleep(0.01)
        else:
            import fcntl
            while True:
                try:
                    fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    locked = True
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(timeout_error)
                    time.sleep(0.01)
        yield
    finally:
        if locked:
            if os.name == "nt":
                import msvcrt
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
        stream.close()


@contextlib.contextmanager
def gate_file_lock(runtime_dir: Path):
    """Serialize gate changes with the bridge's final gate check and process launch."""
    with _file_lock(runtime_dir, ".gate.lock", symlink_error="gate_lock_symlink_rejected", timeout_error="gate_lock_timeout"):
        yield


def _load_json(path: Path, fallback: Any) -> Any:
    try:
        with path.open("r", encoding="utf-8") as stream:
            value = json.load(stream)
        return value if isinstance(value, type(fallback)) else fallback
    except (OSError, ValueError, UnicodeError):
        return fallback


def load_state(runtime_dir: Path) -> dict[str, Any]:
    base = default_state()
    raw = _load_json(runtime_dir / "control_state.json", {})
    if raw:
        if raw.get("gate") in ("running", "paused"):
            base["gate"] = raw["gate"]
        if isinstance(raw.get("gate_reason"), str):
            base["gate_reason"] = config.redact_text(raw["gate_reason"].strip(), 300)
        if isinstance(raw.get("next_codex"), dict):
            for key, valid in (("model", _valid_models(runtime_dir)), ("reasoning_effort", EFFORTS), ("sandbox", SANDBOXES)):
                value = raw["next_codex"].get(key)
                if value in valid:
                    base["next_codex"][key] = value
        if isinstance(raw.get("budgets"), dict):
            for key, value in raw["budgets"].items():
                try:
                    _validate_budget(key, value)
                    base["budgets"][key] = value
                except ValueError:
                    pass
        base["revision"] = max(0, _int(raw.get("revision"), 0))
        base["updated_at"] = raw.get("updated_at")
    return base


def _int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return value


def _valid_models(runtime_dir: Path) -> set[str]:
    valid = set(MODELS)
    for cache_path in (runtime_dir / "models_cache.json", _CODEX_MODELS_CACHE):
        cache = _load_json(cache_path, {})
        entries = cache.get("models", []) if isinstance(cache, dict) else []
        if isinstance(entries, list):
            for item in entries:
                candidate = item.get("slug") if isinstance(item, dict) else item
                if isinstance(candidate, str) and re.fullmatch(r"[a-zA-Z0-9._-]{2,64}", candidate):
                    valid.add(candidate)
    return valid


def _validate_budget(key: str, value: Any) -> None:
    allowed = {"gemini_context_window", "gemini_session_budget", "codex_call_budget", "codex_token_budget", "deepseek_context_window"}
    if key not in allowed or isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("invalid_budget")
    if not math.isfinite(value) or int(value) != value:
        raise ValueError("invalid_budget")
    upper = 10_000 if key == "codex_call_budget" else 50_000_000
    if not 1 <= value <= upper:
        raise ValueError("invalid_budget")


def _commit(runtime_dir: Path, state: dict[str, Any]) -> dict[str, Any]:
    state["revision"] = max(0, _int(state.get("revision"), 0)) + 1
    from datetime import datetime, timezone
    state["updated_at"] = datetime.now(timezone.utc).isoformat()
    _atomic_json(runtime_dir / "control_state.json", state)
    return state


def update_gate(runtime_dir: Path, body: dict[str, Any]) -> dict[str, Any]:
    gate = body.get("gate")
    if gate not in ("running", "paused"):
        raise ValueError("invalid_gate")
    reason = body.get("gate_reason", "")
    if not isinstance(reason, str):
        raise ValueError("invalid_gate_reason")
    reason = config.redact_text(reason.strip(), 300)
    with _LOCK, gate_file_lock(runtime_dir):
        state = load_state(runtime_dir)
        state.update({"gate": gate, "gate_reason": reason})
        return _commit(runtime_dir, state)


def update_config(runtime_dir: Path, body: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(body, dict) or not ("next_codex" in body or "budgets" in body):
        raise ValueError("empty_config_update")
    with _LOCK, gate_file_lock(runtime_dir):
        state = load_state(runtime_dir)
        next_codex = body.get("next_codex", {})
        budgets = body.get("budgets", {})
        if not isinstance(next_codex, dict) or not isinstance(budgets, dict):
            raise ValueError("invalid_config_shape")
        valid_models = _valid_models(runtime_dir)
        for key, allowed in (("model", valid_models), ("reasoning_effort", EFFORTS), ("sandbox", SANDBOXES)):
            if key in next_codex:
                if not isinstance(next_codex[key], str) or next_codex[key] not in allowed:
                    raise ValueError(f"invalid_{key}")
                state["next_codex"][key] = next_codex[key]
        for key, value in budgets.items():
            _validate_budget(key, value)
            state["budgets"][key] = int(value)
        return _commit(runtime_dir, state)


def _read_interventions_unlocked(runtime_dir: Path) -> list[dict[str, Any]]:
    path = runtime_dir / "interventions.jsonl"
    if not path.exists():
        return []
    try:
        data = path.read_bytes()
    except OSError:
        return []
    text = data.decode("utf-8", errors="replace")
    lines = text.split("\n")
    if lines and lines[-1] and not text.endswith("\n"):
        lines = lines[:-1]
    result = []
    for line in lines:
        if line.endswith("\r"):
            line = line[:-1]
        if not line.strip():
            continue
        try:
            item = json.loads(line)
            if isinstance(item, dict):
                item["message"] = config.redact_text(item.get("message", ""), 2000)
                result.append(item)
        except ValueError:
            continue
    return result[-500:]


@contextlib.contextmanager
def _interventions_lock(runtime_dir: Path):
    with _file_lock(runtime_dir, ".interventions.lock", symlink_error="interventions_lock_symlink_rejected", timeout_error="interventions_lock_timeout"):
        yield


def _read_interventions(runtime_dir: Path) -> list[dict[str, Any]]:
    with _LOCK, _interventions_lock(runtime_dir):
        return _read_interventions_unlocked(runtime_dir)


def list_interventions(runtime_dir: Path) -> list[dict[str, Any]]:
    return _read_interventions(runtime_dir)


def _save_interventions(runtime_dir: Path, items: list[dict[str, Any]]) -> None:
    text = "".join(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n" for item in items)
    _atomic_write(runtime_dir / "interventions.jsonl", text.encode("utf-8"))


def enqueue_intervention(runtime_dir: Path, body: dict[str, Any]) -> tuple[dict[str, Any], int]:
    target, priority, action = body.get("target"), body.get("priority"), body.get("action")
    message = body.get("message")
    if target not in TARGETS or priority not in PRIORITIES or action not in ACTIONS:
        raise ValueError("invalid_intervention_enum")
    if not isinstance(message, str) or not message.strip() or len(message.strip()) > 2000:
        raise ValueError("invalid_intervention_message")
    item = {"id": uuid.uuid4().hex, "created_at": _utc_now(),
            "target": target, "priority": priority, "action": action,
            "message": config.redact_text(message.strip(), 2000), "status": "pending"}
    with _LOCK, _interventions_lock(runtime_dir):
        items = _read_interventions_unlocked(runtime_dir)
        items.append(item)
        if len(items) > 500:
            excess = len(items) - 500
            terminal = [i for i, entry in enumerate(items) if entry.get("status") in {"applied", "dismissed"}]
            if len(terminal) < excess:
                raise OverflowError("intervention_queue_full")
            drop = set(terminal[:excess])
            items = [entry for i, entry in enumerate(items) if i not in drop]
        _save_interventions(runtime_dir, items)
    return item, sum(entry.get("status") == "pending" for entry in items)


def transition_intervention(runtime_dir: Path, body: dict[str, Any]) -> tuple[dict[str, Any], int]:
    ident, status = body.get("id"), body.get("status")
    if not isinstance(ident, str) or not re.fullmatch(r"[a-f0-9]{32}", ident) or status not in STATUSES - {"pending"}:
        raise ValueError("invalid_intervention_transition")
    with _LOCK, _interventions_lock(runtime_dir):
        items = _read_interventions_unlocked(runtime_dir)
        for item in items:
            if item.get("id") == ident:
                old = item.get("status")
                transitions = {"pending": {"acknowledged", "dismissed"}, "acknowledged": {"applied", "dismissed"},
                               "applied": set(), "dismissed": set()}
                if status not in transitions.get(old, set()):
                    raise ValueError("invalid_status_transition")
                item["status"] = status
                item["updated_at"] = _utc_now()
                _save_interventions(runtime_dir, items)
                return item, sum(entry.get("status") == "pending" for entry in items)
    raise KeyError("intervention_not_found")


class _FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", ctypes.c_uint32), ("dwHighDateTime", ctypes.c_uint32)]


def _filetime_value(value: _FILETIME) -> int:
    return (value.dwHighDateTime << 32) | value.dwLowDateTime


def _kernel32():
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    k32.OpenProcess.restype = ctypes.c_void_p
    k32.GetProcessTimes.argtypes = [ctypes.c_void_p, ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME)]
    k32.GetProcessTimes.restype = ctypes.c_int
    k32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
    k32.GetExitCodeProcess.restype = ctypes.c_int
    k32.QueryFullProcessImageNameW.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_uint32)]
    k32.QueryFullProcessImageNameW.restype = ctypes.c_int
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    k32.CloseHandle.restype = ctypes.c_int
    return k32


def _inspect_windows_handle(k32, handle: int) -> tuple[tuple[int, str, bool] | None, int]:
    creation, exit_time, kernel_time, user_time = _FILETIME(), _FILETIME(), _FILETIME(), _FILETIME()
    if not k32.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exit_time), ctypes.byref(kernel_time), ctypes.byref(user_time)):
        return None, ctypes.get_last_error()
    exit_code = ctypes.c_uint32(0)
    if not k32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
        return None, ctypes.get_last_error()
    buffer = ctypes.create_unicode_buffer(32768)
    length = ctypes.c_uint32(len(buffer))
    if not k32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(length)):
        return None, ctypes.get_last_error()
    return (_filetime_value(creation), buffer.value, exit_code.value == _STILL_ACTIVE), 0


def _windows_process_identity(pid: int) -> tuple[int, str] | None:
    if os.name != "nt":
        return None
    k32 = _kernel32()
    handle = k32.OpenProcess(0x1000, False, pid)
    if not handle:
        return None
    saved_error = 0
    try:
        info, saved_error = _inspect_windows_handle(k32, handle)
        if info is None or not info[2]:
            if info is not None:
                saved_error = 87
            return None
        return info[0], info[1]
    finally:
        k32.CloseHandle(handle)
        ctypes.set_last_error(saved_error)


def _remove_active_if_run_id(path: Path, run_id: Any) -> None:
    try:
        current = _load_json(path, {})
        if current.get("run_id") == run_id:
            path.unlink(missing_ok=True)
    except OSError:
        pass


def stop_active_codex(runtime_dir: Path, expected_run_id: str | None = None) -> dict[str, Any]:
    active_path = runtime_dir / "active_run.json"
    active = _load_json(active_path, {})
    if not isinstance(active, dict) or not active:
        return {"stopped": False, "reason": "no_active_run"}
    pid, created, exe = active.get("pid"), active.get("creation_time_100ns"), active.get("exe_name")
    if expected_run_id and active.get("run_id") != expected_run_id:
        return {"stopped": False, "reason": "run_id_mismatch"}
    if isinstance(pid, bool) or not isinstance(pid, int) or not 5 <= pid <= 0xFFFFFFFF or pid == os.getpid() or isinstance(created, bool) or not isinstance(created, int) or created <= 0 or str(exe).lower() != "codex.exe":
        return {"stopped": False, "reason": "active_record_invalid"}
    if os.name != "nt":
        return {"stopped": False, "reason": "process_not_running"}
    # Keep the process handle open across verification and taskkill so Windows
    # cannot recycle this PID to an unrelated process before termination runs.
    k32 = _kernel32()
    handle = k32.OpenProcess(0x101000, False, pid)
    if not handle:
        error = ctypes.get_last_error()
        if error in (87, 1168):
            _remove_active_if_run_id(active_path, active.get("run_id"))
            return {"stopped": False, "reason": "process_not_running"}
        return {"stopped": False, "reason": "process_identity_unavailable"}
    try:
        info, error = _inspect_windows_handle(k32, handle)
        if info is None:
            if error in (87, 1168):
                _remove_active_if_run_id(active_path, active.get("run_id"))
                return {"stopped": False, "reason": "process_not_running"}
            return {"stopped": False, "reason": "process_identity_unavailable"}
        actual_created, image, still_active = info
        if actual_created != created or Path(image).name.lower() != "codex.exe":
            return {"stopped": False, "reason": "process_identity_mismatch"}
        if not still_active:
            _remove_active_if_run_id(active_path, active.get("run_id"))
            return {"stopped": False, "reason": "process_not_running", "pid": pid}
        try:
            result = subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], shell=False, capture_output=True, text=True, timeout=5, check=False)
        except (OSError, subprocess.TimeoutExpired):
            return {"stopped": False, "reason": "taskkill_failed", "pid": pid}
        if result.returncode != 0:
            recheck, _ = _inspect_windows_handle(k32, handle)
            if recheck is None or not recheck[2]:
                _remove_active_if_run_id(active_path, active.get("run_id"))
                return {"stopped": False, "reason": "process_not_running", "pid": pid}
            return {"stopped": False, "reason": "taskkill_failed", "pid": pid}
        _remove_active_if_run_id(active_path, active.get("run_id"))
        return {"stopped": True, "pid": pid, "run_id": active.get("run_id")}
    finally:
        k32.CloseHandle(handle)


def sync_shim_override(runtime_dir: Path, body: dict[str, Any]) -> dict[str, Any]:
    if body.get("clear") is True:
        try:
            config.SHIM_OVERRIDE.unlink(missing_ok=True)
        except OSError as exc:
            raise OSError("shim_clear_failed") from exc
        return {"synced": True, "path_name": config.SHIM_OVERRIDE.name}
    state = load_state(runtime_dir)
    payload = {"model": state["next_codex"]["model"], "reasoning_effort": state["next_codex"]["reasoning_effort"]}
    _atomic_json(config.SHIM_OVERRIDE, payload)
    return {"synced": True, "path_name": config.SHIM_OVERRIDE.name}
