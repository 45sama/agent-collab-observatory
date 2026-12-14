# Agent Collab Observatory · 多 Agent 协作与可视化观测套件

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776ab.svg)](https://www.python.org/)
[![Zero Frontend Deps](https://img.shields.io/badge/Monitor-Zero%203rd--Party%20Deps-10b981.svg)](monitor/README.md)

一套**本地优先、零外传日志、开箱即用**的多模型 Agent 协作与实时可视化观测套件：

- **多模型编排层（`pal-mcp-server/`）**：基于上游 Apache-2.0 开源项目 [BeehiveInnovations/pal-mcp-server](https://github.com/BeehiveInnovations/pal-mcp-server)，集成 Windows Codex CLI 动态定位脚本（`codex_shim.py`）、DeepSeek 官方模型配置，以及纯数值、故障隔离的 `provider_usage.jsonl` 用量采集钩子。
- **协作观测台（`monitor/`）**：纯 Python 标准库后端 + 原生 HTML/CSS/JS 前端（零第三方运行时依赖、支持直接双击 `file://` 离线演示与拖拽日志解析），把 **Gemini / Antigravity**、**Codex CLI**、**DeepSeek** 与 **PAL MCP** 的上下文窗口、额度/官方余额、Token 趋势与协作时间线汇总到同一界面。

---

## 界面预览

### 深色模式 · 多模型总览（收束切换条 + 三模型对比 + 用量趋势）
![深色模式总览](docs/screenshots/dashboard-dark.png)

### 浅色模式 · DeepSeek 聚焦视图（官方余额明细 + 上下文窗口 + 用量明细）
![浅色模式 DeepSeek 聚焦视图](docs/screenshots/dashboard-light-deepseek.png)

### 可选新视图 · 3D 太阳系星空环绕布局（`solar.html` · 3D 蓝光玻璃核心 + 立体透视轨道）
> 偏好紧凑高效看板可直接用默认 **简洁版（`index.html`）**；喜欢沉浸式深黑蓝 3D 星空与桌面级多窗口协作可一键切换 **星系版（`solar.html`）**，顶部栏支持无缝互切并自动保留实时连接，萝卜青菜各有所爱。

![3D 太阳系星空环绕视图](docs/screenshots/solar-cosmos.png)

### 3D 星系视图 · 多独立悬浮弹窗并行（自由拖拽 / 缩放 / 最小化 / 最大化 / 层级置顶）
![3D 星系视图多弹窗并行](docs/screenshots/solar-windows.png)

---

## 核心特性

### 1. 模型额度与上下文「收束 + 按需点选」
- 顶部常驻一条紧凑速览条（**全部 / Gemini / Codex / DeepSeek**），点击任意模型即可聚焦查看其 **上下文窗口占用**、**额度或账户余额**、**输入/缓存命中率/输出/推理明细**。
- 支持一键 **收起 / 展开**，收起后仅保留单行速览条，将屏幕空间让给图表与时间线；折叠状态下点击任一模型自动展开对应视图。

### 2. 诚实透明的多源遥测（不造假、不重复统计）
- **Gemini（Antigravity）**：解析本地 `transcript.jsonl`（严格按 `\n` 切分，兼容字符串内的 Unicode 行分隔符），最新轮上下文以 `input_tokens + cache_read_tokens` 估算并标明「无本地额度 API」。
- **Codex CLI**：解析 `~/.codex/sessions/**/*.jsonl` 与 `archived_sessions`，去重 `token_count` 累计帧，正确处理 Responses 口径下 `input_tokens` 已含 `cached_input_tokens` 与推理 Token 归属，实时展示 `model_context_window` 与 `rate_limits.primary` 窗口采样及重置倒计时。
- **DeepSeek**：
  - **官方余额直连**：后端仅在内存中读取 `.env` 密钥，严格校验并仅请求官方 `https://api.deepseek.com/user/balance`（禁重定向、防 SSRF、永不向前端或日志泄露 Key），带 60 秒 TTL 缓存与 5 秒手动刷新冷却。
  - **上下文与 Token 用量**：通过 PAL 的数值型 `provider_usage.jsonl` 钩子记录 `input_tokens` / `cache_read_tokens` / `output_tokens` / `reasoning_tokens` / `context_window`（默认 `128k`），支持离线拖拽导入。

### 3. 顺手的交互与双主题
- **协作路径条**：点击 `Gemini` / `PAL MCP` / `Codex` / `DeepSeek` 节点直接筛选下方时间线。
- **独立滚动 + 分页时间线**：支持按事件类别/代理/关键字（`/` 快捷键）筛选、独立纵向滚动视口、每页 `20 / 30 / 50 / 100` 条切换与页码直跳、右侧抽屉详情与一键复制。
- **深色 / 浅色双主题**：Canvas 趋势图随主题自动重绘，侧栏与图表均可一键收起并记住偏好。
- **人工干预控制台（可选接管）**：提供指令队列（`Ctrl+Enter` 快捷下发）、窗口预算设置与 JSON 导出；如需网页硬暂停或核验 PID 强停本地 Codex，可按需接入 `monitor/hooks/pal_codex_bridge.py`。

### 4. 双界面自由选择：简洁看板版 vs 太阳系星系版
观测台内置两套完全共享实时后端与安全边界的前端视图，点击顶栏右上角的 **`星系版`** / **`简洁版`** 即可在当前标签页无缝切换（保留会话令牌与 SSE 实时连接，无需重新鉴权）：
- **简洁版（默认 `monitor/web/index.html`）**：高信息密度 Precision Graphite 看板，一屏掌握三模型对比、用量趋势、分页时间线与人工干预侧栏，适合高频排障与日常轻量监控。
- **3D 太阳系星系版（可选 `monitor/web/solar.html`）**：深黑蓝太空背景叠加稀疏星点、星云渐变、体积光束与细微轨道粒子流；中心为带玻璃折射质感、蓝色能量陀螺环与扩散脉冲光环的 **3D 总控核心球体**，6 大功能模块（**模型额度 / 协作路径 / 用量趋势 / 协作时间线 / 指令队列 / 运行设置**）严格钉在带厚度、**近宽远窄 / 近亮远暗** 的 3D 透视发光椭圆轨道上公转，并配前后景深、轻微 3D 姿态微倾与上下浮动的悬浮模块卡：
  - 鼠标悬停任意行星时仅暂停该行星轨道并点亮轨道与光环；窗口打开后对应行星显示 **「已打开」** 状态。
  - 点击中心总控或任意行星弹出对应独立窗口，默认锚定在行星附近并通过级联偏移避开完全重叠，支持多窗口同时开启、独立内部滚动、状态互不干扰。
  - 支持按住标题栏自由拖动、边角缩放、重叠点击置顶、双击标题栏最大化/还原、最小化至底部任务栏（保留滚动位置）、按 `Esc` 逐层关闭当前置顶弹窗，且窗口缩小时自动约束不溢出主界面。

---

## 目录结构

```text
agent-collab-observatory/
├── LICENSE                         # Apache License 2.0
├── NOTICE                          # 上游 PAL 署名与修改清单（Apache-2.0 合规）
├── README.md
├── config-templates/               # 无密钥的配置模板（.env / codex.json / mcp_config）
├── docs/
│   ├── ARCHITECTURE.md             # 完整架构、日志 schema、安全与 API 契约
│   ├── MULTI_AGENT_WORKFLOW.md     # 多 Agent 协作分工与开场提示词模板
│   └── screenshots/                # 演示模式截图（无个人隐私数据）
├── scripts/
│   ├── setup_pal_configs.ps1       # 一键按本机路径生成 PAL 本地配置（Windows）
│   └── start_monitor.bat           # 双击启动协作观测台（Windows）
├── monitor/                        # 协作观测台（Python 标准库 + 原生 Web，零三方依赖）
│   ├── server/                     # 回环鉴权 HTTP/SSE 服务、日志解析、DeepSeek 余额服务
│   ├── web/                        # 前端双视图（index.html 简洁版 + solar.html 星系版）、Canvas 图表与离线解析
│   ├── hooks/                      # 可选 Codex 桥接与门禁拦截器
│   └── plugin/                     # 可选协作 Skill 模板
└── pal-mcp-server/                 # 上游 PAL MCP Server (Apache-2.0) + 扩展钩子与 Windows Shim
```

---

## 快速开始

### 方式一：仅体验 / 运行协作观测台（零依赖，10 秒启动）

- **离线演示模式**：直接用浏览器打开 `monitor/web/index.html`（简洁版）或 `monitor/web/solar.html`（太阳系星系版），即可体验完整界面并可顶部一键互切，也支持直接拖拽本地 `.jsonl` / `.log` 文件进行浏览器端离线解析。
- **本地实时模式（Windows）**：双击 `scripts/start_monitor.bat`，或在终端执行（如需默认直接进入星系版，追加 `-Ui solar`）：

```powershell
.\monitor\start_monitor.ps1
# 或默认直接打开太阳系星系视图：
.\monitor\start_monitor.ps1 -Ui solar
```

- **本地实时模式（macOS / Linux / 通用 Python 3.11+）**：

```bash
cd monitor
python -m server.app --port 8765 --open-browser
# 或默认直接打开太阳系星系视图：
python -m server.app --port 8765 --open-browser --ui solar
```

> 默认自动关联同级 `../pal-mcp-server` 目录；也可用环境变量 `ACM_PAL_ROOT` 或 `--pal-log` / `--pal-env` / `--provider-usage-log` 自定义路径。

---

### 方式二：完整部署多 Agent 协作（PAL MCP + Codex + DeepSeek + 观测台）

#### 1. 安装 PAL Python 依赖（建议虚拟环境）

```powershell
cd pal-mcp-server
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
```

#### 2. 生成本机配置文件

```powershell
# 在仓库根目录运行，自动替换本机路径生成 codex.json、.env 与 mcp_config.local.json
.\scripts\setup_pal_configs.ps1
```

#### 3. 填入你的 API Key（可选，用于 DeepSeek）

编辑生成的 `pal-mcp-server/.env`（已在 `.gitignore` 中排除，**切勿提交到 Git**），填入你的 `CUSTOM_API_KEY`。如仅通过 `clink` 调用本机已登录的 Codex CLI，可暂不填 Key。

#### 4. 将 MCP 配置接入你的 IDE / Antigravity

把 `config-templates/mcp_config.local.json` 中的 `pal` 节点合并进你的 MCP 配置文件（例如 `~/.gemini/config/mcp_config.json`），重启 IDE 即可生效。

#### 5. 启动观测台并开始协作

双击 `scripts/start_monitor.bat` 打开 `http://127.0.0.1:8765/`，协作提示词模板见 [docs/MULTI_AGENT_WORKFLOW.md](docs/MULTI_AGENT_WORKFLOW.md)。

---

## 安全与隐私设计

- **仅回环监听与 Host 校验**：观测台后端强制只绑定 `127.0.0.1` / `localhost`，拒绝任何非回环地址，并对所有 HTTP 请求强制白名单校验 `Host` 头以防御 DNS Rebinding。
- **一次性短 TTL 引导码 + 会话令牌**：每次启动生成 256-bit 会话令牌与 120 秒单次有效引导码，浏览器仅通过 URL `#code=` 片段打开并立即通过 `POST /api/auth/exchange` 兑换会话令牌存入 `sessionStorage`、擦除 URL（同时保留手动令牌解锁入口）；所有 `/api/*` 请求必须携带 `X-ACM-Token` 请求头并校验 `Origin`。
- **严格 CSP 与零 XSS 面**：响应强制 `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' ...`；前端零 `innerHTML`、零 HTML 内联脚本/样式标签与属性、原型链污染防护（简洁版零 `.style.*` 写入，星系版仅使用 CSP 合规的 CSSOM 几何坐标更新轨道与浮窗位置）。
- **双端一致的自动凭据脱敏**：前后端共享一致脱敏规则，统一覆盖 `CUSTOM_API_KEY=` / `DEEPSEEK_API_KEY=` / `X-ACM-Token` 等带前缀环境变量、AWS 密钥、JWT、PEM 私钥、`Basic`/`Bearer`、URL 凭据与 `sk-...`/`AIza...`；DeepSeek 余额服务严格限制目标主机为 `https://api.deepseek.com` 并禁用重定向。
- **零依赖回归测试与不改全局配置**：默认只读本地日志；`codex_run_override.json` 写入需显式传入 `--enable-shim-sync`；内置零依赖标准库安全与性能回归测试（`python -m unittest discover -s monitor/tests -v`）。

---

## 开源协议与致谢

- 本仓库整体采用 **Apache License 2.0** 协议开源，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
- `pal-mcp-server/` 目录打包并扩展了上游优秀开源项目 **[BeehiveInnovations/pal-mcp-server](https://github.com/BeehiveInnovations/pal-mcp-server)**（Apache-2.0，基线提交 `7afc7c1`），所有修改均已在 `NOTICE` 及对应源码头部标注。
- 详细架构与数据契约请参阅 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
