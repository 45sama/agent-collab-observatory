# Agent Collaboration Monitor

本地优先的多代理观测与人工干预面板。后端只用 Python 3.12 标准库，前端使用原生 HTML、CSS 与经典 JavaScript；不需要安装运行时依赖。

## 启动

在项目根目录运行：

```powershell
.\start_monitor.ps1
```

默认监听 `127.0.0.1:8765` 并打开浏览器。也可以直接运行 `python -m server.app --port 8765 --open-browser`。启动器在终端输出一次性 `#token` URL；令牌只在片段中传递，页面立即保存到当前标签页的 `sessionStorage` 并清除片段。不要把 ready URL 粘贴到公开日志或工单。

选项：

```powershell
.\start_monitor.ps1 -Port 8770 -NoBrowser
.\start_monitor.ps1 -EnableShimSync
```

`-EnableShimSync` 明确启用后，人工点击 shim 同步才会写入架构文档指定的 PAL override 文件。默认关闭。不要把此选项用于需要保持 shim 配置不变的环境。

直接双击 `web/index.html` 会进入离线演示模式。拖入 `.jsonl` 或 PAL `.log` 可在浏览器本地解析；单个文件超过 20 MB 时只解析尾部窗口。离线导入、演示模式中的控制与队列状态只存在于当前页面，JSON 导出可保存快照与控制状态。

## 本地数据

- Antigravity：`~/.gemini/antigravity/brain/<conversation>/.system_generated/logs/transcript.jsonl`
- Codex：`~/.codex/sessions/**/*.jsonl`，并扫描 `~/.codex/archived_sessions/**/*.jsonl`
- PAL：默认自动定位同级 `../pal-mcp-server/logs/mcp_activity.log` 与 `provider_usage.jsonl`（可用 `ACM_PAL_ROOT` 或 `--pal-log` / `--provider-usage-log` 覆盖）
- ACM 控制文件与协调锁：项目 `runtime/` 目录，首次写入时才创建

可通过 `--antigravity-root`、`--codex-root`、`--codex-archive-root`、`--pal-log`、`--runtime-dir` 或对应的 `ACM_*` 环境变量指定本地位置。服务器只绑定回环地址。所有 API 请求必须带 `X-ACM-Token`；不接受 query token。

## 遥测口径

- Antigravity 最新轮上下文显示为 `input_tokens + cache_read_tokens` 的估算值，和可配置的本地上下文窗口上限比较。没有公开的本地 Gemini 账户剩余额度接口。
- Codex Responses 的 `input_tokens` 已包含缓存输入；缓存比例使用 `cached_input_tokens / input_tokens` 并限制在有效范围。`reasoning_output_tokens` 在 `last_usage_includes_reasoning` 为真时不会重复计入。
- Codex 主额度与上下文窗口来自最近一次本地 rollout 记录，不是云端实时轮询。页面显示采样时刻。
- DeepSeek：官方账户余额通过只读 `https://api.deepseek.com/user/balance` 采样（带 60 秒缓存与 5 秒手动刷新冷却，严格防 SSRF 且永不暴露 Key）；上下文与 Token 用量来自 `provider_usage.jsonl`（`input_tokens` 已含缓存命中，不会重复累加）。

## 可选 bridge 与技能

`hooks/pal_codex_bridge.py` 是独立 opt-in wrapper，不会自动更改任何 PAL、Codex 或 MCP 配置。把 Codex 调用显式路由到该脚本后，暂停门禁才能阻止下一次 bridge invocation；遵循 `plugin/skills/collab-monitor/SKILL.md` 的代理也应在阶段切换前检查控制状态。暂停不能中断已经在云端进行的生成。进程停止只针对 bridge 记录且经 Windows PID、创建时间、可执行文件名核验的 `codex.exe` 子进程。

沙盒设置只能在 `read-only` 与 `workspace-write` 间维持或收紧；本地界面与 bridge 不提供审批绕过或全盘访问模式。

## 验证

源码验证可运行 `python -m py_compile server/config.py server/deepseek.py server/parsers.py server/control.py server/app.py hooks/pal_codex_bridge.py`。本地 JSONL 解析严格按 LF 切分；Unicode 行分隔符在 JSON 字符串内不会拆记录，活动文件尾部不完整记录会作为告警跳过。
