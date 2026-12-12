---
name: collab-monitor
description: Check ACM's local control state and intervention queue before each work phase.
---

# Collaboration Monitor Skill

This skill applies only when the Agent Collaboration Monitor runtime directory is available to the agent. It does not install hooks, edit global configuration, or imply that a control file can stop a remote completion already in progress.

## Before each phase

1. Read `runtime/control_state.json` if it exists. If `gate` is `paused`, stop before starting another model or tool phase. Report the recorded `gate_reason` and wait for the human to resume. A missing file means the default gate is running.
2. Read `runtime/interventions.jsonl` as LF-delimited JSON records. Ignore malformed or incomplete trailing records. Consider only records with `status: "pending"` that target `all` or this agent.
3. Process pending directives in priority order: `blocker`, `urgent`, then `normal`; within a priority, process oldest first. Honor `reject` and `redirect` as explicit constraints. If a directive conflicts with safety or the user's direct instruction, explain the conflict and do not perform the unsafe action.
4. When a directive has been read and understood, update it to `acknowledged`. After completing the requested action, transition it to `applied`; if it cannot be followed, transition it to `dismissed` and leave a concise reason in the work summary.
5. Re-read the gate and queue before the next phase. The files are local coordination hints; they do not provide an atomic transaction with remote agent execution.

## Status updates

Use the authenticated local dashboard API when it is available. Otherwise, update only the matching JSONL record using a safe atomic rewrite that preserves other records. Keep the record's `id`, message, target, action, priority, and creation time unchanged. Never accept a filesystem path supplied by a dashboard or directive as a path to open.

## Scope and sandbox

`gate: "paused"` blocks new calls only when invocations use `hooks/pal_codex_bridge.py`; agents following this skill should pause before their next phase. It cannot freeze an in-flight cloud response. A bridge may narrow `workspace-write` to `read-only`; it must never widen a caller's `read-only` request. Never add approval bypass, full-access, or unsafe sandbox flags.
