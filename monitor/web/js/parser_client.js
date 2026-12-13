(function (ACM) {
  "use strict";
  const secretPatterns = [
    [/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g, "-----BEGIN PRIVATE KEY-----***REDACTED***-----END PRIVATE KEY-----"],
    [/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g, "-----BEGIN PRIVATE KEY-----***REDACTED***"],
    [/(\bhttps?:\/\/)([^\s/:@]+):([^\s/@]+)@/gi, "$1***REDACTED***@"],
    [/(\bBasic\s+)[A-Za-z0-9+/]{8,}={0,2}(?![A-Za-z0-9+/=])/gi, "$1***REDACTED***"],
    [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1***REDACTED***"],
    [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "eyJ***REDACTED***"],
    [/\b(A(?:KIA|SIA))[0-9A-Z]{16}\b/g, "$1***REDACTED***"],
    [/sk-[A-Za-z0-9_-]{16,}/g, "sk-***REDACTED***"],
    [/AIza[0-9A-Za-z_-]{20,}/g, "AIza***REDACTED***"],
    [/github_pat_[A-Za-z0-9_]{20,}/g, "github_pat_***REDACTED***"],
    [/gh[pousr]_[A-Za-z0-9]{20,}/g, "gh*_***REDACTED***"],
    [/xox[baprs]-[A-Za-z0-9-]{10,}/g, "xox*-***REDACTED***"],
    [/((?:^|[\s"'`,;{(\[&?])(?:[A-Za-z0-9_.-]*?)(?:x-antigravity-csrf-token|x-acm-token|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|session[_-]?token|client[_-]?secret|csrf[_-]?token|private[_-]?key|secret|password|passwd))(["']?\s*[:=]\s*["']?)([^\s"',;})\]&]{4,})/gi, "$1$2***REDACTED***"]
  ];

  ACM.redactText = function (value, cap) {
    let text;
    if (typeof value === "string") text = value;
    else if (value === null || value === undefined) text = "";
    else {
      try { text = JSON.stringify(value); } catch (error) { text = String(value); }
    }
    secretPatterns.forEach(function (entry) { text = text.replace(entry[0], entry[1]); });
    if (Number.isFinite(cap) && text.length > cap) text = text.slice(0, Math.max(0, cap - 1)) + "…";
    return text;
  };

  function scrub(value, depth) {
    const level = depth || 0;
    if (level > 24) return null;
    if (Array.isArray(value)) return value.map(function (item) { return scrub(item, level + 1); });
    if (!ACM.isPlainObject(value)) return value;
    const clean = Object.create(null);
    Object.keys(value).forEach(function (key) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return;
      clean[key] = scrub(value[key], level + 1);
    });
    return clean;
  }

  function redactValue(value, depth) {
    const level = depth || 0;
    if (level > 12) return "[nested value omitted]";
    if (typeof value === "string") return ACM.redactText(value, 4000);
    if (Array.isArray(value)) return value.slice(0, 100).map(function (item) { return redactValue(item, level + 1); });
    if (!ACM.isPlainObject(value)) return value;
    const clean = Object.create(null);
    Object.keys(value).slice(0, 100).forEach(function (key) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return;
      clean[ACM.redactText(key, 120)] = redactValue(value[key], level + 1);
    });
    return clean;
  }

  function safeJson(line) {
    try {
      const parsed = JSON.parse(line);
      if (!ACM.isPlainObject(parsed)) return null;
      return scrub(parsed, 0);
    } catch (error) { return null; }
  }

  function parseLines(text) {
    let value = String(text || "");
    if (value.charCodeAt(0) === 0xFEFF) value = value.slice(1);
    const parts = value.split("\n");
    let warnings = 0;
    const rows = [];
    parts.forEach(function (line) {
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line.trim()) return;
      const parsed = safeJson(line);
      if (parsed) rows.push(parsed);
      else warnings += 1;
    });
    return { rows: rows, warnings: warnings };
  }

  function num(value) {
    if (typeof value === "boolean") return 0;
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function textOf(value, cap) {
    const limit = cap || 4000;
    if (typeof value === "string") return value.slice(0, limit);
    if (Array.isArray(value)) return value.map(function (item) { return textOf(item, limit); }).join("\n").slice(0, limit);
    if (ACM.isPlainObject(value)) {
      const keys = ["text", "content", "message", "output", "input"];
      for (let i = 0; i < keys.length; i += 1) if (Object.prototype.hasOwnProperty.call(value, keys[i])) return textOf(value[keys[i]], limit);
      try { return JSON.stringify(value).slice(0, limit); } catch (error) { return ""; }
    }
    return value === null || value === undefined ? "" : String(value).slice(0, limit);
  }

  function event(source, category, agent, title, summary, timestamp, seq, detail, extra) {
    const date = timestamp ? ACM.parseDate(timestamp) : null;
    const data = extra || {};
    const id = data.event_id ? ACM.redactText(data.event_id, 140) : source + ":" + seq;
    return {
      id: id,
      timestamp: date ? date.toISOString() : null,
      sort_ms: date ? date.getTime() : 0,
      seq: seq,
      source: source,
      category: category,
      agent: agent,
      title: ACM.redactText(title, 120),
      summary: ACM.redactText(summary, 220),
      detail: ACM.redactText(detail, 4000),
      status: ACM.redactText(data.status || "", 40),
      model: ACM.redactText(data.model || "", 100) || null,
      effort: ACM.redactText(data.effort || "", 40) || null,
      duration_ms: data.duration_ms || null,
      tokens: redactValue(data.tokens || null),
      tool_names: redactValue(data.tool_names || []),
      meta: redactValue(data.meta || {})
    };
  }

  function parseAntigravity(rows) {
    const events = [];
    const series = [];
    const totals = { input: 0, cache: 0, output: 0 };
    let last = null;
    let model = null;
    let turns = 0;

    rows.forEach(function (row, index) {
      const type = row.type || "";
      const timestamp = row.created_at || row.timestamp;
      const seq = num(row.step_index) || index + 1;
      if (type === "USER_INPUT") {
        let preview = textOf(row.content);
        preview = preview
          .replace(/<USER_REQUEST>\s*/i, "")
          .replace(/\s*<\/USER_REQUEST>/i, "")
          .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/i, "")
          .trim();
        events.push(event("antigravity", "user", "user", "用户输入", preview, timestamp, seq, preview, {
          event_id: "antigravity:" + (index + 1) + ":user",
          status: row.status
        }));
      } else if (type === "PLANNER_RESPONSE") {
        const hasRowUsage = ["input_tokens", "cache_read_tokens", "output_tokens"].some(function (key) {
          return typeof row[key] === "number" && Number.isFinite(row[key]);
        });
        const rowUsage = { input: num(row.input_tokens), cache_read: num(row.cache_read_tokens), output: num(row.output_tokens) };
        model = row.model || model;
        if (hasRowUsage) {
          turns += 1;
          totals.input += rowUsage.input;
          totals.cache += rowUsage.cache_read;
          totals.output += rowUsage.output;
          last = rowUsage;
          const stepTotal = rowUsage.input + rowUsage.cache_read + rowUsage.output;
          const date = timestamp ? ACM.parseDate(timestamp) : null;
          series.push({
            timestamp: date ? date.toISOString() : (timestamp || null),
            input: rowUsage.input,
            cache_read: rowUsage.cache_read,
            output: rowUsage.output,
            reasoning: 0,
            total: stepTotal,
            cumulative_total: totals.input + totals.cache + totals.output,
            model: model ? ACM.redactText(model, 100) : null
          });
        }
        const calls = Array.isArray(row.tool_calls) ? row.tool_calls.filter(ACM.isPlainObject) : [];
        const names = calls.map(function (call) { return ACM.redactText(call.name || "tool", 80); });
        const content = textOf(row.content);
        const thinking = textOf(row.thinking);
        const detail = [content, thinking ? "思考摘要：\n" + thinking : ""].filter(Boolean).join("\n\n");
        events.push(event("antigravity", "model", "gemini", model || "模型响应", content || (thinking ? thinking.slice(0, 180) : "完成一轮模型响应"), timestamp, seq, detail, {
          event_id: "antigravity:" + (index + 1) + ":model",
          status: row.status,
          model: model,
          tokens: hasRowUsage ? { input: rowUsage.input, cache_read: rowUsage.cache_read, output: rowUsage.output, total: rowUsage.input + rowUsage.cache_read + rowUsage.output } : null,
          tool_names: names
        }));
        calls.forEach(function (call, callIndex) {
          const name = ACM.redactText(call.name || "工具", 80);
          const args = textOf(call.args, 4000);
          events.push(event("antigravity", "tool", "gemini", "调用 " + name, args, timestamp, seq, args, {
            event_id: "antigravity:" + (index + 1) + ":tool:" + callIndex,
            status: row.status,
            model: model,
            tool_names: [name]
          }));
        });
      } else if (type === "GENERIC" || type === "SYSTEM_MESSAGE") {
        const content = textOf(row.content);
        const isModelOut = type === "GENERIC" && String(row.source || "").toUpperCase() === "MODEL";
        events.push(event("antigravity", isModelOut ? "tool" : "model", "system", isModelOut ? "工具返回" : (row.source || type), content, timestamp, seq, content, {
          event_id: "antigravity:" + (index + 1) + ":" + type.toLowerCase(),
          status: row.status,
          model: row.model
        }));
      }
    });

    const denominator = totals.input + totals.cache;
    return {
      available: rows.length > 0,
      turns: turns,
      total_input_tokens: totals.input,
      total_cache_read_tokens: totals.cache,
      total_output_tokens: totals.output,
      total_tokens: totals.input + totals.cache + totals.output,
      cache_hit_ratio: denominator ? totals.cache / denominator : null,
      latest_context_tokens: last ? last.input + last.cache_read : null,
      latest_context_is_estimate: true,
      latest_model: model ? ACM.redactText(model, 100) : null,
      series: series,
      events: events
    };
  }

  function usage(value) {
    const source = ACM.isPlainObject(value) ? value : {};
    return {
      input_tokens: num(source.input_tokens),
      cached_input_tokens: num(source.cached_input_tokens),
      output_tokens: num(source.output_tokens),
      reasoning_output_tokens: num(source.reasoning_output_tokens),
      total_tokens: num(source.total_tokens),
      cache_write_input_tokens: num(source.cache_write_input_tokens)
    };
  }

  function hasUsage(value) {
    if (!ACM.isPlainObject(value)) return false;
    return ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"].some(function (key) {
      return typeof value[key] === "number" && Number.isFinite(value[key]);
    });
  }

  function parseCodex(rows) {
    const events = [];
    const series = [];
    const fallbackSeries = [];
    const seen = new Set();
    const fallback = { input: 0, cached: 0, output: 0, total: 0 };
    let currentTurn = "";
    let model = null;
    let effort = null;
    let totals = {};
    let last = {};
    let hasCumulativeUsage = false;
    let includesReasoning = false;
    let contextWindow = null;
    let rate = null;
    let sampled = null;

    rows.forEach(function (row, index) {
      const payload = ACM.isPlainObject(row.payload) ? row.payload : {};
      const stamp = row.timestamp;
      const seq = index + 1;
      if (row.type === "session_meta") {
        contextWindow = num(payload.context_window) || contextWindow;
        model = payload.model || model;
      }
      if (row.type === "turn_context") {
        currentTurn = payload.turn_id || currentTurn;
        model = payload.model || model;
        effort = payload.effort || effort;
      }
      if (row.type === "event_msg") {
        if (payload.type === "task_started") {
          currentTurn = payload.turn_id || currentTurn;
          contextWindow = num(payload.model_context_window) || contextWindow;
          events.push(event("codex", "codex", "codex", "Codex 开始任务", payload.model || "本地 rollout 事件", stamp, seq, payload.started_at || "", { model: payload.model || model }));
        } else if (payload.type === "token_count") {
          const info = ACM.isPlainObject(payload.info) ? payload.info : {};
          const hasNewTotal = hasUsage(info.total_token_usage);
          const hasNewLast = hasUsage(info.last_token_usage);
          if (hasNewTotal) {
            totals = usage(info.total_token_usage);
            hasCumulativeUsage = true;
          }
          if (hasNewLast) {
            last = usage(info.last_token_usage);
            hasCumulativeUsage = true;
          }
          if (Object.prototype.hasOwnProperty.call(info, "last_usage_includes_reasoning")) {
            includesReasoning = Boolean(info.last_usage_includes_reasoning);
          }
          contextWindow = num(info.model_context_window) || contextWindow;
          const limits = ACM.isPlainObject(payload.rate_limits) ? payload.rate_limits : {};
          if (ACM.isPlainObject(limits.primary)) {
            rate = redactValue({
              used_percent: limits.primary.used_percent,
              window_minutes: limits.primary.window_minutes,
              resets_at: limits.primary.resets_at
            });
            sampled = stamp;
          }
          if (!hasNewLast) return;

          const key = [
            currentTurn,
            totals.total_tokens,
            last.input_tokens,
            last.cached_input_tokens,
            last.output_tokens,
            last.reasoning_output_tokens
          ].join("|");
          if (!seen.has(key)) {
            seen.add(key);
            const cached = Math.min(last.cached_input_tokens, last.input_tokens);
            const output = last.output_tokens;
            const total = last.total_tokens || last.input_tokens + output;
            series.push({
              timestamp: stamp || null,
              input: Math.max(0, last.input_tokens - cached),
              cache_read: cached,
              output: output,
              reasoning: includesReasoning ? 0 : last.reasoning_output_tokens,
              total: total,
              cumulative_total: totals.total_tokens || total,
              turn_id: ACM.redactText(currentTurn, 100)
            });
            events.push(event("codex", "codex", "codex", "Codex token_count", "输入 " + ACM.fmtInt(last.input_tokens) + " · 输出 " + ACM.fmtInt(output), stamp, seq,
              { last_usage: last, total_usage: totals }, {
                model: model,
                tokens: { input: last.input_tokens, cache_read: cached, output: output, reasoning: includesReasoning ? null : last.reasoning_output_tokens, total: total }
              }));
          }
        } else if (payload.type === "task_complete") {
          events.push(event("codex", "codex", "codex", "Codex 完成任务", payload.last_agent_message || "任务结束", stamp, seq,
            payload.last_agent_message || "", { model: model, duration_ms: num(payload.duration_ms) || null, meta: { turn_id: payload.turn_id } }));
        }
      } else if (row.type === "token_usage_record") {
        const usageSource = payload.usage || payload.turn_token_usage || payload.thread_token_usage || row.usage || row.turn_token_usage || row.thread_token_usage;
        const item = usage(usageSource);
        model = payload.model || row.model || model;
        if (!hasUsage(usageSource)) return;
        const cached = Math.min(item.cached_input_tokens, item.input_tokens);
        const stepTotal = item.total_tokens || item.input_tokens + item.output_tokens;
        fallback.input += item.input_tokens;
        fallback.cached += cached;
        fallback.output += item.output_tokens;
        fallback.total += stepTotal;
        fallbackSeries.push({
          timestamp: stamp || null,
          input: Math.max(0, item.input_tokens - cached),
          cache_read: cached,
          output: item.output_tokens,
          reasoning: 0,
          total: stepTotal,
          cumulative_total: fallback.total,
          turn_id: ACM.redactText(payload.turn_id || row.turn_id || "", 100)
        });
      } else if (row.type === "response_item") {
        const kind = payload.type;
        if (kind === "message") {
          const role = payload.role || "assistant";
          const value = textOf(payload.content || payload.message || payload.text);
          if (value) events.push(event("codex", role === "user" ? "user" : "codex", role === "user" ? "user" : "codex", "Codex " + role, value, stamp, seq, value, { model: model }));
        } else if (kind === "custom_tool_call" || kind === "custom_tool_call_output") {
          const name = payload.name || kind;
          const value = textOf(kind === "custom_tool_call" ? payload.input : payload.output);
          events.push(event("codex", "tool", "codex", "工具 " + name, value, stamp, seq, value, { model: model, tool_names: [name], meta: { call_id: payload.call_id } }));
        }
      }
    });

    if (hasCumulativeUsage && !Object.keys(totals).length) totals = last;
    if (!hasCumulativeUsage && fallback.total) {
      totals = { input_tokens: fallback.input, cached_input_tokens: fallback.cached, output_tokens: fallback.output, total_tokens: fallback.total };
      series.push.apply(series, fallbackSeries);
    }
    const input = num(totals.input_tokens);
    const cached = Math.min(num(totals.cached_input_tokens), input);
    const output = num(totals.output_tokens);
    return {
      available: rows.length > 0,
      total_input_tokens: input,
      total_cached_input_tokens: cached,
      total_output_tokens: output,
      total_tokens: num(totals.total_tokens) || input + output,
      cache_hit_ratio: input ? cached / input : null,
      model: model ? ACM.redactText(model, 100) : null,
      effort: effort ? ACM.redactText(effort, 40) : null,
      model_context_window: contextWindow,
      latest_context_tokens: last.input_tokens || null,
      context_used_percent: contextWindow && last.input_tokens ? Math.min(100, last.input_tokens / contextWindow * 100) : null,
      rate_limits: rate,
      rate_limits_sampled_at: sampled,
      last_usage_includes_reasoning: includesReasoning,
      series: series,
      events: events
    };
  }

  function parsePal(text) {
    const source = String(text || "");
    const rows = source.split("\n");
    const events = [];
    let warnings = 0;
    let nonClink = 0;
    let clinkCount = 0;
    const pattern = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3})\s+-\s+([A-Z0-9_]+):\s*(.*)$/;
    rows.forEach(function (line, index) {
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line) return;
      const match = pattern.exec(line);
      if (!match) { warnings += 1; return; }
      const isoLocal = match[1].replace(" ", "T").replace(",", ".");
      const date = ACM.parseDate(isoLocal);
      if (!date) { warnings += 1; return; }
      const eventType = match[2];
      const body = match[3].trim();
      const calledTool = eventType === "TOOL_CALL" && body ? body.split(/\s+/, 1)[0].toLowerCase() : "";
      if (eventType === "TOOL_CALL") {
        if (calledTool === "clink") clinkCount += 1;
        else nonClink += 1;
      }
      events.push(event("pal", "pal", "pal", "PAL · " + eventType, match[3], date.toISOString(), index + 1, match[3], {
        meta: { event: eventType, tool: calledTool || eventType }
      }));
    });
    return {
      available: true,
      activity_count: events.length,
      clink_count: clinkCount,
      non_clink_count: nonClink,
      events: events,
      parse_warnings: warnings
    };
  }

  function parseDeepseek(rows) {
    const events = [];
    const series = [];
    const totals = { input: 0, cache: 0, output: 0, reasoning: 0, total: 0 };
    let latest = null;
    let model = null;
    let contextWindow = 128000;

    rows.forEach(function (row, index) {
      const providerName = String(row.provider || "").trim().toLowerCase();
      const resolved = typeof row.resolved_model === "string" ? row.resolved_model : row.model;
      const modelLower = typeof resolved === "string" ? resolved.trim().toLowerCase() : "";
      if (providerName !== "deepseek" && modelLower.indexOf("deepseek") < 0 && ["ds-flash", "ds-pro", "v4-pro"].indexOf(modelLower) < 0) return;
      model = typeof resolved === "string" ? ACM.redactText(resolved, 100) : model;
      const input = num(row.input_tokens);
      const cached = Math.min(input, num(row.cache_read_tokens));
      const uncached = Math.max(0, input - cached);
      const output = num(row.output_tokens);
      const reasoning = num(row.reasoning_tokens);
      const reportedTotal = num(row.total_tokens);
      const total = reportedTotal || input + output;
      const reasoningInOutput = !reportedTotal || reportedTotal === input + output;
      const chartReasoning = reasoningInOutput ? Math.min(output, reasoning) : reasoning;
      const chartOutput = reasoningInOutput ? Math.max(0, output - chartReasoning) : output;
      const suppliedWindow = num(row.context_window);
      const sampleWindow = suppliedWindow >= 1 && suppliedWindow <= 50000000 ? suppliedWindow : 128000;
      contextWindow = sampleWindow;
      const stamp = row.timestamp || null;
      series.push({
        timestamp: stamp,
        input: uncached,
        cache_read: cached,
        output: chartOutput,
        reasoning: chartReasoning,
        total: total,
        cumulative_total: totals.total + total,
        model: model,
        context_window: contextWindow
      });
      totals.input += input;
      totals.cache += cached;
      totals.output += output;
      totals.reasoning += reasoning;
      totals.total += total;
      latest = { input: input, context_window: contextWindow };
      const detail = {
        input_tokens: input,
        cache_read_tokens: cached,
        uncached_input_tokens: uncached,
        output_tokens: output,
        reasoning_tokens: reasoning,
        total_tokens: total,
        context_window: contextWindow
      };
      events.push(event("deepseek", "deepseek", "deepseek", "DeepSeek provider usage",
        "输入 " + ACM.fmtInt(input) + " · 输出 " + ACM.fmtInt(output), stamp, index + 1, detail, {
          model: model,
          duration_ms: num(row.duration_ms) || null,
          status: row.finish_reason,
          tokens: { input: input, cache_read: cached, output: output, reasoning: reasoning, total: total }
        }));
    });

    const latestTokens = latest ? latest.input : null;
    return {
      available: series.length > 0,
      configured: false,
      model: model,
      configured_models: [],
      context_window: contextWindow,
      latest_context_tokens: latestTokens,
      context_used_percent: latest && contextWindow ? Math.min(100, latestTokens / contextWindow * 100) : null,
      turns: series.length,
      inferred_pal_calls: 0,
      total_input_tokens: totals.input,
      total_cache_read_tokens: totals.cache,
      total_output_tokens: totals.output,
      total_reasoning_tokens: totals.reasoning,
      total_tokens: totals.total,
      cache_hit_ratio: totals.input ? totals.cache / totals.input : null,
      series: series,
      events: events,
      parse_warnings: 0,
      truncated: false,
      balance: {
        status: "unconfigured",
        is_available: false,
        currency: "CNY",
        total_balance: null,
        granted_balance: null,
        topped_up_balance: null,
        balance_infos: [],
        sampled_at: null,
        source: "official_balance_api",
        error: null
      }
    };
  }

  function detect(rows, name) {
    if (/\.log$/i.test(name || "")) return "pal";
    if (/provider_usage(?:\.jsonl)?$/i.test(name || "")) return "deepseek";
    for (let i = 0; i < rows.length && i < 30; i += 1) {
      const row = rows[i];
      const payload = ACM.isPlainObject(row.payload) ? row.payload : {};
      if (String(row.provider || "").toLowerCase() === "deepseek") return "deepseek";
      if (row.type === "USER_INPUT" || row.type === "PLANNER_RESPONSE" || row.type === "GENERIC" || row.type === "SYSTEM_MESSAGE") return "antigravity";
      if (["session_meta", "turn_context", "response_item", "token_usage_record"].indexOf(row.type) >= 0 || (row.type === "event_msg" && payload.type)) return "codex";
    }
    return "codex";
  }

  ACM.parseLocalFile = async function (file) {
    const maxBytes = 20 * 1024 * 1024;
    let text;
    let warnings = 0;
    let tailSliced = false;
    if (file.size > maxBytes) {
      const buffer = await file.slice(file.size - maxBytes).arrayBuffer();
      text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
      const firstLf = text.indexOf("\n");
      text = firstLf >= 0 ? text.slice(firstLf + 1) : "";
      warnings += 1;
      tailSliced = true;
    } else {
      text = await file.text();
    }
    if (/\.log$/i.test(file.name)) {
      const parsed = parsePal(text);
      parsed.parse_warnings += warnings;
      return { kind: "pal", name: file.name, warnings: parsed.parse_warnings, tail_sliced: tailSliced, data: parsed };
    }
    const parsedLines = parseLines(text);
    warnings += parsedLines.warnings;
    const kind = detect(parsedLines.rows, file.name);
    const data = kind === "antigravity" ? parseAntigravity(parsedLines.rows) : kind === "deepseek" ? parseDeepseek(parsedLines.rows) : parseCodex(parsedLines.rows);
    data.parse_warnings = (data.parse_warnings || 0) + warnings;
    data.truncated = tailSliced;
    return { kind: kind, name: file.name, warnings: data.parse_warnings, tail_sliced: tailSliced, data: data };
  };

  ACM.mergeLocalFiles = function (results) {
    const merged = {
      mode: "import",
      generated_at: new Date().toISOString(),
      sessions: { antigravity: [], codex: [] },
      agent_counts: { gemini: 0, pal: 0, codex: 0, deepseek: 0, user: 0, system: 0 },
      gemini: { available: false, events: [], series: [], total_input_tokens: 0, total_cache_read_tokens: 0, total_output_tokens: 0, total_tokens: 0, turns: 0 },
      codex: { available: false, events: [], series: [], total_input_tokens: 0, total_cached_input_tokens: 0, total_output_tokens: 0, total_tokens: 0 },
      deepseek: {
        available: false, configured: false, events: [], series: [], configured_models: [], context_window: 128000,
        latest_context_tokens: null, context_used_percent: null, turns: 0, inferred_pal_calls: 0,
        total_input_tokens: 0, total_cache_read_tokens: 0, total_output_tokens: 0, total_reasoning_tokens: 0,
        total_tokens: 0, cache_hit_ratio: null,
        balance: {
          status: "unconfigured", is_available: false, currency: "CNY", total_balance: null,
          granted_balance: null, topped_up_balance: null, balance_infos: [], sampled_at: null,
          source: "official_balance_api", error: null
        }
      },
      pal: { available: false, events: [], activity_count: 0, clink_count: 0, non_clink_count: 0 },
      timeline: [],
      interventions: [],
      control: {
        gate: "running",
        gate_reason: "",
        available_codex_models: ["gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-reserve"],
        next_codex: { model: "gpt-6-luna", reasoning_effort: "high", sandbox: "workspace-write" },
        budgets: { gemini_context_window: 1000000, codex_call_budget: 100, deepseek_context_window: 128000 }
      },
      active_run: null,
      bridge_runs: [],
      parse_warnings: 0,
      total_events_before_cap: 0,
      import_files: []
    };

    results.forEach(function (result) {
      const data = result.data;
      merged.parse_warnings += result.warnings;
      merged.import_files.push({ name: ACM.redactText(result.name, 160), kind: result.kind, tail_sliced: result.tail_sliced });
      if (result.kind === "antigravity") {
        merged.gemini.available = merged.gemini.available || data.available;
        ["turns", "total_input_tokens", "total_cache_read_tokens", "total_output_tokens", "total_tokens"].forEach(function (key) {
          merged.gemini[key] += num(data[key]);
        });
        merged.gemini.latest_context_tokens = data.latest_context_tokens || merged.gemini.latest_context_tokens;
        const gDenom = merged.gemini.total_input_tokens + merged.gemini.total_cache_read_tokens;
        merged.gemini.cache_hit_ratio = gDenom ? merged.gemini.total_cache_read_tokens / gDenom : null;
        merged.gemini.latest_model = data.latest_model || merged.gemini.latest_model;
        merged.gemini.series = merged.gemini.series.concat(data.series || []);
        let runningGemini = 0;
        merged.gemini.series.forEach(function (pt) {
          runningGemini += num(pt.total);
          pt.cumulative_total = runningGemini;
        });
        merged.gemini.events = merged.gemini.events.concat(data.events || []);
        merged.sessions.antigravity.push({ id: "import-ag-" + merged.sessions.antigravity.length, title: result.name, updated_at: new Date().toISOString(), size_bytes: 0 });
      } else if (result.kind === "codex") {
        const hadPriorCodex = merged.codex.series.length > 0;
        merged.codex.available = merged.codex.available || data.available;
        ["total_input_tokens", "total_cached_input_tokens", "total_output_tokens", "total_tokens"].forEach(function (key) {
          merged.codex[key] = (merged.codex[key] || 0) + num(data[key]);
        });
        merged.codex.model = data.model || merged.codex.model;
        merged.codex.effort = data.effort || merged.codex.effort;
        merged.codex.model_context_window = data.model_context_window || merged.codex.model_context_window;
        if (data.context_used_percent !== null && data.context_used_percent !== undefined) merged.codex.context_used_percent = data.context_used_percent;
        merged.codex.rate_limits = data.rate_limits || merged.codex.rate_limits;
        merged.codex.rate_limits_sampled_at = data.rate_limits_sampled_at || merged.codex.rate_limits_sampled_at;
        merged.codex.cache_hit_ratio = merged.codex.total_input_tokens ? merged.codex.total_cached_input_tokens / merged.codex.total_input_tokens : null;
        merged.codex.series = merged.codex.series.concat(data.series || []);
        if (hadPriorCodex) {
          let runningCodex = 0;
          merged.codex.series.forEach(function (pt) {
            runningCodex += num(pt.total);
            pt.cumulative_total = runningCodex;
          });
        }
        merged.codex.events = merged.codex.events.concat(data.events || []);
        merged.sessions.codex.push({ id: "import-codex-" + merged.sessions.codex.length, filename: result.name, model: data.model || "", effort: data.effort || "", updated_at: new Date().toISOString(), size_bytes: 0 });
      } else if (result.kind === "deepseek") {
        merged.deepseek.available = merged.deepseek.available || data.available;
        ["total_input_tokens", "total_cache_read_tokens", "total_output_tokens", "total_reasoning_tokens", "total_tokens", "turns"].forEach(function (key) {
          merged.deepseek[key] += num(data[key]);
        });
        merged.deepseek.model = data.model || merged.deepseek.model;
        merged.deepseek.context_window = data.context_window || merged.deepseek.context_window;
        if (data.latest_context_tokens !== null && data.latest_context_tokens !== undefined) {
          merged.deepseek.latest_context_tokens = data.latest_context_tokens;
          merged.deepseek.context_used_percent = data.context_used_percent;
        }
        merged.deepseek.series = merged.deepseek.series.concat(data.series || []);
        let runningDeep = 0;
        merged.deepseek.series.forEach(function (pt) {
          runningDeep += num(pt.total);
          pt.cumulative_total = runningDeep;
        });
        merged.deepseek.events = merged.deepseek.events.concat(data.events || []);
        merged.deepseek.cache_hit_ratio = merged.deepseek.total_input_tokens ? merged.deepseek.total_cache_read_tokens / merged.deepseek.total_input_tokens : null;
      } else {
        merged.pal.available = merged.pal.available || data.available;
        merged.pal.activity_count += num(data.activity_count);
        merged.pal.clink_count += num(data.clink_count);
        merged.pal.non_clink_count += num(data.non_clink_count);
        merged.pal.events = merged.pal.events.concat(data.events || []);
      }
    });

    const fullTimeline = merged.gemini.events
      .concat(merged.codex.events, merged.deepseek.events, merged.pal.events)
      .sort(function (a, b) { return a.sort_ms - b.sort_ms || a.seq - b.seq; });

    fullTimeline.forEach(function (ev) {
      const ag = ev.agent || "system";
      merged.agent_counts[ag] = (merged.agent_counts[ag] || 0) + 1;
    });

    merged.total_events_before_cap = fullTimeline.length;
    merged.timeline = fullTimeline.slice(-600);
    return merged;
  };
})(window.ACM);
