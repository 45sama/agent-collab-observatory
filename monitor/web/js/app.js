(function (ACM) {
  "use strict";
  const $ = function (id) { return document.getElementById(id); };
  const allowedCategories = ["user", "model", "thinking", "tool", "codex", "deepseek", "pal", "intervention"];
  const allowedPageSizes = [20, 30, 50, 100];
  const defaultCodexModels = ["gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-terra", "gpt-reserve"];

  function readPref(key, fallback) {
    try {
      const v = window.localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (error) {
      return fallback;
    }
  }

  function savePref(key, value) {
    try { window.localStorage.setItem(key, value); } catch (error) { }
  }

  function readPageSize() {
    const raw = Number(readPref("acm.pageSize", "30"));
    return allowedPageSizes.indexOf(raw) >= 0 ? raw : 30;
  }

  const state = {
    mode: "demo",
    connStatus: "demo",
    snapshot: ACM.cleanObject(ACM.DEMO_SNAPSHOT),
    filter: "all",
    agentFilter: "",
    search: "",
    newestFirst: true,
    page: 1,
    pageSize: readPageSize(),
    totalPages: 1,
    chartMode: "all",
    chartCollapsed: false,
    sidebarCollapsed: false,
    activeTab: "directives",
    theme: "dark",
    activeModel: ["all", "gemini", "codex", "deepseek"].indexOf(readPref("acm.activeModel", "all")) >= 0 ? readPref("acm.activeModel", "all") : "all",
    deckCollapsed: readPref("acm.deckCollapsed", "open") === "collapsed",
    drawerId: null,
    drawerReturnFocus: null,
    queueFilter: "open",
    stopArmed: false,
    gateBusy: false,
    searchTimer: null,
    chartHandle: null,
    lastAgSig: "",
    lastCodexSig: "",
    lastConfigModelSig: "",
    lastQueueSig: "",
    lastDrawerSig: "",
    lastTimelineSig: "",
    lastTooltipSig: ""
  };
  ACM.state.snapshot = state.snapshot;

  function setText(id, value) {
    const node = $(id);
    if (!node) return;
    const text = value === null || value === undefined ? "" : String(value);
    if (node.textContent !== text) node.textContent = text;
  }

  function safeString(value) {
    if (value === null || value === undefined || value === "") return "—";
    if (typeof value === "string") return ACM.redactText(value);
    try { return ACM.redactText(JSON.stringify(value, null, 2), 4000); }
    catch (error) { return ACM.redactText(String(value), 4000); }
  }

  function toast(message, kind) {
    const region = $("toast-region");
    if (!region) return;
    const node = ACM.el("div", { className: "toast " + (kind || "") }, ACM.redactText(message, 220));
    region.appendChild(node);
    window.setTimeout(function () {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, 3400);
  }

  function formatToken(value) {
    return value === null || value === undefined ? "—" : ACM.fmtCompact(value);
  }

  function agentName(value) {
    return ({ user: "用户", gemini: "Gemini", codex: "Codex", deepseek: "DeepSeek", pal: "PAL", system: "系统" })[value] || "代理";
  }

  function categoryName(value) {
    return ({ user: "用户", model: "模型", thinking: "思考", tool: "工具", codex: "Codex", deepseek: "DeepSeek", pal: "PAL", intervention: "指令" })[value] || value;
  }

  function priorityRank(value) {
    return value === "blocker" ? 3 : value === "urgent" ? 2 : 1;
  }

  function priorityName(value) {
    return value === "blocker" ? "阻断" : value === "urgent" ? "紧急" : "常规";
  }

  function targetName(value) {
    return ({ all: "全部", gemini: "Gemini", codex: "Codex", deepseek: "DeepSeek" })[value] || "全部";
  }

  function statusLabel(status) {
    return ({ pending: "待确认", acknowledged: "已确认", applied: "已应用", dismissed: "已忽略" })[status] || status;
  }

  function updateClockLabel(snapshot) {
    const snap = snapshot || state.snapshot || {};
    if (state.mode === "live") {
      setText("clock-label", snap.generated_at ? "更新于 " + ACM.fmtTime(snap.generated_at) : "等待同步");
    } else if (state.mode === "import") {
      setText("clock-label", snap.generated_at ? "导入于 " + ACM.fmtTime(snap.generated_at) : "离线导入");
    } else {
      setText("clock-label", "本地快照");
    }
  }

  function applyTheme(nextTheme) {
    state.theme = nextTheme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    const btn = $("theme-toggle");
    if (btn) {
      btn.title = state.theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
      btn.setAttribute("aria-label", btn.title);
    }
    savePref("acm.theme", state.theme);
    if (!state.chartCollapsed) {
      if (state.chartHandle && typeof state.chartHandle.redraw === "function") {
        window.requestAnimationFrame(function () { state.chartHandle.redraw(); });
      } else {
        renderChart(state.snapshot);
      }
    }
  }

  function applySidebar(collapsed) {
    state.sidebarCollapsed = Boolean(collapsed);
    const grid = $("layout-grid");
    const btn = $("toggle-sidebar");
    if (grid) grid.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
    if (btn) {
      btn.classList.toggle("active", !state.sidebarCollapsed);
      btn.setAttribute("aria-expanded", String(!state.sidebarCollapsed));
    }
    savePref("acm.sidebar", state.sidebarCollapsed ? "collapsed" : "open");
    if (!state.chartCollapsed) {
      window.requestAnimationFrame(function () { renderChart(state.snapshot); });
    }
  }

  function applyChartCollapsed(collapsed) {
    state.chartCollapsed = Boolean(collapsed);
    const panel = $("analytics-panel");
    const body = $("analytics-body");
    const btn = $("toggle-chart");
    if (panel) panel.classList.toggle("collapsed", state.chartCollapsed);
    if (body) body.classList.toggle("hidden", state.chartCollapsed);
    if (btn) {
      btn.textContent = state.chartCollapsed ? "展开" : "收起";
      btn.setAttribute("aria-expanded", String(!state.chartCollapsed));
    }
    savePref("acm.chart", state.chartCollapsed ? "collapsed" : "open");
    if (!state.chartCollapsed) {
      window.requestAnimationFrame(function () { renderChart(state.snapshot); });
    }
  }

  function applyDeckState() {
    const deck = $("model-deck");
    const toggle = $("toggle-deck");
    if (!deck || !toggle) return;
    deck.classList.toggle("collapsed", state.deckCollapsed);
    toggle.textContent = state.deckCollapsed ? "展开" : "收起";
    toggle.setAttribute("aria-expanded", String(!state.deckCollapsed));
    document.querySelectorAll(".deck-tab[data-model-tab]").forEach(function (tab) {
      const active = tab.dataset.modelTab === state.activeModel;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    $("deck-view-all").classList.toggle("hidden", state.activeModel !== "all");
    $("deck-view-focus").classList.toggle("hidden", state.activeModel === "all");
    savePref("acm.activeModel", state.activeModel);
    savePref("acm.deckCollapsed", state.deckCollapsed ? "collapsed" : "open");
  }

  function selectModel(model) {
    state.activeModel = ["all", "gemini", "codex", "deepseek"].indexOf(model) >= 0 ? model : "all";
    state.deckCollapsed = false;
    applyDeckState();
    renderModelDeck(state.snapshot);
  }

  function switchTab(tab) {
    state.activeTab = tab === "settings" ? "settings" : "directives";
    const isDirectives = state.activeTab === "directives";
    $("tab-directives").classList.toggle("active", isDirectives);
    $("tab-directives").setAttribute("aria-selected", String(isDirectives));
    $("tab-settings").classList.toggle("active", !isDirectives);
    $("tab-settings").setAttribute("aria-selected", String(!isDirectives));
    $("panel-directives").classList.toggle("hidden", !isDirectives);
    $("panel-settings").classList.toggle("hidden", isDirectives);
  }

  function setMeter(id, pct, baseClass) {
    const node = $(id);
    if (!node) return;
    if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) {
      node.value = 0;
      node.className = "kpi-meter meter-empty";
      return;
    }
    const clamped = Math.max(0, Math.min(100, Number(pct)));
    node.value = clamped;
    const tone = clamped >= 90 ? "meter-rose" : clamped >= 75 ? "meter-amber" : baseClass;
    node.className = "kpi-meter " + tone;
  }

  function updateModeBanner() {
    const banner = $("source-banner");
    const message = $("source-message");
    const unlock = $("unlock-button");
    const exitImport = $("exit-import-button");
    banner.classList.remove("import", "warn", "hidden");

    if (state.mode === "live") {
      const label = state.connStatus === "polling"
        ? "本地轮询"
        : state.connStatus === "reconnecting"
          ? "重连中"
          : ACM.api.live
            ? "本地实时"
            : "连接中";
      setText("mode-label", label);
      $("connection-dot").className = "live-indicator " + (state.connStatus === "reconnecting" ? "" : (ACM.api.live || state.connStatus === "polling" ? "connected" : ""));
      unlock.classList.add("hidden");
      exitImport.classList.add("hidden");
      if (state.connStatus === "reconnecting") {
        banner.classList.add("warn");
        message.textContent = "本地实时连接暂时中断，正在自动重连…";
      } else {
        banner.classList.add("hidden");
      }
    } else if (state.mode === "import") {
      banner.classList.add("import");
      const count = (state.snapshot.import_files || []).length;
      message.textContent = "离线导入视图 · 已解析 " + count + " 个本地文件（仅当前页面可见）。";
      unlock.classList.add("hidden");
      exitImport.classList.remove("hidden");
      setText("mode-label", "本地导入");
      $("connection-dot").className = "live-indicator connected";
    } else {
      const isFile = window.location.protocol === "file:";
      if (state.connStatus === "locked" && !isFile) {
        banner.classList.add("warn");
        message.textContent = "未连接本机服务（演示模式） · 请通过启动器引导链接打开，或手动输入会话令牌。";
      } else {
        message.textContent = isFile
          ? "演示模式 · 可直接拖入或点击右上角“导入”查看本地 JSONL / LOG 日志。"
          : "演示模式 · 示例遥测不代表实时额度，可点击右侧输入会话令牌连接本机服务。";
      }
      unlock.classList.toggle("hidden", isFile);
      exitImport.classList.add("hidden");
      setText("mode-label", "演示数据");
      $("connection-dot").className = "live-indicator";
    }
    updateClockLabel(state.snapshot);
  }

  function addOption(select, value, label, selected, fullTitle) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    if (fullTitle) option.dataset.fullTitle = fullTitle;
    option.selected = selected;
    select.appendChild(option);
  }

  function cleanSessionTitle(raw, fallback) {
    let text = ACM.redactText(raw || "", 160);
    text = text
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*/i, "")
      .replace(/<ADDITIONAL_METADATA>[\s\S]*/i, "")
      .replace(/<\/?[A-Z0-9_]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text || fallback;
  }

  function syncSelectTooltip(select) {
    if (!select) return;
    const opt = select.options && select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;
    select.title = opt ? (opt.dataset.fullTitle || opt.textContent) : "";
  }

  function truncateVisual(text, maxUnits) {
    let units = 0;
    let out = "";
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      const w = code > 0x2E7F ? 2 : 1;
      if (units + w > maxUnits) return out.trimEnd() + "…";
      out += text[i];
      units += w;
    }
    return text;
  }

  function renderSelectors(snapshot) {
    const ag = $("ag-session");
    const codex = $("codex-session");
    const selected = snapshot.selected || {};
    const agSessions = (snapshot.sessions && snapshot.sessions.antigravity) || [];
    const codexSessions = (snapshot.sessions && snapshot.sessions.codex) || [];

    const agSig = state.mode + "|" + (selected.ag || "") + "|" + agSessions.map(function (s) {
      return (s.id || "") + ":" + (s.title || "");
    }).join("||");

    if (document.activeElement !== ag && agSig !== state.lastAgSig) {
      state.lastAgSig = agSig;
      ACM.clear(ag);
      if (!agSessions.length) addOption(ag, "", state.mode === "demo" ? "演示会话" : "无可用会话", true);
      agSessions.forEach(function (item, index) {
        const full = cleanSessionTitle(item.title || item.id, "Antigravity 会话");
        addOption(ag, item.id || "", truncateVisual(full, 25), (selected.ag || "") === item.id || (!selected.ag && index === 0), full);
      });
      syncSelectTooltip(ag);
    }

    const codexSig = state.mode + "|" + (selected.codex || "") + "|" + codexSessions.map(function (s) {
      return (s.id || "") + ":" + (s.model || "") + ":" + (s.cwd_name || s.filename || "");
    }).join("||");

    if (document.activeElement !== codex && codexSig !== state.lastCodexSig) {
      state.lastCodexSig = codexSig;
      ACM.clear(codex);
      if (!codexSessions.length) addOption(codex, "", state.mode === "demo" ? "演示会话" : "无可用会话", true);
      codexSessions.forEach(function (item, index) {
        const full = cleanSessionTitle((item.model ? ACM.modelName(item.model) + " · " : "") + (item.cwd_name || item.filename || item.id), "Codex 会话");
        addOption(codex, item.id || "", truncateVisual(full, 21), (selected.codex || "") === item.id || (!selected.codex && index === 0), full);
      });
      syncSelectTooltip(codex);
    }

    ag.disabled = state.mode === "demo" || state.mode === "import" || !agSessions.length;
    codex.disabled = state.mode === "demo" || state.mode === "import" || !codexSessions.length;
  }

  function percentValue(value) {
    if (value === null || value === undefined || typeof value === "boolean") return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, number) : null;
  }

  function formatBalance(balance, field) {
    const value = balance && balance[field || "total_balance"];
    if (value === null || value === undefined || typeof value === "boolean" || !Number.isFinite(Number(value))) return "余额 —";
    const numVal = Number(value);
    const sign = numVal < 0 ? "-" : "";
    const amount = Math.abs(numVal).toFixed(2);
    const currency = balance.currency === "USD" ? "USD " : (balance.currency === "CNY" || !balance.currency) ? "¥" : balance.currency + " ";
    return sign + currency + amount;
  }

  function balanceStatus(balance) {
    const status = balance && balance.status;
    return ({ ok: balance && balance.is_available ? "可用" : "不可用", loading: "采样中", unconfigured: "未配置", unsupported_host: "地址受限", error: "暂不可用" })[status] || "暂无余额";
  }

  function renderModelDeck(snapshot) {
    const gemini = snapshot.gemini || {};
    const codex = snapshot.codex || {};
    const deep = snapshot.deepseek || {};
    const budgets = (snapshot.control && snapshot.control.budgets) || {};
    const rate = codex.rate_limits || {};
    const balance = deep.balance || {};
    const geminiWindow = Number(gemini.context_window || budgets.gemini_context_window || 0);
    const codexWindow = Number(codex.model_context_window || 0);
    const deepWindow = Number(deep.context_window || budgets.deepseek_context_window || 128000);

    const geminiContext = percentValue(gemini.latest_context_tokens);
    const codexContext = percentValue(codex.context_used_percent);
    const deepContext = percentValue(deep.context_used_percent);
    const geminiPct = geminiContext !== null && geminiWindow > 0 ? geminiContext / geminiWindow * 100 : percentValue(gemini.context_used_percent);
    const codexPct = codexContext;
    const deepPct = deepContext;
    const quota = percentValue(rate.used_percent);
    const quotaShort = quota === null ? "—" : ACM.fmtPct(Math.min(100, quota), 0);
    const quotaLabel = quota === null ? "额度 —" : "额度 " + quotaShort;
    const balanceGlance = balance.status === "ok" ? formatBalance(balance) : balanceStatus(balance);

    setText("deck-glance-all", "3 模型对比");
    setText("deck-glance-gemini", "ctx " + (geminiPct === null ? "—" : ACM.fmtPct(geminiPct, 0)));
    setText("deck-glance-codex", "ctx " + (codexPct === null ? "—" : ACM.fmtPct(codexPct, 0)) + " · " + quotaLabel);
    setText("deck-glance-deepseek", balanceGlance + " · ctx " + (deepPct === null ? "—" : ACM.fmtPct(deepPct, 0)));

    setText("all-gemini-context", geminiPct === null ? "—" : ACM.fmtPct(geminiPct, 1));
    setText("all-gemini-window", geminiWindow > 0 ? ACM.fmtCompact(geminiWindow) + " 窗口" : "窗口未知");
    setText("all-gemini-quota", "服务方管理");
    setMeter("meter-all-gemini", geminiPct, "meter-sky");

    setText("all-codex-context", codexPct === null ? "—" : ACM.fmtPct(codexPct, 1));
    setText("all-codex-window", codexWindow > 0 ? ACM.fmtCompact(codexWindow) + " 窗口" : "窗口未知");
    setText("all-codex-quota", quota === null ? "—" : quotaShort + " 已用");
    setMeter("meter-all-codex", codexPct, "meter-green");

    setText("all-deepseek-context", deepPct === null ? "—" : ACM.fmtPct(deepPct, 1));
    setText("all-deepseek-window", ACM.fmtCompact(deepWindow) + " 窗口");
    setText("all-deepseek-balance", balanceGlance);
    setMeter("meter-all-deepseek", deepPct, "meter-violet");

    const modelLabels = { gemini: "Gemini", codex: "Codex", deepseek: "DeepSeek" };
    const dotClasses = { gemini: "sky-dot", codex: "green-dot", deepseek: "violet-dot" };
    const focus = state.activeModel;
    const focusModel = focus === "all" ? "gemini" : focus;
    const focusData = focusModel === "gemini" ? gemini : focusModel === "codex" ? codex : deep;
    const focusWindow = focusModel === "gemini" ? geminiWindow : focusModel === "codex" ? codexWindow : deepWindow;
    const contextPct = focusModel === "gemini" ? geminiPct : focusModel === "codex" ? codexPct : deepPct;
    const contextTokens = focusData.latest_context_tokens;
    const color = focusModel === "gemini" ? "meter-sky" : focusModel === "codex" ? "meter-green" : "meter-violet";

    const focusDot = $("focus-model-dot");
    if (focusDot) focusDot.className = "agent-dot " + (dotClasses[focusModel] || "sky-dot");

    const focusModelName = focusModel === "gemini"
      ? (gemini.latest_model ? ACM.modelName(gemini.latest_model) : "Antigravity")
      : focusModel === "codex"
        ? ((codex.model ? ACM.modelName(codex.model) : "Codex CLI") + (codex.effort ? " · " + String(codex.effort).toUpperCase() : ""))
        : (deep.model ? ACM.modelName(deep.model) : "DeepSeek API");

    setText("focus-model-heading", modelLabels[focusModel]);
    setText("focus-model-tag", state.mode === "demo" ? "演示 · " + focusModelName : focusModelName);
    setText("focus-context-value", contextPct === null ? "—" : ACM.fmtPct(contextPct, 1));
    setMeter("meter-focus-context", contextPct, color);
    setText("focus-context-window", focusWindow > 0 ? ACM.fmtCompact(focusWindow) + " tokens 窗口" : "窗口未知");
    setText("focus-context-source", focusModel === "gemini" ? "最新轮估算" : focusModel === "codex" ? "rollout 实测" : "provider usage");

    if (contextPct === null) {
      setText("focus-context-note", focusModel === "deepseek" && deep.inferred_pal_calls
        ? "本会话检测到 " + ACM.fmtInt(deep.inferred_pal_calls) + " 次 PAL 调用（重启 PAL 后记录精确上下文）。"
        : "暂无上下文采样记录。");
    } else if (focusModel === "gemini") {
      setText("focus-context-note", formatToken(contextTokens) + " tokens · 最新轮输入 + 缓存估算。");
    } else if (focusModel === "codex") {
      setText("focus-context-note", formatToken(contextTokens) + " tokens · 来自本地 rollout。");
    } else {
      setText("focus-context-note", formatToken(contextTokens) + " tokens · 缓存命中已包含在输入中。");
    }

    const breakdown = $("focus-quota-breakdown");
    const quotaMeter = $("meter-focus-quota");
    const quotaMeterWrap = $("meter-focus-quota-wrap");
    ACM.clear(breakdown);
    $("refresh-focus-balance").classList.toggle("hidden", focusModel !== "deepseek" || state.mode !== "live");
    if (quotaMeter) quotaMeter.classList.toggle("hidden", focusModel !== "codex");
    if (quotaMeterWrap) quotaMeterWrap.classList.toggle("is-hidden", focusModel !== "codex");

    if (focusModel === "gemini") {
      setText("focus-quota-state", "服务方管理");
      setText("focus-quota-value", "无本地接口");
      setText("focus-quota-note", "本地日志无法读取 Gemini 账户剩余额度，仅展示上下文估算与会话用量。");
    } else if (focusModel === "codex") {
      setText("focus-quota-state", rate.resets_at ? "rollout 采样" : "等待采样");
      setText("focus-quota-value", quota === null ? "暂无采样" : ACM.fmtPct(Math.min(100, quota), 0) + " 已用");
      setMeter("meter-focus-quota", quota, "meter-green");
      if (rate.window_minutes) {
        const duration = rate.window_minutes >= 1440 ? Math.round(rate.window_minutes / 1440) + " 天窗口" : ACM.fmtInt(rate.window_minutes) + " 分钟窗口";
        breakdown.appendChild(ACM.el("span", {}, duration, ACM.el("b", {}, rate.resets_at ? ACM.fmtCountdown(rate.resets_at) : "重置时间未知")));
      }
      if (codex.rate_limits_sampled_at) {
        breakdown.appendChild(ACM.el("span", {}, "采样时间", ACM.el("b", {}, ACM.fmtTime(codex.rate_limits_sampled_at, true))));
      }
      setText("focus-quota-note", "使用率与重置时间来自本地 rollout 的 rate_limits 快照。");
    } else {
      setText("focus-quota-state", balanceStatus(balance));
      setText("focus-quota-value", balance.status === "ok" ? formatBalance(balance) : balanceStatus(balance));
      if (balance.status === "ok") {
        breakdown.appendChild(ACM.el("span", {}, "充值余额", ACM.el("b", {}, formatBalance(balance, "topped_up_balance"))));
        breakdown.appendChild(ACM.el("span", {}, "赠金余额", ACM.el("b", {}, formatBalance(balance, "granted_balance"))));
        breakdown.appendChild(ACM.el("span", {}, "采样时间", ACM.el("b", {}, balance.sampled_at ? ACM.fmtTime(balance.sampled_at, true) : "—")));
      }
      const errMsg = balance.error === "http_401"
        ? "DeepSeek API Key 无效或已过期，请检查 PAL 的 .env 配置。"
        : balance.error === "http_429"
          ? "DeepSeek 余额接口触发限流，请稍后再试。"
          : "官方余额暂不可用，稍后可点击刷新重试。";
      setText("focus-quota-note",
        balance.status === "unsupported_host"
          ? "仅允许连接 api.deepseek.com 官方余额接口。"
          : balance.status === "unconfigured"
            ? "未检测到 DeepSeek 官方 API 配置。"
            : balance.status === "loading"
              ? "正在读取官方账户余额…"
              : balance.status === "ok"
                ? (balance.is_available ? "账户可用 · 官方余额接口实测" : "官方接口报告账户暂不可用")
                : errMsg);
    }

    const usageInput = focusModel === "gemini" ? gemini.total_input_tokens : focusModel === "codex" ? codex.total_input_tokens : deep.total_input_tokens;
    const usageCache = focusModel === "gemini" ? gemini.total_cache_read_tokens : focusModel === "codex" ? codex.total_cached_input_tokens : deep.total_cache_read_tokens;
    const usageOutput = focusData.total_output_tokens;
    const usageReasoning = focusData.total_reasoning_tokens;
    const usageTotal = focusData.total_tokens;
    const cacheRatio = focusData.cache_hit_ratio;
    const turns = focusModel === "gemini" ? gemini.turns : focusModel === "codex" ? (codex.series || []).length : deep.turns;

    setText("focus-usage-turns", ACM.fmtInt(Number(turns) || 0) + " 次采样");
    setText("focus-usage-hero", usageTotal === null || usageTotal === undefined ? "—" : formatToken(usageTotal));
    setText("focus-usage-input", formatToken(usageInput));
    setText("focus-usage-cache", formatToken(usageCache) + (typeof cacheRatio === "number" && Number.isFinite(cacheRatio) ? " (" + ACM.fmtPct(cacheRatio * 100, 1) + ")" : ""));
    setText("focus-usage-output", formatToken(usageOutput));
    setText("focus-usage-reasoning", usageReasoning === null || usageReasoning === undefined ? "—" : formatToken(usageReasoning));
    setText("focus-usage-note", focusModel === "deepseek" ? "DeepSeek 输入已含缓存命中；仅统计本地 provider_usage.jsonl。" : "显示当前选中会话的累计总令牌。");

    $("refresh-deepseek-balance").classList.toggle("hidden", state.mode !== "live" || (!state.deckCollapsed && state.activeModel !== "all"));
    applyDeckState();

    const timeline = snapshot.timeline || [];
    const counts = ACM.isPlainObject(snapshot.agent_counts) ? snapshot.agent_counts : null;
    const countFor = function (agent) {
      if (counts && typeof counts[agent] === "number" && Number.isFinite(counts[agent])) return counts[agent];
      return timeline.filter(function (item) { return item.agent === agent; }).length;
    };
    const total = Number(snapshot.total_events_before_cap || timeline.length) || 0;
    setText("flow-gemini-count", ACM.fmtInt(countFor("gemini")));
    setText("flow-pal-count", ACM.fmtInt(countFor("pal")));
    setText("flow-codex-count", ACM.fmtInt(countFor("codex")));
    setText("flow-deep-count", ACM.fmtInt(countFor("deepseek")));
    setText("topology-caption", total ? "共 " + ACM.fmtInt(total) + " 条事件 · 点击节点筛选" : "等待本地会话事件");

    const warnings = Number(snapshot.parse_warnings) || 0;
    $("warning-button").classList.toggle("hidden", warnings <= 0);
    setText("warning-count", warnings);
    setText("event-count", ACM.fmtInt(total));
  }

  function chartPoints(snapshot) {
    const points = [];
    if (state.chartMode === "all" || state.chartMode === "gemini") {
      const geminiSeries = snapshot.gemini && Array.isArray(snapshot.gemini.series) ? snapshot.gemini.series : null;
      if (geminiSeries && geminiSeries.length) {
        geminiSeries.forEach(function (point) {
          points.push(Object.assign({}, point, { source: "gemini" }));
        });
      } else {
        (snapshot.timeline || []).forEach(function (item) {
          if (item.agent !== "gemini" || !item.tokens) return;
          points.push({
            timestamp: item.timestamp,
            input: Number(item.tokens.input) || 0,
            cache_read: Number(item.tokens.cache_read) || 0,
            output: Number(item.tokens.output) || 0,
            reasoning: Number(item.tokens.reasoning) || 0,
            total: Number(item.tokens.total) || 0,
            source: "gemini"
          });
        });
      }
    }
    if (state.chartMode === "all" || state.chartMode === "codex") {
      ((snapshot.codex && snapshot.codex.series) || []).forEach(function (point) {
        points.push(Object.assign({}, point, { source: "codex" }));
      });
    }
    if (state.chartMode === "all" || state.chartMode === "deepseek") {
      ((snapshot.deepseek && snapshot.deepseek.series) || []).forEach(function (point) {
        points.push(Object.assign({}, point, { source: "deepseek" }));
      });
    }

    points.forEach(function (pt, idx) {
      const d = ACM.parseDate(pt.timestamp);
      pt._sortMs = d ? d.getTime() : 0;
      pt._order = idx;
    });
    points.sort(function (a, b) {
      return a._sortMs - b._sortMs || a._order - b._order;
    });

    const running = { gemini: 0, codex: 0, deepseek: 0 };
    points.forEach(function (point) {
      if (point.source === "gemini") {
        if (point.cumulative_total !== undefined && Number.isFinite(Number(point.cumulative_total))) {
          running.gemini = Math.max(running.gemini, Number(point.cumulative_total));
        } else {
          running.gemini += (Number(point.input) || 0) + (Number(point.cache_read) || 0) + (Number(point.output) || 0) + (Number(point.reasoning) || 0);
        }
      } else if (point.source === "codex") {
        running.codex = Math.max(running.codex, Number(point.cumulative_total === undefined ? point.total : point.cumulative_total) || 0);
      } else {
        running.deepseek = Math.max(running.deepseek, Number(point.cumulative_total === undefined ? point.total : point.cumulative_total) || 0);
      }
      point.cumulative_total = running.gemini + running.codex + running.deepseek;
    });
    return points.slice(-24);
  }

  function buildTooltipContent(tip, point) {
    const label = point.source === "gemini" ? "Gemini" : point.source === "deepseek" ? "DeepSeek" : "Codex";
    const dotClass = point.source === "gemini" ? "sky-dot" : point.source === "deepseek" ? "violet-dot" : "green-dot";
    const uncachedIn = Number(point.input) || 0;
    const cachedIn = Number(point.cache_read) || 0;
    const totalIn = uncachedIn + cachedIn;
    const out = Number(point.output) || 0;
    const reasoning = Number(point.reasoning) || 0;
    const cumulative = Number(point.cumulative_total === undefined ? point.total : point.cumulative_total) || 0;
    const sig = [point.source, point.timestamp, totalIn, cachedIn, out, reasoning, cumulative].join("|");
    if (sig === state.lastTooltipSig && tip.firstChild) return;
    state.lastTooltipSig = sig;

    ACM.clear(tip);
    const head = ACM.el("div", { className: "tooltip-head" },
      ACM.el("span", { className: "tooltip-brand" },
        ACM.el("i", { className: "agent-dot " + dotClass, "aria-hidden": "true" }),
        label
      ),
      ACM.el("span", { className: "tooltip-time mono" }, ACM.fmtTime(point.timestamp))
    );
    const grid = ACM.el("div", { className: "tooltip-grid" },
      ACM.el("span", { className: "tooltip-cell" }, "输入", ACM.el("b", {}, ACM.fmtCompact(totalIn))),
      ACM.el("span", { className: "tooltip-cell" }, "缓存", ACM.el("b", {}, ACM.fmtCompact(cachedIn))),
      ACM.el("span", { className: "tooltip-cell" }, "输出", ACM.el("b", {}, ACM.fmtCompact(out))),
      ACM.el("span", { className: "tooltip-cell" }, "推理", ACM.el("b", {}, ACM.fmtCompact(reasoning))),
      ACM.el("div", { className: "tooltip-foot" },
        ACM.el("span", {}, "累计总额"),
        ACM.el("strong", {}, ACM.fmtCompact(cumulative))
      )
    );
    tip.append(head, grid);
  }

  function renderChart(snapshot) {
    if (state.chartCollapsed) return;
    const points = chartPoints(snapshot);
    const tip = $("chart-tooltip");
    const empty = $("chart-empty");
    empty.classList.toggle("hidden", points.length > 0);
    if (!points.length) tip.classList.add("hidden");

    state.chartHandle = ACM.renderTokenChart($("token-chart"), points, {
      onHover: function (point, meta) {
        if (!point) {
          tip.classList.add("hidden");
          return;
        }
        buildTooltipContent(tip, point);
        tip.classList.remove("hidden", "align-left", "align-center", "align-right");
        if (meta && Number.isFinite(meta.barCenterX) && Number.isFinite(meta.width) && meta.width > 0) {
          const ratio = meta.barCenterX / meta.width;
          tip.classList.add(ratio < 0.36 ? "align-left" : ratio > 0.64 ? "align-right" : "align-center");
        } else {
          tip.classList.add("align-left");
        }
      }
    });
  }

  function categoryOf(item) {
    return allowedCategories.indexOf(item.category) >= 0 ? item.category : "model";
  }

  function renderPipelineSelection() {
    document.querySelectorAll(".pipe-node[data-agent-filter]").forEach(function (btn) {
      btn.classList.toggle("active", Boolean(state.agentFilter && btn.dataset.agentFilter === state.agentFilter));
    });
    const pill = $("agent-filter-pill");
    if (pill) {
      pill.classList.remove("tone-gemini", "tone-pal", "tone-codex", "tone-deepseek");
      pill.classList.toggle("hidden", !state.agentFilter);
      if (state.agentFilter) {
        pill.classList.add("tone-" + state.agentFilter);
        pill.textContent = "代理：" + agentName(state.agentFilter) + " ×";
      }
    }
  }

  function scrollTimelineTop() {
    const host = $("timeline-list");
    if (host) host.scrollTop = 0;
  }

  function goToPage(nextPage) {
    const parsed = Math.floor(Number(nextPage));
    const target = Number.isFinite(parsed) ? Math.max(1, Math.min(state.totalPages, parsed)) : state.page;
    state.page = target;
    renderTimeline(state.snapshot);
    scrollTimelineTop();
  }

  function renderTimeline(snapshot) {
    renderPipelineSelection();
    const host = $("timeline-list");
    const all = Array.isArray(snapshot.timeline) ? snapshot.timeline.slice() : [];
    const needle = state.search.toLowerCase();
    const items = all.filter(function (item) {
      if (state.filter !== "all" && categoryOf(item) !== state.filter) return false;
      if (state.agentFilter && item.agent !== state.agentFilter) return false;
      if (!needle) return true;
      const haystack = [item.title, item.summary, item.detail, item.agent, item.model].join(" ").toLowerCase();
      return haystack.indexOf(needle) >= 0;
    });

    items.sort(function (a, b) {
      const delta = ((Number(a.sort_ms) || 0) - (Number(b.sort_ms) || 0)) || ((Number(a.seq) || 0) - (Number(b.seq) || 0));
      return state.newestFirst ? -delta : delta;
    });

    const totalItems = items.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / state.pageSize));
    state.totalPages = totalPages;
    state.page = Math.max(1, Math.min(totalPages, state.page));
    const startIdx = (state.page - 1) * state.pageSize;
    const pageItems = items.slice(startIdx, startIdx + state.pageSize);

    const timelineSig = [
      state.filter,
      state.agentFilter,
      needle,
      state.newestFirst ? "1" : "0",
      state.page,
      state.pageSize,
      totalItems,
      all.length
    ].join("|") + "||" + pageItems.map(function (it) {
      return [it.id, it.status, it.title, it.summary, it.duration_ms].join(":");
    }).join("|");

    if (timelineSig !== state.lastTimelineSig) {
      state.lastTimelineSig = timelineSig;
      ACM.clear(host);
      if (!pageItems.length) {
        host.appendChild(ACM.el("div", { className: "timeline-empty" },
          all.length ? "没有匹配的事件，可点击左下角“重置筛选”。" : "当前没有可显示的事件。可拖入本地 JSONL / LOG 文件查看。"));
      }
      pageItems.forEach(function (item) {
        const category = categoryOf(item);
        let displayTitle = item.model && item.title === item.model ? ACM.modelName(item.model) : (item.title || "未命名事件");
        if (/^指令\s*·\s*(all|gemini|codex|deepseek)$/i.test(displayTitle)) {
          displayTitle = "指令 · " + targetName(displayTitle.split("·")[1].trim().toLowerCase());
        }
        const row = ACM.el("article", {
          className: "timeline-row event-" + category,
          tabIndex: 0,
          role: "button",
          "aria-label": ACM.redactText(displayTitle, 120)
        });
        const rail = ACM.el("span", { className: "timeline-rail", "aria-hidden": "true" }, ACM.el("i", { className: "timeline-dot" }));
        const titleline = ACM.el("div", { className: "timeline-titleline" },
          ACM.el("span", { className: "timeline-title" }, ACM.redactText(displayTitle, 120)),
          ACM.el("span", { className: "timeline-agent" }, agentName(item.agent))
        );
        const main = ACM.el("div", { className: "timeline-main" },
          titleline,
          ACM.el("div", { className: "timeline-summary" }, ACM.redactText(item.summary || "", 220))
        );
        const badges = [];
        if (item.model && displayTitle !== ACM.modelName(item.model)) badges.push(ACM.el("span", { className: "tiny-badge" }, ACM.modelName(item.model)));
        if (item.effort) badges.push(ACM.el("span", { className: "tiny-badge" }, String(item.effort).toUpperCase()));
        if (item.duration_ms) badges.push(ACM.el("span", { className: "tiny-badge" }, ACM.fmtDuration(item.duration_ms)));
        if (item.status && item.status !== "DONE") badges.push(ACM.el("span", { className: "tiny-badge" }, ACM.redactText(statusLabel(item.status), 30)));
        if (badges.length) main.appendChild(ACM.el("div", { className: "timeline-badges" }, badges));
        const time = ACM.el("time", { className: "timeline-time", dateTime: item.timestamp || "" }, ACM.fmtTime(item.timestamp));
        const open = function () { openDrawer(item.id, row); };
        row.addEventListener("click", open);
        row.addEventListener("keydown", function (event) {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            open();
          }
        });
        row.append(rail, main, time);
        host.appendChild(row);
      });
    }

    const rangeText = totalItems
      ? "第 " + (startIdx + 1) + "–" + (startIdx + pageItems.length) + " 条 / 共 " + totalItems + " 条"
      : "共 0 条匹配事件";
    setText("timeline-summary", rangeText + (snapshot.total_events_before_cap > all.length ? "（保留最新 " + all.length + " 条）" : ""));
    setText("page-total", totalPages);
    const jump = $("page-jump");
    if (jump) {
      jump.max = String(totalPages);
      if (document.activeElement !== jump) jump.value = String(state.page);
    }
    const sizeSelect = $("page-size");
    if (sizeSelect && document.activeElement !== sizeSelect) sizeSelect.value = String(state.pageSize);
    $("page-first").disabled = state.page <= 1;
    $("page-prev").disabled = state.page <= 1;
    $("page-next").disabled = state.page >= totalPages;
    $("page-last").disabled = state.page >= totalPages;

    if (state.drawerId) {
      const current = all.find(function (item) { return item.id === state.drawerId; });
      if (current) {
        const nextDrawerSig = JSON.stringify([current.id, current.status, current.summary, current.detail, current.duration_ms, current.tokens]);
        if (nextDrawerSig !== state.lastDrawerSig) {
          state.lastDrawerSig = nextDrawerSig;
          renderDrawer(current);
        }
      } else {
        closeDrawer();
      }
    }
  }

  function setDrawerOpenState(isOpen) {
    const drawer = $("event-drawer");
    const backdrop = $("drawer-backdrop");
    if (!drawer || !backdrop) return;
    drawer.classList.toggle("is-open", isOpen);
    backdrop.classList.toggle("is-open", isOpen);
    drawer.setAttribute("aria-hidden", String(!isOpen));
    backdrop.setAttribute("aria-hidden", String(!isOpen));
    if ("inert" in drawer) drawer.inert = !isOpen;
  }

  function openDrawer(id, triggerEl) {
    const item = (state.snapshot.timeline || []).find(function (entry) { return entry.id === id; });
    if (!item) return;
    state.drawerReturnFocus = triggerEl || document.activeElement;
    state.drawerId = id;
    state.lastDrawerSig = JSON.stringify([item.id, item.status, item.summary, item.detail, item.duration_ms, item.tokens]);
    renderDrawer(item);
    setDrawerOpenState(true);
    $("close-drawer").focus();
  }

  function renderDrawer(item) {
    const host = $("drawer-content");
    ACM.clear(host);
    const title = item.model && item.title === item.model ? ACM.modelName(item.model) : (item.title || "事件详情");
    setText("drawer-title", ACM.redactText(title, 120));
    const parsedDate = ACM.parseDate(item.timestamp);
    setText("drawer-subtitle", agentName(item.agent) + " · " + (parsedDate ? parsedDate.toLocaleString("zh-CN") : "时间未知"));

    const metaCards = [
      ["来源", item.source],
      ["类别", categoryName(categoryOf(item))],
      ["模型", item.model && ACM.modelName(item.model)],
      ["推理强度", item.effort && String(item.effort).toUpperCase()],
      ["耗时", item.duration_ms && ACM.fmtDuration(item.duration_ms)],
      ["状态", item.status]
    ].filter(function (entry) { return entry[1] !== null && entry[1] !== undefined && entry[1] !== ""; });

    if (metaCards.length) {
      const grid = ACM.el("div", { className: "drawer-meta-grid" });
      metaCards.forEach(function (entry) {
        grid.appendChild(ACM.el("div", { className: "drawer-meta-card" },
          ACM.el("div", { className: "detail-label" }, entry[0]),
          ACM.el("div", { className: "detail-value" }, safeString(entry[1]))
        ));
      });
      host.appendChild(grid);
    }

    const blocks = [
      ["摘要", item.summary, false],
      ["脱敏详情", item.detail, false],
      ["令牌明细", item.tokens, true],
      ["调用工具", item.tool_names, true],
      ["附加信息", item.meta, true]
    ];
    blocks.forEach(function (block) {
      const val = block[1];
      if (val === null || val === undefined || val === "" || (Array.isArray(val) && !val.length) || (ACM.isPlainObject(val) && !Object.keys(val).length)) return;
      host.appendChild(ACM.el("div", { className: "detail-row" },
        ACM.el("div", { className: "detail-label" }, block[0]),
        ACM.el("div", { className: block[2] ? "detail-code" : "detail-value" }, safeString(val))
      ));
    });
  }

  function closeDrawer() {
    const wasOpen = Boolean(state.drawerId);
    state.drawerId = null;
    state.lastDrawerSig = "";
    setDrawerOpenState(false);
    if (wasOpen && state.drawerReturnFocus && typeof state.drawerReturnFocus.focus === "function" && document.contains(state.drawerReturnFocus)) {
      state.drawerReturnFocus.focus();
    }
    state.drawerReturnFocus = null;
  }

  async function copyCurrentDrawer() {
    const item = (state.snapshot.timeline || []).find(function (entry) { return entry.id === state.drawerId; });
    if (!item) return;
    const text = safeString({
      time: item.timestamp,
      agent: item.agent,
      category: categoryOf(item),
      title: item.title,
      model: item.model,
      status: item.status,
      duration_ms: item.duration_ms,
      tokens: item.tokens,
      summary: item.summary,
      detail: item.detail
    });
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        toast("已复制脱敏后的事件详情。", "success");
      } else {
        throw new Error("clipboard_unavailable");
      }
    } catch (error) {
      toast("当前环境不支持一键复制，请直接框选文本。", "error");
    }
  }

  function renderGate(snapshot) {
    const control = snapshot.control || {};
    const paused = control.gate === "paused";
    $("gate-status").classList.toggle("paused", paused);
    setText("gate-status-label", paused ? "已暂停" : "运行中");

    const toggleBtn = $("gate-toggle-button");
    toggleBtn.disabled = state.gateBusy;
    toggleBtn.textContent = paused ? "恢复运行" : "暂停门禁";
    toggleBtn.className = "button " + (paused ? "button-success" : "button-danger");

    const pipeGate = $("pipe-gate");
    const pipeGateDot = $("pipe-gate-dot");
    if (pipeGate) pipeGate.classList.toggle("paused", paused);
    if (pipeGateDot) pipeGateDot.className = "agent-dot " + (paused ? "rose-dot" : "green-dot");
    setText("pipe-gate-text", paused ? "已暂停" : "运行中");

    const sideDot = $("sidebar-dot");
    if (sideDot) sideDot.classList.toggle("paused", paused);

    const reason = $("gate-reason");
    if (document.activeElement !== reason) reason.value = control.gate_reason || "";

    const active = snapshot.active_run;
    const strip = $("managed-strip");
    const activeBox = $("managed-active-box");
    const stop = $("stop-button");
    if (strip) strip.classList.toggle("active", Boolean(active));
    if (activeBox) activeBox.classList.toggle("hidden", !active);
    stop.disabled = !active || state.mode !== "live";
    $("managed-state").textContent = active ? "运行中" : "未运行";
    $("managed-state").className = "managed-badge" + (active ? " active" : "");
    $("managed-details").textContent = active
      ? "PID " + safeString(active.pid) + " · " + safeString(active.exe_name) + " · " + ACM.fmtTime(active.started_at, true) + " · " + ACM.redactText(active.working_dir_name || "", 80)
      : "";
    $("stop-confirm").classList.toggle("hidden", !state.stopArmed || !active);

    const shim = $("shim-sync");
    const shimEnabled = Boolean((ACM.state.health && ACM.state.health.shim_sync_enabled === true) || snapshot.shim_sync_enabled === true);
    shim.classList.toggle("hidden", state.mode !== "live");
    shim.disabled = !shimEnabled;
  }

  function renderConfig(snapshot) {
    const control = snapshot.control || {};
    const next = control.next_codex || {};
    const budgets = control.budgets || {};
    const modelSelect = $("config-model");
    const desiredModel = next.model || "gpt-6-luna";

    const rawModels = Array.isArray(control.available_codex_models) && control.available_codex_models.length
      ? control.available_codex_models
      : defaultCodexModels;
    const modelList = [];
    rawModels.forEach(function (m) {
      const clean = typeof m === "string" ? ACM.redactText(m.trim(), 100) : "";
      if (clean && modelList.indexOf(clean) < 0) modelList.push(clean);
    });
    if (desiredModel && modelList.indexOf(desiredModel) < 0) {
      modelList.unshift(ACM.redactText(desiredModel, 100));
    }

    const modelSig = modelList.join("|");
    if (modelSelect && document.activeElement !== modelSelect && modelSig !== state.lastConfigModelSig) {
      state.lastConfigModelSig = modelSig;
      ACM.clear(modelSelect);
      modelList.forEach(function (m) {
        addOption(modelSelect, m, m, m === desiredModel);
      });
    }

    const values = [
      ["config-model", desiredModel],
      ["config-effort", next.reasoning_effort || "high"],
      ["config-sandbox", next.sandbox || "workspace-write"],
      ["budget-context", budgets.gemini_context_window || 1000000],
      ["budget-codex", budgets.codex_call_budget || 100],
      ["budget-deepseek", budgets.deepseek_context_window || 128000]
    ];
    values.forEach(function (entry) {
      const node = $(entry[0]);
      if (node && document.activeElement !== node) node.value = String(entry[1]);
    });
  }

  function transitionButtons(item) {
    const actions = ACM.el("div", { className: "queue-actions" });
    if (item.status === "pending") {
      actions.append(ACM.el("button", {
        type: "button",
        on: { click: function (event) { event.stopPropagation(); changeIntervention(item.id, "acknowledged"); } }
      }, "确认"));
    }
    if (item.status === "acknowledged") {
      actions.append(ACM.el("button", {
        type: "button",
        on: { click: function (event) { event.stopPropagation(); changeIntervention(item.id, "applied"); } }
      }, "已应用"));
    }
    if (item.status === "pending" || item.status === "acknowledged") {
      actions.append(ACM.el("button", {
        type: "button",
        on: { click: function (event) { event.stopPropagation(); changeIntervention(item.id, "dismissed"); } }
      }, "忽略"));
    }
    return actions;
  }

  function renderQueue(snapshot) {
    const host = $("queue-list");
    const items = Array.isArray(snapshot.interventions) ? snapshot.interventions.slice() : [];
    const pending = items.filter(function (item) { return item.status === "pending"; }).length;
    setText("pending-count", pending);
    const sideBadge = $("sidebar-badge");
    if (sideBadge) {
      sideBadge.textContent = String(pending);
      sideBadge.classList.toggle("hidden", pending <= 0);
    }

    const filtered = items.filter(function (item) {
      if (state.queueFilter === "all") return true;
      if (state.queueFilter === "open") return item.status === "pending" || item.status === "acknowledged";
      return item.status === state.queueFilter;
    }).sort(function (a, b) {
      return priorityRank(b.priority) - priorityRank(a.priority) || String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });

    const visible = filtered.slice(0, 35);
    const queueSig = state.queueFilter + "|" + visible.map(function (it) {
      return [it.id, it.status, it.priority, it.target, it.updated_at || it.created_at, it.message].join(":");
    }).join("||");

    if (queueSig === state.lastQueueSig) return;
    state.lastQueueSig = queueSig;

    ACM.clear(host);
    if (!visible.length) {
      host.appendChild(ACM.el("div", { className: "queue-empty" }, "暂无符合条件的指令"));
      return;
    }
    visible.forEach(function (item) {
      const pClass = item.priority === "blocker" || item.priority === "urgent" ? item.priority : "";
      const tag = ACM.el("span", { className: "queue-tag " + pClass }, priorityName(item.priority));
      const target = ACM.el("span", { className: "queue-tag target-tag" }, targetName(item.target));
      const head = ACM.el("div", { className: "queue-item-head" },
        ACM.el("div", { className: "queue-tags" }, tag, target),
        ACM.el("span", { className: "queue-status" }, statusLabel(item.status))
      );
      const card = ACM.el("div", { className: "queue-item " + pClass },
        head,
        ACM.el("div", { className: "queue-message" }, ACM.redactText(item.message || "", 2000)),
        transitionButtons(item)
      );
      host.appendChild(card);
    });
  }

  function render(snapshot) {
    state.snapshot = snapshot;
    ACM.state.snapshot = snapshot;
    if (snapshot.mode === "live" && state.mode !== "import") state.mode = "live";
    if (snapshot.mode === "import") state.mode = "import";
    updateModeBanner();
    renderSelectors(snapshot);
    renderModelDeck(snapshot);
    renderChart(snapshot);
    renderTimeline(snapshot);
    renderGate(snapshot);
    renderConfig(snapshot);
    renderQueue(snapshot);
  }

  async function setGate(gate) {
    if (state.gateBusy) return;
    state.gateBusy = true;
    renderGate(state.snapshot);
    const reason = $("gate-reason").value.trim();
    try {
      let control;
      if (state.mode === "live") {
        control = (await ACM.api.post("/api/control/gate", { gate: gate, gate_reason: reason })).control;
      } else {
        control = state.snapshot.control || {};
        control.gate = gate;
        control.gate_reason = reason;
      }
      state.snapshot.control = ACM.cleanObject(control);
      render(state.snapshot);
      toast(gate === "paused" ? "门禁已暂停，新的桥接调用将被拦截。" : "门禁已恢复运行。", "success");
    } catch (error) {
      toast("门禁更新失败：" + error.message, "error");
    } finally {
      state.gateBusy = false;
      renderGate(state.snapshot);
    }
  }

  async function sendIntervention() {
    const message = $("directive-message").value.trim();
    if (!message) {
      toast("请先填写指令内容。", "error");
      $("directive-message").focus();
      return;
    }
    const body = {
      target: $("directive-target").value,
      priority: $("directive-priority").value,
      action: $("directive-action").value,
      message: ACM.redactText(message, 2000)
    };
    try {
      let item;
      if (state.mode === "live") item = (await ACM.api.post("/api/interventions", body)).intervention;
      else item = Object.assign({ id: localId(), created_at: new Date().toISOString(), status: "pending" }, body);
      state.snapshot.interventions = (state.snapshot.interventions || []).concat([ACM.cleanObject(item)]);
      state.snapshot.timeline = (state.snapshot.timeline || []).concat([{
        id: "intervention:" + item.id,
        timestamp: item.created_at,
        sort_ms: Date.now(),
        seq: Date.now(),
        source: "intervention",
        category: "intervention",
        agent: "user",
        title: "指令 · " + targetName(item.target),
        summary: item.message,
        detail: item.message,
        status: item.status,
        meta: { priority: item.priority, action: item.action }
      }]);
      $("directive-message").value = "";
      setText("char-count", "0 / 2,000");
      render(state.snapshot);
      toast("指令已加入队列。", "success");
    } catch (error) {
      toast("指令未能加入：" + error.message, "error");
    }
  }

  async function changeIntervention(id, status) {
    try {
      let updated;
      if (state.mode === "live") {
        updated = (await ACM.api.post("/api/interventions/status", { id: id, status: status })).intervention;
      } else {
        const item = (state.snapshot.interventions || []).find(function (entry) { return entry.id === id; });
        if (!item) return;
        item.status = status;
        item.updated_at = new Date().toISOString();
        updated = item;
      }
      state.snapshot.interventions = (state.snapshot.interventions || []).map(function (item) {
        return item.id === id ? ACM.cleanObject(updated) : item;
      });
      const line = (state.snapshot.timeline || []).find(function (item) { return item.id === "intervention:" + id; });
      if (line) line.status = status;
      render(state.snapshot);
      toast("指令已标记为：" + statusLabel(status), "success");
    } catch (error) {
      toast("状态更新失败：" + error.message, "error");
    }
  }

  async function saveConfig() {
    const context = Number($("budget-context").value);
    const calls = Number($("budget-codex").value);
    const deepseekWindow = Number($("budget-deepseek").value);
    if (!Number.isInteger(context) || context < 1 || context > 50000000
        || !Number.isInteger(calls) || calls < 1 || calls > 10000
        || !Number.isInteger(deepseekWindow) || deepseekWindow < 1 || deepseekWindow > 50000000) {
      toast("预算必须是范围内的正整数。", "error");
      return;
    }
    const body = {
      next_codex: { model: $("config-model").value, reasoning_effort: $("config-effort").value, sandbox: $("config-sandbox").value },
      budgets: { gemini_context_window: context, codex_call_budget: calls, deepseek_context_window: deepseekWindow }
    };
    try {
      let control;
      if (state.mode === "live") {
        control = (await ACM.api.post("/api/control/config", body)).control;
      } else {
        control = state.snapshot.control || {};
        control.next_codex = body.next_codex;
        control.budgets = Object.assign(control.budgets || {}, body.budgets);
      }
      state.snapshot.control = ACM.cleanObject(control);
      render(state.snapshot);
      toast("运行设置已保存。", "success");
    } catch (error) {
      toast("设置未保存：" + error.message, "error");
    }
  }

  async function refreshDeepseekBalance() {
    if (state.mode !== "live" || !ACM.api.token) return;
    const buttons = [$("refresh-deepseek-balance"), $("refresh-focus-balance")];
    buttons.forEach(function (button) { button.disabled = true; });
    try {
      const result = await ACM.api.post("/api/deepseek/refresh-balance", {});
      if (!state.snapshot.deepseek) state.snapshot.deepseek = {};
      state.snapshot.deepseek.balance = result.balance || result.deepseek || {};
      renderModelDeck(state.snapshot);
      toast("DeepSeek 官方余额已更新。", "success");
    } catch (error) {
      toast(error.message === "rate_limited" ? "刷新过于频繁，请 5 秒后重试。" : "DeepSeek 余额刷新失败：" + error.message, "error");
    } finally {
      buttons.forEach(function (button) { button.disabled = false; });
    }
  }

  async function stopManaged() {
    const active = state.snapshot.active_run;
    if (!active) return;
    try {
      const result = await ACM.api.post("/api/control/stop-codex", { run_id: active.run_id });
      if (!result.stopped) throw new Error(result.reason || "未停止");
      state.snapshot.active_run = null;
      render(state.snapshot);
      toast("已停止经身份核验的受管进程。", "success");
    } catch (error) {
      toast("停止请求未完成：" + error.message, "error");
    }
    state.stopArmed = false;
    renderGate(state.snapshot);
  }

  function localId() {
    try {
      return Array.from(window.crypto.getRandomValues(new Uint8Array(16))).map(function (n) {
        return n.toString(16).padStart(2, "0");
      }).join("");
    } catch (error) {
      return String(Date.now()) + Math.random().toString(16).slice(2, 18);
    }
  }

  function downloadJson(name, value) {
    const blob = new Blob([JSON.stringify(ACM.cleanObject(value), null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportBoth() {
    downloadJson("acm_snapshot.json", state.snapshot);
    downloadJson("control_state.json", state.snapshot.control || {});
    toast("已导出快照与控制状态 JSON。", "success");
  }

  async function importFiles(fileList) {
    const files = Array.from(fileList || []).filter(function (file) { return /\.(jsonl|log)$/i.test(file.name); });
    if (!files.length) {
      toast("请选择 .jsonl 或 .log 文件。", "error");
      return;
    }
    const results = [];
    for (let i = 0; i < files.length; i += 1) {
      try { results.push(await ACM.parseLocalFile(files[i])); }
      catch (error) { toast("无法解析 " + ACM.redactText(files[i].name, 160) + "：" + error.message, "error"); }
    }
    if (!results.length) return;
    state.mode = "import";
    state.snapshot = ACM.mergeLocalFiles(results);
    state.filter = "all";
    state.agentFilter = "";
    state.search = "";
    state.page = 1;
    if (state.searchTimer) {
      window.clearTimeout(state.searchTimer);
      state.searchTimer = null;
    }
    $("timeline-search").value = "";
    render(state.snapshot);
    scrollTimelineTop();
    const warnings = state.snapshot.parse_warnings || 0;
    toast("已解析 " + results.length + " 个本地文件" + (warnings ? " · " + warnings + " 条解析告警" : ""), warnings ? "error" : "success");
  }

  function selectedSessionsChanged() {
    syncSelectTooltip($("ag-session"));
    syncSelectTooltip($("codex-session"));
    if (state.mode !== "live") return;
    const params = new URLSearchParams();
    if ($("ag-session").value) params.set("ag", $("ag-session").value);
    if ($("codex-session").value) params.set("codex", $("codex-session").value);
    const query = params.toString() ? "?" + params.toString() : "";
    state.page = 1;
    ACM.api.setQuery(query);
    ACM.api.restartStream();
  }

  function resetAllFilters() {
    if (state.searchTimer) {
      window.clearTimeout(state.searchTimer);
      state.searchTimer = null;
    }
    state.search = "";
    state.filter = "all";
    state.agentFilter = "";
    state.page = 1;
    $("timeline-search").value = "";
    $("filter-list").querySelectorAll(".filter-chip").forEach(function (button) {
      button.classList.toggle("active", button.dataset.filter === "all");
    });
    renderTimeline(state.snapshot);
    scrollTimelineTop();
  }

  function bind() {
    $("theme-toggle").addEventListener("click", function () {
      applyTheme(state.theme === "dark" ? "light" : "dark");
    });
    $("toggle-sidebar").addEventListener("click", function () {
      applySidebar(!state.sidebarCollapsed);
    });
    $("toggle-chart").addEventListener("click", function () {
      applyChartCollapsed(!state.chartCollapsed);
    });
    $("toggle-deck").addEventListener("click", function () {
      state.deckCollapsed = !state.deckCollapsed;
      renderModelDeck(state.snapshot);
    });
    document.querySelectorAll(".deck-tab[data-model-tab]").forEach(function (button) {
      button.addEventListener("click", function () { selectModel(this.dataset.modelTab); });
    });
    document.querySelectorAll(".deck-summary-card[data-model-card]").forEach(function (button) {
      button.addEventListener("click", function () { selectModel(this.dataset.modelCard); });
    });
    $("refresh-deepseek-balance").addEventListener("click", refreshDeepseekBalance);
    $("refresh-focus-balance").addEventListener("click", refreshDeepseekBalance);
    $("tab-directives").addEventListener("click", function () { switchTab("directives"); });
    $("tab-settings").addEventListener("click", function () { switchTab("settings"); });

    $("gate-toggle-button").addEventListener("click", function () {
      const paused = state.snapshot.control && state.snapshot.control.gate === "paused";
      setGate(paused ? "running" : "paused");
    });
    $("gate-reason").addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        const paused = state.snapshot.control && state.snapshot.control.gate === "paused";
        if (!paused) setGate("paused");
      }
    });

    $("pipe-gate").addEventListener("click", function () {
      if (state.sidebarCollapsed) applySidebar(false);
      $("control-panel").scrollIntoView({ behavior: "smooth", block: "start" });
      $("gate-reason").focus();
    });

    document.querySelectorAll(".pipe-node[data-agent-filter]").forEach(function (button) {
      button.addEventListener("click", function () {
        const agent = this.dataset.agentFilter || "";
        state.agentFilter = state.agentFilter === agent ? "" : agent;
        state.page = 1;
        renderTimeline(state.snapshot);
        scrollTimelineTop();
      });
    });

    $("agent-filter-pill").addEventListener("click", function () {
      state.agentFilter = "";
      state.page = 1;
      renderTimeline(state.snapshot);
      scrollTimelineTop();
    });

    $("directive-message").addEventListener("input", function () {
      setText("char-count", this.value.length + " / 2,000");
    });
    $("directive-message").addEventListener("keydown", function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        sendIntervention();
      }
    });
    $("send-directive").addEventListener("click", sendIntervention);
    $("queue-filter").addEventListener("change", function () {
      state.queueFilter = this.value;
      renderQueue(state.snapshot);
    });
    $("save-config").addEventListener("click", saveConfig);
    $("export-json").addEventListener("click", exportBoth);
    $("stop-button").addEventListener("click", function () {
      state.stopArmed = !state.stopArmed;
      renderGate(state.snapshot);
    });
    $("confirm-stop").addEventListener("click", stopManaged);
    $("cancel-stop").addEventListener("click", function () {
      state.stopArmed = false;
      renderGate(state.snapshot);
    });
    $("close-drawer").addEventListener("click", closeDrawer);
    $("drawer-backdrop").addEventListener("click", closeDrawer);
    $("copy-drawer").addEventListener("click", copyCurrentDrawer);

    $("timeline-search").addEventListener("input", function () {
      const nextValue = this.value.trim();
      if (state.searchTimer) window.clearTimeout(state.searchTimer);
      state.searchTimer = window.setTimeout(function () {
        state.searchTimer = null;
        if (state.search === nextValue) return;
        state.search = nextValue;
        state.page = 1;
        renderTimeline(state.snapshot);
        scrollTimelineTop();
      }, 150);
    });

    $("clear-search").addEventListener("click", resetAllFilters);
    $("filter-list").addEventListener("click", function (event) {
      const button = event.target.closest("button[data-filter]");
      if (!button) return;
      state.filter = button.dataset.filter;
      state.page = 1;
      this.querySelectorAll(".filter-chip").forEach(function (chip) {
        chip.classList.toggle("active", chip === button);
      });
      renderTimeline(state.snapshot);
      scrollTimelineTop();
    });
    $("sort-button").addEventListener("click", function () {
      state.newestFirst = !state.newestFirst;
      state.page = 1;
      this.textContent = state.newestFirst ? "最新优先 ↓" : "最早优先 ↑";
      renderTimeline(state.snapshot);
      scrollTimelineTop();
    });
    $("page-size").addEventListener("change", function () {
      const next = Number(this.value);
      state.pageSize = allowedPageSizes.indexOf(next) >= 0 ? next : 30;
      savePref("acm.pageSize", String(state.pageSize));
      state.page = 1;
      renderTimeline(state.snapshot);
      scrollTimelineTop();
    });
    $("page-first").addEventListener("click", function () { goToPage(1); });
    $("page-prev").addEventListener("click", function () { goToPage(state.page - 1); });
    $("page-next").addEventListener("click", function () { goToPage(state.page + 1); });
    $("page-last").addEventListener("click", function () { goToPage(state.totalPages); });
    $("page-jump").addEventListener("change", function () { goToPage(this.value); });
    $("page-jump").addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        goToPage(this.value);
        this.blur();
      }
    });
    document.querySelectorAll(".segment[data-series]").forEach(function (button) {
      button.addEventListener("click", function () {
        state.chartMode = this.dataset.series;
        document.querySelectorAll(".segment[data-series]").forEach(function (entry) {
          entry.classList.toggle("active", entry === button);
        });
        renderChart(state.snapshot);
      });
    });

    $("import-button").addEventListener("click", function () { $("file-picker").click(); });
    $("file-picker").addEventListener("change", function () {
      importFiles(this.files);
      this.value = "";
    });
    $("ag-session").addEventListener("change", selectedSessionsChanged);
    $("codex-session").addEventListener("change", selectedSessionsChanged);
    $("warning-button").addEventListener("click", function () {
      toast("解析告警：已跳过损坏、未完成或超出尾部窗口的日志行。", "error");
    });

    $("unlock-button").addEventListener("click", function () {
      const bar = $("token-bar");
      bar.classList.toggle("hidden");
      if (!bar.classList.contains("hidden")) $("token-input").focus();
    });
    $("token-cancel").addEventListener("click", function () {
      $("token-input").value = "";
      $("token-bar").classList.add("hidden");
    });
    $("token-bar").addEventListener("submit", async function (event) {
      event.preventDefault();
      const rawInput = $("token-input").value.trim();
      if (!rawInput) {
        toast("请粘贴会话令牌或引导码。", "error");
        return;
      }
      $("token-input").value = "";
      const codeMatch = /(?:^|#|\?)code=([^&\s]+)/i.exec(rawInput);
      try {
        if (codeMatch) {
          await ACM.api.exchangeCode(decodeURIComponent(codeMatch[1]));
        } else {
          const tokenMatch = /(?:^|#|\?)token=([^&\s]+)/i.exec(rawInput);
          ACM.api.setToken(tokenMatch ? decodeURIComponent(tokenMatch[1]) : rawInput);
        }
      } catch (error) {
        toast("引导码兑换失败：" + error.message, "error");
        return;
      }
      const ok = await ACM.api.connect(function (snapshot) {
        if (state.mode !== "import") {
          state.mode = "live";
          render(snapshot);
        }
      }, statusUpdate);
      if (ok) {
        $("token-bar").classList.add("hidden");
        toast("已连接到本地实时服务器。", "success");
      } else {
        toast("连接失败：令牌无效或本地服务未响应。", "error");
      }
    });

    $("exit-import-button").addEventListener("click", function () {
      if (window.location.protocol !== "file:" && ACM.api.token) {
        state.mode = "live";
        ACM.api.connect(function (snapshot) {
          if (state.mode !== "import") {
            state.mode = "live";
            render(snapshot);
          }
        }, statusUpdate);
      } else {
        state.mode = "demo";
        render(ACM.cleanObject(ACM.DEMO_SNAPSHOT));
      }
    });

    $("shim-sync").addEventListener("click", async function () {
      const shimEnabled = Boolean((ACM.state.health && ACM.state.health.shim_sync_enabled === true) || (state.snapshot && state.snapshot.shim_sync_enabled === true));
      if (!shimEnabled) return;
      try {
        await ACM.api.post("/api/control/sync-shim-override", {});
        toast("已写入 PAL shim 覆盖文件。", "success");
      } catch (error) {
        toast("shim 同步失败：" + error.message, "error");
      }
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        closeDrawer();
        state.stopArmed = false;
        $("token-bar").classList.add("hidden");
        renderGate(state.snapshot);
      }
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
        event.preventDefault();
        $("timeline-search").focus();
      }
    });

    let dragDepth = 0;
    document.addEventListener("dragenter", function (event) {
      if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes("Files")) return;
      event.preventDefault();
      dragDepth += 1;
      $("drop-overlay").classList.remove("hidden");
    });
    document.addEventListener("dragover", function (event) {
      if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files")) event.preventDefault();
    });
    document.addEventListener("dragleave", function (event) {
      event.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) $("drop-overlay").classList.add("hidden");
    });
    document.addEventListener("drop", function (event) {
      event.preventDefault();
      dragDepth = 0;
      $("drop-overlay").classList.add("hidden");
      importFiles(event.dataTransfer && event.dataTransfer.files);
    });
  }

  function statusUpdate(status, message) {
    if (status === "connected" || status === "polling" || status === "reconnecting") {
      state.connStatus = status;
      if (state.mode !== "import") state.mode = "live";
      updateModeBanner();
    } else if (status === "locked" || status === "demo") {
      state.connStatus = status;
      if (state.mode !== "import") state.mode = "demo";
      updateModeBanner();
    } else if (status === "error" && message) {
      toast(message, "error");
    }
  }

  setDrawerOpenState(false);
  applyTheme(readPref("acm.theme", "dark"));
  applySidebar(readPref("acm.sidebar", "open") === "collapsed");
  applyChartCollapsed(readPref("acm.chart", "open") === "collapsed");
  bind();
  render(state.snapshot);

  if (window.location.protocol !== "file:" && /^https?:$/.test(window.location.protocol)) {
    ACM.api.connect(function (snapshot) {
      if (state.mode !== "import") {
        state.mode = "live";
        render(snapshot);
      }
    }, statusUpdate);
  } else {
    state.mode = "demo";
    render(state.snapshot);
  }
})(window.ACM);
