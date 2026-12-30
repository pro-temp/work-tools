# work-tools

个人维护的跨 Agent Skills、Antigravity（AGY）插件、DeepSeek Harness（DSH）插件与全局规则集合。Skills、AGY 插件和规则通过符号链接挂载到本机运行目录。[DSH 插件](dsh-plugins/README.md) 通过 DSH 插件管理器单独安装。

## 目录结构

```text
work-tools/
├── skills/                             # 自建跨 Agent Skills（9 个）
│   ├── business-frontend-ai-navigation/ # 业务前端仓库 AI 导航改造
│   ├── codex-loop/                     # Antigravity + Codex 双向协作闭环
│   ├── confluence-flow/                # Confluence 知识库读写与维护 CLI
│   ├── frontend-web-platform-guidance/ # 前端 Web 平台布局/弹层/性能/兼容指导（中文适配版）
│   ├── gpt-dragon-image/               # GPT 白龙娘角色绘图与验收
│   ├── instruction-audit/              # AGENTS.md / CLAUDE.md / SKILL.md 指令审计与精简
│   ├── jira-flow/                      # Jira 工单查询/创建/流转 CLI
│   ├── mobile-use/                     # ADB 连接、查看与操作 Android 设备
│   └── usage-query/                    # 自然语言查询本地 ccusage Token 用量
├── agy-plugins/                        # 自建 Antigravity（AGY）插件（4 个受管理挂载，1 个已废弃）
│   ├── codex-loop-viewer/              # 右侧栏 Sidecar：实时原样查看 codex-loop 交互
│   ├── context-lens/                   # 上下文占用环形图与本地 Markdown 会话交接
│   ├── conversation-storage/           # 设备存储侧栏，查看占用并归档、恢复或删除会话
│   ├── next-step-advisor/              # 回复末尾下一步建议 + /next 原生选项卡片
│   └── shared-agent-skills/            # [已废弃] 旧版 ~/.agents/skills 桥接插件（AGY 已原生支持）
├── dsh-plugins/                        # DeepSeek Harness 原生插件（6 个）
│   ├── composer-predictions/            # 生成下一步建议，按 Tab 填入草稿
│   ├── currency-converter/              # 多段汇率换算与行情缓存
│   ├── port-monitor/                    # Windows 本地 TCP 端口与进程管理
│   ├── shittim-theme/                   # 什亭之匣：蔚蓝档案双主题与动态光环
│   ├── token-board/                     # 本机 Token 用量与 Codex 额度估算
│   ├── worklog/                         # 本地 SQLite 工作台账和报告
│   └── scripts/                         # 隔离的 DSH Host 检查
├── rules/                              # 自建全局规则（2 份）
│   ├── agents/                         # 跨 Agent 全局工程规则（AGENTS.md + ATTRIBUTION.md）
│   └── antigravity/                    # Antigravity 工作进度汇报规则（AGENTS.md）
└── scripts/
    ├── lint-agent-docs.mjs             # 离线检查技能描述、常驻规则、文档链接与回执契约
    ├── test-all.mjs                    # 自动发现全仓测试并执行文档检查
    └── install.ps1                     # Windows 一键创建/校验符号链接（原文件自动备份）
```

## 安装 DSH 插件

6 个插件均可单独安装。让 AI 安装或更新 [什亭之匣](dsh-plugins/shittim-theme/README.md) 时，先在仓库根目录运行 `.\dsh-plugins\shittim-theme\setup.cmd`（Windows）或 `python3 dsh-plugins/shittim-theme/prepare.py --setup`（macOS / Linux）。脚本自动下载图集、裁切素材并构建，成功后输出插件绝对路径。其余 5 个插件无需构建。

在 DeepSeek Harness 的「插件 → 添加插件」中填入目标插件目录的绝对路径。例如在仓库根目录运行 `(Resolve-Path .\dsh-plugins\token-board).Path` 即可取得 Token 用量插件的路径。功能、权限和数据说明见 [DSH 插件目录](dsh-plugins/README.md)。

## 快速挂载（Windows）

```powershell
# 预览将创建的软链（不做实际修改）
pwsh -File .\scripts\install.ps1 -WhatIf

# 执行挂载（原位置如有真实文件/目录，自动备份至 ~/.work-tools-backups/<timestamp>/）
pwsh -File .\scripts\install.ps1

# 查看所有软链状态
pwsh -File .\scripts\install.ps1 -Status

# CI 只读检查：所有受管映射为 Linked 时返回 0
pwsh -File .\scripts\install.ps1 -Check
```

- 挂载脚本只管理 Skills、AGY 插件和规则。它会跳过 DSH 插件，已经安装的其他 Skill 和插件不受影响。
- [mobile-use](skills/mobile-use/SKILL.md) 的辅助脚本使用 Node.js 20.19+。挂载时不会安装 ADB。操作手机时优先复用已有 ADB 和配对，仅在缺少 ADB 且用户同意后下载 Google Platform-Tools 并配置用户 PATH。
- `agy-plugins/shared-agent-skills` 已废弃（Antigravity App v2.36.0+ / CLI v1.5.16+ 已原生发现 `~/.agents/skills/`），`scripts/install.ps1` 会跳过该目录不再挂载，详见 [shared-agent-skills/README.md](agy-plugins/shared-agent-skills/README.md)。

## 本地映射对照

| 类型 | 仓库路径 | 本机运行目录 |
| --- | --- | --- |
| 通用 Skills（8 个） | `skills/<name>` | `~/.agents/skills/<name>` |
| `codex-loop` Skill | `skills/codex-loop` | `~/.gemini/config/skills/codex-loop`（`~/.agents/skills/codex-loop` 软链指向此处） |
| AGY 插件（4 个受管理挂载） | `agy-plugins/<name>` | `~/.gemini/config/plugins/<name>`（跳过已废弃的 `shared-agent-skills`） |
| 跨 Agent 全局规则 | `rules/agents/AGENTS.md`（及 `ATTRIBUTION.md`） | `~/.agents/AGENTS.md`（`GEMINI.md` / `.codex/AGENTS.md` 软链至此，Claude `CLAUDE.md` 引用至此） |
| AGY 进度汇报规则 | `rules/antigravity/AGENTS.md` | `~/.gemini/config/AGENTS.md` |

## 仓库校验

运行 `node scripts/test-all.mjs` 自动发现并逐文件串行执行全仓测试，最后校验文档。加 `--quick` 可运行快测与文档校验，并列出省略的集成测试。两种模式均报告分项与总耗时。单独运行 `node scripts/lint-agent-docs.mjs` 可查看每项字节预算。可选参数 `--extra-skill-dir <dir>` 另查本机技能，`--check-host` 从当前检出目录核对受管软链，并检查已启用的 AGY 插件冲突。

## 隐私与凭据说明

- `jira-flow` 与 `confluence-flow` 的连接配置与密钥保存在用户目录 `~/.config/{jira-flow,confluence-flow}/config.json` 或环境变量中，本仓库不包含任何真实凭据。
- 含公司私有包名或本机业务路径的 Skill 未纳入本仓库。
