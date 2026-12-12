# 多 Agent 协作工作流指南（Multi-Agent Workflow）

本文档介绍如何在日常开发中使用本套件（**主架构 Agent + PAL MCP + Codex CLI + DeepSeek + 协作观测台**）完成设计、编码、交叉审查与可视化监控。

---

## 推荐协作角色分工

| 阶段 | 推荐角色 | 职责 | 推理/权限建议 |
| :--- | :--- | :--- | :--- |
| 1. 需求拆解与架构设计 | 主 IDE Agent（如 Gemini） | 分析现状、编写 `ARCHITECTURE.md` 接口契约、把控范围 | 高思考等级 |
| 2. 核心实现与边界自检 | Codex CLI（通过 `pal:clink`） | 按架构文档落地代码、跑离线断言、提出潜在漏洞 | `medium` / `high`（仅关键大重构用 `max`），`workspace-write` |
| 3. 联合交叉审查 | 主 Agent + Codex (`codereviewer`) | 主 Agent 逐行审计并修复缺陷；Codex 只读角色复审 | `read-only` 沙盒 |
| 4. 实时观测与复盘 | Agent Collab Monitor | 查看各模型上下文/额度/余额、趋势图与分页时间线 | 回环 `127.0.0.1:8765` |

---

## 实用提示词模板

### 模板 A：开启多 Agent 协作任务

```text
请先做架构设计并列清文件清单与验收标准，等我确认后再通过 PAL（pal:clink）委派 Codex 实现；
实现完成后先由你逐行审查并修复问题，再请 Codex（只读 codereviewer）做最终复审。
原则：
1. 未经我明确同意，不要随意修改全局配置或自动调用高消耗外部模型。
2. Codex 默认使用 medium/high 推理强度以节省额度；如遇 3 分钟 MCP 超时，先核查后台 codex.exe 是否仍在执行，不要重复发起调用。
3. 任务开始前提醒我按需启动本地协作观测台（scripts/start_monitor.bat）。

本次任务目标：【在这里写你的需求】
```

### 模板 B：单次代码安全与边界审查

```text
请用 PAL（pal:clink，role="codereviewer"）以只读模式审查当前目录的改动，重点检查：
- 安全风险（SSRF、密钥泄露、XSS/CSP、路径穿越、权限提升）
- 并发、状态一致性与边界输入
- 只输出可落地的缺陷清单与具体行号，不要修改文件。
```

---

## 重要运行注意事项

1. **避免超时误重试**：部分 MCP 客户端默认对单次工具调用设 3 分钟 RPC 超时，但后台 `codex.exe` 可能仍在继续生成代码。遇超时先检查本地进程与 `~/.codex/sessions/` 最新 rollout 日志，确认进程结束后再决定下一步，避免重复消耗额度。
2. **临时提档用完即删**：如果通过 `pal-mcp-server/bin/codex_run_override.json` 临时切换到 `max` 推理强度，任务完成后请立刻删除该文件，恢复 `codex.json` 中的默认强度。
3. **DeepSeek 用量日志生效时机**：PAL 是常驻子进程；首次启用或修改 `providers/openai_compatible.py` 后，需重启你的 IDE / MCP 客户端，后续 DeepSeek 调用才会自动追加数值型用量到 `pal-mcp-server/logs/provider_usage.jsonl`。
