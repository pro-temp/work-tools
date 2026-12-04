# 第三方独立审查门禁

实现或反向审查实际产生代码改动，双方已通过且验收命令跑通后进入门禁。纯计划、纯只读审查与配置管理直接交付。以下命令从本 Skill 的 `scripts` 目录执行，`$work` 是待交付工作区，`$run` 是本单门禁运行目录。

## 配置与零开销短路

单独查询配置运行 `./gate-codex-loop.ps1 -Action check-config`。建账时加 `-RunDir $run`。返回 `should_skip: true` 即按账本原因免审，跳过快照、评分与审查。已触发的门禁保持锁定，修改本机配置不能免除本单复审。

多 worktree 的子单各自使用独立运行目录和相同批次 ID。在子单旁另设共享 `$run`，从主仓集成前开始执行：

```powershell
./gate-codex-loop.ps1 -Action check-config -RunDir $run -BatchId $batch
# 仅在启用独审时，集成前捕获主仓基线
./gate-codex-loop.ps1 -Action capture-baseline -WorkDir $work -RunDir $run -BatchId $batch
```

集成并联合验证后，在共享目录统一拍快照、评分和 finalize。对子单只查询配置时省略 `-RunDir`，避免生成待评分占位。单任务首轮的 `-CaptureBaseline` 用于区分用户已有修改；主控自行实施也可在修改前捕获基线。

配置默认在 `~/.config/codex-loop/config.json`，可由 `CODEX_LOOP_CONFIG` 指定。缺失表示未配置，损坏时按错误修正。先 show，按用户授权修改，再 doctor。设置并发上限本身不会启用独审。set-reviewer 替换指定 ID 的整条配置，编辑时保留其余设置。展示配置前去除密钥及含密钥的参数。

```powershell
./config-codex-loop.ps1 -Action show
./config-codex-loop.ps1 -Action set-concurrency -MaxConcurrency 6
./config-codex-loop.ps1 -Action set-gate -Threshold 7 -HighRiskFloor 3
./config-codex-loop.ps1 -Action set-reviewer -Reviewer independent -ReviewerJson '{"enabled":true,"display_name":"独立复核","adapter":"cli","command":"review-agent","args_template":["review"],"prompt_delivery":"stdin","model_args":["--model","{model}"],"effort_args":["--effort","{effort}"]}'
./config-codex-loop.ps1 -Action set-default -Reviewer independent
./config-codex-loop.ps1 -Action doctor
```

**CLI**。将示例程序换成本机真正的只读审查入口，相对路径以配置文件所在目录为准。默认 stdin 投递完整提示；文件投递选 `arg_file` 并在参数中放 `{prompt_file}`；原生程序可用 `arg_inline` 和 `{prompt}`。Windows 批处理使用 stdin 或文件。`args_template` 每项是一个参数，可引用 `{workdir}`、`{diff_file}`。本轮指定 `-Model` 或 `-Effort` 时须配置含对应占位符的 `model_args` 或 `effort_args`，缺少绑定将消耗一轮并记无定论。配置超时可用 `timeout_sec`。

**MCP**。审查者配置 `adapter: "mcp"`、`server_name`、`tool_name`。runner 返回 `adapter_handled_by_coordinator: true` 时，用本轮提示只读调用指定工具，保存本轮快照 ID，并通过 record-review 登记答复。工具故障也登记 INCONCLUSIVE。未接线的审查者可保存为禁用。使用内置 DSH 时见 [DSH 配置与诊断](adapters/dsh.md)。

## 快照和独立评分

单任务拍照使用下列命令，多 worktree 在 snapshot 后加 `-MultiWorktree`，`$work` 给主仓。旧基线无法归属的修改见 `attribution_warnings`，主控需核实既有未跟踪文件及嵌套仓的实际影响，无法判定时标记 inconclusive。

```powershell
$s = ./gate-codex-loop.ps1 -Action snapshot -WorkDir $work -RunDir $run | ConvertFrom-Json
```

用配置的 `assessor_model` 创建干净的只读独立评估者，仅提供本轮目标、验收条件、快照、净 Diff、规模统计、归属警告与必要源码。隔离主控倾向和已有审查结论。评估者及独审者仅静态核查源码和真实消费者，不执行测试、构建或验证命令。Windows 上用 rg 须显式给搜索路径。

| 维度 | 分值 |
| --- | --- |
| volume，由脚本计算 | 增删 ≤20 行且 ≤2 路径为 0，≤80 且 ≤4 为 1，≤250 且 ≤10 为 2，其余或多 worktree 为 3。 |
| scope，说明实际消费者 | 注释或独立测试为 0，单个内部组件 1，多个调用方或模块 2，跨系统、公共协议或持久化契约 3。 |
| risk，说明可达后果 | 无执行改变为 0，局部可逆 1，重要流程可恢复 2，实际触及权限、库存、金额、外部发送或核心写入 3，可达越权、不可逆损失或大范围一致性影响 4。 |

将实际评估 JSON 与本轮快照绑定。例如：

```powershell
$a = '{"scope":2,"risk":3,"confidence":"high","inconclusive":false,"rationale":"库存更新影响两个消费方","watch_points":["扣减"],"high_risk_path_evidence":"src/order.ts:42 调用库存扣减"}'
./gate-codex-loop.ps1 -Action record-score -RunDir $run -SnapshotId $s.snapshot_id -AssessmentJson $a
```

脚本合计 10 分，默认总分 ≥6 或实际执行路径 risk ≥3 时触发。仅凭风险下限触发须附 `high_risk_path_evidence`。低分可免审；证据不足或临界低置信度依账本交用户裁决。触发后降分仍须独审。

## 送审、复审、豁免与交付

```powershell
./run-third-party-review.ps1 -WorkDir $work -RunDir $run -SnapshotId $s.snapshot_id -Task $goal
# 外部 MCP 回执
./gate-codex-loop.ps1 -Action record-review -RunDir $run -SnapshotId $s.snapshot_id -ReviewJson $text
```

给审查者中性的验收目标、净 Diff、源码与已有实测结论。每条发现说明位置、可达操作、错误后果、修法与验证办法。JSON 回执含 verdict、summary 和 findings，发现用 severity、issue、evidence 和 suggestion。纯文本可单列 `VERDICT: PASS`、`VERDICT: CHANGES_REQUESTED` 或 `VERDICT: INCONCLUSIVE`，发现行用 `[BLOCKING]` 或 `[ADVISORY]`。两种格式选一。PASS 须无阻断，要求修改须有阻断，证据不足说明缺口。

主控逐项复核。成立的阻断先修复并实跑验收，重新 snapshot，把 `$s` 更新为新快照再送审。原快照申诉时保留原回执，逐项准备源码反证与复验办法。复审命令如下，`$appeal` 写明上轮每项如何解决或为何应撤回。

```powershell
./run-third-party-review.ps1 -WorkDir $work -RunDir $run -SnapshotId $s.snapshot_id -Task $goal -Appeal $appeal
./gate-codex-loop.ps1 -Action finalize -RunDir $run -WorkDir $work
```

独审每单最多两轮，申诉、超时和格式错误均占一轮。不得将旧回执贴到新快照。现场被改写要保留日志和现场，请用户决定。finalize 核对当前工作区；只有免审、最新快照获准或用户明确批准人工收口才可交付。用户明确接受风险后才可记录豁免，并对当前版本再次 finalize。

```powershell
./gate-codex-loop.ps1 -Action close-by-user -RunDir $run -WorkDir $work -Reason $userDecision
./gate-codex-loop.ps1 -Action finalize -RunDir $run -WorkDir $work
```

**用户裁决卡**

```text
需决定的事项　争议、无法归属、故障、篡改或轮次耗尽
当前版本　<snapshot_id>　评分　<volume + scope + risk>　已审　<N>/2
原结论与证据　<审查者、阻断项、源码位置或实测>
主控复核　<反证、验证结果、仍缺的事实>
选项与代价　<修复复验 / 配额内重审 / 明确接受风险收口>
建议　<推荐选项及理由>　请用户决定　<影响后续处理的具体选择>
```
