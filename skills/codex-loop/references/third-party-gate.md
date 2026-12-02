# 第三方独立审查门禁

主控负责这道交付门禁。实现闭环、反向审查后实际改过代码的闭环，在双方同意当前版本并通过验收命令后进入。纯计划、只读审查和配置管理直接交付。

多 worktree 的每个子单使用独立 RunDir，派单时传入同一 `-BatchId <批次ID>`。在子单目录旁另建共享门禁目录（如 `batch-*`），下文的 `$run` 在联合审查中始终指向该目录，`$work` 指向主仓。集成前记录主仓基线，集成并联合验证后用 `-MultiWorktree` 统一评一次。Viewer 按批次 ID 读取共享目录中的账本、回执和日志。

## 配置与零开销短路

只读查询用 `gate-codex-loop.ps1 -Action check-config`，省略 `-RunDir`。多 worktree 时不要先对子单目录执行带 `-RunDir` 的查询，这会在启用审查时留下无快照的 `pending_score` 占位。

单任务用 `gate-codex-loop.ps1 -Action check-config -RunDir $run` 初始化账本。联合门禁用 `gate-codex-loop.ps1 -Action check-config -RunDir $run -BatchId $batchId`。账本保存去除首尾空白的 `batch_id`，后续命令可省略该参数，显式传入另一非空 ID 会报错。子单派单时也使用去除首尾空白的 ID，Viewer 按原值区分大小写匹配。

`should_skip: true` 时账本记录 `skipped_unconfigured`，跳过补丁、评分与审查。禁用 risk_gate 同样免审，具体原因保存在 final_reason。默认审查者启用时优先使用，否则选择配置中的第一个启用者。已锁定的门禁继续锁定，修改配置不能免除本单复审。

管理命令读取 `CODEX_LOOP_CONFIG` 指定的文件，默认 `~/.config/codex-loop/config.json`，UTF-8 JSON、临时文件同目录 rename。文件缺失表示未配置，损坏或结构非法会报告错误。配置示例：

```json
{
  "version": 1,
  "risk_gate": { "enabled": true, "threshold": 6, "high_risk_floor": 3, "assessor_model": "flash" },
  "third_party_reviewers": {
    "default": "independent",
    "reviewers": {
      "independent": { "enabled": true, "display_name": "独立复核", "adapter": "dsh-headless",
        "sync_profile": "desktop", "patch_file": "dsh-review.patch.yml" }
    }
  }
}
```

自然语言例：“通过 codex-loop 把独审阈值改为 7”“停用 independent”“把 audit 设为默认”。主控先 show 定位目标，根据用户授权只更改相应字段，运行 doctor 核对可执行文件、patch 与只读预设。set-reviewer 替换指定 ID 的整条配置，编辑已有条目时保留其他设置。需删除某项时使用 remove-reviewer，明确清空整份配置时才使用 clear。凭据由用户在本机提供，反馈配置时省略 extra_env 值和含密钥的参数。

```powershell
./config-codex-loop.ps1 -Action show
./config-codex-loop.ps1 -Action set-gate -Threshold 7 -HighRiskFloor 3 -AssessorModel flash
./config-codex-loop.ps1 -Action set-reviewer -Reviewer independent -ReviewerJson '{"enabled":true,"display_name":"独立复核","adapter":"dsh-headless","sync_profile":"desktop","patch_file":"dsh-review.patch.yml"}'
./config-codex-loop.ps1 -Action set-default -Reviewer independent
./config-codex-loop.ps1 -Action disable-reviewer -Reviewer independent
./config-codex-loop.ps1 -Action enable-reviewer -Reviewer independent
./config-codex-loop.ps1 -Action doctor
```

### DSH 模型跟随与只读审查

DSH 始终以 `--profile headless` 启动，支持 `permission_mode`、`approval_policy` 和可选的只读审查补丁 `patch_file`。示例中的 `dsh-review.patch.yml` 是用户预先准备的文件，相对路径以 codex-loop 配置文件所在目录为准。可执行文件可由 `command` 指定，也可从 PATH 或 Windows 安装目录探测。

- `sync_profile: "desktop"` 让独审在每次启动时读取 Desktop 的选择。也可以填写其他单段 Profile 名，允许英文字母、数字、点、下划线和连字符，排除 `.` 与 `..`。省略或设为 `null` 即关闭同步。DSH 主目录依次取非空白的 `extra_env.DSH_HOME`、进程的 `DSH_HOME`、默认目录 `~/.dsh`。
- 启用同步时，从低到高依次应用 `$DSH_HOME/profiles/<sync_profile>/cordis.patch.yml`、可选的 `$DSH_HOME/cordis.patch.yml`、审查者的 `patch_file`。前两层只复制 `@deepseek-ai/dsh-base` 的 `agent-default-model`、`llm-pi-ai`、`llm-deepseek` 和 `llm-deepseek-account` 四个顶层配置块。DSH 原本先加载 home，再加载命令行补丁，因此临时 overlay 按 Profile、home 的顺序重放这些块。嵌套模型列表、注释与 `!!js` 保留原文。
- 有同步块时，启动参数为 `--profile headless --patch <tempOverlay> --patch <patch_file> --json`，随后传权限参数并从 stdin 读提示。两层都没有同步块时省略第一个 `--patch`，未配置审查补丁时省略第二个。临时文件只写入系统临时目录，进程结束后清理。审查补丁最后生效，主控在该文件与 headless 预设中核对沙箱、工具权限和凭据配置。
- 每层的 `agent-default-model.config` 整体覆盖前一层，其中 `model` 用于展示模型，`reasoningEffort` 用于展示档位。新配置省略档位时显示 `null`，仅修改 `disabled` 时沿用已有选择。回执的展示值逐字段优先取本轮 `-Model`、`-Effort`，其次取审查者的 `model`、`effort`，最后取补丁解析值。关闭同步时，补丁元数据只从 `patch_file` 提取。已有固定模型配置要改为跟随 Desktop 时，把审查补丁中的固定模型块移除，保留只读策略，并清除显式展示值。
- `doctor` 只读检查同步文件和审查补丁，返回 `sync_profile`、`sync_patch`、当前模型与档位。同步文件不可读时，`doctor` 标为不可用，`check-config` 仍可查询，缺少显式展示值的字段为 `null`。实际送审会记录 `inconclusive / review_error`。`check-config` 更新 Viewer 读取的 `gate-state.json`，每轮回执保留送审当时的值。

### CLI 适配器

CLI 设置 command、args_template 与 prompt_delivery，可选 model、effort、timeout_sec（默认 null，仅在显式配置正整数秒时启用超时杀进程树）、extra_env、notes。相对命令路径以配置文件所在目录为准。原生程序参数逐个传递。对 Windows 批处理使用 stdin 或 arg_file 投递多行提示，批处理不能可靠传递带引号、换行或变量展开符的任意文本。

| CLI 投递 | 配置 |
| --- | --- |
| stdin（默认） | 完整提示经标准输入发送。 |
| arg_file | 在参数模板放 `{prompt_file}`，UTF-8 提示文件运行后清理。 |
| arg_inline | 在参数模板放 `{prompt}`，包括空格、换行的完整提示作为一个参数传给原生程序。 |

模板也可使用 `{workdir}`、`{diff_file}`。MCP 预留 server_name 和 tool_name，runner 返回 `adapter_handled_by_coordinator: true`、快照 ID 与中性提示。主控只读调用指定工具，把回执交给 record-review，脚本对账工作区指纹。工具故障也要记 INCONCLUSIVE。

未接线的 CLI 或 MCP 可先保存为 `enabled: false`。启用 CLI 前须配置命令，启用 MCP 前须配置服务和工具名。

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
输出 {"verdict":"PASS","summary":"结论","findings":[]} 或逐项 {severity,issue,evidence,suggestion}。
也可输出 VERDICT: PASS | CHANGES_REQUESTED | INCONCLUSIVE（只选一项），逐行 [BLOCKING] / [ADVISORY]。
PASS 须无阻断，CHANGES_REQUESTED 须有阻断。证据不足说明缺口。请勿运行测试或修改工作区（写入、暂存、提交）。
```

1. 主控独立复核每个 [BLOCKING] 的源码、调用路径与复现。成立就修复并跑验收，再 snapshot。代码有变，原 PASS 即失效。对不成立的结论，保留原回执，在 `-Appeal` 中逐项列出引用、反证及复验方法，连同当前快照请独审者重新裁定。复审明确说明前一轮每项阻断如何解决或撤回。纯建议不拦截。
2. 每单独审最多两轮，申诉、超时和格式错误均占一轮。子进程超时杀整棵树，非零退出、NDJSON 会话不一致、结尾未完成或回执矛盾均记 inconclusive。工作区指纹覆盖 HEAD、status、已暂存及未暂存补丁、未跟踪内容。发生篡改标 workspace_tampered，保留日志和现场，停下让用户决定如何处理变更。
3. 外部回执用 `gate-codex-loop.ps1 -Action record-review -RunDir $run -SnapshotId $id -ReviewJson $text`，禁止把旧回执贴到新快照。MCP 指纹取自本轮送审。第三方回执和日志分别存入 third-party-review-N.json / .log，整单状态在 gate-state.json。账本保存评分阈值和审查者标识，凭据留在配置端。
4. 交付前执行 `gate-codex-loop.ps1 -Action finalize -RunDir $run -WorkDir $work`。已有独立实测 ID 时也可传 `-SnapshotId`。只接受 skipped_unconfigured、最新 skipped_low、最新无未决阻断的 passed，或用户明确 closed_by_user。ok 为 false 时不能宣告交付。用户明确豁免后执行 `-Action close-by-user -RunDir $run -Reason "用户决定及依据"`，保留原独审发现。若工作区又有变化，同传 `-WorkDir $work` 将豁免绑定到当前版本，随后 finalize。脚本记录阻断或无定论的回执后返回非零退出码。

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
