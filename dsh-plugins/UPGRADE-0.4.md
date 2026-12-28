# DeepSeek Harness 0.4 更新与插件适配

本次按 [DSH 0.4.0-rc.1 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1) 整理。它是 0.4 的首个候选版，官方对比基线为 `0.3.0-rc.5`。

## 日常使用

| 场景 | 变化 |
| --- | --- |
| 找回对话 | 在侧栏搜关键词，标题、消息正文、思考和工具调用都能命中。 |
| 选择模型 | 标题、翻译、时间线报告和自动审查可以分别指定模型。新建 DeepSeek 模型时默认允许文本和图片输入。 |
| 跨目录工作 | 一个工作区可包含多个本地目录，第一个是主目录。前后端分仓时可以放在同一工作区。 |
| 长会话与排队 | 加载、滚动、流式输出和切换会话更流畅。停止后可用输入框主按钮继续发送队列里的消息。上下文压缩触发更晚，生成摘要时保留完整工具结果，检查点引用近期对话。 |
| 团队与后台任务 | 新会话沿用团队协作开关。分支子代理能看到当前轮的上下文。后台任务列表优先显示任务说明，前台命令转入后台后才出现。 |
| 插件和 MCP | 插件页采用双栏导航，搜索框固定。侧栏可找到连接器和自定义 MCP，支持从 Kimi Code、ZCode 和 Antigravity 导入。 |
| 电脑操作与文件 | 电脑操作支持鼠标相对移动，等待审批时显示暂停状态。侧栏代码预览支持文件内查找，长 PDF 和 Office 文档滚动更顺畅。 |
| 桌面与消息 | 修复 Windows 多屏缩放比例不同时的点击偏移、并发创建会话时的列表读取失败和部分更新重启超时。QQ 和飞书修复了图片、上传、命令与中断续写问题。 |

## 升级后值得检查的设置

- **核对辅助模型的提供方和费用。** 标题、时间线报告和模型翻译默认依次尝试账号 Flash、API 密钥 Flash 和主模型，自动审查默认跟随主模型。若要求对话内容只发给原提供方，在「设置 → 模型」及各任务插件中核对选择。自定义配置中的旧标题、翻译和时间线参数见[辅助模型迁移指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.1/auxiliary-models/guide.zh.md)。
- **检查定时任务归属。** 需要把新会话放入指定工作区时，改用 `create.workspaceId`。单独传 `create.cwd` 只指定目录。若自动化任务意外显示「未分组」，可[重新选择工作区并保存](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.1/workspace-identity-by-id/guide.zh.md)。
- **回退前先确认备份。** 工作区和定时任务的存储格式升到 v3，旧版无法直接读取升级后的文件。若要降级，先核对升级前的备份和[工作区迁移限制](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.1/workspace-environment/guide.zh.md)。新版工作区会话写入的新事件也可能影响回退。

自定义插件和预设还需留意 [0.4 的接口变更](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.1)。创建 Agent 改用 `ctx.agents.create()`，监听模型请求结束改用 `agent/request-finish` 并检查原因。PTC 统一使用 `scoped-repl`，预设直接挂载原生或 PTC 工具注册表。旧的 workflow 和 Ralph 工具已移除。

## 本仓库的 6 个插件

各包保留原有宿主范围，新增 `^0.4.0-rc.1`。DSH 安装和激活时先检查 `engines.dsh`，因此只运行 Host 代码无法发现版本拦截。同步更新各包声明的 DSH 对等依赖，无需添加版本豁免。

| 插件 | 对应处理 |
| --- | --- |
| [下一步建议](composer-predictions/README.md) | 跟随[输入触发服务拆分](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.2/input-trigger/guide.zh.md)，保留旧版菜单加载顺序。预测仍调用本轮作答模型，点击或按 Tab 只填入草稿。 |
| [汇率换算](currency-converter/README.md)、[本地端口](port-monitor/README.md)、[Token 用量](token-board/README.md)、[Worklog](worklog/README.md) | 按 [Cordis 关联服务迁移指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.1/cordis-associate-colon/guide.zh.md) 优先查找 `connection:authentication`，兼容 0.3 的旧键。保留 Host 对登录窗口、API 调用者和访客的区分。 |
| [什亭之匣](shittim-theme/README.md) | 沿用主题覆盖、侧栏按钮和聊天光环。光环没有读取新版移除的正文宽度变量。换电脑仍需按插件说明准备素材并构建。 |

已核对事件监听选项、计时器、滚动标记和[聊天正文宽度](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.2/transcript-width-variables/guide.zh.md)。建议条位于输入区，可继续使用原有宽度变量。这些插件不创建 Agent，不提供 PTC、Forge、工作区存储或会话搜索服务，无需迁移这些接口。

使用本地链接安装时，保留原目录和插件配置。在「插件 → 我的」中核对[插件版本](README.md)和「包含的组件」是否显示「运行中」。若已启用的插件显示新版本但组件仍关闭，可在空闲时停用再启用该插件，让 DSH 重新加载。本次适配不需要迁移 Worklog 数据库、清空汇率缓存或重新录入密钥。
