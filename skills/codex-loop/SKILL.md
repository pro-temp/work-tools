---
name: codex-loop
description: >-
  手动触发的 Antigravity 与 Codex 协作，支持派单实现、只读反向审查、双盲独立方案和本地配置管理。
  用户明确要求派给 Codex、让 Codex 审查或独立出方案，或要求管理 codex-loop 配置时启用。讨论、查看或修改本 Skill 本身不触发派单。
---

# Codex 派单与验收

协调端（如 Antigravity）与用户商定目标、选择模式、派单并核对实际交付。执行端（Codex CLI 或 Desktop）直接完成收到的任务，**禁止调用 run-codex.ps1 递归派单**；通过脚本启动时按[回执契约](references/codex-handoff.schema.json)返回。下文命令从本 Skill 的 `scripts` 目录运行，工作区、任务书与运行目录使用绝对路径。

## 选择模式与入口

| 用户要的结果 | 任务书与调用 |
| --- | --- |
| 实现或修复 | `./run-codex.ps1 -TaskKind implement -WorkDir $work -RunDir $run -PromptFile $brief -CaptureBaseline -ReportStartup`。首轮记录基线，以便严审时扣除既有修改。 |
| 现有代码或 Diff 的审查结论 | `./run-codex.ps1 -TaskKind review -WorkDir $work -RunDir $run -PromptFile $brief -ReportStartup`。指定待审提交或工作区范围，附目标、约束与已有实测。 |
| 独立方案与取舍 | `./run-codex.ps1 -TaskKind plan -WorkDir $work -RunDir $run -PromptFile $brief -ReportStartup`。新开会话，按下文双盲协议分别定稿。 |

使用[封装入口](scripts/run-codex.ps1)按会话 ID 续接，禁止手拼 `codex exec` 或使用 `--last`。plan 和 review 只读目标项目，运行记录仍写入运行目录。严格要求整机零写入时，在已打开的独立会话中返回文本。implement 按授权选择权限，项目内默认 `yolo`，需要沙箱边界时用 `workspace`，只读排查用 `readonly`。涉及系统设置或安装升级时使用 `auto` 或由主控代执行已批准的具体命令。模型、推理档位沿用本机配置，用户指定时才覆盖。

任务书写到 UTF-8 文件，首行用能在侧栏辨认的标题。执行端看不到主聊天，需写清用户目标、允许改动的范围、已有接口和调用方、验收命令及哪些行为需要单独授权。接口清楚、可独立验证的模块可整块派发，主控负责与用户交流和最终 UI、文案验收。执行端核对同类入口、配置和说明，改完用旧名称反搜。若证据表明任务前提有误，先完成独立部分，再附源码位置与替代方案返回主控裁定。

## 启动链接与桌面接手

每轮都传 `-ReportStartup`。启动信息在 stderr，最终 JSON 在 stdout。取得本轮 `CODEX_DESKTOP_URL` 或已确认的 `desktop_url` 后，立即把实际 URI 同时用作链接文字和地址，首轮标明已派单，返工注明轮次；换会话后发新链接。脚本输出 `CODEX_VIEWER_PILL` 或状态中有 `viewer_pill` 时，把返回的胶囊原样附在同一条启动消息中。

后台运行而链接尚未就绪时，从本轮 `CODEX_STARTUP` 取 `status_file` 和 `runner_pid`，运行 `./wait-desktop-link.ps1 -StatusFile $statusFile -RunnerPid $runnerPid`；若该命令也在后台，等它自己的命令 ID。短任务可从本轮 finished 摘要取链接。启动失败则读本轮错误，避免把上一轮链接当作已启动。通知后保持主聊天可接收输入，收到后台终态继续验收。只看进度可用侧栏，用户要在桌面接手时停止自动返工、等活动轮退出，并保留绑定的工作树。

## 运行中纠偏和停止

使用 [steer-codex.ps1](scripts/steer-codex.ps1) 把新要求送进在跑的 app-server 轮次，多单并发按子单名或模块选择 `$run`；目标确有歧义才问用户。

```powershell
./steer-codex.ps1 -RunDir $run -Action steer -Message $correction
./steer-codex.ps1 -RunDir $run -Action interrupt
```

用户要求停后改做另一项时，可在 interrupt 后带 `-FollowUp $replacement`。区分已接收或排队与 `applied_in_turn`，按实际回执报告。若轮次已结束，等终态后用原会话补发。旧 exec 引擎不支持轮中纠偏，告知用户后等本轮结束续跑，或按用户授权中止。

## 受控并发与工作树

只有各单都有独立交付物、验收命令，且互不依赖尚未完成的接口、不会争写同一锁文件、生成物、端口或数据库时才并发。每单给独立 `-RunDir`，同批用同一 `-BatchId` 和不同 `-SubtaskId`。并发上限取本地配置（默认 4），满槽的任务排队，有单结束即补位。只读任务或不同仓库可直接派发。同仓并发写必须通过 [worktree-codex.ps1](scripts/worktree-codex.ps1) 物理隔离。

1. 用 `./worktree-codex.ps1 -Action prepare -RepoDir $repo -BatchId $batch -SubtaskId A` 准备工作树。主仓有未提交改动时先对照脏文件清单；依赖其中内容就串行，无关才显式 `-BasePolicy head`。目录联接共享可写，只有确认不会写该目录或缓存时才用 `-LinkDirs`。
2. 将返回的 `worktree_path` 传入实现入口的 `-WorktreePath`，同时传主仓 `-WorkDir`、批次和子单 ID。单项完成便用 `./worktree-codex.ps1 -Action inspect -WorktreePath $tree` 检查真实改动并验收。返工沿用原会话、运行目录和工作树。
3. 各单通过后，按下文门禁要求先留主仓基线，再逐单运行 `./worktree-codex.ps1 -Action integrate -RepoDir $repo -WorktreePath $tree -DryRun`，通过才去掉 `-DryRun` 应用。HEAD 漂移、脏文件重叠或补丁冲突时复核并解决后再集成。
4. 主仓联合验证通过、确认集成完整后，使用 `./worktree-codex.ps1 -Action cleanup -RepoDir $repo -WorktreePath $tree -Force` 清理。桌面接手或仍在使用中的工作树须保留。

## 三态分流与返工

先看运行 `state`，核对 `effective` 中的实际权限和模型。运行失败时读 `errors` 与 `suggested_action` 处理，确认启动和结束状态后再验收回执。续跑用 `./run-codex.ps1 -WorkDir $work -SessionId $id -RunDir $run -PromptFile $reply -ReportStartup`，除非授权改变，沿用原权限和工作区。

- `needs_input`。核对用户已有决定、代码与现行契约；可逆的实现选择由主控决定后续跑。业务范围仍有歧义，或硬证据推翻任务前提时，把事实、可选处理与实际代价交用户选择。
- `needs_permission`。先做完独立部分，只就未授权的具体命令、路径、影响与可逆性请示。获批后优先代执行该命令并回传结果，需要扩大作业范围才调整权限。
- `done`。实现进入净 Diff 严审；只读审查核验发现；方案进入双盲合并。执行端标记完成后，主控仍须独立核验。

实现严审按[两条红线和打回格式](references/review-rubric.md)核对首轮基线、暂存和未暂存差异、新文件与实测输出。逐项核查新增防御的真实调用依据、字段读点、同类入口以及验证范围。必要的上游检查和错误恢复应保留。给每个阻断项稳定 ID，分开写事实和建议，在原会话要求修复并实跑。已接受和契约内的部分采纳当轮落实，异议逐条举证，主控裁决。每项只质证一次，执行最终裁决时发现新的硬反证才再提请裁定。

实现最多返工两轮（含首轮共三次常规调用）。末轮集中复查原问题及新回归。只剩局部清理时主控收尾并复验；根因未解或改动持续扩大时熔断，提供已尝试步骤、失败证据与可选方案。反向审查最多两轮，区分有可达后果的 `[BLOCKING]` 和 `[ADVISORY]`。核实发现后按原授权行动，纯审查只交付结论；超出现有契约的建议单列代价，待用户决定。

## 第三方门禁与最终交付

代码改动通过双方验收后，用 `./gate-codex-loop.ps1 -Action check-config -RunDir $run` 建账。纯查询配置时省略运行目录，未配置审查者直接免审。多 worktree 在主仓集成前用共享目录与批次 ID 建账，启用独审时先 capture-baseline，集成并联合验证后统一 snapshot、评分。子单各自的运行目录不建立联合门禁占位。

按[第三方门禁](references/third-party-gate.md)将最终净 Diff 交独立只读评估者。达到阈值或触及高风险路径时，锁定快照送审。独审静态核查源码，修复由实施方执行并验证，再以最新快照复审。证据不足、现场被改写或两轮独审后仍有阻断，交用户裁决。交付前执行 finalize。主控说明结果、实际检查、行为假设及未验证之处，有桌面链接时附上供用户继续。

## 双盲方案

主控与 Codex 只共享用户原话、必要背景、同一基线与验收目标。新会话的任务书不得包含主控草案、判断、候选排名或倾向。**主控先定下自己的初稿，之后才可查看 Codex 事件流或回执**。双方分别给出推荐方案、证据、代价与验证办法。

两稿齐后逐项标明主张、来源、采用或舍弃的理由和代码证据，列出双方一致、保留主控、采纳 Codex 及需用户裁决的分歧。只对会改变选择的分歧做一次定向复核。契约外兼容、拦截或额外预检须单列取舍。用户拍板后另开 implement 会话或由主控实施。

## 本地配置

通过 [config-codex-loop.ps1](scripts/config-codex-loop.ps1) 管理 `~/.config/codex-loop/config.json`，可用 `CODEX_LOOP_CONFIG` 指定文件。先 `-Action show` 定位配置，只修改用户指定的并发上限、审查者或阈值，最后 `-Action doctor` 核对。
