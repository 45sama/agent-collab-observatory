# Agent Collab Monitor — Architecture Specification

- **Author (Architect)**: Gemini 4 Neon (XHigh)
- **Implementer & Vulnerability Reviewer**: OpenAI Codex (`gpt-6-luna`, `reasoning_effort = "max"`) via `pal:clink`
- **Project Root**: `<REPO_ROOT>/monitor`
- **Target Runtime**: Windows 11 + Python 3.12 (standard library only, **zero third-party runtime dependencies**) + Modern Chromium/Edge browser
- **Dual Mode**:
  1. **Live Local Bridge Mode (`python -m server.app`)**: Reads real local Antigravity transcripts, Codex CLI rollout logs, PAL MCP activity logs, and manages real local human-in-the-loop control files plus verified cancellation of bridge-managed `codex.exe` child processes.
  2. **Standalone Offline / Replay Mode (`web/index.html` via `file://`)**: Zero CORS dependency (classic ordered deferred `<script>` files sharing `window.ACM`, **no** ES `type="module"` and **no** external CDNs). Loads an explicit sanitized demo snapshot (`demo_data.js`) and lets users drag-and-drop or browse local `.jsonl` files parsed completely client-side.

---

## 1. Design Principles & Honesty Boundaries

1. **No Fabricated Telemetry**:
   - Clearly distinguish **measured values** from **local estimates** and **unavailable remote endpoints**.
   - Antigravity local transcripts do **not** expose remote Gemini account remaining quota → show `无公开本地剩余额度接口` and rely on configurable local session token budget alerts.
   - Antigravity latest-turn prompt context estimate is `input_tokens + cache_read_tokens` (because Antigravity splits uncached `input_tokens` and `cache_read_tokens` into disjoint counts). Label it as an estimate relative to configurable `gemini_context_window` (default `1,000,000`).
   - Codex `event_msg` (`payload.type === "token_count"`) reports real `model_context_window` (e.g., `258400`) and real `rate_limits.primary` (`used_percent`, `window_minutes`, `resets_at`). In OpenAI Responses payloads, `input_tokens` **includes** `cached_input_tokens` — do **not** add them together when computing total prompt context or cache hit rate (clamp `cached_input_tokens` to `[0, input_tokens]` for display safety). When `last_usage_includes_reasoning` is truthy, do **not** add `reasoning_output_tokens` on top of `output_tokens` / `total_tokens`.
   - Always show the timestamp of the newest `rate_limits` record and label it as a snapshot from local rollout logs (not active cloud quota polling).
   - DeepSeek remote API balance is not exposed in PAL logs → track PAL non-`clink` MCP activity counts only.
2. **Honest Intervention Boundaries**:
   - `gate = "paused"` blocks **new** invocations launched through the opt-in bridge `hooks/pal_codex_bridge.py` and signals Skill-aware agents (`plugin/skills/collab-monitor/SKILL.md`) to pause before their next step. The UI must clearly state it cannot freeze an already in-flight cloud completion mid-stream unless a managed local `codex.exe` PID is stopped.
   - Stopping Codex only works for a subprocess launched and recorded by `hooks/pal_codex_bridge.py` in `runtime/active_run.json`, verified by PID + Windows process creation timestamp (`GetProcessTimes` 100ns tick) + executable basename `codex.exe`.
   - **Monotonic Sandbox Narrowing**: UI preferences in `control_state.json` allow only `sandbox` values `"read-only"` and `"workspace-write"`. The bridge hook may **narrow** `workspace-write` → `read-only`, and must **never** widen `read-only` → `workspace-write` or inject approval/sandbox bypass flags.
3. **Zero Global Side Effects by Default**:
   - Do **not** auto-modify `~/.gemini/config/mcp_config.json`, `<PAL_ROOT>/custom_cli_clients/codex.json`, `<PAL_ROOT>/bin/codex_shim.py`, or `~/.codex/config.toml`.
   - Syncing `next_codex` to `<PAL_ROOT>/bin/codex_run_override.json` is an **explicit opt-in** server CLI flag (`--enable-shim-sync`, default `False`).

---

## 2. Directory Layout

```text
agent-collab-monitor/
├── ARCHITECTURE.md
├── README.md
├── start_monitor.ps1
├── server/
│   ├── __init__.py
│   ├── config.py
│   ├── parsers.py
│   ├── control.py
│   └── app.py
├── hooks/
│   └── pal_codex_bridge.py
├── plugin/
│   ├── plugin.json
│   └── skills/
│       └── collab-monitor/
│           └── SKILL.md
└── web/
    ├── index.html
    ├── styles.css
    └── js/
        ├── namespace.js
        ├── demo_data.js
        ├── parser_client.js
        ├── api_client.js
        ├── charts.js
        └── app.js
```

*(Runtime artifacts live in `<project>/runtime/`, created lazily on demand: `control_state.json`, `interventions.jsonl`, `active_run.json`, `bridge_runs.jsonl`.)*

---

## 3. Verified Local Log Schemas

### 3.1 Critical JSONL Framing Invariant (Both Python & JS)
- **NEVER** use Python `str.splitlines()` or regex line splitting that breaks on Unicode line separators (`\u2028`, `\u2029`, `\x85`, `\x0b`, `\x0c`). Real Antigravity `transcript.jsonl` files contain Unicode separator characters inside valid JSON strings!
- In Python: read bytes with size window cap (`MAX_LOG_BYTES = 16 * 1024 * 1024`; if larger, seek to `size - MAX_LOG_BYTES` and discard the partial first line through the first `b"\n"`), decode with `utf-8` (`errors="replace"`), split strictly on `"\n"`, and strip a single trailing `"\r"`.
- In JS: strip optional UTF-8 BOM, split strictly on `"\n"`, strip a single trailing `"\r"`.
- Skip blank lines and malformed/truncated lines (active files may be mid-write), incrementing `parse_warnings` without failing the whole parse.

### 3.2 Antigravity Transcripts
- Default root: `Path.home() / ".gemini" / "antigravity" / "brain"` (overrideable via `--antigravity-root` / `ACM_ANTIGRAVITY_ROOT`).
- Candidate file: `<root>/<conv_id>/.system_generated/logs/transcript.jsonl`, where `<conv_id>` matches strict regex `^[A-Za-z0-9][A-Za-z0-9_-]{3,80}$` (skipping `tempmediaStorage`) and passes `resolve().is_relative_to(root.resolve())` (rejecting symlinks pointing outside root).
- Verified line shapes:
  - `USER_INPUT` (`source="USER_EXPLICIT"`): `step_index`, `created_at`, `status`, `content` (strip `<USER_REQUEST>` wrapper and truncate/strip trailing `<ADDITIONAL_METADATA>...</ADDITIONAL_METADATA>` in preview display).
  - `PLANNER_RESPONSE` (`source="MODEL"`): `step_index`, `created_at`, `status`, `model`, `input_tokens`, `cache_read_tokens`, `output_tokens`, optional `thinking`, optional `tool_calls` (list of `{"name": str, "args": dict}`), optional `content`.
  - `GENERIC` / `SYSTEM_MESSAGE`: `step_index`, `source`, `type`, `status`, `created_at`, optional `content`, optional `truncated_fields`.
- Metrics computed:
  - `turns`: count of `PLANNER_RESPONSE` events that carry numeric usage (`input_tokens`, `cache_read_tokens`, or `output_tokens`).
  - `total_input_tokens` (sum of uncached `input_tokens`), `total_cache_read_tokens` (sum of `cache_read_tokens`), `total_output_tokens` (sum of `output_tokens`), `total_tokens = total_input_tokens + total_cache_read_tokens + total_output_tokens`.
  - `cache_hit_ratio`: `total_cache_read_tokens / (total_input_tokens + total_cache_read_tokens)` (or `null` if denominator is `0`).
  - `latest_context_tokens`: `last.input_tokens + last.cache_read_tokens` (estimated active prompt size).
  - `latest_model`: raw model ID formatted nicely in UI without claiming server-side quota.

### 3.3 Codex CLI Rollout Logs
- Default roots: `Path.home() / ".codex" / "sessions"` (and optionally `archived_sessions` labeled as archived).
- Candidate files: `*.jsonl` under root. Expose opaque safe IDs computed by the server (e.g. `sha256` hex prefix `16` chars of relative normalized path) mapped in a fresh directory scan so clients **never** pass raw filesystem paths or `..`.
- Verified line shapes (`{"timestamp": ..., "type": ..., "payload": ...}`):
  - `session_meta`: `id` / `session_id`, `timestamp`, `cwd`, `cli_version`, `model_provider`, `context_window`.
  - `turn_context`: `turn_id`, `model`, `effort`, `cwd`, `sandbox_policy`, `approval_policy`.
  - `event_msg` (`payload.type == "task_started"`): `turn_id`, `model_context_window`, `started_at`.
  - `event_msg` (`payload.type == "token_count"`):
    - `payload.info.total_token_usage`: `{input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens, reasoning_output_tokens, total_tokens}`
    - `payload.info.last_token_usage`: same keys
    - `payload.info.last_usage_includes_reasoning`: bool
    - `payload.info.model_context_window`: int
    - `payload.rate_limits`: `{limit_id, limit_name, primary: {used_percent, window_minutes, resets_at}, secondary, credits, rate_limit_reached_type}`
    - Guard against `info` being `null` or partial!
    - Deduplicate repeated cumulative `token_count` records using key `(current_turn_id, total_tokens, last_input, last_output, last_reasoning)` before pushing chart points.
  - `token_usage_record`: fallback when `token_count` is missing (`model`, `turn_id`, `usage`, `turn_token_usage`, `thread_token_usage`).
  - `event_msg` (`payload.type == "task_complete"`): `turn_id`, `completed_at`, `duration_ms`, `time_to_first_token_ms`, `last_agent_message`.
  - `response_item`: `message` (role/phase/status + flattened preview text), `custom_tool_call` (`name`, `call_id`, preview of `input`), `custom_tool_call_output` (`call_id`, preview of `output`).
  - `event_msg` (`payload.type == "item_completed"`): summarize compactly only when not redundant with missing items, or skip raw bloat if huge.

### 3.4 PAL MCP Activity Log & Bridge Run Log
- Default PAL activity log: `<PAL_ROOT>/logs/mcp_activity.log` (auto-resolved to sibling `../pal-mcp-server` or `ACM_PAL_ROOT`; overrideable via `--pal-log` / `ACM_PAL_LOG`). If absent, return empty list with `available: false` (never crash).
- Regex line pattern: `^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3})\s+-\s+([A-Z0-9_]+):\s*(.*)$`. Convert timestamp carefully as local time ISO string with local offset (do not lie by appending `Z`).
- Bridge run log (`runtime/bridge_runs.jsonl`): append-only JSONL written by `hooks/pal_codex_bridge.py`: `{run_id, started_at, completed_at, duration_ms, status, exit_code, model, reasoning_effort, sandbox_requested, sandbox_effective, working_dir_name, gate_blocked}`.

---

## 4. Security & Privacy Contract

### 4.1 Mandatory Secret Redaction (Python `server/config.py` AND JS `web/js/parser_client.js`)
Apply `redact_text(text)` to **every** textual field exposed to API consumers or rendered in UI previews (user inputs, thinking, assistant replies, tool arguments, tool outputs, command previews, PAL log messages, intervention messages when reading logs):
- `sk-[A-Za-z0-9_-]{16,}` → `sk-***REDACTED***`
- `AIza[0-9A-Za-z_-]{20,}` → `AIza***REDACTED***`
- `gh[pousr]_[A-Za-z0-9]{20,}` → `gh*_***REDACTED***`
- `xox[baprs]-[A-Za-z0-9-]{10,}` → `xox*-***REDACTED***`
- `(?i)(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}` → `\1***REDACTED***`
- `(?i)\b(x-antigravity-csrf-token|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret|password)\b(\s*[:=]\s*["']?)([^\s"',;}{]{6,})` → `\1\2***REDACTED***`
- Cap individual timeline preview fields (`summary <= 220` chars, `detail <= 4000` chars) and cap returned timeline entries (default `300`, max `600`, newest retained with `total_events_before_cap` reported).

### 4.2 HTTP Server Hardening (`server/app.py`)
- **Loopback Only**: Enforce host in `{"127.0.0.1", "localhost"}` — refuse startup with exit code 2 for any non-loopback bind address (`0.0.0.0`, LAN IP, etc.). Default `127.0.0.1:8765`.
- **Per-Launch Session Token**: Generate via `secrets.token_urlsafe(32)`. Print URL `http://127.0.0.1:<port>/#token=<token>` on stdout. Never log the token in access logs or return it from any unauthenticated HTTP endpoint.
  - Note: frontend extracts `#token=` from `window.location.hash`, saves it to `sessionStorage` + in-memory state, and immediately scrubs the hash using `history.replaceState`.
  - All `/api/*` endpoints (GET and POST, including `/api/stream`) require header `X-ACM-Token` matched with `hmac.compare_digest`. Do **not** accept tokens in URL query strings.
  - Frontend consumes `/api/stream` (SSE `text/event-stream`) using `fetch()` + `ReadableStream` line framing so `X-ACM-Token` is sent exclusively as an HTTP header.
- **Origin & Content-Type Checks**:
  - Do **not** emit `Access-Control-Allow-Origin: *`.
  - On every `/api/*` request, if `Origin` header is present, verify it matches exact `http://127.0.0.1:<port>` or `http://localhost:<port>` (403 otherwise).
  - On `POST /api/*`, verify `Content-Type` starts with `application/json` (415 otherwise) and body size `<= 65536` bytes (413 otherwise; handle missing/invalid `Content-Length` cleanly with 400/411).
- **Static Serving**:
  - Serve only files strictly inside `web/` (`resolve().is_relative_to(web_root)` and reject symlinks escaping `web_root`).
  - Explicit MIME map (`.html`, `.css`, `.js`, `.svg`, `.json`, `.png`). Disable directory listing.
- **Response Headers** (all responses):
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: no-referrer`
  - `Cache-Control: no-store` on `/api/*` (and `no-cache` on static files so edits show immediately).
- **Frontend XSS Defense**:
  - Zero usage of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, or inline HTML event handlers (`onclick=...`).
  - Build all dynamic nodes via `document.createElement` / `document.createElementNS` (for SVG topology only, with constant geometry/attributes) and `textContent`.
  - Guard all JSON parsing for imported files against prototype pollution (`__proto__`, `constructor`, `prototype` keys stripped/ignored, plain object checks).

### 4.3 Control Store & Safe Process Stop (`server/control.py`)
- Thread lock + atomic write helper (write temp file via `tempfile.NamedTemporaryFile(dir=parent, delete=False)`, flush, `os.replace(tmp, target)`, cleanup temp file on error).
- Strict validation:
  - `gate`: `"running"` | `"paused"`, `gate_reason`: string trimmed `<= 300` chars.
  - `next_codex.model`: allowlist `("gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-reserve")` (also accept currently configured valid slug matching `^[a-zA-Z0-9._-]{2,64}$` only if present in local `models_cache.json`).
  - `next_codex.reasoning_effort`: allowlist `("low", "medium", "high", "xhigh", "max")`.
  - `next_codex.sandbox`: allowlist `("read-only", "workspace-write")` ONLY.
  - `budgets`: finite positive integers bounded within `[1, 50_000_000]` (and `codex_call_budget` within `[1, 10_000]`).
  - Interventions:
    - `target`: `"all"` | `"gemini"` | `"codex"` | `"deepseek"`
    - `priority`: `"normal"` | `"urgent"` | `"blocker"`
    - `action`: `"note"` | `"redirect"` | `"approve"` | `"reject"`
    - `message`: non-empty trimmed string `<= 2000` chars
    - `status`: `"pending"` | `"acknowledged"` | `"applied"` | `"dismissed"`
    - Retain at most `500` records (prune oldest resolved entries first when exceeded; reject with `409` if all `500` are still `pending`).
- Verified PID termination (`stop_active_codex()`):
  - Read `runtime/active_run.json`. Require `pid` (int > 4, `!= os.getpid()`), `creation_time_100ns` (int > 0), and `exe_name.lower() == "codex.exe"`.
  - On Windows, use `ctypes` `kernel32.OpenProcess(0x1000, False, pid)` (`PROCESS_QUERY_LIMITED_INFORMATION`), `GetProcessTimes`, and `QueryFullProcessImageNameW` (always closing handle via `CloseHandle` in `finally`).
  - Confirm `actual_creation_time == creation_time_100ns` AND `Path(actual_image).name.lower() == "codex.exe"`.
  - If process no longer exists → remove stale `active_run.json` and return `{"stopped": False, "reason": "process_not_running"}` (HTTP 409).
  - If identity mismatches → leave running process completely untouched, return `{"stopped": False, "reason": "process_identity_mismatch"}` (HTTP 409).
  - Wait carefully: if matched, invoke `subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], shell=False, capture_output=True, text=True, timeout=5)`. Note and handle race condition if it exits right before `taskkill`.
- Optional shim sync (`POST /api/control/sync-shim-override`):
  - Only enabled when `server.app` is launched with `--enable-shim-sync`. Otherwise return HTTP `403` `{"error": "shim_sync_disabled"}`.
  - Writes only `{"model", "reasoning_effort"}` (never overwrites `working_dir` or disables sandbox) atomically to `<PAL_ROOT>/bin/codex_run_override.json`.

---

## 5. HTTP API Contract

All `/api/*` endpoints require header `X-ACM-Token: <token>` and return `application/json; charset=utf-8` (except `/api/stream`).

| Method & Path | Purpose | Query / JSON Body | Response Shape |
| :--- | :--- | :--- | :--- |
| `GET /api/health` | Token validation & runtime capabilities | — | `{ok, version, server_time, shim_sync_enabled, sources: {antigravity, codex, pal}}` |
| `GET /api/sessions` | List discoverable Antigravity & Codex sessions | — | `{antigravity: [{id, title, updated_at, size_bytes, step_hint}], codex: [{id, filename, session_id, model, effort, cwd_name, archived, updated_at, size_bytes}]}` |
| `GET /api/snapshot` | Aggregated telemetry, merged timeline, control state | `?ag=<id>&codex=<id>&limit=300` | `{generated_at, mode: "live", selected: {ag, codex}, sessions, gemini, codex, pal, bridge_runs, active_run, control, interventions, timeline, total_events_before_cap, parse_warnings}` |
| `GET /api/stream` | SSE stream pushing `event: snapshot` when source mtimes/sizes or control revision change (plus `: ping` heartbeat every 15s, max `8` concurrent clients) | `?ag=<id>&codex=<id>&limit=300` | `text/event-stream` |
| `POST /api/control/gate` | Pause or resume gate | `{gate, gate_reason?}` | `{ok, control}` |
| `POST /api/control/config` | Update `next_codex` and/or `budgets` | `{next_codex?, budgets?}` | `{ok, control}` |
| `POST /api/control/stop-codex` | Stop bridge-managed `codex.exe` | `{run_id?}` | `{ok, stopped, reason?, pid?}` |
| `POST /api/control/sync-shim-override` | Opt-in write to `codex_run_override.json` | `{clear?: bool}` | `{ok, synced, path_name}` |
| `POST /api/interventions` | Enqueue human intervention directive | `{target, priority, action, message}` | `{ok, intervention, pending_count}` |
| `POST /api/interventions/status` | Transition intervention status | `{id, status}` | `{ok, intervention, pending_count}` |

### Normalized Timeline Event Schema
```json
{
  "id": "ag:14",
  "timestamp": "2026-12-11T13:07:34Z",
  "sort_ms": 1796994454000,
  "seq": 14,
  "source": "antigravity",
  "category": "model",
  "agent": "gemini",
  "title": "Gemini 4 Neon · 规划响应",
  "summary": "简短脱敏预览（<=220 字符）",
  "detail": "完整脱敏预览（<=4000 字符）",
  "status": "DONE",
  "model": "gemini-4-neon-xhigh",
  "effort": null,
  "duration_ms": null,
  "tokens": {
    "input": 2438,
    "cache_read": 49454,
    "output": 2032,
    "reasoning": null,
    "total": 53924
  },
  "tool_names": ["read_file", "run_command"],
  "meta": {}
}
```
Allowed `category` values: `"user"`, `"model"`, `"thinking"`, `"tool"`, `"codex"`, `"pal"`, `"intervention"`.
Allowed `agent` values: `"user"`, `"gemini"`, `"codex"`, `"deepseek"`, `"pal"`, `"system"`.

---

## 6. Opt-In Components

1. **`hooks/pal_codex_bridge.py`**:
   - Standalone CLI wrapper (does **not** touch `<PAL_ROOT>/bin/codex_shim.py` automatically).
   - Accepts `--runtime-dir` (or env `ACM_RUNTIME_DIR`, defaulting to `../runtime`).
   - Checks `control_state.json`: if `gate == "paused"`, prints a clear human/agent-readable stderr message with `gate_reason` and up to 5 pending `blocker`/`urgent` intervention messages, appends a `gate_blocked` row to `bridge_runs.jsonl`, and exits with code `42`.
   - Applies allow-listed `model` and `reasoning_effort` overrides on `exec` commands; enforces **monotonic sandbox narrowing** (if incoming role asks for `read-only`, never escalate to `workspace-write`; if incoming omits `--sandbox` or asks for `workspace-write` and `next_codex.sandbox == "read-only"`, clamp to `read-only`). Strip zero safety flags.
   - Starts `codex.exe` via `subprocess.Popen` (no `shell=True`), queries its Windows creation time via `GetProcessTimes`, writes `runtime/active_run.json` atomically, waits, records completion summary to `runtime/bridge_runs.jsonl`, and removes `runtime/active_run.json` only if its `run_id` still matches (prevents deleting a newer concurrent run's lock file!).
2. **`plugin/plugin.json` & `plugin/skills/collab-monitor/SKILL.md`**:
   - Self-contained plugin template documenting how agents check `runtime/control_state.json` and `runtime/interventions.jsonl` before each phase, honor `gate == "paused"`, execute pending directives in priority order, and update statuses cleanly.
3. **`start_monitor.ps1`**:
   - Windows PowerShell 5.1 compatible (no `&&`/`||`, UTF-8 friendly).
   - Supports `-Port` (default `8765`), `-NoBrowser`, `-EnableShimSync`.
   - Generates no hardcoded token; lets `server.app` emit the one-time ready URL (with `#token=...`) via a structured first-line signal or dedicated `-LaunchBrowser` flag inside `server/app.py` (`--open-browser` using `webbrowser.open`) so the PS1 script doesn't leak the token via process command lines!

---

## 7. Frontend Module Contracts (`web/js/`)

Load order in `web/index.html` (all `defer`):
1. `namespace.js`: defines `window.ACM` registry, safe formatting helpers (`fmtInt`, `fmtCompact`, `fmtPct`, `fmtTime`, `fmtDuration`, `fmtCountdown`), friendly model display names, DOM element helper `el(tag, attrs, ...children)` (strictly rejecting `innerHTML` / event handler string attrs except explicit callback map under `on`), and safe plain-object helpers.
2. `demo_data.js`: sets `ACM.DEMO_SNAPSHOT` — rich, sanitized, realistic multi-agent session showcasing Gemini 4 Neon + PAL MCP + Codex (`gpt-6-luna`) + DeepSeek handoff, visibly tagged `mode: "demo"`.
3. `parser_client.js`: mirrors `server/parsers.py` for local dropped/selected Antigravity `transcript.jsonl`, Codex rollout `*.jsonl`, and PAL `mcp_activity.log` files, including strict `"\n"` split, prototype-pollution safe parsing, auto-detection of file type, and matching regex secret redaction. File size cap in browser: `20 MB` per file with graceful tail slicing notice.
4. `api_client.js`: manages auth token (`#token=` hash bootstrap → `sessionStorage` + immediate `history.replaceState` wipe), HTTP detection (auto-enters `demo` mode on `file://` without throwing failed network spam), `fetchJson` with `X-ACM-Token`, and `connectStream` using `fetch()` + `ReadableStream` SSE parser with `AbortController`, exponential backoff (1s → 15s), and automatic fallback to 4s polling if streaming breaks.
5. `charts.js`: high-DPI (`devicePixelRatio`, resize-aware via `ResizeObserver`) Canvas 2D visualizations:
   - `renderTokenChart(canvas, series, opts)`: stacked token bars (uncached input, cache read, output / reasoning) + cumulative trend line, empty-state handling, hover inspection callback returning exact point data for tooltip.
   - `renderGauge(canvas, valuePct, opts)`: crisp semicircular telemetry arc for Codex primary quota window and context window usage (with warning >= 75%, danger >= 90%, indeterminate muted arc when `null`).
6. `app.js`: single state object, initializes UI bindings, renders:
   - Top header & session selectors & drag-and-drop overlay (`dragover`/`drop` anywhere on page for `.jsonl`/`.log`) & token unlock banner (when on `http://` without valid token).
   - Honest mode/source disclaimer banner (differentiates Live / Demo / Local File Import; highlights budget alerts when exceeded).
   - 4 KPI telemetry cards.
   - Collaboration flow SVG topology diagram (User Gate → Gemini / Antigravity → PAL MCP → Codex / DeepSeek) reflecting active agent, call count, reasoning effort, and lock state.
   - Charts panel (Token Breakdown switcher `all | gemini | codex` + Context/Quota rings).
   - Chronological activity timeline with category filter pills, search box (`/`), sort toggle, parse-warnings popover/badge, and slide-over/inline detail inspector (`Escape` to close).
   - Sticky human-in-the-loop intervention console:
     - Pause / Resume gate control + reason + honest boundary note.
     - Active managed Codex process panel + two-step confirm Stop button (no `window.confirm`).
     - Directive composer (`target`, `priority`, `action`, `message` with live char counter `0/2000`).
     - Directive queue with status filter and `ack` / `applied` / `dismiss` buttons (persists via API in live mode; updates local session state with export option in demo/import mode).
     - Collapsible Codex next-run defaults & local budget thresholds editor (including export snapshot JSON & export `control_state.json`; optional shim sync button shown disabled unless `health.shim_sync_enabled === true`).
   - Accessible toast region (`aria-live="polite"`).

---

## 8. Visual Direction

- Aesthetic: **Refined Obsidian Telemetry / Mission Control** — crisp dark slate surfaces (`#090d14`, `#101622`, `#161f30`), crisp hairline borders (`rgba(148, 163, 184, 0.16)`), generous breathing room, crisp hierarchy, zero tacky neon glow sprawl.
- System UI typography paired with clean monospace (`"Cascadia Mono", "Consolas", ui-monospace, monospace`) and `font-variant-numeric: tabular-nums` for all telemetry counters.
- Distinct accessible agent colors:
  - Gemini / Antigravity: `#38bdf8` (sky)
  - Codex (`gpt-6-luna`): `#34d399` (emerald)
  - DeepSeek: `#a78bfa` (violet)
  - PAL MCP: `#60a5fa` (blue)
  - User / Intervention: `#fbbf24` (amber)
  - Pause / Danger / Alert: `#fb7185` (rose)
- Responsive layout: comfortable 2-column split on desktop (`>= 1120px`), clean single-column stack on narrower panes.

---

## 9. Acceptance Criteria

1. Opening `web/index.html` directly via `file://` renders demo telemetry, charts, topology, timeline filtering, inspector drawer, local drag-and-drop parsing, and simulated intervention queueing with **zero** console errors.
2. Running `python -m server.app --port <p>` binds strictly to `127.0.0.1`, refuses non-loopback `--host` (exit code 2), requires `X-ACM-Token` on all `/api/*` endpoints (returns `401` without it), enforces `Origin` and `Content-Type` validation, sets CSP and security headers, and serves the live dashboard.
3. Live `/api/snapshot` parses real local Antigravity `transcript.jsonl` (0 split errors from Unicode separators) and Codex rollout JSONL (`model_context_window`, `rate_limits.primary`, deduplicated token series), with verified secret redaction (`sk-...`, `AIza...`, `Bearer ...`).
4. Control endpoints atomically persist `runtime/control_state.json` and `runtime/interventions.jsonl`, reject invalid enum values and dangerous sandbox modes, handle `stop-codex` cleanly when no managed run exists (`409`), and disable `sync-shim-override` (`403`) unless `--enable-shim-sync` is supplied.
5. `hooks/pal_codex_bridge.py` blocks with exit code `42` when `gate == "paused"` and enforces monotonic sandbox narrowing (`read-only` cannot be widened to `workspace-write`).
6. Zero `innerHTML` / `outerHTML` / `insertAdjacentHTML` / inline script handlers in `web/`.

---

## 10. v2 Addendum: DeepSeek Quota & Context Visualization + Collapsible Model Focus Deck

### 10.1 DeepSeek Real Telemetry & Balance Sources
1. **PAL Provider Usage Log (`<PAL_ROOT>/logs/provider_usage.jsonl`)**:
   - Written opportunistically by `<PAL_ROOT>/providers/openai_compatible.py` (strictly numeric metadata + model/provider IDs — zero prompt/reply text, zero credentials, LF-framed JSONL, wrapped in fail-safe `try/except`).
   - Overrideable via `--provider-usage-log` / `ACM_PROVIDER_USAGE_LOG`.
   - Record schema:
     ```json
     {
       "timestamp": "2026-12-12T06:40:00.123Z",
       "provider": "deepseek",
       "endpoint_host": "api.deepseek.com",
       "model": "deepseek-flash",
       "resolved_model": "deepseek-flash",
       "context_window": 128000,
       "input_tokens": 12400,
       "cache_read_tokens": 8000,
       "cache_miss_tokens": 4400,
       "output_tokens": 1200,
       "reasoning_tokens": 350,
       "total_tokens": 13600,
       "duration_ms": 2410,
       "finish_reason": "stop"
     }
     ```
   - **Token Accounting Invariant**: In DeepSeek OpenAI-compatible payloads, `prompt_tokens` (`input_tokens`) **includes** `prompt_cache_hit_tokens` (`cache_read_tokens`). Clamp `cache_read = min(max(cache_read_tokens, 0), input_tokens)` and compute stacked uncached input as `max(0, input_tokens - cache_read)` to avoid double counting. Latest context watermark = `last.input_tokens / context_window`.
2. **Configured DeepSeek Models (`<PAL_ROOT>/custom_models_deepseek.json`)**:
   - Overrideable via `--deepseek-models` / `ACM_DEEPSEEK_MODELS` (also respects `.env` `CUSTOM_MODELS_CONFIG_PATH` only if it resolves to an existing regular `.json` file).
   - Provides exact configured `model_name`, `aliases`, `context_window` (`128000`), `max_output_tokens`, `supports_extended_thinking`.
3. **DeepSeek Official Account Balance (`server/deepseek.py`)**:
   - Reads `CUSTOM_API_URL` and `CUSTOM_API_KEY` (or `DEEPSEEK_API_KEY`) in-memory from `<PAL_ROOT>/.env` (overrideable via `--pal-env` / `ACM_PAL_ENV`) with `os.environ` fallback.
   - **Never** logs, returns, or embeds `CUSTOM_API_KEY` or `Authorization` headers in any API response, error message, or log!
   - **Strict SSRF Guard**: Normalize `CUSTOM_API_URL` (strip trailing `/` and optional `/v1`), parse with `urlsplit`, and **only** query `https://api.deepseek.com/user/balance` (`scheme == "https"`, `hostname.lower() == "api.deepseek.com"`, `port in (None, 443)`, path in `("", "/")`). Reject any other host with safe code `"unsupported_host"`.
   - **Thread-safe TTL Cache + Non-Blocking Refresh**:
     - Cache TTL `60s` on success, `15s` on error.
     - `get_balance_snapshot(force=False)` never blocks SSE/snapshot loops: returns cached state immediately when fresh; on cold start waits briefly (up to `1.5s`) or triggers a single deduplicated background refresh thread that increments `balance_revision` (included in `_compute_source_signature()`) so SSE automatically pushes the updated balance!
     - `POST /api/deepseek/refresh-balance` (authenticated via `_api_guard()`, rate-limited to max once per `5s` -> `429` if exceeded) forces a bounded `5s` refresh and returns `{"ok": True, "balance": ...}`.
   - **Balance Payload Schema**:
     ```json
     {
       "status": "ok",
       "is_available": true,
       "currency": "CNY",
       "total_balance": 18.50,
       "granted_balance": 3.50,
       "topped_up_balance": 15.00,
       "balance_infos": [{"currency": "CNY", "total_balance": 18.50, "granted_balance": 3.50, "topped_up_balance": 15.00}],
       "sampled_at": "2026-12-12T06:40:00Z",
       "source": "official_balance_api",
       "error": null
     }
     ```
     *(Allowed `status`: `"ok"`, `"loading"`, `"unconfigured"`, `"unsupported_host"`, `"error"`.)*
4. **Antigravity Secondary DeepSeek Activity Detection**:
   - In `parse_antigravity()`, detect PAL tool calls (`chat`, `thinkdeep`, `codereview`, `consensus`, `debug`, `analyze`, `refactor`, `planner`, `secaudit`, `docgen`, `tracer`, `testgen`, `challenge`, `precommit`, with or without `mcp_pal_` prefix) whose `args.model` references a configured DeepSeek model/alias (`deepseek`, `ds-flash`, `ds-pro`, `v4-pro`). Count these honestly as `inferred_pal_calls` without fabricating token numbers.
5. **Snapshot & Budget Extensions**:
   - `/api/snapshot` adds top-level `"deepseek"` object:
     `{available, configured, model, configured_models, context_window, latest_context_tokens, context_used_percent, turns, inferred_pal_calls, total_input_tokens, total_cache_read_tokens, total_output_tokens, total_reasoning_tokens, total_tokens, cache_hit_ratio, balance, series, parse_warnings, truncated}`.
   - `deepseek` timeline events use `source="deepseek"`, `category="deepseek"`, `agent="deepseek"`.
   - `control.budgets` adds `deepseek_context_window` (default `128_000`, integer in `[1, 50_000_000]`).
   - `/api/health.sources` adds `deepseek_env` and `provider_usage`.
   - `web/js/parser_client.js` detects and parses dragged/imported `provider_usage.jsonl` offline and populates `merged.deepseek` + timeline events.
   - `web/js/demo_data.js` includes clearly labeled demo `deepseek` metrics, balance, and series.

### 10.2 UI/UX: Collapsible Model Quota & Context Focus Deck ("收束 + 按模型点选")
- Replaces the static 4-card KPI grid with a unified **Model Focus & Collapse Deck (`#model-deck`)**:
  - **Compact Switcher Bar (`.deck-bar`) — always visible**:
    - Clickable tabs (`role="tablist"`): `全部` (`all`), `Gemini` (`gemini`), `Codex` (`codex`), `DeepSeek` (`deepseek`), each showing a compact live status readout (e.g. Gemini context `%`, Codex context + quota `%`, DeepSeek balance `¥18.50` + context `%`).
    - Right actions: `#refresh-deepseek-balance` button (visible in live mode) + **`收起` / `展开` (`#toggle-deck`)** button to collapse the entire detail card deck down to the slim 1-row switcher bar!
    - Clicking any model tab while collapsed automatically expands the deck to show that model's Quota & Context view.
    - Persists active model tab (`localStorage["acm.activeModel"]`) and collapsed state (`localStorage["acm.deckCollapsed"]`).
  - **Expandable Deck Body (`#deck-body`)**:
    - **`全部` Mode (`#deck-view-all`)**: 3 crisp side-by-side model cards (Gemini / Codex / DeepSeek), each showing compact Context progress bar + Quota/Balance summary; clicking any card focuses that model immediately.
    - **Single-Model Focus Mode (`#deck-view-focus`)**: 3 focused detail cards tailored to the selected model (`上下文窗口` + `<progress>` meter & honesty tag, `额度 / 余额` + breakdown & refresh button for DeepSeek / reset countdown for Codex / honest unavailability note for Gemini, and `本次用量` showing input / cache hit / output / reasoning / turns).
  - **Chart, Pipeline & Timeline Parity**:
    - Usage Trend segmented switcher includes `DeepSeek` (`合计` / `Gemini` / `Codex` / `DeepSeek`).
    - Timeline filter chips include `DeepSeek` (`data-filter="deepseek"`).
    - `运行设置` tab includes `DeepSeek 窗口上限` (`#budget-deepseek`).
    - Full Dark & Light theme contrast, strict CSP (`style-src 'self'`, zero `innerHTML`, zero inline HTML handlers/styles).

