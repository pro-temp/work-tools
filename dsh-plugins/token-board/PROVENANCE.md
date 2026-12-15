# Token 用量与 Codex 额度的来源

此插件由 Token Pulse 0.1.30 移植，保留本地用量统计、Codex 额度窗口和计价功能。DSH 版使用 JavaScript Host 服务、Worker 和 React 界面。

| 模块 | 职责 |
| --- | --- |
| `service.mjs` | 串行执行 ccusage 命令，合并相同请求，整理来源、模型和日期统计 |
| `codex-quota.mjs`、`quota-worker.mjs` | 扫描额度快照，对会话分叉和压缩计数去重，按连续区间估算剩余容量 |
| `pricing.mjs` | 按样本建立临时计价目录，核对 ccusage 返回的各类 Token 总数 |
| `client.js` | 显示筛选器、用量明细、额度窗口和样本完整性 |

日志扫描使用文件修改时间和元数据变更时间中较晚的一个，减少 Windows 上正在追加的日志被漏选的情况。每次刷新只读取扫描启动时已有的字节，后续新增内容留到下一次刷新。
