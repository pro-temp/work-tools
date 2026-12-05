# 第三方独立审查门禁

实现闭环或反向审查后实际产生代码改动，在双方同意当前版本并通过验收命令后进入门禁。纯计划、纯只读审查与配置管理直接交付。下文命令从本 Skill 的 `scripts` 目录执行，`$work` 是待交付工作区，`$run` 是本单门禁运行目录。

## 配置与零开销短路

- **纯查询配置**：运行 `./gate-codex-loop.ps1 -Action check-config`（省略 `-RunDir`）。
- **单任务建账**：运行 `./gate-codex-loop.ps1 -Action check-config -RunDir $run`。返回 `should_skip: true` 即按账本原因（`skipped_unconfigured` 或禁用）免审，跳过快照、评分与审查。默认审查者启用时优先选用，否则取首个启用的审查者。**已触发并锁定的门禁不可通过修改本机配置撤销。**
- **多 worktree 联合门禁**：每个子单用独立 RunDir 与相同 `-BatchId`（去除首尾空白，Viewer 按原值区分大小写匹配）；**切勿对子单目录执行带 `-RunDir` 的 `check-config`**，以免留下无快照的 `pending_score` 占位。应在子单旁另建共享门禁目录 `$run`，在主仓集成前建账并捕获主仓基线，集成并联合验证后再统一 `snapshot -MultiWorktree`、评分与 `finalize`：

```powershell
./gate-codex-loop.ps1 -Action check-config -RunDir $run -BatchId $batch
# 仅在启用独审时，集成前捕获主仓基线
./gate-codex-loop.ps1 -Action capture-baseline -WorkDir $work -RunDir $run -BatchId $batch
```

单任务首轮的 `-CaptureBaseline` 自动留存原始 Git 字节；主控自行实施也可在改代码前单独执行 `capture-baseline`（已有完整基线会被保留）。

**本地配置管理**：读取 `CODEX_LOOP_CONFIG`（默认 `~/.config/codex-loop/config.json`）。缺失表示未配置，损坏会报错。先 `show` 定位目标，按用户授权只改对应字段，再 `doctor` 核验。仅调整 `max_concurrency`（默认 `4`）不会启用独审；`set-reviewer` 替换指定 ID 整条配置，编辑已有项须保留其余字段；删除单条用 `remove-reviewer`，清空整份才用 `clear`。展示配置前去除 `extra_env` 密钥及含密钥的参数。

```powershell
./config-codex-loop.ps1 -Action show
./config-codex-loop.ps1 -Action set-concurrency -MaxConcurrency 6
./config-codex-loop.ps1 -Action set-gate -Threshold 7 -HighRiskFloor 3 -AssessorModel flash
./config-codex-loop.ps1 -Action set-reviewer -Reviewer independent -ReviewerJson '{"enabled":true,"display_name":"独立复核","adapter":"cli","command":"review-agent","args_template":["review"],"prompt_delivery":"stdin","model_args":["--model","{model}"],"effort_args":["--effort","{effort}"]}'
./config-codex-loop.ps1 -Action set-default -Reviewer independent
./config-codex-loop.ps1 -Action disable-reviewer -Reviewer independent
./config-codex-loop.ps1 -Action enable-reviewer -Reviewer independent
./config-codex-loop.ps1 -Action remove-reviewer -Reviewer independent
./config-codex-loop.ps1 -Action doctor
```

- **CLI 适配器**：设置 `command`、`args_template`、`prompt_delivery`（默认 `stdin`，可选 `arg_file` 配 `{prompt_file}`、原生可执行程序 `arg_inline` 配 `{prompt}`；Windows 批处理用 `stdin` 或 `arg_file`），可选 `model`、`effort`、`model_args`、`effort_args`、`timeout_sec`（正整数秒时超时杀整棵进程树）。相对命令路径以配置文件目录为准。`args_template` 仅展开 `{workdir}`、`{diff_file}`、`{prompt_file}`、`{prompt}`。显式传 `-Model` / `-Effort` 却缺对应 `model_args` / `effort_args` 绑定时，会消耗一轮并记 `inconclusive`。
- **MCP 适配器**：配置 `adapter: "mcp"`、`server_name`、`tool_name`。runner 返回 `adapter_handled_by_coordinator: true` 与提示后，主控只读调用该工具，再通过 `record-review` 绑定本轮快照 ID 与指纹（工具故障也登记 `INCONCLUSIVE`）。未接线的审查者可保存为 `enabled: false`。
- **内置 DSH 适配器**：配置、模型同步与诊断见 [DSH 配置与诊断](adapters/dsh.md)。

**可选 Jev 快筛**。在 `risk_gate` 设置以下字段。显式启用后，`assess` 会把目标与验收、快照 ID、规模、统计和净 diff 发往指定端点。[TypeSafe API 契约](https://api.typesafe.ai/redoc)

| 字段 | 取值与默认值 |
| --- | --- |
| `assessor_provider` | 默认 `subagent`。设为 `typesafe` 启用 Jev，回退子代理仍用 `assessor_model`。 |
| `jev_model` | 默认 `jev-1.14.0`，可指定其他非空模型名或别名。 |
| `jev_api_key` | 手动在本地 JSON 填非空字符串；省略或设为 `null` 时读取 `TYPESAFE_API_KEY`。密钥没有 CLI 参数。 |
| `jev_endpoint` | 默认 `https://api.typesafe.ai/v1/systemone`。支持 HTTPS，环回 `127.0.0.1`、`localhost`、`[::1]` 支持 HTTP。 |
| `jev_timeout_sec` | 整数 1–2147483，默认 15 秒。请求与正文读取共用该时限，仅当连接在 TLS 握手建立前以 `ECONNRESET` 断开时，在剩余时间内补发一次。 |
| `jev_long_context` | 默认 `false`。启用后发送长上下文请求头。 |

`show` 掩码显示 Jev 密钥，`set-gate` 修改其他字段会保留原值。`doctor.assessor` 离线报告模型、密钥来源和可用性。门禁账本只记公开设置。独审进程仅在其自身 `extra_env` 显式配置时获得该环境密钥。用 `set-reviewer` 替换已有项时须填写要保留的密钥原值。配置校验会拒绝 Jev 密钥字段中的 `[REDACTED]`。

## 导出快照与独立静态评分

单任务拍快照省略 `-MultiWorktree`；多 worktree 集成并联合验证后在共享目录加 `-MultiWorktree`，`$work` 指向主仓：

```powershell
$s = ./gate-codex-loop.ps1 -Action snapshot -WorkDir $work -RunDir $run | ConvertFrom-Json
```

快照用私有 Git 索引重放首轮基线并与当前工作区比对（排除 RunDir 本身）；若存在 `attribution_warnings`（旧基线既有未跟踪文件、缺失基线或嵌套子仓未提交变更），主控须核实影响，无法归属时评分标 `inconclusive`。`snapshot_id` 为净补丁及归属信息的 SHA-256。

| 维度 | 分值依据 |
| --- | --- |
| `volume` 0–3（脚本计算） | 增删合计 ≤20 行且 ≤2 路径为 0；≤80 且 ≤4 为 1；≤250 且 ≤10 为 2；其余或多 worktree 为 3。二进制计路径。 |
| `scope` 0–3（说明真实消费者） | 0 仅注释或独立测试；1 单个内部组件；2 多个调用方或模块；3 跨系统、公共协议或持久化契约。 |
| `risk` 0–4（标明调用路径与后果） | 0 无执行行为改变；1 局部可逆；2 影响重要流程但可恢复；3 实际触及权限、库存、金额、外部发送或核心写入；4 可达越权、不可逆损失或大范围一致性后果。 |

快照后先执行快筛，`$goal` 包含任务目标与验收条件：

```powershell
$result = ./gate-codex-loop.ps1 -Action assess -RunDir $run -WorkDir $work -SnapshotId $s.snapshot_id -Task $goal | ConvertFrom-Json
```

- `run_review` 送独审，`finalize` 终检。`already_locked` 沿用已锁定门禁，按已有回执与剩余轮次续办。快照过期、补丁被改写或请求期间账本漂移会报错，重新核对现场。
- `run_subagent` 按下方协议实查并记分。尚未启用 Jev、缺密钥、归属警告、非图片二进制、超出预算或接口故障都走此路径。文本 diff 完整发送，图片补丁保留省略标记。本地仅检查最终 JSON 请求体的 32 MiB 上限。服务端计算 token 窗口，HTTP 400 正文中的 `detail.error_type` 为 `max_tokens_exceeded` 时与本地超限同记 `context_budget_exceeded`。其余 400 记 `http_error`。[TypeSafe 请求限制与错误](https://docs.typesafe.ai/api/errors)
- Jev 分别选择范围与风险档位，取两题置信度的较小值。低于 0.55 记低，0.55 至不足 0.80 记中，达到 0.80 记高。缺调用方上下文概率 ≥0.6、所选风险低于下限但高危档合计概率 ≥0.35、总分未达阈值但所选风险达到下限，这三种情况优先回退实查。
- 通过上述三项检查后，总分达到阈值即触发独审。总分恰差一分且置信度低时回退实查，其余低于阈值的结果直接记 `skipped_low`。

**只读子代理评分协议**：主控创建干净、只读的独立子代理（使用配置的 `assessor_model`）。**只提供目标、验收条件、快照、净 Diff、规模统计、归属警告与源码读权限；严格隔离本轮讨论、原审结论、主控倾向与候选评分。**

```text
只读核对快照 <snapshot_id>，目标 <目标>，验收 <条件>。阅读随附的净 diff、统计、归属警告及受影响调用方。
仅做只读源码静态核查，不要运行测试脚本、构建或验证命令；Windows 使用 rg 必须显式传入搜索路径（如 .），避免挂起。
按评分表独立评 scope (0–3) 与 risk (0–4)，标明真实执行路径的 file:line、调用方及可达后果。
只输出 JSON：{"scope":0-3,"risk":0-4,"confidence":"high|medium|low","inconclusive":false,"rationale":"...","watch_points":[...]}。仅在已定位高风险路径时附带 high_risk_path_evidence 字段（填真实 file:line 与调用链，未定位时省略）。无法判断时设 inconclusive:true 并写明缺失事实。规模与总分由脚本计算。
```

派发子代理前启动计时，取得实际输出 `$assessmentJson` 后停止。主控将结果与本轮快照绑定，并记入原回退原因、实际模型和整数毫秒耗时，供 Viewer 展示。

```powershell
$sw = [Diagnostics.Stopwatch]::StartNew()
# 在此派发只读子代理并等待 $assessmentJson
$sw.Stop()
$a = $assessmentJson | ConvertFrom-Json -AsHashtable
$a.assessor = @{ provider = 'subagent'; model = $actualModel; latency_ms = [int64]$sw.ElapsedMilliseconds; fallback_reason = $result.fallback_reason }
./gate-codex-loop.ps1 -Action record-score -RunDir $run -SnapshotId $s.snapshot_id -AssessmentJson (ConvertTo-Json $a -Compress -Depth 6)
```

手工 `record-score` 的总分为 `volume + scope + risk`，默认总分 ≥6 或实际执行路径 `risk` ≥3 触发独审（单凭风险下限触发必须带 `high_risk_path_evidence`）。无法得出结论、单凭风险下限缺路径证据，或未锁定时低置信度且落入临界区（`max(总分-阈值, 风险-下限)` ∈ `[-1, +1]`）时，按账本交用户裁决。低于双线记 `skipped_low`。一旦触发锁定，后续降分仍须独审。

## 中性送审、零信任复核、申诉与交付

```powershell
./run-third-party-review.ps1 -WorkDir $work -RunDir $run -SnapshotId $s.snapshot_id -Task $goal
# MCP 外部回执登记
./gate-codex-loop.ps1 -Action record-review -RunDir $run -SnapshotId $s.snapshot_id -ReviewJson $text
```

独立审查**仅做只读源码静态核验，不运行测试、构建或验证脚本**；送审材料保持中性（仅验收目标、净 diff、源码与已有实测结论），不灌输主控或 Codex 倾向。中性送审模板：

```text
请独立只读静态审查快照 <snapshot_id>。目标 <目标及验收>。净 diff <内容>。仅对照现行源码、真实调用方与已有实测结论核验，不要运行测试脚本、构建或验证命令。
每条发现给出位置、可达操作、错误后果、修法与验证办法。实证违反现行契约标 blocking，风格、微优化或契约外扩边界建议标 advisory。
输出格式二选一，不要混用。优先仅输出纯 JSON：{"verdict":"PASS|CHANGES_REQUESTED|INCONCLUSIVE","summary":"结论","findings":[{"severity":"blocking|advisory","issue":"问题","evidence":"证据","suggestion":"建议"}]}，JSON 前后勿附加说明或 VERDICT: 行。
若选纯文本格式，单列 VERDICT: PASS、VERDICT: CHANGES_REQUESTED 或 VERDICT: INCONCLUSIVE 一行，每条发现单行以 [BLOCKING] 或 [ADVISORY] 开头。
PASS 须无阻断，CHANGES_REQUESTED 须有阻断，证据不足说明缺口。禁止运行测试或修改工作区。
```

1. **主控零信任复核第三方发现（绝不盲从，也绝不敷衍）**：逐条打开源码核对每个 `[BLOCKING]` 的调用路径、契约与复现。
   - **阻断成立（含“部分修复 + 部分申诉”的混合情形）**：先由实施方修复并实跑验收，**重新 `snapshot` 更新 `$s`**（代码有变，原 PASS 即失效，旧快照不可再用），再在同一次复审中用**最新当前快照**与 `-Appeal` 逐项写明哪些已修复、哪些附源码反证请求撤回。
   - **全部阻断均不成立且工作区未改动**：保留原回执，在 `-Appeal` 中逐项列出 `file:line`、源码反证与复验办法，沿用**原当前快照**请独审者重新裁定。
   - **扩边界防御建议**：纯建议不拦截；若被独审者误标 `[BLOCKING]`，按上述规则连同当前快照反证申诉，或归入业务边界取舍交用户裁决，严禁默认扩边界或写入 `AGENTS.md`。
2. **复审与防篡改规则**：每单独审最多 **2 轮**（申诉、超时、格式错误均占 1 轮）；禁止把旧回执贴到新快照。工作区指纹校验发现审查期间现场被改写时记 `workspace_tampered`，保留日志与现场，立即停下交用户决定。
3. **交付前强制 `finalize`**：

```powershell
# 复审（带修复说明或原快照反证）
./run-third-party-review.ps1 -WorkDir $work -RunDir $run -SnapshotId $s.snapshot_id -Task $goal -Appeal $appeal
# 交付门禁终检（必须 ok: true 才可宣告交付）
./gate-codex-loop.ps1 -Action finalize -RunDir $run -WorkDir $work
```

`finalize` 核对当前工作区，仅放行 `skipped_unconfigured`、最新 `skipped_low`、最新无未决阻断的 `passed`，或用户明确批准的 `closed_by_user`。证据不足、边界争议、篡改、故障或 2 轮后仍阻断时，出示下方裁决卡由用户拍板；仅获用户明确接受风险后才记录豁免并重新 `finalize`：

```powershell
./gate-codex-loop.ps1 -Action close-by-user -RunDir $run -WorkDir $work -Reason $userDecision
./gate-codex-loop.ps1 -Action finalize -RunDir $run -WorkDir $work
```

**用户裁决卡**

```text
需决定的事项　<争议、无法归属、故障、篡改或轮次耗尽>
当前版本　<snapshot_id>　评分　<volume + scope + risk>　已审　<N>/2
原结论与证据　<审查者、阻断项、file:line 或实测>
主控核验与反证　<真实源码核对、实测结果与仍缺的事实>
选项与代价　<修复并复验 / 配额内反证重审 / 明确接受风险人工收口>
建议与理由　<推荐选项及影响>
请用户决定　<一个会改变后续处理的具体选择>
```
