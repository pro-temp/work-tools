# codex-loop

面向 **Antigravity（Gemini）+ Codex（GPT）** 组合的本地双向协作 Skill（支持 Windows + PowerShell 7）。

在没有 Claude 的场景下，它把两端的能力做互补分工：
- **主控端（Antigravity / Gemini）管住 Codex（GPT）**：通过结构化回执强制自报防御代码、对照真实 `git diff` 严审并原会话打回，专治 GPT 的过度防御、不粘锅与免责套话。
- **Codex（GPT）帮主控端兜底严谨度**：通过只读反向审查（`-TaskKind review`）和双盲独立方案（`-TaskKind plan`），补齐 Gemini 容易粗心、漏改同类或误判代码契约的短板。

---

## 三种协作模式

| 模式 | `-TaskKind` | 目标项目权限 | 适用场景 | 验收方式 |
| :--- | :--- | :--- | :--- | :--- |
| **实现闭环（默认）** | `implement` | 默认 `yolo`（可按需切 `auto`/`workspace`/`readonly`） | 接口清晰、成块的后端、算法、数据处理、复杂 Bug 根因排查 | 主控扣除首轮基线，核验净 diff 和实跑结果 |
| **反向审查** | `review` | 脚本硬锁 `readonly` | 主控自己改完代码后独立把关，或审查现有改动 | 主控核实发现，交付结论、位置与改法 |
| **双盲方案** | `plan` | 脚本硬锁 `readonly` | 大架构选型、公共接口变更、跨模块重构、复杂排障 | 两端仅凭同一份中性任务书各自定稿，最后对照真实代码合并并标清分歧 |

---

## 环境要求

- **操作系统**：Windows（脚本使用 `taskkill /T` 清理进程树，并集成 Codex Windows Desktop 侧栏登记）
- **Shell**：PowerShell 7+（`pwsh`，脚本均声明 `#Requires -Version 7`）
- **Node 运行时**：Node.js（`node.exe`）或 Antigravity 内置 Electron Node 运行时（`agy-node.cmd`），`app-server` 与 `exec` 两种引擎共用
- **Codex CLI**：已安装并登录 `@openai/codex`（`PATH` 中存在 `codex` 或 `codex.exe`）
- **主控端**：Antigravity 或其他支持 `SKILL.md` 的 Agent 客户端

---

## 安装与双端单源同步

### 1. 安装到主控端技能目录

将本仓库克隆或复制到你的主控端技能目录，例如 Antigravity：

```powershell
git clone <你的仓库地址> "$HOME\.gemini\config\skills\codex-loop"
```

### 2. 同步到 Codex 侧（单源软链，推荐）

Codex CLI / Desktop 会从 `~/.agents/skills` 加载用户级技能。建议**不要复制多份副本**，而是建一个目录软链接指向主控端目录：

```powershell
$src = "$HOME\.gemini\config\skills\codex-loop"
$dst = "$HOME\.agents\skills\codex-loop"

New-Item -ItemType Directory -Force -Path (Split-Path $dst) | Out-Null
try {
    New-Item -ItemType SymbolicLink -Path $dst -Target $src
} catch {
    # 未开启 Windows 开发者模式且无管理员权限时，可用 Junction 替代
    New-Item -ItemType Junction -Path $dst -Target $src
}
```

**为什么双端共享同一份目录不会互相干扰？**
- [SKILL.md](./SKILL.md) 顶部明确划分了「协调端（主控）」与「执行端（Codex）」职责，执行端禁止调用 `run-codex.ps1` 递归派单。
- [agents/openai.yaml](./agents/openai.yaml) 已配置 `policy.allow_implicit_invocation: false`，Codex 在日常会话中不会误激活本 Skill，仅在显式调用 `$codex-loop` 时加载。
- 若两端共用全局工程规范，推荐统一维护一份 `~/.agents/AGENTS.md`，再将 `~/.codex/AGENTS.md` 与 `~/.gemini/config/GEMINI.md` 软链到该文件。

---

## 使用方式

### 在主控端聊天中触发（手动触发）

本 Skill 设计为**仅在明确提及 Codex / `codex-loop` 时启用**，不会拦截常规对话：

- **派单实现**：`用 codex-loop 修复这个导出接口的并发覆盖问题`
- **反向审查**：`让 codex 审一下我刚才改的 diff`
- **双盲方案**：`这个跨模块改造先和 codex 跑一遍双盲方案再动手`

### 封装脚本直接调用示例

脚本会自动定位所在目录的 Schema，不依赖硬编码路径（下文 `<skill-dir>` 为本目录路径）：

```powershell
# 1. 实现闭环（首轮自动拍 Git 基线，并输出桌面直达链接事件）
pwsh -NoProfile -File "<skill-dir>\scripts\run-codex.ps1" `
  -WorkDir "<工作区绝对路径>" `
  -TaskKind implement `
  -PromptFile "<任务书路径>" `
  -RunDir "<运行目录>" `
  -ReportStartup `
  -CaptureBaseline

# 2. 反向审查（自动锁定 readonly，沿用本机 Codex 模型与 effort）
pwsh -NoProfile -File "<skill-dir>\scripts\run-codex.ps1" `
  -WorkDir "<工作区绝对路径>" `
  -TaskKind review `
  -PromptFile "<审查任务书路径>" `
  -RunDir "<运行目录>" `
  -ReportStartup

# 3. 双盲独立方案（自动锁死 readonly）
pwsh -NoProfile -File "<skill-dir>\scripts\run-codex.ps1" `
  -WorkDir "<工作区绝对路径>" `
  -TaskKind plan `
  -PromptFile "<中性任务书路径>" `
  -RunDir "<运行目录>" `
  -ReportStartup

# 4. 原会话续跑（自动继承上一轮的 TaskKind、Mode、Model、ReasoningEffort 等参数）
pwsh -NoProfile -File "<skill-dir>\scripts\run-codex.ps1" `
  -WorkDir "<工作区绝对路径>" `
  -SessionId "<session_id>" `
  -RunDir "<同一运行目录>" `
  -PromptFile "<返工或复审指令路径>" `
  -ReportStartup
```

---

## 核心设计

- 主控的发现准入、三档裁决及返工质证统一见 [review-rubric.md](./references/review-rubric.md)。`run-codex.ps1` 直调或续跑、第三方首审或复审，都从该文件读取同一段报告门槛。
- 两种引擎共用结构化回执。主控仅消费顶层 `state: "finished"` 的 `handoff`。`invalid_handoff` 的错误和原文分别见 `errors`、`handoff_file`。默认 `app-server` 支持轮中纠偏与打断，`exec` 可应急接手。侧栏链接、事件流和状态文件可查看本轮进展。[steer-codex.ps1](./scripts/steer-codex.ps1)
- `plan` / `review` 锁定只读权限，续跑无法还原原权限时报 `unknown_resume_mode`。实现首轮 `-CaptureBaseline` 保留既有未提交改动的基线，同一 RunDir 复用基线。
- 并发上限由本机 `max_concurrency` 控制（默认 4），满槽返回 `slots_full`。同仓并发写通过独立工作树准备、巡检、试集成、集成与清理。[worktree-codex.ps1](./scripts/worktree-codex.ps1)
- 反向审查后主控自行修复，先查门禁配置，启用时沿用本单改动前的基线（勿在已有待交付改动后再补拍基线）。双方验收后按本地配置评分，独审绑定最终快照，Viewer 展示逐轮回执与整单门禁。[第三方门禁协议](./references/third-party-gate.md)

---

## 目录结构

```text
codex-loop/
├── SKILL.md                             # 主控与执行端协作流程、实时纠偏与并发/worktree 协议
├── README.md                            # 开源安装、同步与使用指南
├── agents/
│   └── openai.yaml                      # Codex 侧技能元信息（关闭隐式自动触发）
├── references/
│   ├── codex-handoff.schema.json        # Codex 结构化回执 JSON Schema
│   ├── adapters/dsh.md                  # 可选内置适配器说明
│   ├── review-rubric.md                 # 严审、过滤与质证的权威源，两条派单入口共读报告门槛
│   └── third-party-gate.md              # 评分、独审配置、送审和人工裁决模板
├── tests/                               # 零依赖 node:test
└── scripts/
    ├── run-codex.ps1                    # 核心封装脚本（默认 app-server 引擎、exec 回退、跨进程并发限流、Job Object）
    ├── steer-codex.ps1                  # 运行中实时纠偏（turn/steer）与打断（turn/interrupt）入口
    ├── worktree-codex.ps1               # 同仓并发写自动 git worktree 准备、巡检、安全集成与清理
    ├── config-codex-loop.ps1            # 本地配置管理与 doctor
    ├── gate-codex-loop.ps1              # 快照、评分、记账与交付硬检查
    ├── run-third-party-review.ps1       # 进程送审与主控交接
    ├── wait-desktop-link.ps1            # 后台派单时短等桌面直达链接
    ├── add-sidebar-thread.ps1           # exec 回退引擎使用的桌面侧栏分区登记助手
    └── lib/
        ├── config.mjs / gate.mjs        # 配置契约、快照绑定和账本状态转换
        ├── adapters/                    # index 注册 cli、mcp 和 dsh-headless，隔离启动与回执协议
        ├── review-snapshot.mjs          # 私有 Git 索引、净 diff、只读指纹
        ├── score-globs.mjs              # 评分与独审共用的排除规则校验与路径匹配
        ├── third-party-runner.mjs       # 审查器调用与进程树超时回收
        ├── review-receipt.mjs           # JSON 与 Markdown 独审回执归一化
        ├── review-io.mjs / invoke-review-command.ps1  # 原子记账与命令入口
        ├── app-server-runner.mjs        # 私有 app-server stdio 客户端、流式事件投影与 Named Pipe 控制服务
        ├── control-client.mjs           # Named Pipe 认证控制客户端与状态轮询
        ├── slots.mjs                    # 跨进程并发槽位表与崩溃进程树回收
        ├── schema-validate.mjs          # 零依赖完整 JSON Schema 与三态业务校验
        └── worktree.mjs                 # Git worktree 生命周期、脏仓门禁与二进制安全补丁集成
```

---

## 注意事项

### 配置和使用独审

在 `scripts/` 下执行。默认配置位于 `~/.config/codex-loop/config.json`，用 `CODEX_LOOP_CONFIG` 可切换配置文件。下例的 `review-agent review` 代表你已安装、可从 stdin 读取提示的只读命令，请按本机入口替换。

默认由只读子代理评分。运行 `./config-codex-loop.ps1 -Action set-gate -AssessorProvider typesafe` 启用 Jev，追加 `-JevLongContext:$true` 可启用长上下文。模型、端点和总超时可分别用 `-JevModel`、`-JevEndpoint`、`-JevTimeoutSec` 设置。Jev 会向端点发送任务与评分补丁，缺密钥、需要调用方证据或接口故障时交由只读子代理评分。

`risk_gate.score_exclude_globs` 默认为 `[]`。命中的普通文件（含二进制）同时从风险评分和正式独审中排除。命中时两者共用 `score-diff.patch`，独审概览读取 `score-diff-stat.txt`。`final-diff.patch`、`diff-stat.txt` 和 `snapshot_id` 保留完整净改动。即使只改了被排除的产物，`finalize` 也会拒绝旧的低风险放行或 PASS。

先运行 `./config-codex-loop.ps1 -Action show`，保留已有规则，按授权合并所需路径。

- 若 Git 跟踪仓库根目录下的打包产物，且该目录只含生成文件，可用 `src/main/resources/static/**` 一并排除压缩脚本、字体和图标。勿用 `**/src/main/resources/static/**`，它还会匹配 `layout/default/src/main/resources/static/a.js` 等子模块手写的静态源码。
- 排除后端测试类时，Java/Kotlin 用 `**/src/test/**/*.java`、`**/src/test/**/*.kt`，C# 用 `**/*.Tests/**/*.cs`，Go 用 `**/*_test.go`。避免用 `**/*Test*.java` 误排业务类。前端测试脚本默认参与评分和独审。

若已有规则为空且只需排除上述打包目录，运行 `./config-codex-loop.ps1 -Action set-gate -ScoreExcludeGlobs @('src/main/resources/static/**')`。用户要求清空时传 `-ScoreExcludeGlobs @()`。保存后运行 `./config-codex-loop.ps1 -Action doctor`。

也可以将下面三个字段合并到 `~/.config/codex-loop/config.json` 的 `risk_gate`，保留其余门禁字段和既有审查者配置。密钥可手动填入 `risk_gate.jev_api_key`，省略或设为 `null` 时读取环境变量 `TYPESAFE_API_KEY`。`show` 掩码显示密钥，`doctor` 离线报告来源。

```json
{
  "risk_gate": {
    "enabled": true,
    "assessor_provider": "typesafe",
    "jev_long_context": true
  }
}
```

```powershell
# 可选：调整跨进程派单并发上限（默认 4）
./config-codex-loop.ps1 -Action set-concurrency -MaxConcurrency 4
./config-codex-loop.ps1 -Action set-reviewer -Reviewer audit -ReviewerJson '{"enabled":true,"display_name":"独立审查","adapter":"cli","command":"review-agent","args_template":["review"],"model_args":["--model","{model}"],"prompt_delivery":"stdin"}'
./config-codex-loop.ps1 -Action set-default -Reviewer audit
./config-codex-loop.ps1 -Action doctor
$config = ./gate-codex-loop.ps1 -Action check-config -RunDir $run | ConvertFrom-Json
if (!$config.should_skip) {
    $s = ./gate-codex-loop.ps1 -Action snapshot -WorkDir $work -RunDir $run | ConvertFrom-Json
    $result = ./gate-codex-loop.ps1 -Action assess -RunDir $run -WorkDir $work -SnapshotId $s.snapshot_id -Task $goal | ConvertFrom-Json
    $score = $result.assessment
    if ($result.next_action -eq 'run_subagent') {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        # 子代理读取 $result.score_diff_file（省略时读取 $run/final-diff.patch），返回 $assessmentJson
        $sw.Stop()
        $assessment = $assessmentJson | ConvertFrom-Json -AsHashtable
        $assessment.assessor = @{ provider = 'subagent'; model = $config.config_snapshot.risk_gate.assessor_model
            latency_ms = [int64]$sw.ElapsedMilliseconds; fallback_reason = $result.fallback_reason }
        $score = ./gate-codex-loop.ps1 -Action record-score -RunDir $run -SnapshotId $s.snapshot_id -ScoreContextId $result.score_context_id -AssessmentJson (ConvertTo-Json $assessment -Compress -Depth 6) | ConvertFrom-Json
    }
    if ($result.next_action -in @('run_review', 'already_locked') -or $score.decision -eq 'trigger') {
        ./run-third-party-review.ps1 -RunDir $run -WorkDir $work -SnapshotId $s.snapshot_id -Task $goal
    }
    # already_locked 沿用已锁定门禁和剩余轮次；needs_user、独审阻断或故障时按裁决卡处理
}
./gate-codex-loop.ps1 -Action finalize -RunDir $run -WorkDir $work
```

审查者可以返回单行 `VERDICT: PASS`，或 JSON `{"verdict":"PASS","findings":[]}`。使用 MCP 工具时，将 `adapter` 设为 `mcp`，填写 `server_name` 和 `tool_name`，由主控调用并登记回执。

只读查询用 `gate-codex-loop.ps1 -Action check-config`，省略 `-RunDir`。多 worktree 派单时，每个子单使用独立 RunDir 和同一批次 ID；只在共享门禁目录初始化 `check-config -RunDir $batchRunDir -BatchId $batchId`（对子单使用带目录的预查会留下占位账本），集成后的主仓快照加 `-MultiWorktree`，评分、审查与 finalize 沿用共享目录。参数绑定、复审与计时见[第三方独立审查门禁](./references/third-party-gate.md)，内置 DSH 配置见[适配器专页](./references/adapters/dsh.md)。

- **为什么实现模式默认 `-Mode yolo`**：Windows 下 Codex 的 `unelevated` 沙箱经常拦截项目内正常写/删文件，因此纯项目内作业默认使用 `yolo`，改由任务书边界 + 事后真实 `git diff` 严审兜底；涉及系统环境、全局安装或安全设置时请显式传 `-Mode auto` 或由主控报批代执行。
- `plan`、`review` 和 `implement -Mode readonly` 对目标项目只读，脚本仍会在 `$RunDir` 写入状态和事件日志并登记桌面侧栏。若要求本机零写入，在已打开的独立会话中输出文本即可。
- 所有模式的 **Codex 模型与思考档位** 默认沿用用户在 `~/.codex/config.toml` 中的选择。仅用户显式指定时才传相应的 `-Model` 或 `-ReasoningEffort`。
