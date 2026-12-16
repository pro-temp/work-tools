---
name: codex-loop
description: >-
  手动触发的 Antigravity 与 Codex 协作，支持派单实现、只读反向审查、双盲独立方案和本地配置管理。
  用户明确要求派给 Codex、让 Codex 审查或独立出方案，或要求管理 codex-loop 配置时启用。讨论、查看或修改本 Skill 本身不触发派单。
---

# Antigravity + Codex 双向协作闭环

主控（如 Antigravity）负责拆单、用户沟通与 UI/文案把关，Codex CLI / Desktop 负责成块实现、验证、只读审查或独立方案。

- **协调端（主控）** 通过 [run-codex.ps1](scripts/run-codex.ps1) 派单，按 [review-rubric.md](references/review-rubric.md) 核对源码、裁决与打回。
- **执行端（Codex）** 禁止调用 `run-codex.ps1` 递归派单。按任务书直接执行，按[回执契约](references/codex-handoff.schema.json)返回 JSON，需用户决定的事项交主控沟通。

下文命令从本 Skill 的 `scripts` 目录执行。工作区、任务书与运行目录均用绝对路径。严禁手拼 `codex exec` 或使用 `--last`。

## 选择模式与派活边界

| 用户要的结果 | 调用 | 权限与基线 |
| --- | --- | --- |
| 实现或修复 | `./run-codex.ps1 -TaskKind implement -WorkDir $work -RunDir $run -PromptFile $brief -CaptureBaseline -ReportStartup` | 首轮扣除既有改动。项目内默认 `-Mode yolo`，系统/安装用 `auto`，沙箱用 `workspace`（可配 `-AddDir`），只读排查用 `readonly`。 |
| 审查代码或 Diff | `./run-codex.ps1 -TaskKind review -WorkDir $work -RunDir $run -PromptFile $brief -ReportStartup` | 自动锁定 `readonly`，省略 `-CaptureBaseline`。 |
| 双盲独立方案 | `./run-codex.ps1 -TaskKind plan -WorkDir $work -RunDir $run -PromptFile $brief -ReportStartup` | 新开会话，自动锁定 `readonly`，省略 `-CaptureBaseline`。 |

只读任务（含 `implement -Mode readonly`）的 `changed_files` 和 `guards_and_fallbacks` 均填 `[]`。脚本仍向 `$run` 写日志并登记桌面侧栏。若要求整机零写入，在已打开的独立会话中返回文本。

用户指定执行者时以用户为准。小改、零碎尾项、需边看页面边调的样式、交互和文案由主控处理。接口清楚、能独立验证的后端、算法、数据处理或复杂根因排查派给 Codex。混合需求中逻辑派 Codex，视觉与文案由主控完成或把关。

## 实现闭环（`-TaskKind implement`，默认）

### 1. 轻量收单与执行端硬纪律任务书

确认工作区、目标、约束与验收命令即可派单，避免两端重复通读全仓。Codex 看不到主聊天。用 UTF-8 任务书（如 `$run\brief.md`），首行写侧栏标题，正文写清要解决的问题、接口契约、允许改动范围、同类入口、禁改项与验收命令。派单以现行契约及授权为界。

任务书要求执行端遵守以下纪律。

1. 遵守 `~/.codex/AGENTS.md`。用 `guards_and_fallbacks` 逐条申报净 Diff 新增的判空、兜底、异常处理、锁、重试、前端校验或确认、预检请求与兼容分支，以真实上游契约、调用方或操作链举证。
2. 参照同类实现，用 `rg`（Windows 显式传搜索路径）查齐入口、配置、测试与说明，改后反搜旧说法。现有实现符合契约和依赖方向时直接复用，可推导的状态避免多点同步。
3. 源码推翻任务前提或证明改法破坏契约时，先做无阻塞部分，给出位置与替代方案，交付受阻时报 `needs_input`。可逆小决定自行作出并记入 `assumptions`。只将影响本单的实证发现写入 `design_concerns`，无则填 `[]`。
4. 项目内读写、构建、测试、类型检查与只读检索直接执行。未获授权的删库、停服、强推、清空外部目录、对外发送/评论、全局安装或系统/密钥变更，先做独立部分，再报 `needs_permission`。
5. 过程状态只写回执。

### 2. 参数速查、启动链接与桌面接手

- `-Engine app-server|exec` 默认 `app-server`，支持轮中纠偏与打断，协议异常时可切 `exec`。
- 用户显式指定模型或思考档位时传对应的 `-Model` 或 `-ReasoningEffort low|medium|high|xhigh|ultra|max`。`-ServiceTier priority` 可覆盖服务档位。
- `-AddDir` 配合 `workspace|auto` 扩展可写目录。`-MaxConcurrency` 只能收紧本地并发上限（默认 4）。批次、子单与工作树分别用 `-BatchId`、`-SubtaskId`、`-WorktreePath`。
- 原会话续跑用 `./run-codex.ps1 -WorkDir $work -SessionId $id -RunDir $run -PromptFile $rework -ReportStartup`。脚本继承上一轮的模式、权限、额外目录、引擎、工作树、批次/子单与显式档位。

每轮传 `-ReportStartup`，启动信息在 stderr，最终 JSON 在 stdout。

1. 拿到本轮 `CODEX_DESKTOP_URL` 或已确认的 `desktop_url`，立即用完整 URI 作链接文字与目标发送启动消息。首轮标「已派单」，返工标「第 N 轮返工已启动」，换会话发新链接。
2. 仅在 AGY 且 Sidecar 可用时，将 `CODEX_VIEWER_PILL` 或状态中的 `viewer_pill` 原样附在启动消息中。
3. 命令后台运行而链接尚未就绪，从 `CODEX_STARTUP` 取 `status_file` 与 `runner_pid`，运行 `./wait-desktop-link.ps1 -StatusFile $statusFile -RunnerPid $runnerPid`，若也转入后台就等它的任务 ID。短任务可取本轮 `finished` 链接，启动失败读本轮错误。
4. 发出链接后结束当前工具调用，保持主聊天可接收输入，后台终态到达后验收。进度见侧栏或事件流。用户接手桌面时停止自动返工，等活动轮退出并保留绑定的 worktree。

### 3. 运行中纠偏与停止

后台收到用户纠偏或叫停时，使用 [steer-codex.ps1](scripts/steer-codex.ps1)。

```powershell
./steer-codex.ps1 -RunDir $run -Action steer -Message $correction
./steer-codex.ps1 -RunDir $run -Action interrupt [-FollowUp $replacement]
```

并发时按子单名或模块路由。按回执说明 `applied_in_turn`（已进入本轮）、`accepted` / `queued_until_turn_start`（已接收待进入）、`already_finished` / `turn_not_active`（等终态后原会话续发）、`not_controllable`（`exec` 等结束或按授权中止）。

### 4. 受控并发与工作树隔离

仅在交付物与验证独立、无未完成接口依赖、不争写锁文件/生成物/端口/数据库时并发。每单独用 `-RunDir`，同批用相同 `-BatchId` 和不同 `-SubtaskId`，满槽 `slots_full` 排队补位。只读任务或不同目录可直接并发，同仓并发写用 [worktree-codex.ps1](scripts/worktree-codex.ps1) 隔离。

1. `./worktree-codex.ps1 -Action prepare -RepoDir $repo -BatchId $batch -SubtaskId A`。依赖主仓脏改动时退回串行，确无关才用 `-BasePolicy head`，确定不会写入共享依赖或缓存才用 `-LinkDirs`。
2. 派单传主仓 `-WorkDir` 与返回的 `-WorktreePath`、批次和子单 ID。用 `-Action inspect -WorktreePath $tree` 查真实改动，返工沿用原会话、目录与工作树。
3. 集成前在主仓共享门禁目录留基线，再逐单 `-Action integrate -RepoDir $repo -WorktreePath $tree -DryRun`，通过后去掉 `-DryRun` 应用。冲突或 HEAD 漂移先解决再集成。
4. 主仓联合验证通过且集成完整后用 `-Action cleanup -RepoDir $repo -WorktreePath $tree -Force` 清理。桌面接手或占槽中的工作树须保留。

### 5. 状态核对与统一验收入口

核对顶层 `state` 与 `effective`，只有 `state: "finished"` 才消费 `handoff`。失败按 `error_kind`、`errors` 与 `suggested_action` 处理。`invalid_handoff` 在已确认的原会话仅纠正回执格式，沿用原结论与快照，不占 Codex 两轮业务审查配额。

`active_writer` 来自本地 worker 时检查、纠偏或等它退出。来自服务端或桌面时，用户接手就发原链接并停自动返工，主控继续负责则立即新开会话，在同一 `$run` 沿用首轮基线交接进度。

**各模式收到 `done` 或 `needs_input` 回执，验收、过滤、合并或转述前必须先读 [review-rubric.md](references/review-rubric.md)，按三档裁决处理。**

`needs_permission` 单走权限通道，列明命令/路径、目的与可逆性。获批后优先由主控代执行并回传结果，需要扩大作业范围才调整 `-AddDir` 或 `-Mode`。

## 反向审查（`-TaskKind review`）

任务书首行写 `# 审查：<主题>`，写明目标、业务约束、已有检查、比较基线、范围（工作区 diff、暂存、未跟踪或指定提交/文件）与非目标。合并审查聚焦合并引入或放大的回归、漏迁与双端冲突，未加重的父分支存量不标阻断。与其他模式一样，模型与 effort 默认沿用用户在 `~/.codex/config.toml` 中的选择，仅用户显式指定时才传相应的 `-Model` 或 `-ReasoningEffort`。

`summary` 以「通过」或「需修改」及阻断/建议数量开头，只读验证命令写入 `verification`。准入的发现写入 `design_concerns`，`issue` 以 `[BLOCKING]` 或 `[ADVISORY]` 开头，附位置、后果、改法与复验办法。复审沿用原 `-SessionId` 与 `-RunDir`，按[审查规程第 4 节](references/review-rubric.md)核销。

主控获授权自修时，先按[第三方门禁协议](references/third-party-gate.md)执行 `check-config`，`should_skip: true` 免审；启用时沿用本单改动前的基线（工作区已有待交付改动时勿在自修前补 `capture-baseline`，以免把被审改动扣入基线），验收后评分并 `finalize`。交付时注明 Codex 审查的版本与主控后续验证。

## 双盲独立方案（`-TaskKind plan`）

用户点名双盲，或涉及公共接口、数据存储、跨模块架构取舍或复杂排障时使用。新开只读会话，首行写 `# 方案：<主题>`。任务书只放用户原话、必要背景、同一代码基线与验收目标，隔离主控草案、判断与候选排名。

要求执行端在 `summary` 给独立推荐、关键证据、主要代价与验证办法，推导前提写入 `assumptions`。`design_concerns` 只放带 `file:line` 且影响方案选型或有真实后果的契约风险与取舍。`changed_files` 与 `guards_and_fallbacks` 填 `[]`。能独立给出推荐或条件方案即回 `done`、`questions: []`。主控先锁定独立初稿再看事件流或回执，按规程合并两稿，已过滤项直接退出合并稿。决定落地后另开 `implement` 或由主控实施。

方案合并与定向复核依 [review-rubric.md](references/review-rubric.md)。

## 第三方独立审查门禁与最终交付

产生代码改动的闭环在双方验收并跑通检查后完成[第三方门禁](references/third-party-gate.md)。纯方案、纯只读审查与配置管理直接交付。

- `check-config` 纯查询省略 `-RunDir`，单任务建账加 `-RunDir $run`，`should_skip: true` 免审。多 worktree 在主仓集成前用共享目录执行 `check-config -RunDir $batchRun -BatchId $batch` 与 `capture-baseline`，联合验证后统一 `snapshot -MultiWorktree`。
- 快照后执行 `assess`，按 `next_action` 续办。`run_subagent` 交干净只读子代理评分。有 `score_diff_file` 时读取该补丁，记分时将派发时的 `score_context_id` 原样回传给 `record-score -ScoreContextId`。评分与正式独审共用同一份补丁。交付前须通过 `finalize -RunDir $run -WorkDir $work` 对完整快照的校验。
- 交付说明实际改动、已跑检查、关键自主决定与真实未验证项。UI 状态标签用 2–4 字直述状态；摘要含 `desktop_url` 时附完整 URI 供用户接手。

## 本地配置管理

通过 [config-codex-loop.ps1](scripts/config-codex-loop.ps1) 管理 `~/.config/codex-loop/config.json`（可用 `CODEX_LOOP_CONFIG` 指定）。先 `-Action show` 定位，再按授权修改对应配置（`set-concurrency`、`set-gate`、`set-reviewer`、`set-default`、`enable-reviewer`、`disable-reviewer`），最后用 `-Action doctor` 核验。

`risk_gate.score_exclude_globs` 同时从评分和正式独审中排除命中的普通文件（含二进制）。先 `show`，按授权合并规则，用 `set-gate -ScoreExcludeGlobs $rules` 保存，清空时传 `-ScoreExcludeGlobs @()`，再用 `doctor` 核验。

- 测试类按语言选 `**/src/test/**/*.java`、`**/src/test/**/*.kt`、`**/*.Tests/**/*.cs` 或 `**/*_test.go`。避免用 `**/*Test*.java` 误排业务类。前端测试脚本默认参与评分和独审。
- 根目录下的打包产物用 `src/main/resources/static/**`。勿用 `**/src/main/resources/static/**`，以免跳过子模块手写的静态源码。
