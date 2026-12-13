"""Opt-in safe wrapper for Codex CLI invocations launched by PAL."""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
from server import config
from server.control import gate_file_lock, _atomic_json as _shared_atomic_json

try:
    sys.stderr.reconfigure(errors="replace")
except Exception:
    pass

MODELS = {"gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-reserve"}
EFFORTS = {"low", "medium", "high", "xhigh", "max"}
SANDBOXES = {"read-only", "workspace-write"}
_CODEX_MODELS_CACHE = Path.home() / ".codex" / "models_cache.json"
_STILL_ACTIVE = 259


def find_codex_exe() -> str | None:
    on_path = shutil.which("codex")
    if on_path:
        return on_path
    local_app_data = os.environ.get("LOCALAPPDATA")
    if not local_app_data:
        return None
    candidates: list[Path] = []
    for root in (
        Path(local_app_data) / "OpenAI" / "Codex" / "bin",
        Path(local_app_data) / "Programs" / "OpenAI" / "Codex" / "bin",
    ):
        if root.is_dir():
            candidates.extend(p for p in root.rglob("codex.exe") if p.is_file())
    if not candidates:
        return None
    candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return str(candidates[0])


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _read_json(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8") as stream:
            value = json.load(stream)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError, UnicodeError):
        return {}


def _atomic_json(path: Path, data: dict[str, Any]) -> None:
    _shared_atomic_json(path, data)


def _redact(value: str) -> str:
    return config.redact_text(value)

def _append_jsonl(path: Path, row: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
    with path.open("a", encoding="utf-8", newline="\n") as stream:
        stream.write(line)
        stream.flush()
        os.fsync(stream.fileno())


def _pending_high_priority(runtime: Path) -> list[str]:
    path = runtime / "interventions.jsonl"
    try:
        data = path.read_bytes().decode("utf-8", errors="replace")
    except OSError:
        return []
    lines = data.split("\n")
    if lines and lines[-1] and not data.endswith("\n"):
        lines = lines[:-1]
    result = []
    for line in lines:
        try:
            item = json.loads(line)
        except (ValueError, TypeError):
            continue
        if isinstance(item, dict) and item.get("status") == "pending" and item.get("priority") in {"blocker", "urgent"}:
            result.append((0 if item.get("priority") == "blocker" else 1, str(item.get("created_at") or ""), f"[{item.get('priority')}] {_redact(str(item.get('message', '')))}"))
    result.sort(key=lambda value: (value[0], value[1]))
    return [entry[2] for entry in result[:5]]


def _gate_block(runtime: Path, state: dict[str, Any]) -> int:
    now = _now()
    run_id = uuid.uuid4().hex
    reason = _redact(str(state.get("gate_reason") or "人工暂停门禁生效。"))
    print(f"[ACM BLOCKED] gate=paused：本次 Codex 调用未启动。原因：{reason}", file=sys.stderr, flush=True)
    for message in _pending_high_priority(runtime):
        print(f"[ACM PENDING] {message}", file=sys.stderr, flush=True)
    _append_jsonl(runtime / "bridge_runs.jsonl", {
        "run_id": run_id, "started_at": now, "completed_at": now, "duration_ms": 0,
        "status": "gate_blocked", "exit_code": 42, "model": None, "reasoning_effort": None,
        "sandbox_requested": None, "sandbox_effective": None, "working_dir_name": Path.cwd().name,
        "gate_blocked": True,
    })
    return 42


def _extract_sandbox(args: list[str]) -> tuple[str | None, list[str]]:
    value = None
    result = []
    index = 0
    while index < len(args):
        token = args[index]
        if token == "--":
            result.extend(args[index:]); break
        if token in {"--sandbox", "-s"}:
            if index + 1 < len(args):
                value = args[index + 1]
                index += 2
                continue
            value = ""
        elif token.startswith("--sandbox=") or token.startswith("-s="):
            value = token.split("=", 1)[1]
        else:
            result.append(token)
        index += 1
    return value, result


def _strip_bypass_flags(args: list[str]) -> list[str]:
    result = []
    index = 0
    while index < len(args):
        token = args[index]
        if token == "--":
            result.extend(args[index:]); break
        if token in {"--dangerously-bypass-approvals-and-sandbox", "--yolo", "--full-auto", "--bypass-approvals-and-sandbox"}:
            index += 1
            continue
        if token in {"-a", "--ask-for-approval"} and index + 1 < len(args):
            approval = args[index + 1]
            if approval.lower() == "never":
                index += 2
                continue
        if token.startswith("-a=") and token.split("=", 1)[1].lower() == "never":
            index += 1; continue
        if token.startswith("--ask-for-approval=") and token.split("=", 1)[1].lower() == "never":
            index += 1
            continue
        if token in {"-a", "--ask-for-approval"} and index + 1 < len(args):
            result.extend([token, args[index + 1]])
            index += 2
            continue
        result.append(token)
        index += 1
    return result


def _strip_options(args: list[str], names: set[str], config_key: str | None = None) -> list[str]:
    result = []
    index = 0
    while index < len(args):
        token = args[index]
        if token == "--":
            result.extend(args[index:])
            break
        if token in {"-c", "--config"} and index + 1 < len(args):
            key = args[index + 1].partition("=")[0].strip()
            if key in {"sandbox_mode", "approval_policy"} or (config_key is not None and key == config_key):
                index += 2; continue
            result.extend([token, args[index + 1]]); index += 2; continue
        if token.startswith("--config=") or token.startswith("-c="):
            value = token.split("=", 1)[1]
            key = value.partition("=")[0].strip()
            if key not in {"sandbox_mode", "approval_policy"} and not (config_key is not None and key == config_key): result.append(token)
            index += 1; continue
        else:
            if token in names:
                index += 2 if index + 1 < len(args) else 1
                continue
            if any(token.startswith(name + "=") for name in names if name.startswith("--")):
                index += 1
                continue
        result.append(token)
        index += 1
    return result


def _find_exec_index(args: list[str]) -> int | None:
    global_values = {"-C", "--cd", "-m", "--model", "-c", "--config", "-p", "--profile", "-s", "--sandbox", "-a", "--ask-for-approval", "--output-schema", "--color"}
    i = 0
    while i < len(args):
        tok = args[i]
        if tok == "--":
            return None
        if tok == "exec":
            return i
        if tok in global_values:
            i += 2
            continue
        if any(tok.startswith(name + "=") for name in ("--cd", "--model", "--config", "--profile", "--sandbox", "--ask-for-approval", "--output-schema", "--color", "-C", "-m", "-c", "-p", "-s", "-a")):
            i += 1
            continue
        i += 1
    return None


def _insert_after_exec(args: list[str], injected: list[str]) -> list[str]:
    if not injected:
        return args
    exec_pos = _find_exec_index(args)
    if exec_pos is None:
        return args
    return [*args[: exec_pos + 1], *injected, *args[exec_pos + 1 :]]


def _valid_models(runtime: Path) -> set[str]:
    valid = set(MODELS)
    for cache_path in (runtime / "models_cache.json", _CODEX_MODELS_CACHE):
        values = _read_json(cache_path).get("models", [])
        if isinstance(values, list):
            for item in values:
                slug = item.get("slug") if isinstance(item, dict) else item
                if isinstance(slug, str) and re.fullmatch(r"[A-Za-z0-9._-]{2,64}", slug):
                    valid.add(slug)
    return valid


def _configure_command(command: list[str], state: dict[str, Any], runtime: Path) -> tuple[list[str], str | None, str | None]:
    if not command:
        return [], None, None
    # Accept either `exec ...` or a complete command beginning with codex / codex.exe.
    if Path(command[0]).name.lower() in {"codex.exe", "codex"}:
        executable, args = command[0], list(command[1:])
    else:
        executable, args = find_codex_exe() or "codex.exe", list(command)
    # Find exec while skipping recognized global options and their values. `--`
    # terminates option parsing and therefore prevents a later token being treated as exec.
    exec_pos = _find_exec_index(args)
    is_exec = exec_pos is not None
    if is_exec:
        requested_sandbox, args = _extract_sandbox(args)
        args = _strip_bypass_flags(args)
    else:
        requested_sandbox = None
        args = _strip_bypass_flags(args)
    next_codex = state.get("next_codex") if isinstance(state.get("next_codex"), dict) else {}
    model = next_codex.get("model") if next_codex.get("model") in _valid_models(runtime) else None
    effort = next_codex.get("reasoning_effort") if next_codex.get("reasoning_effort") in EFFORTS else None
    configured_sandbox = next_codex.get("sandbox") if next_codex.get("sandbox") in SANDBOXES else None
    if requested_sandbox not in SANDBOXES:
        effective_sandbox = "read-only" if requested_sandbox is not None else None
    else:
        effective_sandbox = requested_sandbox
    if configured_sandbox == "read-only":
        effective_sandbox = "read-only"
    if is_exec:
        # Never allow config aliases to weaken the enforced sandbox or approvals.
        args = _strip_options(args, set(), config_key="__managed_only__")
        injected: list[str] = []
        if model:
            args = _strip_options(args, {"-m", "--model"})
            injected.extend(["--model", model])
        if effort:
            args = _strip_options(args, set(), config_key="model_reasoning_effort")
            injected.extend(["-c", f'model_reasoning_effort="{effort}"'])
        if effective_sandbox:
            injected.extend(["--sandbox", effective_sandbox])
        args = _insert_after_exec(args, injected)
    return [executable, *args], model, effort


class _FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", ctypes.c_uint32), ("dwHighDateTime", ctypes.c_uint32)]


def _process_identity(pid: int) -> tuple[int, str] | None:
    if os.name != "nt":
        return None
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.GetProcessTimes.argtypes = [ctypes.c_void_p, ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME), ctypes.POINTER(_FILETIME)]
    kernel32.GetProcessTimes.restype = ctypes.c_int
    kernel32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
    kernel32.GetExitCodeProcess.restype = ctypes.c_int
    kernel32.QueryFullProcessImageNameW.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_uint32)]
    kernel32.QueryFullProcessImageNameW.restype = ctypes.c_int
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    kernel32.CloseHandle.restype = ctypes.c_int
    handle = kernel32.OpenProcess(0x1000, False, pid)
    if not handle:
        return None
    saved_error = 0
    try:
        creation, exit_time, kernel_time, user_time = _FILETIME(), _FILETIME(), _FILETIME(), _FILETIME()
        if not kernel32.GetProcessTimes(handle, ctypes.byref(creation), ctypes.byref(exit_time), ctypes.byref(kernel_time), ctypes.byref(user_time)):
            saved_error = ctypes.get_last_error()
            return None
        exit_code = ctypes.c_uint32(0)
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            saved_error = ctypes.get_last_error()
            return None
        if exit_code.value != _STILL_ACTIVE:
            saved_error = 87
            return None
        buf = ctypes.create_unicode_buffer(32768)
        length = ctypes.c_uint32(len(buf))
        if not kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(length)):
            saved_error = ctypes.get_last_error()
            return None
        created = (creation.dwHighDateTime << 32) | creation.dwLowDateTime
        return created, buf.value
    finally:
        kernel32.CloseHandle(handle)
        ctypes.set_last_error(saved_error)


def _terminate_child(proc: subprocess.Popen, identity: tuple[int, str] | None) -> None:
    if os.name == "nt" and identity is not None:
        actual = _process_identity(proc.pid)
        if actual == identity and Path(actual[1]).name.lower() == "codex.exe":
            try:
                result = subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], shell=False,
                                        capture_output=True, text=True, timeout=5, check=False)
                if result.returncode == 0:
                    try:
                        proc.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        pass
                    return
            except (OSError, subprocess.TimeoutExpired):
                pass
    try:
        proc.terminate()
    except OSError:
        pass
    try:
        proc.wait(timeout=3)
    except (OSError, subprocess.TimeoutExpired):
        try:
            proc.kill()
            proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            pass


def _is_holder_alive(record: dict[str, Any]) -> bool | None:
    if not record:
        return None
    pid = record.get("pid")
    created = record.get("creation_time_100ns")
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return None
    if os.name == "nt":
        ident = _process_identity(pid)
        if ident is None:
            return False if ctypes.get_last_error() in (87, 1168) else None
        if isinstance(created, int) and created > 0 and ident[0] != created:
            return False
        return True
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _acquire_lock(runtime: Path) -> Path | None:
    """Acquire bridge exclusive lock (caller must hold gate_file_lock); reclaim dead crashed lock."""
    lock = runtime / ".bridge_active.lock"
    if lock.exists():
        holder = _read_json(lock)
        if _is_holder_alive(holder) is False:
            lock.unlink(missing_ok=True)
            active_path = runtime / "active_run.json"
            active = _read_json(active_path)
            if active and _is_holder_alive(active) is False:
                active_path.unlink(missing_ok=True)
    self_ident = _process_identity(os.getpid())
    payload = json.dumps({"pid": os.getpid(), "creation_time_100ns": self_ident[0] if self_ident else 0}).encode("ascii")
    try:
        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            os.write(fd, payload)
        finally:
            os.close(fd)
        return lock
    except FileExistsError:
        return None


def run(command: list[str], runtime: Path) -> int:
    runtime.mkdir(parents=True, exist_ok=True)
    run_id = uuid.uuid4().hex
    started_at = _now()
    started_clock = time.monotonic()
    active_path = runtime / "active_run.json"
    status, exit_code, pid = "launch_failed", 127, None
    model = effort = requested_sandbox = effective_sandbox = None
    proc = None
    proc_identity = None
    lock = None
    paused_state = None
    busy = False
    try:
        with gate_file_lock(runtime):
            state = _read_json(runtime / "control_state.json")
            if state.get("gate") == "paused":
                paused_state = state
            else:
                lock = _acquire_lock(runtime)
                if lock is None:
                    busy = True
                else:
                    configured, model, effort = _configure_command(command, state, runtime)
                    asked_args = command[1:] if command and Path(command[0]).name.lower() == "codex.exe" else command
                    requested_sandbox, _ = _extract_sandbox(asked_args)
                    effective_sandbox, _ = _extract_sandbox(configured[1:]) if configured else (None, [])
                    if not configured:
                        print("Usage: pal_codex_bridge.py [--runtime-dir PATH] -- exec [Codex options]", file=sys.stderr)
                        exit_code = 2
                    else:
                        try:
                            proc = subprocess.Popen(configured, shell=False)
                            pid = proc.pid
                        except OSError as exc:
                            print(f"[ACM] Could not start codex.exe: {_redact(str(exc))}", file=sys.stderr, flush=True)
                            exit_code = 127
                        if proc is not None:
                            proc_identity = _process_identity(pid)
                            fast_rc = proc.poll()
                            if os.name == "nt" and proc_identity is None and fast_rc is not None:
                                exit_code = fast_rc
                                status = "completed" if fast_rc == 0 else "failed"
                            elif os.name == "nt" and (proc_identity is None or Path(proc_identity[1]).name.lower() != "codex.exe"):
                                status, exit_code = "identity_unverified", 126
                                print("[ACM] Refusing to manage a process whose Windows identity could not be verified.", file=sys.stderr, flush=True)
                            else:
                                creation_time = proc_identity[0] if proc_identity else 0
                                active = {"run_id": run_id, "pid": pid, "creation_time_100ns": creation_time,
                                          "exe_name": Path(proc_identity[1]).name if proc_identity else "codex.exe", "started_at": started_at,
                                          "model": model, "reasoning_effort": effort, "sandbox_requested": requested_sandbox,
                                          "sandbox_effective": effective_sandbox, "working_dir_name": Path.cwd().name}
                                _atomic_json(active_path, active)
                                status = "running"
        if paused_state is not None:
            return _gate_block(runtime, paused_state)
        if busy:
            print("[ACM] Another bridge-managed Codex process is active.", file=sys.stderr, flush=True)
            return 75
        if lock is None or proc is None or status != "running":
            return exit_code
        try:
            exit_code = proc.wait()
        except KeyboardInterrupt:
            status, exit_code = "interrupted", 130
            return exit_code
        status = "completed" if exit_code == 0 else "failed"
        return exit_code
    finally:
        if lock is not None:
            completed_at = _now()
            if proc is not None and proc.poll() is None:
                _terminate_child(proc, proc_identity)
            try:
                current = _read_json(active_path)
                if current.get("run_id") == run_id:
                    active_path.unlink(missing_ok=True)
            except OSError:
                pass
            try:
                _append_jsonl(runtime / "bridge_runs.jsonl", {
                    "run_id": run_id, "started_at": started_at, "completed_at": completed_at,
                    "duration_ms": max(0, int((time.monotonic() - started_clock) * 1000)),
                    "status": status, "exit_code": exit_code, "model": model, "reasoning_effort": effort,
                    "sandbox_requested": requested_sandbox, "sandbox_effective": effective_sandbox,
                    "working_dir_name": Path.cwd().name, "gate_blocked": False,
                })
            finally:
                try:
                    lock.unlink(missing_ok=True)
                except OSError:
                    pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run a Codex CLI command behind the ACM local control gate.")
    parser.add_argument("--runtime-dir", type=Path, default=Path(os.environ.get("ACM_RUNTIME_DIR", PROJECT_ROOT / "runtime")))
    known, remaining = parser.parse_known_args(argv)
    if remaining and remaining[0] == "--":
        remaining = remaining[1:]
    runtime = known.runtime_dir.expanduser().resolve()
    return run(remaining, runtime)


if __name__ == "__main__":
    raise SystemExit(main())
