# 第三方独立审查门禁

主控负责这道交付门禁。实现闭环、反向审查后实际改过代码的闭环，在双方同意当前版本并通过验收命令后进入。纯计划、只读审查和配置管理直接交付。

多 worktree 的每个子单使用独立 RunDir，派单时传入同一 `-BatchId <批次ID>`。在子单目录旁另建共享门禁目录（如 `batch-*`），下文的 `$run` 在联合审查中始终指向该目录，`$work` 指向主仓。集成前记录主仓基线，集成并联合验证后用 `-MultiWorktree` 统一评一次。Viewer 按批次 ID 读取共享目录中的账本、回执和日志。

## 配置与零开销短路

只读查询用 `gate-codex-loop.ps1 -Action check-config`，省略 `-RunDir`。多 worktree 时不要先对子单目录执行带 `-RunDir` 的查询，这会在启用审查时留下无快照的 `pending_score` 占位。

单任务用 `gate-codex-loop.ps1 -Action check-config -RunDir $run` 初始化账本。联合门禁用 `gate-codex-loop.ps1 -Action check-config -RunDir $run -BatchId $batchId`。账本保存去除首尾空白的 `batch_id`，后续命令可省略该参数，显式传入另一非空 ID 会报错。子单派单时也使用去除首尾空白的 ID，Viewer 按原值区分大小写匹配。

`should_skip: true` 时账本记录 `skipped_unconfigured`，跳过补丁、评分与审查。禁用 risk_gate 同样免审，具体原因保存在 final_reason。默认审查者启用时优先使用，否则选择配置中的第一个启用者。已锁定的门禁继续锁定，修改配置不能免除本单复审。

管理命令读取 `CODEX_LOOP_CONFIG` 指定的文件，默认 `~/.config/codex-loop/config.json`，UTF-8 JSON、临时文件同目录 rename。文件缺失表示未配置，损坏或结构非法会报告错误。下例假定本机只读包装程序 `review-agent review` 从 stdin 读取提示，支持 `--model` 和 `--effort`。将程序名和参数换成本机实际入口。

```json
{
  "version": 1,
  "max_concurrency": 4,
  "risk_gate": { "enabled": true, "threshold": 6, "high_risk_floor": 3, "assessor_model": "flash" },
  "third_party_reviewers": {
    "default": "independent",
    "reviewers": {
      "independent": { "enabled": true, "display_name": "独立复核", "adapter": "cli",
        "command": "review-agent", "args_template": ["review"], "prompt_delivery": "stdin",
        "model_args": ["--model", "{model}"], "effort_args": ["--effort", "{effort}"] }
    }
  }
}
```

自然语言例：“通过 codex-loop 把并发数改成 6”“通过 codex-loop 把独审阈值改为 7”“停用 independent”“把 audit 设为默认”。主控先 show 定位目标，根据用户授权只更改相应字段，运行 doctor 核对本机可执行文件与配置的可用性。`max_concurrency` 默认 `4`，可省略以沿用默认值；仅设置并发上限不会启用第三方审查。set-reviewer 替换指定 ID 的整条配置，编辑已有条目时保留其他设置。需删除某项时使用 remove-reviewer，明确清空整份配置时才使用 clear。凭据由用户在本机提供，反馈配置时省略 extra_env 值和含密钥的参数。

```powershell
./config-codex-loop.ps1 -Action show
./config-codex-loop.ps1 -Action set-concurrency -MaxConcurrency 6
./config-codex-loop.ps1 -Action set-gate -Threshold 7 -HighRiskFloor 3 -AssessorModel flash
./config-codex-loop.ps1 -Action set-reviewer -Reviewer independent -ReviewerJson '{"enabled":true,"display_name":"独立复核","adapter":"cli","command":"review-agent","args_template":["review"],"prompt_delivery":"stdin","model_args":["--model","{model}"],"effort_args":["--effort","{effort}"]}'
./config-codex-loop.ps1 -Action set-default -Reviewer independent
./config-codex-loop.ps1 -Action disable-reviewer -Reviewer independent
./config-codex-loop.ps1 -Action enable-reviewer -Reviewer independent
./config-codex-loop.ps1 -Action doctor
```

### CLI 适配器

CLI 设置 command、args_template 与 prompt_delivery，可选 model、effort、timeout_sec（默认 null，仅在显式配置正整数秒时启用超时杀进程树）、extra_env、notes。相对命令路径以配置文件所在目录为准。原生程序参数逐个传递。对 Windows 批处理使用 stdin 或 arg_file 投递多行提示，批处理不能可靠传递带引号、换行或变量展开符的任意文本。

| CLI 投递 | 配置 |
| --- | --- |
| stdin（默认） | 完整提示经标准输入发送。 |
| arg_file | 在参数模板放 `{prompt_file}`，UTF-8 提示文件运行后清理。 |
| arg_inline | 在参数模板放 `{prompt}`，包括空格、换行的完整提示作为一个参数传给原生程序。 |

`args_template` 保留每个参数的边界，只展开 `{workdir}`、`{diff_file}`、`{prompt_file}`、`{prompt}`。`{model}` 和 `{effort}` 在这个模板中保留字面值。

`model_args` 与 `effort_args` 各自接受一组非空字符串，至少一项含对应的 `{model}` 或 `{effort}`。模型和档位分别取本轮非空的 `-Model`、`-Effort`，否则取配置的 `model`、`effort`，并去除首尾空白。有值且配置了绑定时，先加入模型组、再加入档位组。两组位于模板末尾，遇到模板中第一个独立的 `--` 时插在它之前。例如模板 `["review","--","{prompt}"]` 配合示例绑定会得到 `review --model M --effort E -- <完整提示>`。

显式传入非空 `-Model` 或 `-Effort` 时，缺少对应绑定会在启动前记为 `inconclusive / review_error`，提示缺少的字段，并占用本轮。旧 CLI 仅将 `model`、`effort` 用作展示标签时，省略本轮覆写即可照常运行。v1 原有跨适配器字段继续按旧规则校验，已有补丁路径仍由 doctor 检查。两项新绑定仅适用于 CLI。

**对接已有 Agent**。为审查进程配置只读工具权限，让 stdout 返回审查正文。最短有效结果是 `VERDICT: PASS` 或 `{"verdict":"PASS","findings":[]}`。

| 入口 | CLI 配置要点 |
| --- | --- |
| Claude Code | `command: "claude"`，`args_template: ["-p","--output-format","text"]`，通过 stdin 投递。[非交互调用](https://code.claude.com/docs/en/headless) |
| Gemini CLI | `command: "gemini"`，`args_template: ["-p","审查标准输入中的补丁","--output-format","text"]`，完整材料走 stdin。[Headless 模式](https://geminicli.com/docs/cli/headless/) |
| OpenCode | 对原生可执行文件用 `command: "opencode"`、`args_template: ["run","--","{prompt}"]`、`prompt_delivery: "arg_inline"`。绑定模型时设 `model_args: ["--model","{model}"]`。[CLI 入口](https://opencode.ai/docs/cli) |
| 自定义包装脚本 | 例如 `command: "node"`，`args_template` 第一项写脚本绝对路径。脚本从 stdin 读完整提示，按下游协议取出最终答复写到 stdout，失败时返回非零退出码。 |

### MCP 适配器

设置 `adapter: "mcp"`、`server_name`、`tool_name`。runner 返回 `adapter_handled_by_coordinator: true`、快照 ID 和提示。主控只读调用该工具，将答复交给 `record-review` 对账指纹。工具故障也要登记 `INCONCLUSIVE`。未接线的 CLI 或 MCP 可先保存为 `enabled: false`。

### 可选内置适配器

使用 DSH 的配置、模型同步和诊断见 [DSH Headless 独立审查](./adapters/dsh.md)。

## 导出快照与独立评分

普通派单的 `-CaptureBaseline` 在首轮保留原始 Git 字节。多 worktree 的子单均通过后，在主仓集成前初始化共享门禁。启用独审时执行 `gate-codex-loop.ps1 -Action capture-baseline -WorkDir $work -RunDir $run -BatchId $batchId`。该命令也可在主控自己改代码前单独使用。已完整记录的基线会保留。

下面的命令为集成后的主仓拍快照并评分。单任务快照只需 `-WorkDir $work -RunDir $run`。

```powershell
$s = ./gate-codex-loop.ps1 -Action snapshot -WorkDir $work -RunDir $run -BatchId $batchId -MultiWorktree | ConvertFrom-Json
$a = '{"scope":2,"risk":3,"confidence":"high","inconclusive":false,"rationale":"库存写入和调用方均受影响","watch_points":["并发扣减"],"high_risk_path_evidence":"src/order.ts:42 调用库存扣减写入口"}'
./gate-codex-loop.ps1 -Action record-score -RunDir $run -SnapshotId $s.snapshot_id -AssessmentJson $a
```

快照从基线 HEAD 依次重放派单前的 cached 与 unstaged 补丁，用私有 Git 索引及对象目录与当前最终文件树比较。无基线时取当前 HEAD 的工作区差异。final-diff.patch 包含二进制补丁，diff-stat.txt 给出文件规模。暂存与未暂存编辑按交付版本合并计数。RunDir 自身排除在交付物之外。旧基线对既有未跟踪路径只有名称，其原内容无法复原，快照列出 attribution_warnings 并绑定这些路径的当前内容指纹，不将既有文件当作本单新增。缺失或无法重放的基线会明确标注归属问题。主控核实警告，无法还原影响时评分填 inconclusive。snapshot_id 是最终补丁字节（含归属信息）的 SHA-256。

子模块在父仓补丁里只记录提交指针。已初始化的嵌套仓如有未提交内容，脚本在归属警告中列出路径与指纹，审查者需打开该仓源码核验。嵌套内容变化会使旧快照失效。

| 维度 | 分值依据 |
| --- | --- |
| volume 0–3，脚本计算 | 增删合计 ≤20 行且 ≤2 个路径为 0，≤80 且 ≤4 为 1，≤250 且 ≤10 为 2，其余或多 worktree 为 3。二进制文件计路径。 |
| scope 0–3 | 0 仅注释、独立测试等；1 单个内部组件；2 多个调用方或模块；3 跨系统、公共协议或持久化契约。以真实消费者说明。 |
| risk 0–4 | 0 无执行行为改变；1 局部可逆行为；2 影响重要流程但有明确恢复路径；3 实际触及权限、库存、金额、外部发送或核心写入；4 有可达的越权、不可逆损失或大范围一致性后果。标明调用路径。 |

**轻量子代理提示词**。主控创建干净、只读的独立子代理，采用配置的 assessor_model。只给它目标、验收条件、净 diff、规模统计、归属警告及所需源码读取权限。隔离本轮讨论、原审结论、候选评分与审查者意见。

```text
只读核对快照 <snapshot_id>，目标 <目标>，验收 <条件>。阅读随附的净 diff、统计、归属警告及受影响调用方。
仅做只读源码静态核查，不要运行测试脚本、构建或验证命令；使用 rg 时务必显式传入搜索路径（如 .），避免无路径读取 stdin 挂起。
按上表独立评 scope 0–3 和 risk 0–4。标明真实执行路径的 file:line、调用方及风险后果。
只输出 JSON，含 scope、risk、confidence (high/medium/low)、inconclusive (布尔)、rationale、watch_points (字符串数组)，
已定位高风险路径时加 high_risk_path_evidence。无法判断则说明缺少的事实。规模和总分由脚本计算。
```

总分 = volume + scope + risk。默认总分 ≥6 或实际执行路径风险 ≥3 触发。单凭风险下限触发时须有 high_risk_path_evidence。阈值分别可设为 0–10 和 0–4。无法给出结论、单凭风险下限却缺路径证据，或未锁定时低置信度且处于临界区，交用户裁决。临界区取「总分减阈值」与「风险减下限」较大者的 −1 至 +1，任一维度明确超线时即可送审。低于两线时记 skipped_low。一旦 trigger，后续降分仍须独审。没有派单基线时，第一次快照会固定当时的 HEAD，后续提交也参与交付比对。

## 送审、反证与交付

运行 `run-third-party-review.ps1 -WorkDir $work -RunDir $run -SnapshotId $s.snapshot_id -Task $goal`。独立审查只做只读源码静态核验，不运行测试、构建或验证脚本；送审材料控制在验收目标、净 diff、源码与主控已有实测结论，保留旧版本结论绑定的 snapshot_id。中性送审模板：

```text
请独立只读静态审查快照 <snapshot_id>。目标 <目标及验收>。净 diff <内容>。仅对照现行源码、真实调用方与已有实测结论核验，不要运行测试脚本、构建或验证命令。
每条发现给出位置、可达操作、错误后果、修法与验证。实证违反现行契约标 blocking，风格或扩边界建议标 advisory。
输出格式二选一，不要混用。优先仅输出一个纯 JSON 对象 {"verdict":"PASS|CHANGES_REQUESTED|INCONCLUSIVE","summary":"结论","findings":[{"severity":"blocking|advisory","issue":"问题","evidence":"证据","suggestion":"建议"}]}，不要在 JSON 前后附加说明或 VERDICT: 行。
仅当选择纯文本格式时，单列 VERDICT: PASS、VERDICT: CHANGES_REQUESTED 或 VERDICT: INCONCLUSIVE 中的一行，每条发现单独一行，以 [BLOCKING] 或 [ADVISORY] 开头。
PASS 须无阻断，CHANGES_REQUESTED 须有阻断。证据不足说明缺口。请勿运行测试或修改工作区（写入、暂存、提交）。
```

1. 主控独立复核每个 [BLOCKING] 的源码、调用路径与复现。成立就修复并跑验收，再 snapshot。代码有变，原 PASS 即失效。对不成立的结论，保留原回执，在 `-Appeal` 中逐项列出引用、反证及复验方法，连同当前快照请独审者重新裁定。复审明确说明前一轮每项阻断如何解决或撤回。纯建议不拦截。
2. 每单独审最多两轮，申诉、超时和格式错误均占一轮。子进程超时杀整棵树，非零退出、适配器报告输出无效或回执矛盾均记 inconclusive。工作区指纹覆盖 HEAD、status、已暂存及未暂存补丁、未跟踪内容。发生篡改标 workspace_tampered，保留日志和现场，停下让用户决定如何处理变更。
3. 外部回执用 `gate-codex-loop.ps1 -Action record-review -RunDir $run -SnapshotId $id -ReviewJson $text`，禁止把旧回执贴到新快照。MCP 指纹取自本轮送审。第三方回执和日志分别存入 third-party-review-N.json / .log，整单状态在 gate-state.json。账本保存评分阈值和审查者标识，凭据留在配置端。
4. 交付前执行 `gate-codex-loop.ps1 -Action finalize -RunDir $run -WorkDir $work`。已有独立实测 ID 时也可传 `-SnapshotId`。只接受 skipped_unconfigured、最新 skipped_low、最新无未决阻断的 passed，或用户明确 closed_by_user。ok 为 false 时不能宣告交付。用户明确豁免后执行 `-Action close-by-user -RunDir $run -Reason "用户决定及依据"`，保留原独审发现。若工作区又有变化，同传 `-WorkDir $work` 将豁免绑定到当前版本，随后 finalize。脚本记录阻断或无定论的回执后返回非零退出码。

每次送审将已校验的 `final-diff.patch` 原样保存为 `third-party-review-N.patch`。每轮提示均附上完整当前净 diff、工作区路径和改动概览。上轮为 `inconclusive` 且没有发现时，下一轮按完整独立审查重试。上轮已有结论或发现时，复审按 blocking、advisory 分组列出发现。同快照申诉优先核对主控反证。快照变化且有上轮补丁时，逐文件列出新增、移出、内容变化及补丁完全一致的路径。

送审前，runner 将本轮占位、进入 runner 的 `started_at` 和快照校验耗时写入账本。适配器首次报告就绪时，runner 再写一次账本，记录 `review_started_at`、`pre_fingerprint_ms` 和 `startup_ms`。收尾时，本轮 JSON 与账本保留这些字段并记录 `finished_at`。三个时间戳均为 ISO 8601 UTC。MCP 交接也保留 `started_at`，到登记外部回执时记录 `finished_at`，两者之差包含等待外部工具的时间。

回执与账本的 `timings_ms` 使用单调时钟，单位为整数毫秒。日志首部的 `timings_ms=<JSON>` 可直接对照同轮 stdout。

| 字段 | 测量区间 |
| --- | --- |
| `snapshot_verify_ms` | 读取净补丁、核对 SHA-256 并重算工作区快照 |
| `pre_fingerprint_ms` / `post_fingerprint_ms` | 启动前采集工作区指纹 / 退出后复查指纹 |
| `startup_ms` / `review_run_ms` | spawn 至适配器从 stdout 识别首个就绪或会话事件 / 该事件至进程关闭 |
| `process_ms` | spawn 至进程关闭 |
| `total_ms` | 进入 runner 至清理临时文件、准备写回执；MCP 计至交接，返回回执时另测退出后指纹 |

未执行的阶段记为 `null`。适配器未上报就绪事件时，`startup_ms` 和 `review_run_ms` 均为 `null`。直接用 `record-review` 登记的外部回执没有 runner 计时。回执按适配器实际提供的数据记录 `reviewer_session_id`、`usage` 及事件计数 `metrics.steps`、`metrics.tool_calls`。

**用户裁决卡**

```text
需要决定的事项　<争议、无法归属、故障、篡改或轮次耗尽>
当前版本　<snapshot_id>　评分　<规模 + 范围 + 风险>　已审　<N>/2
原结论与证据　<审查者、阻断项、file:line / 实测>
主控核验与反证　<真实操作、结果与仍缺的事实>
可选处理与代价　<修复并复验 / 有剩余配额时重审 / 明确接受风险人工收口>
建议与理由　<推荐选项及其影响>
请用户决定　<一个会改变处理方式的问题>
```
