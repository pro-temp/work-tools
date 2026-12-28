# DeepSeek Harness 插件

以下 6 个插件均可按需从本地目录单独安装。每个插件都有自己的 Host、客户端、图标和中英文资源。它们不会为模型注册新的工具。

已适配 DSH `0.4.0-rc.1`，保留各插件原有的宿主版本范围。见 [0.4 更新摘要与迁移说明](UPGRADE-0.4.md)。

| 插件 | 版本 | 用途 | 使用前须知 |
| --- | --- | --- | --- |
| [下一步建议](composer-predictions/README.md) | 0.1.2 | 根据当前回复生成可编辑的追问草稿 | 每次预测会额外调用一次本轮模型 |
| [汇率换算](currency-converter/README.md) | 0.1.1 | 多段货币换算、反转路线和汇率缓存 | 参考汇率可直接使用，实时行情需要自己的密钥 |
| [本地端口](port-monitor/README.md) | 0.1.2 | 查看 TCP 监听端口，按进程单独或批量结束 | 仅 Windows，确认后会强制结束进程及其子进程 |
| [什亭之匣 · 蔚蓝档案主题](shittim-theme/README.md) | 0.1.2 | 点击阿罗娜的小鲸鱼切换浅色、深色或跟随系统，光环随会话状态变化 | 安装或更新前先运行主题准备脚本 |
| [Token 用量与 Codex 额度](token-board/README.md) | 0.16.4 | 按来源、模型和日期统计本机用量，估算额度 | 查询使用本地日志，安装或升级 ccusage 会联网 |
| [Worklog 工作台账](worklog/README.md) | 0.2.2 | 记录任务、成果，生成周报和月报，管理备份 | 首次使用需自行选择本地数据目录 |

## 安装

1. 克隆本仓库或下载并解压源码，保留完整的插件目录。安装或更新[什亭之匣](shittim-theme/README.md)时，先从仓库根目录运行 `.\dsh-plugins\shittim-theme\setup.cmd`（Windows）或 `python3 dsh-plugins/shittim-theme/prepare.py --setup`（macOS / Linux）。退出码为 0 后可直接用输出的路径。其余插件无需运行 `npm install` 或构建命令。
2. 在仓库根目录用 PowerShell 获取目标插件的绝对路径。例如安装 Token 用量插件时运行下方命令。
3. 在 DSH 的「插件 → 添加插件」中填入该路径，安装并启用。安装其他插件时选择对应子目录。

```powershell
(Resolve-Path -LiteralPath .\dsh-plugins\token-board).Path
```

请选择含有 `package.json` 和 `cordis.patch.yml` 的插件目录。DSH 使用本地链接时，请保留这个目录。仓库根目录的 `scripts/install.ps1` 只管理其他工具的挂载。

各插件支持的宿主版本见各自 `package.json` 中的 `engines.dsh`。开发和测试使用 Node.js 24.21 或更高版本。Worklog 在 `core/` 中附带固定版本的核心文件，可直接选择 `dsh-plugins/worklog`。

## 开发检查

在仓库根目录运行以下命令。测试使用合成日志、模拟报价和独立临时数据库，无需提供凭据或真实台账。

```powershell
node --test --test-concurrency=1 "dsh-plugins/*/*.test.mjs" "dsh-plugins/*/test/*.test.mjs"
node scripts/lint-agent-docs.mjs
```

### 在 Windows 检查插件包与 DSH Host

`check-bundles.cjs` 使用 DSH 0.4 自带的版本判定和资源解析器，检查宿主范围、DSH 对等依赖、补丁能否加载对应插件、Host 和客户端入口、中英文信息与图标。示例只检查一个包。省略脚本最后的 `$plugin` 参数即可检查全部 6 个包，此时需先[构建什亭之匣](shittim-theme/README.md)。

`check-<插件目录名>-host.cjs` 在隔离的 Cordis 上下文中检查单个 Host。将 `$plugin` 换成要检查的插件目录名。什亭之匣的 Host 为空，在插件目录运行 `npm run check` 检查语法即可。

```powershell
$install = Read-Host 'DSH 安装目录'
$plugin = 'composer-predictions'
$exe = Join-Path $install 'DeepSeek Harness.exe'
$runtime = Join-Path $install 'resources/app.asar/dsh'
$previous = $env:ELECTRON_RUN_AS_NODE
try {
  $env:ELECTRON_RUN_AS_NODE = '1'
  & $exe 'dsh-plugins/scripts/check-bundles.cjs' $runtime $plugin | Out-Host
  if ($LASTEXITCODE -ne 0) { throw '插件包检查失败' }
  & $exe "dsh-plugins/scripts/check-$plugin-host.cjs" $runtime | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "Host 检查失败 $plugin" }
} finally {
  $env:ELECTRON_RUN_AS_NODE = $previous
}
```

Host 检查不安装插件，也不写入用户配置。端口检查会创建本机回环监听，并只对它自己启动的测试进程验证结束操作。
