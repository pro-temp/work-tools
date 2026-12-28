# 什亭之匣 · 蔚蓝档案主题

## 一键准备与安装

让 AI 安装或更新主题时，先让它在本插件目录运行对应系统的命令。脚本无需交互，也不会修改 DSH 的插件配置。

| 系统 | 命令 |
| --- | --- |
| Windows | `.\setup.cmd` |
| macOS / Linux | `python3 prepare.py --setup` |

Windows 脚本优先使用 DSH Desktop 自带的 Python、Pillow 和 Node.js。若未找到桌面运行环境，或使用其他系统，请准备 Python 3、Pillow 9.1 以上和 Node.js。无需 `npm install`。

脚本校验 `.local/source/` 中的两张图集，仅下载缺失或校验失败的文件。随后提取小鲸鱼和 12 张光环，在临时目录构建并检查客户端。已有两张正确原图时可离线运行。

**退出码为 0** 时，最后一行 `DSH plugin ready:` 后面是插件目录的绝对路径。请把该目录交给 DSH 插件管理器安装，已安装时重新加载即可。退出码非 0 时，先查看报错，修复后重跑。下载失败时可按下方说明手动放入图集。

## 使用

点击侧栏底部的小鲸鱼，选择 **阿罗娜 · 浅色**、**普拉娜 · 深色** 或 **跟随系统**。DSH 0.4 展开侧栏时，小鲸鱼位于账号右侧。主题偏好由 DSH 原生外观设置保存，启用插件时不主动切换模式。关闭菜单里的「光环和装饰」可仅保留配色和切换入口，开关状态保存在当前客户端的本地存储里。停用插件会撤下配色覆盖与所有装饰，不会改写 DSH 已保存的浅色、深色或系统偏好。

每轮回复的开头仅保留一枚角色光环，不显示头像和角色名。思考时轻轻浮动，调用工具时惊讶，重试或中断时低落，出错时生气，成功时开心约四秒后恢复常态。点光环或聚焦后按回车可短暂变成爱心。系统开启「减少动态效果」时只换图，不浮动或缩放。

光环只根据会话事件类型及结束状态切换，不分析正文。光环使用独立的对话行，不替换 DSH 的思考折叠按钮。几何符号在发送键旁，窄窗口隐藏顶栏和输入栏装饰。

插件图标、侧栏按钮和主题菜单共用阿罗娜角色图集中的小鲸鱼。深浅色模式都保留原图配色。主题使用 [AronaNote 图集中的 `R_Acc_Pattern_01`](https://github.com/sf-yuzifu/astro-theme-AronaNote/blob/a56d67e9b086028e4b78adc381357eabd350558b/public/spine_assets/arona/arona_spr.atlas#L197-L198)，尺寸为 99 × 101 像素。[Schale Archive 的同名素材](https://github.com/kiraio-moe/Schale-Archive/blob/4172f080f7bef586ad5d4225891463caf44f91b9/Spine_Characters/arona_spr/arona_spr.atlas#L538-L541)为 49 × 50 像素，仅供核对，两个版本的裁切坐标不同。

## 离线准备小鲸鱼和光环素材

**Git 仓库只提供源码，不含游戏图集、提取的素材或本地客户端。** 正常使用一键脚本即可。若新电脑无法连接 GitHub，可从旧电脑复制 `.local/source/` 中的两张 PNG，再运行同一条命令。

素材来自 [sf-yuzifu / astro-theme-AronaNote](https://github.com/sf-yuzifu/astro-theme-AronaNote/tree/a56d67e9b086028e4b78adc381357eabd350558b/public/spine_assets) 的 `public/spine_assets`，固定在提交 `a56d67e9b086028e4b78adc381357eabd350558b`。点击下面的 PNG 链接，将原图按原文件名保存到插件目录下的 `.local/source/`。右侧的坐标表仅供核对，不需要下载。

| 角色 | 原图下载 | 裁切坐标来源 |
| --- | --- | --- |
| 阿罗娜（鲸鱼和浅色光环） | [arona_spr.png](https://raw.githubusercontent.com/sf-yuzifu/astro-theme-AronaNote/a56d67e9b086028e4b78adc381357eabd350558b/public/spine_assets/arona/arona_spr.png) | [arona_spr.atlas](https://github.com/sf-yuzifu/astro-theme-AronaNote/blob/a56d67e9b086028e4b78adc381357eabd350558b/public/spine_assets/arona/arona_spr.atlas) |
| 普拉娜（深色） | [NP0035_spr.png](https://raw.githubusercontent.com/sf-yuzifu/astro-theme-AronaNote/a56d67e9b086028e4b78adc381357eabd350558b/public/spine_assets/plana/NP0035_spr.png) | [NP0035_spr.atlas](https://github.com/sf-yuzifu/astro-theme-AronaNote/blob/a56d67e9b086028e4b78adc381357eabd350558b/public/spine_assets/plana/NP0035_spr.atlas) |

## 手动裁切与构建

如需分步调试，在同一插件目录操作。需要 Node.js、npm 和 Python 3。仅裁切时需要 Pillow，已安装可跳过第一行。

```sh
python -m pip install "Pillow>=9.1"
python prepare.py .local/source
```

`prepare.py` 会校验原图的 SHA-256，按图集坐标提取小鲸鱼和两套光环，每套光环 6 张。如果提示 `does not match the documented atlas revision`，请重新下载上表的固定版本原图，不要使用截图、转码图片或 `main` 分支的其他版本。两张原图放在其他目录也可以，将 `.local/source` 换成该目录即可。

```sh
npm run build
npm run check
```

检查通过后，在 DSH「插件 → 添加插件」选择本地目录 `dsh-plugins/shittim-theme`。DSH 会链接到这里。生成的 `client.local.js` 已内嵌小鲸鱼和 12 张光环，运行时无需联网下载。请保留 `.local/whale.png`，插件管理页会直接读取它作为图标。`.local/` 和 `client.local.js` 都由 Git 忽略。

这是本机自用的非官方主题。上游工程的 [MIT 许可](https://github.com/sf-yuzifu/astro-theme-AronaNote/blob/a56d67e9b086028e4b78adc381357eabd350558b/LICENSE) 不代表《蔚蓝档案》游戏美术获得同样的再授权。角色和美术归原权利人所有，请勿打包或转发图集、裁切素材及内嵌素材的客户端。
