# 专注教练（参考插件 · v2.0.0）

从「托盘 + 25 分钟计时器」升级而来的 W2 作者闭环参考实现：用 `list` + `form` 面板管理专注任务，
用 `ctx.task` 存任务、`ctx.storage` 恢复专注与休息状态、`ctx.settings` 实时读设置、`ctx.timer` 到点提醒，
再通过 `contributions` 向 Bot 贡献 5 个工具。插件代码只在 QuickJS 沙箱里运行，没有 Node / DOM / `require`。

## 安装与启用

1. 托盘菜单 →「插件」→「插件管理…」→「示例插件」找到「专注教练」点「安装」；
   或「安装插件…」选择本目录（也可压成 `.petplugin`）。
2. 第三方插件安装后**默认停用**，点卡片上的「启用」。
3. 启用后：
   - 托盘「插件」子菜单出现 **开始专注**（id `plugin:focus-timer:start`）；
   - 助理面板 →「宠物」出现二级页 **专注**、**新任务**；
   - 插件中心可以改 3 项设置；启用期间 5 个 Bot 工具装载（第三方工具由宿主统一要求审批，见下）。

## 面板

| 页面 | 类型 | command | 说明 |
|---|---|---|---|
| 专注 | `list` | `focusPanel` | 未完成任务列表；当前专注项置顶 |
| 新任务 | `form` | `addFocusTask` | 标题（必填，≤60）+ 多久后提醒（1–1440 分钟，可留空）+ 创建后立即开始专注（默认开） |

**专注列表**（纯文本渲染，宿主会给 `summary`/`empty`/`items` 再清洗一次并封顶 20 条）：

- 摘要：进行中为 `正在专注「标题」 · 还剩 N 分钟`；空闲但有任务为 `共 N 个待专注任务；默认时长 M 分钟`；
  都没有为 `还没有专注任务，去「新任务」创建一个吧`。
- 空态固定为 `还没有专注任务。切到「新任务」写一个，或在对话里让 Bot 帮你加。`
- 每项：`badge` 为 `进行中` / `待专注`；`meta` 为 `还剩 N 分钟` / `今天 17:30 提醒` / `不限时`。
- 行操作（每项 2 个，**均不弹确认**）：
  - 当前项：`结束`（id `finish` → `finishFocus`，payload `{}`）、`完成`（id `complete` → `completeFocusTask`，payload `{taskId}`）；
  - 非当前项：`开始`（id `start` → `startFocus`，payload `{taskId}`）、`完成`（id `complete` → `completeFocusTask`，payload `{taskId}`）。
- `N` 按「剩余毫秒 ÷ 60000 向上取整」计算，最少显示 1 分钟；「还剩 45 分钟」这类摘要用于验证设置立即生效。

**新任务表单**成功后返回的 `message` 一定带任务标题（如 `已创建任务「写周报」并开始专注，25 分钟后提醒你`），
宿主在列表/表单外显示；失败（`{ok:false,error}`）由宿主保留用户输入并显示错误。
表单最多 8 个字段、`text` 的 `maxLength` 最大 200；宿主校验先于命令执行（空标题、越界数字不会产生副作用）。

## 设置（`plugin.settings`，每次使用时实时读取，不缓存）

| key | 标签 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `focusMinutes` | 专注时长 | select `15/25/45/60` | `"25"` | 托盘/面板开始专注时的默认时长；`startFocus` 可用 `durationMin`（1–240）临时覆盖 |
| `breakMinutes` | 休息时长 | number 1–30 | `5` | 自然到点后多久提醒回来 |
| `cheer` | 气泡鼓励 | boolean | `true` | 关闭后开始/结束/休息结束都不冒泡（恢复时也不再恢复休息提醒） |

宿主会把越界数字夹紧、非法选项回落默认；`ctx.settings.get("focusMinutes")` 返回的是字符串（如 `"45"`），
`breakMinutes` 是数字、`cheer` 是布尔。修改设置无需重载插件：下一次 `focusPanel`/`startFocus`/`addFocusTask` 立即用新值。

## 托盘与气泡

- 托盘项 id 固定为 `start`，标签：空闲 `开始专注`，专注中 `结束专注`。
- 点托盘：空闲 → 开始一次无任务专注（标题「专注」）；专注中 → 提前结束专注。
- 气泡（`cheer` 开启时；`notify.bubble`，≤200 字）：
  - 开始：`专注开始：写周报，25 分钟后提醒你`（无任务时 `专注开始，25 分钟后提醒你`，含 **专注开始**）；
  - 自然到点：`专注结束，起来走两步`；
  - 休息结束：`休息结束，回来继续`；
  - 提前结束：`已结束专注，辛苦了`。
- 自然到点后按 `breakMinutes` 安排一次休息提醒；`finishFocus` / `completeFocusTask` 结束当前专注时**不排**休息提醒；
  休息期间开始新专注会取消休息提醒。

## 命令与 Bot 工具

6 个 command，全部**同步**返回可 JSON 序列化的对象（入参 ≤8KB、结果 ≤16KB、100ms deadline）：

| command | 面板页 | Bot 工具 | 行为摘要 |
|---|---|---|---|
| `focusPanel` | 专注（list） | — | 返回 `{ok,summary,empty,items}`；只读，无副作用 |
| `addFocusTask` | 新任务（form） | `addFocusTask`（title 必填；dueMin、startNow 可选） | 校验标题/提醒分钟 → `ctx.task.add({title,dueMin?})`；`startNow` 且当前无专注则立即开始；已在专注中只建任务并提示；满 50 条失败 |
| `startFocus` | — | `startFocus`（taskId? / title? / durationMin? 1–240） | `taskId` 必须是未完成任务；`title` 同名未完成任务复用、否则新建；都不带为无任务专注（标题「专注」）；已在专注中报错；到点清 session、按 `breakMinutes` 排休息提醒、不自动完成任务 |
| `finishFocus` | — | `finishFocus` | 提前结束；无专注报错；不排休息提醒 |
| `focusStatus` | — | `focusStatus` | `{ok,summary,active,tasks:[{id,title,dueAt,current}],settings:{focusMinutes,breakMinutes}}`；`focusMinutes` 为设置原值字符串，`breakMinutes` 为数字 |
| `completeFocusTask` | — | `completeFocusTask`（taskId 必填） | 完成未完成任务；若它是当前专注任务则同时结束专注（不冒泡、不排休息）；找不到/已完成报错 |

固定错误文案（`{ok:false,error}`，由宿主包装成 `E_PANEL_FAILED`，Bot 调用转成 `isError` 工具结果）：

- 已在进行中：`已经在专注中，先结束当前专注`
- 当前无专注：`当前没有进行中的专注`
- 任务不存在/已完成：`找不到未完成的任务`（`addFocusTask` 满额、`startFocus(title)` 新建失败为 `任务创建失败（可能已达到 50 条未完成上限）`）
- 参数不合法：`请填写任务标题` / `提醒时间需为 1–1440 分钟` / `专注时长需为 1–240 分钟`

Bot 工具的 schema 只是给模型的提示与宿主校验：第三方工具一律由宿主按 `medium` / 每次审批 / 不可本会话允许执行，
工具返回只是数据；审批卡、工作日志、运行回执都会带插件来源。工具名由宿主生成（`plugin_focus_timer_*`），不要硬编码。
`focusPanel` 仅用于 list 页，不暴露为 Bot 工具。

## 权限

| 权限 | 用途 |
|---|---|
| `tray.contribution` | 添加托盘项 `start`，切换「开始专注/结束专注」 |
| `notify.bubble` | 开始、到点、休息结束、提前结束的气泡 |
| `plugin.settings` | 只读 `focusMinutes` / `breakMinutes` / `cheer` |
| `plugin.storage` | 存 `session`（专注会话 JSON）与 `breakEndsAt`（毫秒时间戳字符串） |
| `plugin.timer` | 专注到点定时器、休息结束定时器（最小 1000ms；最多 32 个，本插件最多同时 1 个） |
| `assistant.task` | 通过 `ctx.task.add/list/complete` 读写任务（`add` 入参只传 `{title, dueMin?}`） |

`capabilities` 与 `permissions` 一致。插件不申请 `kernel.events`、不读写文件/网络、不碰 DOM。

## 存储与启停恢复

- 任务存在宿主的 `plugin-tasks.json`（按插件隔离，最多 50 条未完成）；`ctx.task.list()` 返回 `{id,title,status,dueAt}`，插件只处理 `status === "open"`。
- 插件存储（`plugin-data/focus-timer.json`）只有两个键：`session` 与 `breakEndsAt`；卸载时由宿主连同任务、日志、设置一起清掉。
- 启用时恢复：
  - `session.endsAt` 在未来 → 重新安排剩余时间的到点定时器，托盘标签变「结束专注」；
  - `session.endsAt` 已过期 → 清掉 session，**不自动冒泡**；
  - `breakEndsAt` 在未来**且** `cheer` 开启 → 恢复休息提醒；否则清掉。
- 停用（`ctx.onDispose`）只清定时器、移除托盘；任务、设置、storage 都保留，再启用会继续。
- 宿主的「插件任务」区或对话里直接把任务标完成时插件收不到通知：已开始的专注仍按原定时间到点，`focusPanel` 里该任务不再出现。

## 手动验收步骤

前置：`pnpm plugin:check plugins/examples/focus-timer` 应为 `PASS`（摘要 `panel 2 页（list×1、form×1） · settings 3 项 · commands 6 个 · botTools 5 个`）。

1. 安装示例 → 确认默认停用、托盘无 `plugin:focus-timer:start`、面板无「专注/新任务」页；点「启用」。
2. 托盘「插件」→ 点「开始专注」：宠物冒泡含「专注开始」，托盘项变「结束专注」；再点一次应结束并冒泡「已结束专注，辛苦了」。
3. 面板 → 宠物 → 专注：空态显示「还没有专注任务…」。
4. 宠物 → 新任务：不填标题提交 → 宿主报 `E_PANEL_INPUT`、不建任务；填「写周报」+ 勾选「创建后立即开始专注」→ 提交成功消息含「写周报」；
   切回「专注」：摘要含 `正在专注「写周报」 · 还剩 25 分钟`，条目徽标「进行中」，操作为「结束 / 完成」。
5. 点「结束」：条目变「待专注」，摘要含 `默认时长 25 分钟`，托盘回到「开始专注」；点「开始」可重新开始。
6. 新建一个不勾选立即开始的任务 → 列表出现「待专注」；点该任务「开始」→ 它变成「进行中」；点「完成」→ 任务消失。
7. 设置把「专注时长」改 45 → 回「专注」摘要出现 `默认时长 45 分钟`；开始一次专注应显示 `还剩 45 分钟`。
8. 对话里让 Bot 建任务（如「帮我建一个专注任务：整理笔记」）：会弹审批；允许后列表出现该任务；`focusStatus` 可返回当前状态。
9. 停用：托盘项/面板页/Bot 工具消失，`pluginPanelLoad` 返回 `E_PLUGIN_DISABLED`；再启用：任务与设置仍在。
10. 卸载：目录、store、设置、`plugin-data`、任务、日志与页面全清。
11. 自动化：`pnpm gate:plugins`（旧 focus-timer 断言：托盘 id `start`、首点气泡含「专注开始」）与 `pnpm gate:plugin-author`（W2 全链路）。

## 已知限制

- 同一时间只允许一个专注；没有任务队列、暂停/续时、番茄轮数统计。
- 专注进行中不能改本次时长（改设置只影响下一次开始）；「还剩 N 分钟」是向上取整的展示值。
- 列表每页最多 20 条（宿主硬上限）；当前专注项会置顶保留，其余按创建顺序，`focusStatus` 仍返回全部未完成任务（最多 50 条）。
- 完成任务不冒泡（避免干扰）；`cheer=false` 时所有气泡与恢复的休息提醒都静默。
- 没有后台轮询：`focusPanel`/`focusStatus` 的剩余时间是每次读取时现算的；界面只在进入/刷新/操作后重新取数。
- 插件不感知宿主侧直接完成/失效的任务；`startFocus` 只按 `ctx.task.list()` 的未完成任务判断。
- 所有展示都是纯文本，不支持 Markdown/HTML；标题里的控制字符会被压成空格。
- 只做本地提醒（气泡 + 托盘 + 面板），不发系统通知、不写文件、不上网。
