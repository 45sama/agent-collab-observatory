"""Local JSONL and PAL log parsers; all paths are selected by the server."""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from collections import OrderedDict
from datetime import datetime
from pathlib import Path
from typing import Any

from . import config, deepseek

AG_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{3,80}$")

_CACHE_LOCK = threading.RLock()
_METADATA_CACHE: OrderedDict[tuple, Any] = OrderedDict()
_PARSE_CACHE: OrderedDict[tuple, Any] = OrderedDict()

def _cache_get(cache, key):
    with _CACHE_LOCK:
        value = cache.get(key)
        if value is not None:
            cache.move_to_end(key)
            return json.loads(json.dumps(value, ensure_ascii=False))
    return None

def _cache_put(cache, key, value, maximum=128):
    with _CACHE_LOCK:
        cache[key] = json.loads(json.dumps(value, ensure_ascii=False))
        cache.move_to_end(key)
        while len(cache) > maximum: cache.popitem(last=False)

def _signature(path: Path):
    try:
        st = path.stat(); return (str(path.resolve()), st.st_mtime_ns, st.st_size)
    except OSError: return (str(path.resolve()), None, None)

def _head_tail_rows(path: Path, cap=65536):
    try:
        with path.open("rb") as stream:
            stream.seek(0, os.SEEK_END); size=stream.tell()
            if size <= cap*2:
                stream.seek(0); return config.parse_jsonl_bytes(stream.read(cap*2))[0]
            stream.seek(0); head=stream.read(cap); stream.seek(size-cap); tail=stream.read(cap)
        rows=config.parse_jsonl_bytes(head)[0]
        first=tail.find(b"\n"); rows.extend(config.parse_jsonl_bytes(tail[first+1:] if first >= 0 else b"")[0])
        return rows
    except OSError: return []

PAL_RE = re.compile(r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3})\s+-\s+([A-Z0-9_]+):\s*(.*)$")


def _inside(path: Path, root: Path) -> bool:
    try:
        return path.resolve().is_relative_to(root.resolve())
    except (OSError, ValueError):
        return False


def _event(source: str, category: str, agent: str, title: str, summary: Any,
           timestamp: Any, seq: int, detail: Any = "", **extra: Any) -> dict[str, Any]:
    stamp = config.iso_time(timestamp) if timestamp else None
    sort_ms = 0
    if stamp:
        try:
            sort_ms = int(datetime.fromisoformat(stamp).timestamp() * 1000)
        except (ValueError, OverflowError):
            pass
    event_id = extra.pop("event_id", None) or f"{source}:{seq}"
    return {
        "id": config.redact_text(event_id, 140), "timestamp": stamp, "sort_ms": sort_ms, "seq": seq,
        "source": source, "category": category, "agent": agent,
        "title": config.redact_text(title, 120), "summary": config.redact_text(summary, 220),
        "detail": config.redact_text(detail, 4000), "status": config.redact_text(extra.pop("status", ""), 40),
        "model": config.redact_text(extra.pop("model", ""), 100) or None, "effort": config.redact_text(extra.pop("effort", ""), 40) or None,
        "duration_ms": extra.pop("duration_ms", None), "tokens": config.redact_value(extra.pop("tokens", None)),
        "tool_names": config.redact_value(extra.pop("tool_names", [])), "meta": config.redact_value(extra),
    }


def _plain_text(value: Any, cap: int = 4000) -> str:
    if isinstance(value, str):
        return value[:cap]
    if isinstance(value, list):
        return "\n".join(_plain_text(item, cap) for item in value)[:cap]
    if isinstance(value, dict):
        for key in ("text", "content", "message", "output", "input"):
            if key in value:
                return _plain_text(value[key], cap)
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))[:cap]
    return "" if value is None else str(value)[:cap]


def discover_antigravity(root: Path) -> list[dict[str, Any]]:
    sessions: list[dict[str, Any]] = []
    root = root.resolve()
    try:
        dirs = list(root.iterdir())
    except OSError:
        return sessions
    for directory in dirs:
        if not directory.is_dir() or directory.name == "tempmediaStorage" or not AG_ID_RE.fullmatch(directory.name):
            continue
        path = directory / ".system_generated" / "logs" / "transcript.jsonl"
        if not _inside(path, root) or not path.is_file():
            continue
        try:
            stat = path.stat()
        except OSError:
            continue
        key = _signature(path)
        cached = _cache_get(_METADATA_CACHE, ("ag", *key))
        if cached is None:
            rows = _head_tail_rows(path)
            first_user = next((r for r in rows if r.get("type") == "USER_INPUT"), {})
            raw_title = _ag_preview(first_user.get("content")) if first_user else ""
            metadata = {"title": config.redact_text(raw_title or directory.name, 100),
                        "step_hint": max((config.safe_number(row.get("step_index")) for row in rows), default=0)}
            _cache_put(_METADATA_CACHE, ("ag", *key), metadata)
        else:
            metadata = cached
        sessions.append({
            "id": directory.name,
            "title": metadata["title"],
            "updated_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(),
            "size_bytes": stat.st_size,
            "step_hint": metadata["step_hint"],
        })
    return sorted(sessions, key=lambda item: item["updated_at"], reverse=True)


def _ag_preview(content: Any) -> str:
    text = _plain_text(content)
    text = re.sub(r"<USER_REQUEST>\s*", "", text, flags=re.I)
    text = re.sub(r"\s*</USER_REQUEST>", "", text, flags=re.I)
    text = re.sub(r"<ADDITIONAL_METADATA>.*?</ADDITIONAL_METADATA>", "", text, flags=re.I | re.S)
    return text.strip()


def _parse_antigravity_uncached(root: Path, session_id: str, models_info: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    if not AG_ID_RE.fullmatch(session_id):
        raise ValueError("invalid_session_id")
    root = root.resolve()
    path = root / session_id / ".system_generated" / "logs" / "transcript.jsonl"
    if not _inside(path, root):
        raise ValueError("session_path_rejected")
    rows, warnings, truncated = config.read_jsonl(path)
    events: list[dict[str, Any]] = []
    totals = {"input": 0, "cache_read": 0, "output": 0}
    last_usage: dict[str, Any] | None = None
    model = None
    turns = 0
    deepseek_inferred_calls = 0
    series: list[dict[str, Any]] = []
    cumulative = 0
    for index, row in enumerate(rows, 1):
        kind = row.get("type", "")
        stamp = row.get("created_at") or row.get("timestamp")
        status = config.redact_text(row.get("status", ""), 40)
        step = config.safe_number(row.get("step_index"))
        row_seq = step if "step_index" in row else index
        if kind == "USER_INPUT":
            preview = _ag_preview(row.get("content", ""))
            events.append(_event("antigravity", "user", "user", "用户输入", preview, stamp, row_seq, preview,
                                 event_id=f"antigravity:{index}:user", status=status))
        elif kind == "PLANNER_RESPONSE":
            usage = {key: config.safe_number(row.get(key)) for key in ("input_tokens", "cache_read_tokens", "output_tokens")}
            if any(key in row and isinstance(row.get(key), (int, float)) and not isinstance(row.get(key), bool)
                   for key in ("input_tokens", "cache_read_tokens", "output_tokens")):
                turns += 1
                totals["input"] += usage["input_tokens"]
                totals["cache_read"] += usage["cache_read_tokens"]
                totals["output"] += usage["output_tokens"]
                last_usage = usage
                total = sum(usage.values()); cumulative += total
                stamp_norm = config.iso_time(stamp)
                sort_ms = 0
                if stamp_norm:
                    try: sort_ms = int(datetime.fromisoformat(stamp_norm).timestamp() * 1000)
                    except (ValueError, OverflowError): pass
                series.append({"timestamp": stamp_norm, "sort_ms": sort_ms, "seq": row_seq,
                               "input": usage["input_tokens"], "cache_read": usage["cache_read_tokens"],
                               "output": usage["output_tokens"], "reasoning": None, "total": total,
                               "cumulative_total": cumulative, "model": config.redact_text(row.get("model"), 100) if row.get("model") else None})
            model = row.get("model") or model
            tool_calls = row.get("tool_calls") if isinstance(row.get("tool_calls"), list) else []
            tool_names = [config.redact_text(t.get("name", "tool"), 80) for t in tool_calls if isinstance(t, dict)]
            preview = _plain_text(row.get("content", ""))
            thinking = _plain_text(row.get("thinking", ""))
            detail = "\n\n".join(part for part in (preview, ("思考摘要：\n" + thinking) if thinking else "") if part)
            events.append(_event("antigravity", "model", "gemini", config.redact_text(model or "模型响应"), preview or (thinking[:180] if thinking else "完成一轮模型响应"), stamp, row_seq,
                                 detail, event_id=f"antigravity:{index}:model", status=status, model=model,
                                 tokens={"input": usage["input_tokens"], "cache_read": usage["cache_read_tokens"], "output": usage["output_tokens"], "reasoning": None, "total": sum(usage.values())}, tool_names=tool_names))
            for tool_index, call in enumerate(tool_calls):
                if not isinstance(call, dict):
                    continue
                name = config.redact_text(call.get("name", "工具"), 80)
                args = call.get("args", {})
                if deepseek.is_pal_deepseek_call(call.get("name", ""), args, models_info):
                    deepseek_inferred_calls += 1
                events.append(_event("antigravity", "tool", "gemini", f"调用 {name}", _plain_text(args, 220), stamp,
                                     row_seq, _plain_text(args, 4000), event_id=f"antigravity:{index}:tool:{tool_index}",
                                     status=status, model=model, tool_names=[name]))
        elif kind in ("GENERIC", "SYSTEM_MESSAGE"):
            text = _plain_text(row.get("content", ""))
            is_model_output = kind == "GENERIC" and str(row.get("source", "")).upper() == "MODEL"
            category = "tool" if is_model_output else "model"
            title = "工具返回" if is_model_output else config.redact_text(row.get("source") or kind, 100)
            events.append(_event("antigravity", category, "system", title, text, stamp, row_seq,
                                 text, event_id=f"antigravity:{index}:{kind.lower()}", status=status, model=row.get("model")))
    denominator = totals["input"] + totals["cache_read"]
    return {
        "available": bool(rows), "turns": turns,
        "total_input_tokens": totals["input"], "total_cache_read_tokens": totals["cache_read"],
        "total_output_tokens": totals["output"], "total_tokens": sum(totals.values()),
        "cache_hit_ratio": totals["cache_read"] / denominator if denominator else None,
        "latest_context_tokens": (last_usage["input_tokens"] + last_usage["cache_read_tokens"]) if last_usage else None,
        "latest_context_is_estimate": True, "context_window": None, "latest_model": config.redact_text(model, 100) if model else None,
        "deepseek_inferred_calls": deepseek_inferred_calls, "series": series,
        "events": events, "parse_warnings": warnings, "truncated": truncated,
    }


def parse_antigravity(root: Path, session_id: str, models_info: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    if not isinstance(session_id, str) or not AG_ID_RE.fullmatch(session_id):
        raise ValueError("invalid_session_id")
    resolved_root = Path(root).resolve()
    path = resolved_root / session_id / ".system_generated" / "logs" / "transcript.jsonl"
    if not _inside(path, resolved_root):
        raise ValueError("invalid_session_path")
    key = ("parse_ag", *_signature(path), repr(models_info))
    cached = _cache_get(_PARSE_CACHE, key)
    if cached is not None: return cached
    result = _parse_antigravity_uncached(resolved_root, session_id, models_info)
    _cache_put(_PARSE_CACHE, key, result)
    return result


def _parse_deepseek_usage_uncached(path: Path, models_info: list[dict[str, Any]] | None,
                         default_window: int, inferred_calls: int = 0) -> dict[str, Any]:
    """Parse DeepSeek provider usage without double-counting cached input tokens."""
    if not path.is_file():
        rows, warnings, truncated = [], 0, False
    else:
        rows, warnings, truncated = config.read_jsonl(path)
    aliases = deepseek.deepseek_model_aliases(models_info)
    events: list[dict[str, Any]] = []
    series: list[dict[str, Any]] = []
    totals = {"input": 0, "cache_read": 0, "output": 0, "reasoning": 0, "total": 0}
    latest: dict[str, Any] | None = None
    latest_model: str | None = None
    for index, row in enumerate(rows, 1):
        provider_name = str(row.get("provider", "")).strip().casefold()
        model_value = row.get("resolved_model") or row.get("model")
        model_key = model_value.strip().casefold() if isinstance(model_value, str) else ""
        if provider_name != "deepseek" and model_key not in aliases and "deepseek" not in model_key:
            continue
        model = config.redact_text(model_value, 100) if isinstance(model_value, str) else ""
        raw_input = config.safe_number(row.get("input_tokens"))
        cache_read = min(raw_input, config.safe_number(row.get("cache_read_tokens")))
        uncached_input = max(0, raw_input - cache_read)
        output = config.safe_number(row.get("output_tokens"))
        reasoning = config.safe_number(row.get("reasoning_tokens"))
        reported_total = config.safe_number(row.get("total_tokens"))
        total = reported_total or raw_input + output
        reasoning_in_output = not reported_total or reported_total == raw_input + output
        chart_reasoning = min(output, reasoning) if reasoning_in_output else reasoning
        chart_output = max(0, output - chart_reasoning) if reasoning_in_output else output
        context_window = config.safe_number(row.get("context_window"), 0)
        if not 1 <= context_window <= 50_000_000:
            context_window = deepseek.context_window_for_model(model_value, models_info, default_window)
        stamp = row.get("timestamp")
        seq = index
        point = {
            "timestamp": config.iso_time(stamp), "input": uncached_input, "cache_read": cache_read,
            "output": chart_output, "reasoning": chart_reasoning, "total": total,
            "cumulative_total": totals["total"] + total, "model": model or None,
            "context_window": context_window,
        }
        series.append(point)
        totals["input"] += raw_input
        totals["cache_read"] += cache_read
        totals["output"] += output
        totals["reasoning"] += reasoning
        totals["total"] += total
        latest = {"input_tokens": raw_input, "context_window": context_window}
        latest_model = model or latest_model
        detail = {"input_tokens": raw_input, "cache_read_tokens": cache_read,
                  "uncached_input_tokens": uncached_input, "output_tokens": output,
                  "reasoning_tokens": reasoning, "total_tokens": total,
                  "context_window": context_window}
        events.append(_event("deepseek", "deepseek", "deepseek", "DeepSeek provider usage",
                             f"输入 {raw_input:,} · 输出 {output:,}", stamp, seq,
                             json.dumps(detail, ensure_ascii=False, separators=(",", ":")),
                             model=model, duration_ms=config.safe_number(row.get("duration_ms")) or None,
                             status=config.redact_text(row.get("finish_reason", ""), 40),
                             tokens={"input": raw_input, "cache_read": cache_read, "output": output,
                                     "reasoning": reasoning, "total": total}))
    denominator = totals["input"]
    context_window = latest["context_window"] if latest else config.safe_number(default_window, 128_000) or 128_000
    latest_context = latest["input_tokens"] if latest else None
    clean_models = config.redact_value(models_info or [])
    return {
        "available": bool(series), "model": latest_model, "configured_models": clean_models,
        "context_window": context_window, "latest_context_tokens": latest_context,
        "context_used_percent": min(100.0, latest_context / context_window * 100) if latest_context is not None and context_window else None,
        "turns": len(series), "inferred_pal_calls": config.safe_number(inferred_calls),
        "total_input_tokens": totals["input"], "total_cache_read_tokens": totals["cache_read"],
        "total_output_tokens": totals["output"], "total_reasoning_tokens": totals["reasoning"],
        "total_tokens": totals["total"],
        "cache_hit_ratio": totals["cache_read"] / denominator if denominator else None,
        "series": series, "events": events, "parse_warnings": warnings, "truncated": truncated,
    }


def _read_codex_discovery_rows(path: Path) -> list[dict[str, Any]]:
    """Read and cache rollout head/tail metadata without parsing each full log."""
    key = ("codex_head", *_signature(path))
    cached = _cache_get(_METADATA_CACHE, key)
    if cached is not None: return cached
    cap = 64 * 1024
    try:
        with path.open("rb") as stream:
            stream.seek(0, os.SEEK_END)
            size = stream.tell()
            if size <= cap * 2:
                stream.seek(0)
                data = stream.read(cap * 2)
                rows = config.parse_jsonl_bytes(data)[0]
                _cache_put(_METADATA_CACHE, key, rows)
                return rows
            stream.seek(0)
            head = stream.read(cap)
            stream.seek(size - cap)
            tail = stream.read(cap)
        rows = config.parse_jsonl_bytes(head)[0]
        first_lf = tail.find(b"\n")
        tail = tail[first_lf + 1:] if first_lf >= 0 else b""
        rows.extend(config.parse_jsonl_bytes(tail)[0])
        _cache_put(_METADATA_CACHE, key, rows)
        return rows
    except OSError:
        return []


def discover_codex(root: Path, archive_root: Path) -> tuple[list[dict[str, Any]], dict[str, tuple[Path, bool]]]:
    sessions: list[dict[str, Any]] = []
    mapping: dict[str, tuple[Path, bool]] = {}
    for base, archived in ((root, False), (archive_root, True)):
        base = base.resolve()
        try:
            count = 0
            for walk_root, dirs, files in os.walk(base, followlinks=False):
                dirs[:] = [name for name in dirs if not (Path(walk_root) / name).is_symlink()]
                for filename in files:
                    if not filename.endswith(".jsonl"): continue
                    path = Path(walk_root) / filename
                    count += 1
                    if count > 5000: break
                    if not path.is_file() or not _inside(path, base): continue
                    relative = path.relative_to(base).as_posix()
                    session_id = hashlib.sha256(("archived/" if archived else "sessions/").encode() + relative.encode("utf-8", "replace")).hexdigest()[:16]
                    rows = _read_codex_discovery_rows(path)
                    if not rows: continue
                    meta: dict[str, Any] = {}; model = effort = cwd = None
                    for row in rows:
                        payload = row.get("payload") if isinstance(row.get("payload"), dict) else {}
                        if row.get("type") == "session_meta": meta = payload
                        elif row.get("type") == "turn_context":
                            model = payload.get("model") or model; effort = payload.get("effort") or effort; cwd = payload.get("cwd") or cwd
                    try: stat = path.stat()
                    except OSError: continue
                    mapping[session_id] = (path, archived)
                    sessions.append({"id": session_id, "filename": config.redact_text(path.name, 160),
                                     "session_id": config.redact_text(meta.get("id") or meta.get("session_id") or "", 80),
                                     "model": config.redact_text(model or meta.get("model") or "", 80),
                                     "effort": config.redact_text(effort or "", 30),
                                     "cwd_name": config.redact_text(Path(str(cwd or meta.get("cwd") or "")).name, 100),
                                     "archived": archived, "updated_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(),
                                     "size_bytes": stat.st_size})
                if count > 5000: break
        except OSError:
            continue
    sessions.sort(key=lambda item: item["updated_at"], reverse=True)
    return sessions, mapping


def _usage_values(value: Any) -> dict[str, int]:
    value = value if isinstance(value, dict) else {}
    return {key: config.safe_number(value.get(key)) for key in (
        "input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens",
        "reasoning_output_tokens", "total_tokens")}


def _has_usage_values(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    return any(isinstance(value.get(key), (int, float)) and not isinstance(value.get(key), bool)
               for key in ("input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"))


def _parse_codex_uncached(path: Path) -> dict[str, Any]:
    rows, warnings, truncated = config.read_jsonl(path)
    events: list[dict[str, Any]] = []
    series: list[dict[str, Any]] = []
    current_turn = ""
    model = effort = None
    total_usage: dict[str, int] = {}
    last_usage: dict[str, int] = {}
    includes_reasoning = False
    context_window = None
    rate_limits = None
    rate_limits_at = None
    seen: set[tuple[Any, ...]] = set()
    fallback_totals = {"input": 0, "output": 0, "total": 0}
    fallback_series: list[dict[str, Any]] = []
    has_cumulative_usage = False
    for index, row in enumerate(rows, 1):
        stamp = row.get("timestamp")
        row_type = row.get("type")
        payload = row.get("payload") if isinstance(row.get("payload"), dict) else {}
        seq = index
        if row_type == "session_meta":
            context_window = config.safe_number(payload.get("context_window"), 0) or context_window
            model = payload.get("model") or model
        elif row_type == "turn_context":
            current_turn = str(payload.get("turn_id") or current_turn)
            model = payload.get("model") or model
            effort = payload.get("effort") or effort
        elif row_type == "event_msg":
            ptype = payload.get("type")
            if ptype == "task_started":
                current_turn = str(payload.get("turn_id") or current_turn)
                context_window = config.safe_number(payload.get("model_context_window"), 0) or context_window
                events.append(_event("codex", "codex", "codex", "Codex 开始任务", payload.get("model") or "本地 rollout 事件", stamp, seq, payload.get("started_at", ""), model=payload.get("model") or model))
            elif ptype == "token_count":
                info = payload.get("info") if isinstance(payload.get("info"), dict) else {}
                if _has_usage_values(info.get("total_token_usage")) or _has_usage_values(info.get("last_token_usage")):
                    has_cumulative_usage = True
                if _has_usage_values(info.get("total_token_usage")):
                    total_usage = _usage_values(info["total_token_usage"])
                has_new_last_usage = _has_usage_values(info.get("last_token_usage"))
                if has_new_last_usage:
                    last_usage = _usage_values(info["last_token_usage"])
                if "last_usage_includes_reasoning" in info:
                    includes_reasoning = bool(info.get("last_usage_includes_reasoning"))
                context_window = config.safe_number(info.get("model_context_window"), 0) or context_window
                primary = payload.get("rate_limits", {}).get("primary") if isinstance(payload.get("rate_limits"), dict) else None
                if isinstance(primary, dict):
                    rate_limits = {"used_percent": primary.get("used_percent"), "window_minutes": primary.get("window_minutes"), "resets_at": primary.get("resets_at")}
                    rate_limits_at = config.iso_time(stamp)
                if not total_usage and not last_usage:
                    continue
                if not has_new_last_usage:
                    continue
                dedupe = (current_turn, total_usage.get("total_tokens", 0), last_usage.get("input_tokens", 0), last_usage.get("cached_input_tokens", 0), last_usage.get("output_tokens", 0), last_usage.get("reasoning_output_tokens", 0))
                if dedupe not in seen:
                    seen.add(dedupe)
                    inp = last_usage.get("input_tokens", 0)
                    cached = min(max(last_usage.get("cached_input_tokens", 0), 0), inp)
                    out = last_usage.get("output_tokens", 0)
                    reasoning = last_usage.get("reasoning_output_tokens", 0)
                    total = last_usage.get("total_tokens", 0) or inp + out
                    cumulative_total = total_usage.get("total_tokens", 0) or total
                    series.append({"timestamp": config.iso_time(stamp), "input": max(0, inp - cached), "cache_read": cached,
                                   "output": out, "reasoning": 0 if includes_reasoning else reasoning, "total": total,
                                   "cumulative_total": cumulative_total, "turn_id": config.redact_text(current_turn, 100)})
                    events.append(_event("codex", "codex", "codex", "Codex token_count", f"输入 {inp:,} · 输出 {out:,}", stamp, seq,
                                         json.dumps({"last_usage": last_usage, "total_usage": total_usage}, ensure_ascii=False), model=model,
                                         tokens={"input": inp, "cache_read": cached, "output": out, "reasoning": None if includes_reasoning else reasoning, "total": total}))
            elif ptype == "task_complete":
                events.append(_event("codex", "codex", "codex", "Codex 完成任务", payload.get("last_agent_message") or "任务结束", stamp, seq,
                                     payload.get("last_agent_message", ""), model=model, duration_ms=config.safe_number(payload.get("duration_ms")) or None,
                                     meta_turn_id=payload.get("turn_id")))
            elif ptype == "item_completed":
                # Large item_completed snapshots often duplicate response_item details.
                pass
        elif row_type == "token_usage_record":
            usage_source = payload.get("usage") or payload.get("turn_token_usage") or payload.get("thread_token_usage") or row.get("usage") or row.get("turn_token_usage") or row.get("thread_token_usage")
            usage = _usage_values(usage_source)
            model = payload.get("model") or row.get("model") or model
            if _has_usage_values(usage_source):
                fallback_totals["input"] += usage["input_tokens"]
                fallback_totals["output"] += usage["output_tokens"]
                fallback_totals["total"] += usage["total_tokens"] or usage["input_tokens"] + usage["output_tokens"]
                point_total = usage["total_tokens"] or usage["input_tokens"] + usage["output_tokens"]
                cumulative = fallback_totals["total"]
                fallback_series.append({"timestamp": config.iso_time(stamp), "input": max(0, usage["input_tokens"] - min(usage["cached_input_tokens"], usage["input_tokens"])),
                                        "cache_read": min(usage["cached_input_tokens"], usage["input_tokens"]), "output": usage["output_tokens"],
                                        "reasoning": 0, "total": point_total, "cumulative_total": cumulative, "turn_id": config.redact_text(payload.get("turn_id") or row.get("turn_id", ""), 100)})
        elif row_type == "response_item":
            item_type = payload.get("type")
            if item_type == "message":
                role = payload.get("role") or "assistant"
                text = _plain_text(payload.get("content") or payload.get("message") or payload.get("text"))
                if text:
                    agent = "user" if role == "user" else "codex"
                    category = "user" if role == "user" else "codex"
                    events.append(_event("codex", category, agent, f"Codex {role}", text, stamp, seq, text, model=model))
            elif item_type in ("custom_tool_call", "custom_tool_call_output"):
                name = config.redact_text(payload.get("name") or item_type, 100)
                body = _plain_text(payload.get("input") if item_type == "custom_tool_call" else payload.get("output"))
                events.append(_event("codex", "tool", "codex", f"工具 {name}", body, stamp, seq, body, model=model,
                                     tool_names=[name], meta_call_id=payload.get("call_id")))
    if has_cumulative_usage and not total_usage:
        total_usage = last_usage
    if not has_cumulative_usage and fallback_totals["total"]:
        totals = {"input_tokens": fallback_totals["input"], "output_tokens": fallback_totals["output"], "total_tokens": fallback_totals["total"], "cached_input_tokens": 0}
        series.extend(fallback_series)
    else:
        totals = total_usage or last_usage
    inp = totals.get("input_tokens", 0)
    cached = min(max(totals.get("cached_input_tokens", 0), 0), inp)
    output = totals.get("output_tokens", 0)
    total = totals.get("total_tokens", 0) or inp + output
    cache_ratio = cached / inp if inp else None
    return {
        "available": bool(rows), "model": config.redact_text(model, 100) if model else None, "effort": config.redact_text(effort, 40) if effort else None, "total_input_tokens": inp,
        "total_cached_input_tokens": cached, "total_output_tokens": output,
        "total_reasoning_tokens": totals.get("reasoning_output_tokens", 0), "total_tokens": total,
        "cache_hit_ratio": cache_ratio, "model_context_window": context_window,
        "latest_context_tokens": last_usage.get("input_tokens") if last_usage else None,
        "context_used_percent": min(100.0, (last_usage.get("input_tokens", 0) / context_window * 100)) if context_window and last_usage else None,
        "rate_limits": config.redact_value(rate_limits), "rate_limits_sampled_at": rate_limits_at,
        "last_usage_includes_reasoning": includes_reasoning, "series": series,
        "events": events, "parse_warnings": warnings, "truncated": truncated,
    }


def parse_codex(path: Path) -> dict[str, Any]:
    key = ("parse_codex", *_signature(path))
    cached = _cache_get(_PARSE_CACHE, key)
    if cached is not None: return cached
    result = _parse_codex_uncached(path)
    _cache_put(_PARSE_CACHE, key, result)
    return result


def _parse_pal_log_uncached(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {"available": False, "events": [], "activity_count": 0, "non_clink_count": 0, "parse_warnings": 0}
    events: list[dict[str, Any]] = []
    warnings = 0
    try:
        with path.open("rb") as stream:
            stream.seek(0, 2)
            size = stream.tell()
            start = max(0, size - config.MAX_LOG_BYTES)
            stream.seek(start)
            raw = stream.read(config.MAX_LOG_BYTES)
    except OSError:
        return {"available": False, "events": [], "activity_count": 0, "non_clink_count": 0, "parse_warnings": 1}
    truncated = start > 0
    if truncated:
        lf = raw.find(b"\n")
        raw = raw[lf + 1:] if lf >= 0 else b""
        warnings += 1
    lines = raw.decode("utf-8", errors="replace").split("\n")
    non_clink = 0
    clink_count = 0
    for idx, line in enumerate(lines, 1):
        if line.endswith("\r"):
            line = line[:-1]
        if not line:
            continue
        match = PAL_RE.match(line)
        if not match:
            warnings += 1
            continue
        timestamp, event_type, message = match.groups()
        try:
            dt = datetime.strptime(timestamp, "%Y-%m-%d %H:%M:%S,%f").astimezone()
            stamp = dt.isoformat()
        except ValueError:
            warnings += 1
            continue
        called_tool = message.strip().split(None, 1)[0].lower() if event_type == "TOOL_CALL" and message.strip() else ""
        if event_type == "TOOL_CALL":
            if called_tool == "clink":
                clink_count += 1
            else:
                non_clink += 1
        events.append(_event("pal", "pal", "pal", f"PAL · {event_type}", message, stamp, idx, message, meta_event=event_type, meta_tool=called_tool or event_type))
    return {"available": True, "events": events, "activity_count": len(events), "clink_count": clink_count, "non_clink_count": non_clink, "parse_warnings": warnings, "truncated": truncated}


def parse_pal_log(path: Path) -> dict[str, Any]:
    key = ("parse_pal", *_signature(path))
    cached = _cache_get(_PARSE_CACHE, key)
    if cached is not None: return cached
    result = _parse_pal_log_uncached(path)
    _cache_put(_PARSE_CACHE, key, result)
    return result


def parse_bridge_runs(path: Path, rows: list[dict[str, Any]] | None = None, warnings: int = 0) -> tuple[list[dict[str, Any]], int]:
    if rows is None:
        if not path.is_file(): return [], 0
        rows, warnings, _ = config.read_jsonl(path)
    events = []
    for idx, row in enumerate(rows, 1):
        label = "Bridge gated" if row.get("gate_blocked") else f"Bridge {row.get('status', 'run')}"
        summary = row.get("working_dir_name") or row.get("status") or "Codex bridge invocation"
        events.append(_event("bridge", "codex", "codex", label, summary, row.get("started_at"), idx,
                             json.dumps(row, ensure_ascii=False), model=row.get("model"), effort=row.get("reasoning_effort"),
                             duration_ms=row.get("duration_ms"), meta_run_id=row.get("run_id")))
    return events, warnings


def parse_deepseek_usage(path: Path, models_info: list[dict[str, Any]] | None, default_window: int, inferred_calls: int = 0) -> dict[str, Any]:
    key = ("parse_ds", *_signature(path), repr(models_info), default_window, inferred_calls)
    cached = _cache_get(_PARSE_CACHE, key)
    if cached is not None: return cached
    result = _parse_deepseek_usage_uncached(path, models_info, default_window, inferred_calls)
    _cache_put(_PARSE_CACHE, key, result)
    return result
