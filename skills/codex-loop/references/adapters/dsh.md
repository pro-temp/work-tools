# DSH Headless 独立审查

在 v1 配置的 `third_party_reviewers.reviewers` 中添加以下条目。通用的门禁、复审和回执登记流程见[第三方独立审查门禁](../third-party-gate.md)。

```json
{
  "enabled": true,
  "display_name": "DSH 独审",
  "adapter": "dsh-headless",
  "sync_profile": "desktop",
  "permission_mode": "read-only",
  "approval_policy": "never",
  "patch_file": "dsh-review.patch.yml"
}
```

## 模型与补丁顺序

DSH 始终以 `--profile headless` 启动，支持 `permission_mode`、`approval_policy` 和可选的只读审查补丁 `patch_file`。示例中的 `dsh-review.patch.yml` 是用户预先准备的文件，相对路径以 codex-loop 配置文件所在目录为准。可用 `command` 指定可执行文件。省略时先查 PATH，在 Windows 上再查 `D:\Program Files\dsh\resources\runtime\cli\bin\dsh.cmd`。

- `sync_profile: "desktop"` 让独审在每次启动时读取 Desktop 的选择。也可以填写其他单段 Profile 名，允许英文字母、数字、点、下划线和连字符，排除 `.` 与 `..`。省略或设为 `null` 即关闭同步。DSH 主目录依次取非空白的 `extra_env.DSH_HOME`、进程的 `DSH_HOME`、默认目录 `~/.dsh`。
- 同步层按顺序读取 `$DSH_HOME/profiles/<sync_profile>/cordis.patch.yml` 和可选的 `$DSH_HOME/cordis.patch.yml`，重放其中 `@deepseek-ai/dsh-base` 的 `agent-default-model`、`llm-pi-ai`、`llm-deepseek`、`llm-deepseek-account` 顶层块。嵌套模型列表、注释与 `!!js` 保留原文。
- `--profile headless` 之后依次传入同步 overlay、`patch_file`、显式模型覆写的 `--patch`，随后传 `--json`、权限参数和 `-`。每层按需添加。同步和覆写文件放在 RunDir 之外的同一系统临时目录，运行结束后清理。
- 显式覆写 DSH 模型或档位时，运行时补丁必须同时包含 `provider` 和 `model`。模型和档位逐字段取值，本轮 `-Model` / `-Effort` 优先，其次是 `reviewer.model` / `reviewer.effort`，最后取有效模型块中的值。`provider` 取自同步层或审查补丁中最后一个定义了 `agent-default-model.config` 的块。Cordis 整块替换 config，仅改 `disabled` 的行沿用已有选择。关闭同步时只从 `patch_file` 读取模型块。
- 例如 Desktop 已选择 provider 和 model，审查补丁只调整工具时，传 `-Effort low` 会保留这两个值，并将 `reasoningEffort` 设为 `low`。显式覆写时缺少 provider 或 model，本轮在启动前记为 `inconclusive / review_error`。通过 `sync_profile` 或 `patch_file` 提供 provider，模型也可通过 `-Model` 或 `reviewer.model` 指定。
- 四个覆写参数均未设置时沿用原有启动参数。要完全跟随 Desktop，请清除显式模型与档位，并移除审查补丁中的固定模型块。`doctor` 只读检查同步文件和审查补丁并返回配置值。同步文件不可读时标为不可用，实际送审记为 `review_error`。`check-config` 更新 Viewer 使用的账本，每轮回执保留当次送审值。

## 只读审查补丁

在 `dsh-review.patch.yml` 中设置只读沙箱、非交互审批和默认权限预设。下例为只读审查所需的策略字段；若本机已有工作区路径等策略配置，将字段合入相应条目。

```yaml
- id: sandbox-policy
  config:
    mode: read-only
    additionalWritableRoots: []
- id: approval
  config:
    policy: never
- id: permission
  config:
    defaultPreset: read-only
    presets:
      read-only:
        name: read-only
        sandbox: read-only
        approval: never
```

在同一补丁中按实际条目 ID 逐项禁用与静态审查无关的插件。下面是 17 项裁剪示例。保留 `tool-pwsh`、`tool-jobs`、`skill` 和 `tool-skill`，并在 headless 预设中核对工具权限。送审提示优先使用 `read` 和 `grep`，仅在读取指定依赖文件或核对 Git 历史时使用 `pwsh`。

```yaml
- id: session-title-llm
  disabled: true
- id: tool-todo
  disabled: true
- id: tool-goal
  disabled: true
- id: goal
  disabled: true
- id: goal-round-driver
  disabled: true
- id: command-goal
  disabled: true
- id: tool-web
  disabled: true
- id: web
  disabled: true
- id: web-search-deepseek
  disabled: true
- id: web-deepseek-api
  disabled: true
- id: web-fetch-http
  disabled: true
- id: tool-subagent
  disabled: true
- id: tool-subagent-fork
  disabled: true
- id: tool-subagent-control
  disabled: true
- id: tool-agent-team
  disabled: true
- id: tool-workflow
  disabled: true
- id: workflow-ptc
  disabled: true
```

## 诊断与回执

从 `scripts/` 执行 `./config-codex-loop.ps1 -Action doctor`，检查 `available`、解析后的 `command` 和 `patch`。开启同步时，结果还包括 `sync_profile`、`sync_patch` 及当前 `model`、`effort`。开启同步的审查者在门禁锁定后仍可通过 `check-config` 刷新这两个展示值，已完成的回执保留原值。

每轮启动新的 headless 会话。适配器解析 stdout 的 NDJSON，使用首个事件的 `sessionId` 写入 `reviewer_session_id`，并要求结尾 `final` 事件的会话 ID 一致、`reason.kind` 为 `completed` 且正文非空。最终正文进入 `raw_output`，`thinking` 事件另存。超时或事件流不完整时，保留已收到的正文、思考和用量。

`startup_ms` 从启动计至首次观察到 `session` 行，`review_run_ms` 从此计至进程关闭。缺少该事件时两者均为 `null`。`usage` 累加每个 `status/step_end` 的输入、输出、缓存读取和推理 token，`metrics.steps`、`metrics.tool_calls` 分别统计 `step_end` 与 `tool_call`。
