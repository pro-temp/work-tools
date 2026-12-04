---
name: codex-loop
description: >-
  手动触发的 Antigravity 与 Codex 协作，支持派单实现、只读反向审查、双盲独立方案和本地配置管理。
  用户明确要求派给 Codex、让 Codex 审查或独立出方案，或要求管理 codex-loop 配置时启用。讨论、查看或修改本 Skill 本身不触发派单。
---

# Antigravity + Codex 双向协作闭环

协调端（主控，如 Antigravity）负责需求理解、用户沟通、UI/文案把关、**零信任源码严审与防带偏裁决**；执行端（Codex CLI / Desktop）负责成块代码实现、命令验证与只读反向审查，形成「主控治 GPT 过度防御与不粘锅，Codex 治主控粗心与漏细节」的双向制衡。

- **协调端（主控）**：负责拆单、调用 [run-codex.ps1](scripts/run-codex.ps1) 派单、按 `TaskKind` 分流验收、核对真实 `git diff` 与实测输出、把不确定的防御与业务边界交用户拍板，以及精准打回。
- **执行端（Codex）**：**禁止调用 `run-codex.ps1` 递归派单**。收到派单后直接按 `TaskKind` 执行并遵守任务书纪律；面向用户的业务边界拍板统一由主控完成，不得因轻微保守疑虑提前停工；通过脚本启动时严格按[回执契约](references/codex-handoff.schema.json)返回 JSON。

下文命令默认从本 Skill 的 `scripts` 目录执行，工作区、任务书与运行目录均使用绝对路径。严禁手拼 `codex exec` 或使用 `--last`。

## 选择模式与派活边界

| 用户要的结果 | 模式与调用 | 锁权与基线 |
| --- | --- | --- |
| 实现或修复 | `./run-codex.ps1 -TaskKind implement -WorkDir $work -RunDir $run -PromptFile $brief -CaptureBaseline -ReportStartup` | 首轮必须 `-CaptureBaseline` 扣除既有改动；项目内默认 `-Mode yolo`，系统/安装用 `auto`，沙箱用 `workspace`（可配 `-AddDir`），只读排查用 `readonly`。 |
| 审查代码或 Diff | `./run-codex.ps1 -TaskKind review -WorkDir $work -RunDir $run -PromptFile $brief -ReportStartup` | 脚本**自动锁定 `-Mode readonly`**，拒绝冲突写权限，**不需要 `-CaptureBaseline`**。 |
| 双盲独立方案 | `./run-codex.ps1 -TaskKind plan -WorkDir $work -RunDir $run -PromptFile $brief -ReportStartup` | 新开会话，脚本**自动锁定 `-Mode readonly`**，**不需要 `-CaptureBaseline`**。 |

> `plan` 和 `review` 保证**目标项目只读**，但脚本仍向 `$run` 写运行日志并登记桌面侧栏；若任务严格要求整机零写入，改为在已打开的独立会话中返回文本。

**派活分工边界**（用户明确指定执行者时以用户为准）：
- 几十行小改、审查指出的零碎尾项、需边看页面边调样式/交互和界面文案的改动，优先由主控直接完成。
- 接口清楚、边界明确、可独立验证的成块逻辑（后端、算法、脚本、数据处理、性能优化、复杂根因排查）优先派给 Codex。
- 需求同时含核心逻辑与 UI/文案时，逻辑派 Codex，视觉与文案由主控完成或最终把关。

## 实现闭环（`-TaskKind implement`，默认）

### 1. 轻量收单与执行端硬纪律任务书

- 确认工作区、目标、已知约束与验收命令即可派单；**禁止派单前先自己通读整个仓库再让 Codex 重读一遍**。
- 将任务书写到 UTF-8 文件（如 `$run\brief.md`），首行写能在侧栏辨认的标题（如 `# 修复导出报表占位符`）。Codex 看不到主聊天，须一次写清：最终要解决的问题（Why）、接口契约、允许改动范围、受影响的同类入口、不要碰什么、验收命令。**禁止把现有有效契约之外、未经用户确认的废弃字段保护、旧页回读兼容或前端替后端兜底悄悄写进任务书。**
- 任务书明确要求执行端遵守以下硬纪律：
  1. **反过度防御与如实自报**：遵守 `~/.codex/AGENTS.md`，禁止无证据的判空、兜底、兼容分支或越界拦截；在 `guards_and_fallbacks` 如实自报每条新增判空、兜底、`try/catch`、锁、重试、前端校验/确认弹窗、额外预检请求与兼容分支，写明**真实上游契约或用户操作路径证据**（仅靠自造单测夹具不算证据）。
  2. **改全与同类联查**：新增或修改规则/能力时，参照已有同类实现用 `rg`（Windows 必传搜索路径）全仓查齐同类入口、配置、测试与说明；契约相符且按现有依赖方向可直接复用时优先复用；可从现态直接推导的值不另存多点同步；改完按旧名称/旧说法反搜清掉过时描述。
  3. **吹哨防走歪**：若源码硬证据表明任务前提有误或按字面改会破坏契约/走歪，**不要闷头照做**，先完成无阻塞部分再带源码位置与替代方案返回 `needs_input`；顺手发现的非阻断隐患带代码证据写入 `design_concerns`（无实证留空 `[]`，禁凑数免责）。
  4. **先做完无阻塞部分再提问**：可由代码推导或可逆的小决策自行拍板记入 `assumptions`；仅把真实业务歧义或前提硬伤交主控。
  5. **高危先问与常规豁免**：删数据/删库、停服、`git push --force`、清空外部目录、对外发送/评论、装全局包、改系统/密钥配置须先做完无阻塞部分再报 `needs_permission`。**项目内代码读写、常规构建/测试/类型检查、只读检索均不算高危，直接执行。**
  6. 过程状态（未执行、待处理、不提交）只写回执，不写进仓库文档。

### 2. 封装参数速查、启动链接与桌面接手

**常用可选参数**（不传模型/推理/Fast 档位时默认沿用 `~/.codex/config.toml`，用户指定或反向审查控噪声时才覆盖；续跑自动继承上一轮的 `-TaskKind`、`-Mode`、`-AddDir`、`-WorktreePath`、`-BatchId`、`-SubtaskId` 及首轮显式覆盖的档位）：
- `-Engine <app-server|exec>`：默认 `app-server`（支持轮中纠偏与打断），仅协议异常应急切 `exec`。
- `-Model <模型名>` / `-ReasoningEffort <low|medium|high|xhigh|ultra|max>` / `-ServiceTier priority`
- `-AddDir <额外可写目录>`（配合 `-Mode workspace|auto`）
- `-MaxConcurrency <数字>`（单次收紧并发，不得高于本地配置，默认 `4`）
- `-BatchId <批次ID>` / `-SubtaskId <子单标识>` / `-WorktreePath <独立worktree绝对路径>`

**启动消息与链接**：每轮都传 `-ReportStartup`（启动信息在 stderr，最终 JSON 在 stdout）。
1. 拿到本轮 `CODEX_DESKTOP_URL` 或状态中已确认的 `desktop_url` 后，立即用 `[完整 URI](完整 URI)` 发送启动消息（首轮标「已派单」，返工标「第 N 轮返工已启动」；换会话发新链接）。
2. 当 stderr 输出 `CODEX_VIEWER_PILL` 或状态含 `viewer_pill` 时，**仅在 AGY 且 Sidecar 可用时**把该胶囊原样附在启动消息中；其他宿主只展示桌面链接。
3. 命令转入后台而链接未就绪时，从 `CODEX_STARTUP` 取 `status_file` 与 `runner_pid`，单独运行 `./wait-desktop-link.ps1 -StatusFile $statusFile -RunnerPid $runnerPid`（若它也进后台，等它自己的任务 ID）；短任务可从本轮 `finished` 摘要取链接。启动失败则读本轮错误，禁止把上轮链接当本轮已启动。
4. **发出启动链接后立即结束本轮工具调用**，保持主聊天可接收用户输入，等待后台终态再验收。只看进度用侧栏或事件流；用户要在桌面接手时停止自动返工、等活动轮退出并保留绑定的 worktree。

### 3. 运行中纠偏与停止（`steer-codex.ps1`）

活动轮在后台运行时收到用户纠偏或叫停指令，直接用 [steer-codex.ps1](scripts/steer-codex.ps1) 控制，不要傻等结束或粗暴强杀：

```powershell
./steer-codex.ps1 -RunDir $run -Action steer -Message $correction
./steer-codex.ps1 -RunDir $run -Action interrupt [-FollowUp $replacement]
```

多单并发按子单名/模块精准路由，确有歧义才问用户。按实际回执区分汇报：`applied_in_turn`（已进入本轮）、`accepted`/`queued_until_turn_start`（已接收待进入）、`already_finished`/`turn_not_active`（等终态后原会话续发）、`not_controllable`（旧 `exec` 引擎不支持，告知后等结束或按授权中止）。

### 4. 受控并发与工作树隔离（`worktree-codex.ps1`）

仅当各单交付物和验证独立、无未完成接口依赖、不争写锁文件/生成物/端口/数据库时并发。每单配独立 `-RunDir`、同 `-BatchId`、不同 `-SubtaskId`；并发上限取本地配置（默认 `4`），满槽（`slots_full`）排队，有单完成即补位。只读任务或不同目录可直接并发；**同仓并发写必须用 [worktree-codex.ps1](scripts/worktree-codex.ps1) 隔离**：

1. `./worktree-codex.ps1 -Action prepare -RepoDir $repo -BatchId $batch -SubtaskId A`（主仓脏时核对清单：依赖脏改动就退回串行，确无关才 `-BasePolicy head`；确认不会写入依赖或缓存才用 `-LinkDirs`）。
2. 将返回的 `worktree_path` 传入 `run-codex.ps1 -WorktreePath`，同时传主仓 `-WorkDir`、批次和子单 ID。单项完成即用 `-Action inspect -WorktreePath $tree` 严审真实改动；返工沿用原会话、运行目录和工作树。
3. 各单通过后，先按门禁协议在主仓共享门禁目录留基线，再逐单 `-Action integrate -RepoDir $repo -WorktreePath $tree -DryRun`，通过才去掉 `-DryRun` 应用（冲突或 HEAD 漂移时主仓零改动，先解再集成）。
4. 主仓联合验证通过并确认集成完整后，用 `-Action cleanup -RepoDir $repo -WorktreePath $tree -Force` 清理（桌面接手或占槽中的工作树必须保留）。

### 5. 状态核对、三态分流与主控零信任严审

先看顶层 `state`、`effective`（模型、档位、权限）及 `error_kind`/`suggested_action`。失败时按 `errors` 与 `suggested_action` 处理；特别注意 `active_writer` 按来源分流：本地 worker 占槽时检查/纠偏或等待该 worker 退出；服务端/桌面占旧会话时，用户接手则发回原链接并停自动返工，仍由主控负责则**立即**新开会话交接已有进度并沿用同 `$run` 首轮基线。

- **`needs_input`**：先查代码、现有授权与现行契约。可逆小选择或代码能确定的直接由主控拍板续跑；但凡查证后仍有业务歧义、前提硬伤，或**涉及契约外且会改变可见交互/兼容范围/责任归属的防御与拦截取舍**，严禁顺着 Codex 保守理由擅自放行，把事实、Codex 理由及各选项代价精简交用户选择后再原会话续跑。
- **`needs_permission`**：向用户列明精确命令/路径、目的与可逆性；获批后优先由主控代执行该命令并将结果喂回原会话，仅需扩大作业范围才调整 `-AddDir` 或 `-Mode`。
- **`done`**：`implement` 进入下文严审；`review` 进入「反向审查」三步过滤；`plan` 进入「双盲方案」实证合并。

**主控独立严审与精准打回（`implement`）**——完整铁律、红线、质证裁决与打回模板见 [review-rubric.md](references/review-rubric.md)：
1. **零信任先看真实改动与实测**：核对 `git rev-parse HEAD`、`git status`、`git diff`、`git diff --cached`（对照 `$run\baseline.*` 扣除既有未提交改动）、新增未跟踪文件及 `verification` 实跑结果，再对照 `handoff.json`。**禁止因功能跑通、无明显 Bug 或测试全绿就跳过必要性审查。**
2. **严扫两条红线与结构冗余**：逐项核查 `[DELETE_OVERDEFENSE]`（对账 `guards_and_fallbacks` 的真实调用链证据——自造单测夹具不算证据；专项排查只写不读的死字段/死状态列，以及擅自增加的前端替后端兜底校验、弹窗或预检请求）和 `[MUST_FIX]`（假卡壳、只盖症状不修根因、改不全且发现一处同类漏改须要求全仓扫齐、结构冗余三判据、推卸验证、盲从不吹哨、剥离免责腔）。
3. **防变软铁律**：遇到查证后仍**拿不准该留还是该删的防御、校验拦截、确认弹窗或业务边界（即使 Codex 给出了听起来有道理的技术理由），严禁默认全盘接受或顺手放行**——列出争议项、Codex 理由及保留/删除代价，先问用户拍板再决定留删或打回。
4. **稳定 ID 原会话打回与对抗质证**：将阻断项按稳定 ID（`R1`、`R2`……）分开写清事实依据与建议改法，用 `-SessionId $id -RunDir $run -PromptFile $rework -ReportStartup` 续跑。Codex 异议必须举源码/实测硬证；主控打开 `file:line` 沿调用方核对，按 `uphold` / `amend` / `withdraw` / `refer_user` 裁决，**四类无效反驳一票驳回**，命中**三条实证标准**则果断修正原判（双向制衡，不盲从也不盲拒）。每项最多质证 1 轮，驳回后下轮标 `[FINAL_RULING]` 强制执行。
5. **返工上限与熔断**：最多打回 **2 轮**（含首轮共 3 次常规调用）；第 2 轮集中复查原问题与新回归。仅剩零碎尾项由主控直改复验；根因未解或改动扩散立即熔断，向用户汇报已尝试步骤、卡点证据与可选方案。

## 反向审查模式（`-TaskKind review`）

主控自己改完代码需独立把关，或用户要求让 Codex 审查现有改动/提交时启用。

1. **只读派单与档位策略**：
   - 首行写 `# 审查：<主题>`，传 `-TaskKind review -ReportStartup`（自动锁 `-Mode readonly`，不需要 `-CaptureBaseline`）。
   - 用户显式指定模型/档位优先；日常改动可传 `-ReasoningEffort high` 控耗时与噪声，涉及鉴权、资金/库存/核心写入、对外发送或跨模块公共契约的高风险改动沿用强档位。
2. **审查任务书与回执契约**：
   - 写清改动目标、业务约束、已有检查结果与精确审查范围（工作区 diff/暂存/未跟踪或指定提交/文件）。
   - 要求 Codex 在 `summary` 开头先给明确结论（`通过` 或 `需修改`，附阻断项与建议项数量）；`changed_files` 与 `guards_and_fallbacks` 留空 `[]`；只读验证命令写入 `verification`；所有发现按两级写入 `design_concerns`（每条 `issue` 以 `[BLOCKING]` 或 `[ADVISORY]` 开头，`evidence` 写明 `file:line`、**可达输入或操作顺序**及违背的契约，`suggestion` 写具体改法与复验办法；无发现留空 `[]`）：
     - **`[BLOCKING]`**：仅限有可达路径证明会导致算错/丢数、越权、崩溃、静默吞错成空结果、破坏既有承诺契约、同类漏改或验证失效的问题。
     - **`[ADVISORY]`**：风格偏好、微优化、**需多重巧合才发生的极端操作假设**，以及**现有有效契约外的新增旧页回读、废弃字段兼容或前端替后端兜底建议**（均**不得标为 `[BLOCKING]`**；仅破坏既有承诺契约的回归才标 `[BLOCKING]`）。
3. **主控三步防变软过滤与优先级分流**：
   - 收到 `done` 后按 [review-rubric.md](references/review-rubric.md) 逐条打开源码零信任核验：
     1. **假想与过度审查直接滤**：无运行复现且无法从现行契约/真实调用方/可达操作顺序证明后果的条目、上游已保证的条目，以及靠多重巧合硬标阻断的条目，直接降级或过滤，**严禁为了迁就 Codex 在代码里加多余防御**。
     2. **多项阻断必须做优先级分流**：严禁把所有 `[BLOCKING]` 糊成同级照单全收；按「本次直接引入的必现回归 / 高危崩溃或数据损坏 / 特定边界条件」替用户排清先后并剔除虚高项。
     3. **按授权处理，严禁扩边界入宪**：证实的真实缺陷仅在当前任务已授权修复时直接修（纯只读审查只交付核验结论、位置与改法）；凡超出既有契约的防御/拦截/兼容建议，**严禁因 Codex 理由听起来有道理就默认采纳或写入 `AGENTS.md`/设计文档**，单列现实代价交用户拍板。
   - 修复后如需复审，用原 `-SessionId` 与 `-RunDir` 续跑，**最多审 2 轮**；产生代码改动的闭环通过双方验收后进入第三方门禁，纯只读审查直接交付。

## 双盲方案模式（`-TaskKind plan`）

用户点名双盲，或涉及公共接口、数据存储、跨模块架构取舍与复杂排障时启用（小需求不走双盲）。

1. **严格隔离防锚定**：
   - 首行写 `# 方案：<主题>`，新开会话传 `-TaskKind plan -ReportStartup`（自动锁 `-Mode readonly`，免基线）。
   - 任务书**只放用户原话、必要背景、同一代码基线与验收目标**，**严禁附带主控草案、判断、候选排名或倾向**。
   - 要求 Codex 基于真实代码独立给出推荐方案、关键证据、主要代价与验证办法（写入 `summary`），推导前提写入 `assumptions`，带 `file:line` 的契约风险、替代方案与需用户权衡的非阻断分歧写入 `design_concerns`；已可独立成稿时返回 `status: "done"` 且 `questions: []`（仅缺少用户拍板就无法形成方案时才返回 `needs_input`）；`changed_files` 与 `guards_and_fallbacks` 留空 `[]`。
2. **先定初稿与实证合并**：
   - **主控必须在查看 Codex 事件流或回执前定下自己的独立初稿**。
   - 两稿齐后以真实代码与运行事实为准逐项合并，按「主张 / 来源 / 采纳或舍弃 / 代码证据与理由」清晰列出：**双方一致项、采纳 Codex 的点、保留主控的点、未采纳项及依据、需用户拍板的分歧**。
   - 凡涉现有有效契约外**且用户未明确取舍**的扩边界兼容或防御体系（旧页回读、废弃字段保护、前端替后端兜底、新增预检/确认弹窗），**必须单列进「需用户拍板的分歧」，严禁默认写入定稿文档或 `AGENTS.md`**。
   - 仅对**会改变方案选择**的分歧做一次定向复核；拍板落地时另开 `-TaskKind implement` 或由主控实施。

## 第三方独立审查门禁与最终交付

实现闭环或反向审查后实际产生代码改动，在双方验收通过并跑通验证命令后进入门禁（纯计划、纯只读审查、配置管理直接交付）。完整命令、独立评分与中性送审模板见 [third-party-gate.md](references/third-party-gate.md)。

- 纯查询配置运行 `./gate-codex-loop.ps1 -Action check-config`（省略 `-RunDir`）。单任务建账加 `-RunDir $run`；未启用审查者按 `should_skip: true` 免审。多 worktree 切勿对子单目录建账占位，应在主仓集成前于共享门禁目录执行 `check-config -RunDir $batchRun -BatchId $batch` 与 `capture-baseline`，集成并联合验证后统一 `snapshot -MultiWorktree`、由干净只读 `assessor_model` 静态评分。
- 达阈值或实际高风险路径触发时锁定快照送独立审查（静态核查源码，不跑测试）。**主控对第三方阻断同样零信任逐条核验源码**：成立则修并重拍快照复审，不成立则保留原回执走 `-Appeal` 源码反证；证据不足、现场篡改、边界争议或两轮后仍阻断时用「用户裁决卡」交用户拍板。交付前必须执行 `finalize -RunDir $run -WorkDir $work` 通过。
- **干净交付**：说明实际改动、跑过的检查与结果、值得注意的自主假设与未验证项；**严禁复读 Codex 免责套话**。含面向用户的 UI 文案/状态标签时顺手精简（状态标签 2–4 字短促直白）。摘要含 `desktop_url` 时附上完整 URI 链接供用户继续聊。

## 本地配置管理

通过 [config-codex-loop.ps1](scripts/config-codex-loop.ps1) 管理 `~/.config/codex-loop/config.json`（`CODEX_LOOP_CONFIG` 可指定路径）。先 `-Action show` 定位配置，按用户授权修改并发上限、门禁阈值或审查者（如 `set-concurrency`、`set-gate`、`set-reviewer`、`set-default`、`enable-reviewer`、`disable-reviewer`），最后 `-Action doctor` 核验。
