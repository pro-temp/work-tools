---
name: usage-query
description: 从本地 ccusage 查询编码 agent 的 Token 用量与费用，支持自然语言日期、单个、多个或全部 agent。
---

# 查询用量

在本 Skill 目录运行 [query-usage.mjs](scripts/query-usage.mjs)，按实际结果报告日期、表格及合计。例如“近七天 Codex 和 Kimi 用量”运行 `node scripts/query-usage.mjs --agent codex,kimi --range last-7`。默认查上海时区今天的全部 agent，近 N 天包含今天。

显式日期用 `--since`、`--until`，其他范围见 `--help`。仅当用户要求费用或机器可读结果时分别加 `--cost`、`--json`。
