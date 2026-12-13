(function (ACM) {
  "use strict";
  const now = Date.now();
  function stamp(offset) { return new Date(now - offset * 60000).toISOString(); }
  ACM.DEMO_SNAPSHOT = {
    generated_at: new Date(now).toISOString(),
    mode: "demo",
    selected: { ag: "demo-gemini-01", codex: "demo-codex-01" },
    sessions: {
      antigravity: [{ id: "demo-gemini-01", title: "重构任务调度与边界审查", updated_at: stamp(3), size_bytes: 148220, step_hint: 18 }],
      codex: [{ id: "demo-codex-01", filename: "rollout-demo.jsonl", session_id: "thread-demo", model: "gpt-6-luna", effort: "high", cwd_name: "acm-workspace", archived: false, updated_at: stamp(2), size_bytes: 29180 }]
    },
    agent_counts: { gemini: 2, pal: 1, codex: 3, deepseek: 2, user: 2 },
    gemini: {
      available: true, turns: 8, total_input_tokens: 86120, total_cache_read_tokens: 294800, total_output_tokens: 18560, total_tokens: 399480,
      cache_hit_ratio: 0.774, latest_context_tokens: 82344, latest_context_is_estimate: true, latest_model: "gemini-4-neon-xhigh", context_window: 1000000, context_used_percent: 8.2,
      series: [
        { timestamp: stamp(58), input: 16200, cache_read: 42000, output: 3100, reasoning: 0, total: 61300, cumulative_total: 61300, model: "gemini-4-neon-xhigh" },
        { timestamp: stamp(42), input: 19400, cache_read: 58600, output: 4200, reasoning: 0, total: 82200, cumulative_total: 143500, model: "gemini-4-neon-xhigh" },
        { timestamp: stamp(27), input: 21800, cache_read: 69400, output: 4600, reasoning: 0, total: 95800, cumulative_total: 239300, model: "gemini-4-neon-xhigh" },
        { timestamp: stamp(13), input: 14520, cache_read: 62600, output: 3560, reasoning: 0, total: 80680, cumulative_total: 319980, model: "gemini-4-neon-xhigh" },
        { timestamp: stamp(3), input: 14200, cache_read: 62200, output: 3100, reasoning: 0, total: 79500, cumulative_total: 399480, model: "gemini-4-neon-xhigh" }
      ]
    },
    codex: {
      available: true, model: "gpt-6-luna", effort: "high", total_input_tokens: 126840, total_cached_input_tokens: 69200,
      total_output_tokens: 22310, total_reasoning_tokens: 4820, total_tokens: 149150, cache_hit_ratio: 0.546, model_context_window: 258400, latest_context_tokens: 32300, context_used_percent: 12.5,
      rate_limits: { used_percent: 37, window_minutes: 300, resets_at: stamp(-76) }, rate_limits_sampled_at: stamp(2), last_usage_includes_reasoning: true,
      series: [
        { timestamp: stamp(62), input: 12800, cache_read: 4500, output: 2100, reasoning: 800, total: 20200, cumulative_total: 20200, turn_id: "turn-01" },
        { timestamp: stamp(46), input: 16600, cache_read: 9400, output: 3400, reasoning: 1200, total: 30600, cumulative_total: 50800, turn_id: "turn-02" },
        { timestamp: stamp(31), input: 10900, cache_read: 12500, output: 2800, reasoning: 0, total: 26200, cumulative_total: 77000, turn_id: "turn-03" },
        { timestamp: stamp(17), input: 19600, cache_read: 17700, output: 5200, reasoning: 1120, total: 43620, cumulative_total: 120620, turn_id: "turn-04" },
        { timestamp: stamp(4), input: 12140, cache_read: 12290, output: 4100, reasoning: 0, total: 28530, cumulative_total: 149150, turn_id: "turn-05" }
      ]
    },
    deepseek: {
      demo: true, available: true, configured: true, model: "deepseek-chat", configured_models: [
        { model_name: "deepseek-chat", aliases: ["deepseek", "ds-flash"], context_window: 128000, max_output_tokens: 8192, supports_extended_thinking: false }
      ], context_window: 128000, latest_context_tokens: 12400, context_used_percent: 9.6875, turns: 5, inferred_pal_calls: 2,
      total_input_tokens: 57200, total_cache_read_tokens: 40000, total_output_tokens: 7300, total_reasoning_tokens: 2100,
      total_tokens: 64500, cache_hit_ratio: 0.6993,
      balance: {
        status: "ok", is_available: true, currency: "CNY", total_balance: 18.50, granted_balance: 3.50,
        topped_up_balance: 15.00, balance_infos: [{ currency: "CNY", total_balance: 18.50, granted_balance: 3.50, topped_up_balance: 15.00 }],
        sampled_at: stamp(1), source: "official_balance_api", error: null
      },
      series: [
        { timestamp: stamp(62), input: 4000, cache_read: 6000, output: 550, reasoning: 350, total: 10900, cumulative_total: 10900, model: "deepseek-chat", context_window: 128000 },
        { timestamp: stamp(46), input: 3000, cache_read: 8000, output: 680, reasoning: 420, total: 12100, cumulative_total: 23000, model: "deepseek-chat", context_window: 128000 },
        { timestamp: stamp(31), input: 3800, cache_read: 7000, output: 900, reasoning: 500, total: 12200, cumulative_total: 35200, model: "deepseek-chat", context_window: 128000 },
        { timestamp: stamp(17), input: 2000, cache_read: 11000, output: 1220, reasoning: 480, total: 14700, cumulative_total: 49900, model: "deepseek-chat", context_window: 128000 },
        { timestamp: stamp(4), input: 4400, cache_read: 8000, output: 1850, reasoning: 350, total: 14600, cumulative_total: 64500, model: "deepseek-chat", context_window: 128000 }
      ]
    },
    pal: { available: true, activity_count: 14, clink_count: 3, non_clink_count: 11 },
    control: {
      gate: "running",
      gate_reason: "",
      available_codex_models: ["gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-reserve"],
      next_codex: { model: "gpt-6-luna", reasoning_effort: "high", sandbox: "workspace-write" },
      budgets: { gemini_context_window: 1000000, gemini_session_budget: 1000000, codex_call_budget: 100, codex_token_budget: 1000000, deepseek_context_window: 128000 },
      revision: 0
    },
    active_run: null, shim_sync_enabled: false, parse_warnings: 0, total_events_before_cap: 10,
    interventions: [
      { id: "demo-queued-1", created_at: stamp(11), target: "codex", priority: "urgent", action: "redirect", message: "先读取现有的错误处理，再补充最小范围的验证。", status: "pending" },
      { id: "demo-queued-2", created_at: stamp(38), target: "all", priority: "normal", action: "note", message: "生成摘要时标记本地推测值，避免与实测额度混淆。", status: "acknowledged" }
    ],
    timeline: [
      { id: "demo:9", timestamp: stamp(2), sort_ms: now - 120000, seq: 9, source: "codex", category: "codex", agent: "codex", title: "Codex 完成边界审查", summary: "确认 token_count 累计帧已去重，缓存输入未重复累加。", detail: "Responses 输入统计包含缓存输入。reasoning 已包含在本次输出口径中。", status: "DONE", model: "gpt-6-luna", effort: "high", duration_ms: 48300, tokens: { input: 31200, cache_read: 15100, output: 4100, total: 50400 }, tool_names: ["read_file", "run_command"], meta: {} },
      { id: "demo:8", timestamp: stamp(5), sort_ms: now - 300000, seq: 8, source: "pal", category: "pal", agent: "pal", title: "PAL MCP · clink", summary: "将修复范围委派给受管 Codex 调用。", detail: "已记录模型、推理强度和工作区名称。", status: "OK", model: null, effort: null, duration_ms: null, tokens: null, tool_names: [], meta: {} },
      { id: "demo:10", timestamp: stamp(4), sort_ms: now - 240000, seq: 10, source: "deepseek", category: "deepseek", agent: "deepseek", title: "DeepSeek provider usage", summary: "输入 12,400 · 输出 1,200", detail: "{\"input_tokens\":12400,\"cache_read_tokens\":8000,\"uncached_input_tokens\":4400,\"output_tokens\":1200,\"reasoning_tokens\":350,\"total_tokens\":13600,\"context_window\":128000}", status: "stop", model: "deepseek-chat", effort: null, duration_ms: 2410, tokens: { input: 12400, cache_read: 8000, output: 1200, reasoning: 350, total: 13600 }, tool_names: [], meta: {} },
      { id: "demo:7", timestamp: stamp(8), sort_ms: now - 480000, seq: 7, source: "codex", category: "tool", agent: "codex", title: "工具 run_command", summary: "执行只读检查并定位两处边界条件。", detail: "command: python -m py_compile server/*.py", status: "DONE", model: "gpt-6-luna", effort: "high", duration_ms: 830, tokens: null, tool_names: ["run_command"], meta: {} },
      { id: "demo:6", timestamp: stamp(13), sort_ms: now - 780000, seq: 6, source: "antigravity", category: "model", agent: "gemini", title: "Gemini 4 Neon · 方案复核", summary: "把门禁语义限定为阻止下一次 bridge invocation。", detail: "对进行中的云端生成不提供冻结保证；本地受管子进程另走身份核验后停止。sk-***REDACTED***", status: "DONE", model: "gemini-4-neon-xhigh", effort: null, duration_ms: null, tokens: { input: 8400, cache_read: 18200, output: 2500, total: 29100 }, tool_names: ["read_file"], meta: {} },
      { id: "demo:5", timestamp: stamp(20), sort_ms: now - 1200000, seq: 5, source: "intervention", category: "intervention", agent: "user", title: "指令 · codex", summary: "先读取现有的错误处理，再补充最小范围的验证。", detail: "先读取现有的错误处理，再补充最小范围的验证。", status: "pending", model: null, effort: null, duration_ms: null, tokens: null, tool_names: [], meta: { priority: "urgent", action: "redirect" } },
      { id: "demo:4", timestamp: stamp(28), sort_ms: now - 1680000, seq: 4, source: "pal", category: "pal", agent: "deepseek", title: "PAL MCP · deepseek", summary: "辅助核对本地 schema 与边界说明。", detail: "PAL activity 只计非 clink 活动；不会推断远端余额。", status: "OK", model: "deepseek-chat", effort: null, duration_ms: null, tokens: null, tool_names: [], meta: {} },
      { id: "demo:3", timestamp: stamp(38), sort_ms: now - 2280000, seq: 3, source: "antigravity", category: "thinking", agent: "gemini", title: "Gemini · 口径说明", summary: "明确标出估算、采样时刻与不可用的剩余额度接口。", detail: "Gemini 上下文估算 = 最新轮 input_tokens + cache_read_tokens。", status: "DONE", model: "gemini-4-neon-xhigh", effort: null, duration_ms: null, tokens: null, tool_names: [], meta: {} },
      { id: "demo:2", timestamp: stamp(47), sort_ms: now - 2820000, seq: 2, source: "codex", category: "codex", agent: "codex", title: "Codex 开始实现", summary: "本地 rollout 记录 model_context_window = 258400。", detail: "sandbox: workspace-write", status: "RUNNING", model: "gpt-6-luna", effort: "high", duration_ms: null, tokens: null, tool_names: [], meta: {} },
      { id: "demo:1", timestamp: stamp(62), sort_ms: now - 3720000, seq: 1, source: "antigravity", category: "user", agent: "user", title: "用户请求", summary: "搭建本地多代理协作监控与人工干预面板。", detail: "输入预览已执行敏感信息脱敏。", status: "DONE", model: null, effort: null, duration_ms: null, tokens: null, tool_names: [], meta: {} }
    ]
  };
})(window.ACM);
