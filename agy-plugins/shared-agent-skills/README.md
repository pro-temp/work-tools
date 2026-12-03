# shared-agent-skills（已废弃）

> **已废弃（Deprecated）**：Antigravity App（自 v2.36.0，2026-11-27）与 Antigravity CLI（自 v1.5.16，2026-11-24）均已原生扫描用户全局目录 `~/.agents/skills/`（与 `~/.gemini/` 存在同名 Skill 时以 `~/.gemini/` 优先），不再需要通过本桥接插件中转。
>
> - `scripts/install.ps1` 已跳过本插件，不再挂载或创建桥接软链。
> - 本机已安装的实例可直接在 Antigravity **Customizations** 页面卸载，不影响 `~/.agents/skills/` 下各技能的原生加载。
> - 本目录仅作为历史归档与旧版客户端（低于上述版本）参考保留。

---

## 历史背景与用法参考

Antigravity 本地桥接插件，将 `~/.agents/skills/` 中精选的跨工具 Skills 通过目录符号链接暴露给旧版 Antigravity。

仓库内仅保留 `plugin.json`，不提交指向本机绝对路径的符号链接。部署到 `~/.gemini/config/plugins/shared-agent-skills/` 后，在 `skills/` 下为需要启用的 Skill 创建目录符号链接即可。

### 推荐链接清单

来自本仓库 `skills/`（7 个，不含直接放在 `~/.gemini/config/skills/` 的 `codex-loop` 和按需使用的 `gpt-dragon-image`）：

- `bun-effect-drizzle-conventions`
- `business-frontend-ai-navigation`
- `confluence-flow`
- `frontend-web-platform-guidance`
- `instruction-audit`
- `jira-flow`
- `usage-query`

其余公司私有/本机专用或第三方技能（未收录在本仓库）可按需在本机额外链接。

### Windows 创建软链示例（PowerShell）

```powershell
$pluginSkills = "$env:USERPROFILE\.gemini\config\plugins\shared-agent-skills\skills"
New-Item -ItemType Directory -Force -Path $pluginSkills | Out-Null

$names = @(
  'bun-effect-drizzle-conventions',
  'business-frontend-ai-navigation',
  'confluence-flow',
  'frontend-web-platform-guidance',
  'instruction-audit',
  'jira-flow',
  'usage-query'
)

foreach ($name in $names) {
  $link = Join-Path $pluginSkills $name
  $target = Join-Path "$env:USERPROFILE\.agents\skills" $name
  if (-not (Test-Path $link) -and (Test-Path $target)) {
    New-Item -ItemType SymbolicLink -Path $link -Target $target | Out-Null
  }
}
```
