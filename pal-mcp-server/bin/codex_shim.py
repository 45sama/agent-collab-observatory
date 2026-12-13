"""Dynamic locator shim for OpenAI Codex CLI on Windows.

Resolves either a global `codex` executable on PATH or the newest bundled
`codex.exe` inside %LOCALAPPDATA%\\OpenAI\\Codex\\bin\\<hash>\\codex.exe,
then forwards all CLI arguments and stdio streams directly without cmd.exe.

If a sibling `codex_run_override.json` file exists, applies allow-listed
`model`, `reasoning_effort`, and `working_dir` overrides right after `exec`
while leaving sandbox flags strictly untouched.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ALLOWED_EFFORTS = frozenset({"low", "medium", "high", "xhigh", "max"})
OVERRIDE_PATH = Path(__file__).resolve().with_name("codex_run_override.json")


def find_codex_exe() -> str | None:
    on_path = shutil.which("codex")
    if on_path:
        return on_path

    local_app_data = os.environ.get("LOCALAPPDATA")
    if not local_app_data:
        return None

    roots = [
        Path(local_app_data) / "OpenAI" / "Codex" / "bin",
        Path(local_app_data) / "Programs" / "OpenAI" / "Codex" / "bin",
    ]
    candidates: list[Path] = []
    for root in roots:
        if root.is_dir():
            candidates.extend(p for p in root.rglob("codex.exe") if p.is_file())

    if not candidates:
        return None

    candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return str(candidates[0])


def apply_ephemeral_override(args: list[str]) -> list[str]:
    if not args or args[0] != "exec" or not OVERRIDE_PATH.is_file():
        return args

    try:
        raw = json.loads(OVERRIDE_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        sys.stderr.write(f"[pal codex_shim] Ignoring invalid override file: {exc}\n")
        return args

    if not isinstance(raw, dict):
        return args

    model = raw.get("model")
    effort = raw.get("reasoning_effort")
    working_dir = raw.get("working_dir")

    use_model = isinstance(model, str) and bool(model.strip())
    use_effort = isinstance(effort, str) and effort in ALLOWED_EFFORTS
    use_cwd = isinstance(working_dir, str) and Path(working_dir).is_dir()

    rest: list[str] = []
    i = 1
    while i < len(args):
        tok = args[i]
        if tok == "--":
            rest.extend(args[i:]); break
        nxt = args[i + 1] if i + 1 < len(args) else None
        if use_effort and tok in ("-c", "--config") and nxt is not None and nxt.startswith("model_reasoning_effort="):
            i += 2
            continue
        if use_model and tok in ("-m", "--model") and nxt is not None:
            i += 2
            continue
        if use_model and (tok.startswith("--model=") or tok.startswith("-m=")):
            i += 1
            continue
        if use_cwd and tok in ("-C", "--cd") and nxt is not None:
            i += 2
            continue
        if use_cwd and (tok.startswith("--cd=") or tok.startswith("-C=")):
            i += 1
            continue
        if use_effort and (tok.startswith("--config=model_reasoning_effort=") or tok.startswith("-c=model_reasoning_effort=")):
            i += 1
            continue
        rest.append(tok)
        i += 1

    injected: list[str] = []
    if use_model:
        injected.extend(["-m", model.strip()])
    if use_effort:
        injected.extend(["-c", f'model_reasoning_effort="{effort}"'])
    if use_cwd:
        injected.extend(["-C", str(Path(working_dir).resolve())])

    return ["exec", *injected, *rest]


def main() -> int:
    exe = find_codex_exe()
    if not exe:
        sys.stderr.write(
            "[pal codex_shim] Could not find codex.exe on PATH or under %LOCALAPPDATA%\\OpenAI\\Codex\\bin.\n"
        )
        return 127

    forwarded = apply_ephemeral_override(list(sys.argv[1:]))
    completed = subprocess.run([exe, *forwarded], check=False)
    return completed.returncode


if __name__ == "__main__":
    raise SystemExit(main())
