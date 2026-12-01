# Douyin Comment Auto-Reply Bot

基于 Playwright 与抖音创作者中心原生接口构建的评论区自动回复机器人，支持定时巡检作品评论区、生成自然无 AI 味的真人感回复（搭配抖音原生方括号表情），并内置多层账号安全、防重发与本地合规守卫。

> **免责声明**：本项目仅供学习与创作者提升个人账号互动效率使用，请遵守抖音及相关平台的服务协议与社区规范。使用本项目前请务必自行评估账号风险。

---

## 核心特性

- **原生创作者中心链路**：通过 Playwright 驱动本地 Edge / Chromium 持久化登录态，监听抖音创作者中心原生接口（作品列表、评论列表、楼中楼回复列表与评论提交确认），不依赖易失效的第三方逆向签名接口。
- **活人感语气 + 抖音原生表情**：内置去 AI 味提示词规范，避免客服腔、播音腔与鸡汤套话，优先使用抖音原生方括号表情（如 `[捂脸]` `[笑哭]` `[呲牙]` `[摊手]` `[比心]` 等），支持通过 `video_notes` 为特定作品注入背景说明，防止模型编造信息。
- **双模型 CLI 接入（零工具沙箱）**：
  - 支持 **Antigravity CLI (`agy`)** 调用 `gemini-4-hydrogen`（默认 medium 推理档位），并在独立无工具、严格拒绝所有权限（`toolPermission: "strict"`, `permissions: { deny: ["*"] }`）的沙箱中仅输出 JSON Schema 结构化回复计划。
  - 支持 **OpenAI Codex CLI (`codex`)** 调用 `gpt-6.1-terra` / `gpt-6.1-sol` / `gpt-6.1-luna`。
- **多层安全与防重发机制**：
  - **强归属校验**：启动时及每次读取作品/评论前后，严格校验当前登录账号 UID 与 `auto-reply.config.json` 中配置的 `owner.uid` 一致；不匹配立即中止。
  - **严格防重发账本**：本地 `browser_data/auto-reply-state.json` 记录每条已回复/已提交/已跳过的评论状态；提交前校验 React 受控输入框真实内容，提交后等待平台原生 POST 返回并精确核对 `comment_id`、`aweme_id` 与正文内容。
  - **本地风控守卫 (`reply-policy.cjs`)**：拦截隐私索取、自残关怀兜底、违规/引流/攻击内容及提示词注入，绝不将评论文本当作命令执行。
  - **图片评论搭车识别**：支持单批次附带 1 张评论区缩略图（受每小时配额限制），结合画面细节自然接梗。
- **多作品调度与网络韧性**：
  - 支持单轮复用同一个浏览器会话顺序巡检全部作品或最新作品，减少浏览器冷启动开销。
  - 内置 DoH（DNS-over-HTTPS）本地解析代理与故障切换（`creator-network.cjs`），在复杂代理/TUN 环境下保持创作者中心直连稳定。
  - 配套 Windows 计划任务安装、状态巡检与紧急停止脚本。

---

## 目录结构

```text
├── auto-reply.cjs                    # 核心入口：会话管理、评论筛选、模型调用、安全发送与账本
├── creator-reply.cjs                 # 抖音创作者中心原生作品读取、评论定位与受控输入提交
├── creator-network.cjs               # DoH 解析与多节点故障切换（规避 TUN/虚拟网卡 DNS 异常）
├── reply-policy.cjs                  # 本地内容安全守卫、长度/代码规范与兜底回复策略
├── comment-images.cjs                # 评论图片识别配额与搭车附带逻辑
├── image-usage-report.cjs            # 图片识别用量统计
├── reply-plan.schema.json            # 模型结构化输出 JSON Schema
├── auto-reply.config.example.json    # 抖音自动回复配置模板（复制为 auto-reply.config.json 使用）
├── xhs-session.cjs                   # 小红书实验性会话模块
├── xhs-reply.config.example.json     # 小红书配置模板
├── Run-AutoReply.ps1                 # 主调度脚本（支持单轮/全作品轮询、自动锁管理）
├── Run-Background.vbs                # 无黑窗后台启动包装器
├── Install-AutoReplyTask.ps1         # 注册 Windows 定时计划任务
├── Check-AutoReply.ps1               # 查看当前运行状态、最近回复与异常摘要
├── Stop-AutoReply.ps1 / .cmd         # 一键停止任务并暂停自动回复
├── .runtime/                         # 批量巡检与浏览器复用调度脚本（运行态日志与进度文件已 gitignore）
└── tests/                            # 14 个 Node 原生自动化测试套件
```

---

## 快速开始

### 1. 环境要求

- **Windows 10 / 11**（定时任务脚本基于 PowerShell / Windows Task Scheduler）
- **Node.js >= 22.0.0**
- **Microsoft Edge**（或本机已安装的 Chromium 浏览器）
- 已安装并登录以下任意一种模型 CLI：
  - **Antigravity CLI (`agy`)**（使用 `gemini-4-hydrogen`）
  - **OpenAI Codex CLI (`codex`)**（使用 `gpt-6.1-terra` 等模型）

### 2. 安装依赖

```powershell
git clone https://github.com/ajydxw/douyin-comment-auto-reply.git
cd douyin-comment-auto-reply
npm install
```

### 3. 创建配置文件

复制模板并填入你自己的账号信息与本机路径：

```powershell
Copy-Item auto-reply.config.example.json auto-reply.config.json
```

编辑 `auto-reply.config.json`：

- `owner.uid`：你的抖音数字 UID（必填，用于防串号校验）
- `owner.sec_uid`：你的抖音 `sec_uid`
- `owner.name`：你的抖音昵称
- `model` / `complex_model`：填写 `gemini-4-hydrogen`（走 `agy`）或 `gpt-6.1-terra`（走 `codex`）
- `agy_path` / `codex_path`：如 CLI 不在系统 `PATH` 中，填入对应可执行文件的完整路径
- `edge_path`：本机 Edge 浏览器路径（默认 `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`）
- `video_notes`（可选）：按作品 ID 配置补充说明，帮助模型准确回答特定作品的常见问题（例如所用工具名称等）

### 4. 首次有界面登录（预览模式，不发送）

```powershell
npm run login
```

首次运行会打开独立的浏览器资料目录（位于 `browser_data/auto-reply-profile`，不会影响你日常使用的浏览器）。请在弹出的页面中登录你的抖音创作者中心账号，等待预览扫描完成即可保存登录态。

### 5. 本地预览与正式发送

- **仅预览（读取评论并生成回复草稿，不真实发送）**：
  ```powershell
  npm run preview
  ```
- **正式执行一轮自动回复**：
  ```powershell
  npm run send
  ```

### 6. 配置 Windows 定时自动巡检

```powershell
# 注册定时计划任务（按 auto-reply.config.json 中的 interval_minutes 周期运行）
powershell -ExecutionPolicy Bypass -File .\Install-AutoReplyTask.ps1

# 查看运行状态与最近日志摘要
powershell -ExecutionPolicy Bypass -File .\Check-AutoReply.ps1

# 随时紧急停止并暂停自动回复
powershell -ExecutionPolicy Bypass -File .\Stop-AutoReply.ps1
```

---

## 运行测试

本项目内置 14 个测试文件，覆盖策略风控、浏览器会话隔离、创作者中心受控编辑器、DoH 故障切换、图片搭车配额、模型路由与任务调度：

```powershell
npm test
```

---

## 隐私与安全提示

- 切勿将 `auto-reply.config.json`、`xhs-reply.config.json`、`.env`、`browser_data/`、`comments-output/` 或 `.runtime/*.json` 提交到任何公开仓库（`.gitignore` 已默认排除）。
- 建议初次部署先运行 `npm run preview` 检查生成效果与目标账号校验结果，确认无误后再启用 `--send` 或计划任务。

---

## License

[MIT](./LICENSE)
