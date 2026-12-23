# 示例插件

| 目录 | 演示的能力 | 安装后怎么玩 |
|---|---|---|
| `focus-timer/` | list + form 面板 + 设置 + 任务 + 定时器 + 托盘 + 气泡 + 5 个 Bot 工具 | 「专注教练」：托盘开始专注；宠物 › 专注 / 新任务 管理任务；改设置立即生效 |
| `panel-demo/` | 最小 list + form 面板 + 存储 | 「我的清单」：表单添加、列表完成/删除（含确认与纯文本清洗） |
| `sticky-notes/` | 存储 + 托盘 + 气泡 | 点「抽一张小纸条」，轮换并记住位置 |
| `water-reminder/` | 定时器 + 托盘 + 气泡 | 开启 45 分钟喝水提醒，可随时暂停 |
| `event-ping/` | 事件发送 | 点「广播一个 ping」 |
| `event-relay/` | 事件订阅 | 与 `event-ping` 同时启用，点广播后宠物冒泡 |
| `weather-greeter/` | 天气读取 | 点托盘读取当前天气并冒泡 |
| `task-demo/` | 插件任务 | 点托盘创建任务，到插件页完成 |
| `quick-notes/` | 事件订阅 + 任务 | 输入一句不带时间的话，变成稍后提醒；托盘切换间隔 |
| `settings-demo/` | 声明式设置 + 实时回调 | 插件中心改间隔/阈值，托盘标签立刻变化 |

其中 `focus-timer/` 与 `panel-demo/` 是 W2 作者闭环的参考实现：前者是完整产品化示例（面板、设置、任务、存储恢复、托盘、气泡、Bot 工具），
后者是最小 list+form 起步模板（只依赖 `plugin.storage`）。`focus-timer` 升级为 2.0.0 后仍保留旧行为：托盘项 id `start`、首次点击冒泡含「专注开始」；
`--gate-plugins` 与 `--gate-plugin-author` 会真安装、真启用并点它们，可对照各自的 README 手动验收。

这些示例随 `.app` 打包，在助理面板「插件」页的「示例插件」区可一键「安装」或「复制成我的」。
也可以在「安装插件…」里直接选择本目录下的子目录 → 点卡片上的「启用」（第三方插件安装后默认停用）。
开发：把目录拖进「加载开发插件…」，改完保存自动热重载；写之前可先跑 `pnpm plugin:check <目录>` 静态校验，
说明见 [`docs/plugins/authoring.md`](../../docs/plugins/authoring.md) 与 [`docs/plugins/walkthrough.md`](../../docs/plugins/walkthrough.md)。
