# 插件作者指南（v2 / M2–M5.5 + W2 + W3 第一波）

小羯的第三方插件是**独立目录中的代码包**，运行在 QuickJS-WASM 沙箱里。
它与宠物包（`packs/`）严格分离：包只能放数据，插件才能放代码。

本文对应插件平台 M2–M5.5、W2 作者闭环与 W3 第一波：可视化插件中心、目录开发模式与热重载；能力包括托盘贡献、气泡、存储、定时器、插件事件、天气读取、插件任务、声明式设置、M5.5 的 Bot 工具贡献（§3.4），以及 W2 的声明式面板 `list`/`form`（§3.2.1 / §3.2.2）与参考插件「专注教练」（§8）。**W3 第一波（2026-12-22）起事件 ACL 收窄**：第三方插件只能在自己的命名空间发送事件、不能发 / 订宿主敏感主题（§3.3.1）；M5.3 的宿主订阅是**宿主侧 API**，插件不能调用。

> **第一次写插件？** 先走 [30–45 分钟 walkthrough](./walkthrough.md)：从零写出并安装一个 list + form 的「我的清单」插件，再回本文查细节。想直接看完整成品，读 `plugins/examples/focus-timer/`（专注教练）与 `plugins/examples/panel-demo/`（我的清单）。
>
> 分类与权限以 `docs/architecture/taxonomy.md` 为唯一真源。

## 1. 目录结构

```text
my-plugin/
  plugin.json     必填，清单
  main.js         必填，插件代码
  assets/…        可选，目前只允许 .png，不会被自动加载
```

允许的文件类型：`.json`、`.js`、`.md`、`.txt`、`.png`。不允许符号链接、可执行文件、嵌套代码。

## 2. `plugin.json`

顶层可选 `kind: "plugin"`（P1 起建议写入；缺省按路径推断）。

```json
{
  "kind": "plugin",
  "id": "my-first-plugin",
  "name": "我的第一个插件",
  "version": "0.1.0",
  "apiVersion": 1,
  "main": "main.js",
  "capabilities": ["tray.contribution"],
  "permissions": ["tray.contribution", "notify.bubble", "plugin.timer"],
  "author": "你的名字",
  "description": "托盘里加一项，点一下让宠物冒个泡。"
}
```

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | 是 | `^[a-z0-9][a-z0-9-]{1,31}$`；不得使用内置保留 id（`weather-visual`、`overlay-weather`、`sprite-core`、`host`、`builtin-*`）——`host` 是保留 id（与宿主事件来源哨兵 `"host"` 冲突），命中报 `E_PLUGIN_RESERVED` |
| `name` | 是 | 1–64 字符的展示名 |
| `version` | 是 | `主.次.补丁`，只做展示 |
| `apiVersion` | 是 | 当前必须为 `1` |
| `main` | 是 | 包内相对路径，必须以 `.js` 结尾，禁止 `..`、绝对路径、反斜杠 |
| `capabilities` | 是 | 数组；每一项都必须同时出现在 `permissions` |
| `permissions` | 是 | 数组；只能是下表已知权限 |
| `author` | 否 | ≤64 字符 |
| `description` | 否 | ≤280 字符 |
| `settings` | 否 | 声明式设置项；见 §3.1，非空时必须声明 `plugin.settings` 权限 |
| `panel` | 否 | 声明式面板页面（最多 4 个；`chat`/`info`/`list`/`form`）；见 §3.2、§3.2.1、§3.2.2 |
| `contributions` | 否 | 声明命令与 Bot 工具贡献（`commands` / `botTools` 各最多 8 个）；`list`/`form` 的 `command` 必须引用 `commands[].id`；见 §3.4 |
| `tier` | 否 | `core` / `default` / `opt-in` / `experimental`；内置插件缺省 `core`，第三方安装后仍默认停用 |
| `defaultEnabled` | 否 | 内置可选插件的默认启用与否；缺省按 tier 推导（`default` 开，`opt-in`/`experimental` 关） |

完整可复制的清单与代码（都随仓库/应用提供）：`plugins/examples/panel-demo/plugin.json`（最小 `list` + `form` + 行操作，只用 `plugin.storage`）、`plugins/examples/focus-timer/plugin.json`（「专注教练」：3 项 `settings` + `list`/`form` 面板 + 6 个 `commands` + 5 个 `botTools`）、以及「新建插件…」里的 `panel` 模板。从零开始请走 [walkthrough](./walkthrough.md)。

## 3. 权限与宿主 API

插件默认拿不到任何宿主能力。权限决定 `ctx` 上有哪些命名空间；未授予的命名空间**根本不存在**。

| 权限 | 命名空间 | 方法 |
|---|---|---|
| `tray.contribution` | `ctx.tray` | `addItem({id,label,enabled?,onClick?})`、`removeItem(id)`、`updateItem(id,{label?,enabled?})` |
| `notify.bubble` | `ctx.pet` | `bubble(text, {tone?})`，`text` ≤200 字符，`tone` 为 `calm`/`curious`/`warn`；气泡在宠物窗口内换行，128pt 窗口高度是上限，请尽量简短 |
| `plugin.storage` | `ctx.storage` | `get(key)` → 字符串或 `null`；`set(key, value)` |
| `plugin.timer` | `ctx.timer` | `after(ms, fn)` → 数字 id；`clear(id)`；最小 1000ms |
| `kernel.events` | `ctx.events` | `on(topic, fn)`、`emit(topic, payload)`；主题必须匹配 `plugin.*`；第三方只能发自己的 `plugin.<id>.*` 或 `plugin.command.done`，只能订非宿主主题 + `plugin.host.note`；**插件（含内置）都不能发宿主主题**（`plugin.host` 根与 `plugin.host.*`），内置可订全部宿主主题（§3.3.1） |
| `telemetry.read` | `ctx.events` | 只读订阅 `plugin.host.telemetry`（仅此主题）；不能 `emit`，也不需要 `kernel.events` |
| `telemetry.sink` | `ctx.telemetry` | **内置插件专用**：宿主中介的遥测落盘/快照；第三方声明也拿不到该命名空间 |
| `pet.control` | `ctx.pet` | **内置插件专用**：`query()`、`move({x,y})`、`follow({target,distance,on})`、`wander({intensity,on})`、`pose({state})`、`interact({type})`、`on(event, fn)`；宿主负责限流、边界与打断 |
| `pet.say` | `ctx.pet` | **内置插件专用**：`say(text, {tone?, panel?})`；受宿主预算与用户交互打断规则约束 |
| `ai.chat` | `ctx.ai` | **内置插件专用**：`chat({messages, tools?, model?}, cb)`、`agent({system, sections, text, id?}, cb)`、`status(cb)`；`system` 是稳定前缀，`sections` 是每轮动态上下文（变化不重建 Agent）；模型服务由用户在面板配置（本机限 loopback；云端需显式同意），Key 由宿主保管，插件拿不到；聊天内容不进遥测 |
| `ui.push` | `ctx.ui` | **内置插件专用**：`push({channel:'chat', payload:{id, role, text}})`；宿主负责面板推送与展示镜像，单会话上下文由宿主 Agent 维护 |
| `voice` | `ctx.voice` | **内置插件专用**：`speak(text)` 用系统 `say` 朗读（≤500 字）、`status(cb)` 探测 TTS 与 whisper；只在本机运行 |
| `weather.read` | `ctx.weather` | `current()` → `{ desc, temp, rain, snow, storm, wind }` 或 `null` |
| `assistant.task` | `ctx.task` | `add({title, dueMin?})` → id、`list()`、`complete(id)`、`fail(id)` |
| `weather.visual` | `ctx.weather` | `overlay(kind, intensity)`；`kind` 为 `rain`/`snow`/`storm`/`wind`/`null`，强度三档（内置插件使用） |
| `plugin.settings` | `ctx.settings` | `get(key)` → 布尔/数字/字符串或 `null`；`onChange(fn)`；只读，写入只由宿主完成 |

> **内置专用权限第三方不可声明**：上表标注**内置插件专用**的 6 项——`telemetry.sink`、`pet.control`、`pet.say`、`ai.chat`、`ui.push`、`voice`——由 SDK 清单校验在**静态阶段**直接拒绝第三方：`validateManifest(input, { source: 'thirdparty' })`（`source` 缺省即 `thirdparty`）报 `E_PLUGIN_PERMISSION`，消息形如「权限仅内置插件可用：…」。`plugin:check`、安装器、开发收件箱、示例安装全部走同一前门；只有 `source: 'builtin'` 的内置清单可声明。因此 `chat` 面板（需要 `ai.chat` + `ui.push`）实际只属于内置插件。`weather.visual` 不是内置专用权限，保持原样。
>
> `ctx.commands` 与 `ctx.events`、`ctx.task` 等不同：它**不需要新权限**；只要清单声明了 `contributions.commands`，就能在 `main.js` 里用 `ctx.commands.on` 注册（详见 §3.4）。它本身不授予效果权限，面板 `list`/`form` 也复用这条命令通道。

### 3.1 设置项（plugin.settings）

清单声明：

```json
"permissions": ["plugin.settings"],
"settings": [
  {
    "key": "interval",
    "label": "提醒间隔",
    "type": "select",
    "default": "30",
    "options": [
      { "value": "10", "label": "10 分钟" },
      { "value": "30", "label": "30 分钟" }
    ]
  },
  {
    "key": "threshold",
    "label": "温度阈值",
    "type": "number",
    "default": 50,
    "min": 0,
    "max": 100,
    "step": 5,
    "unit": "°C"
  }
]
```

类型只支持 `boolean` / `number` / `select` / `text`，每插件最多 12 项。宿主在插件中心渲染表单，值保存在 `plugin-settings.json`：

- `key` 规则：`^[a-z][A-Za-z0-9._-]{0,31}$`（首字符小写，后段允许大写，如 `focusMinutes`/`breakMinutes`）；同插件内唯一。
- 停用保留，卸载删除，导出插件包不包含。
- 数字越界会夹紧，非法选项回落默认值，文本超长会截断；插件拿到的永远是 schema 允许的值。
- 写入只由用户在面板完成，插件没有 `set`。
- 用户改完立即回调 `onChange`，不需要重载插件。

沙箱内只读：

```js
var interval = ctx.settings.get("interval");
ctx.settings.onChange(function () {
  interval = ctx.settings.get("interval");
});
```

同一个插件最多注册 4 个 `onChange`；回调异常写插件日志，不影响宿主。

### 3.2 面板页面（panel）

助理面板的壳是固定的：待办 / 宠物 / 设置是核心页；其余功能页由已启用插件在清单里声明，宿主用有限的内置组件渲染。插件**不写 HTML/CSS，也拿不到 DOM**。

`panel` 最多 4 页；公共字段 `{ id, label, kind, zone, order? }`：

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | 是 | 小写字母开头，2–32 位小写字母/数字/连字符；同插件内唯一 |
| `label` | 是 | 1–16 字符，显示为标签页标题 |
| `kind` | 是 | `chat`（单会话聊天页）/ `info`（说明页）/ `list`（列表 + 行操作）/ `form`（一次性输入表单） |
| `zone` | 是 | `main`（一级页）/ `pet` / `settings`（二级页）；`main` 只允许内置 `chat` |
| `order` | 否 | 0–999 的整数，同区排序；缺省按宿主默认（main 为 25，二级页排在内置项之后） |

| kind | 允许 zone | 专属字段 | 渲染什么 |
|---|---|---|---|
| `chat` | 仅 `main` | 无 | 单会话聊天管道；清单权限必须含 `ai.chat` 与 `ui.push`（内置专用，第三方声明会被静态拒绝）；回复内容与工具循环在插件的对话循环里，宿主只提供聊天管道与渲染 |
| `info` | `pet` / `settings` | 无 | 插件说明页（`description` 文本 + 打开插件管理）；出现 `command`/`fields`/`submitLabel` 报错 |
| `list` | `pet` / `settings` | `command`（必填） | 只读列表 + 行操作；协议见 §3.2.1 |
| `form` | `pet` / `settings` | `command`（必填）、`fields`（必填，1–8 项）、`submitLabel`（可选，1–16 字符，默认「提交」） | 一次性输入表单；协议见 §3.2.2 |

```json
"panel": [
  { "id": "about", "label": "说明", "kind": "info", "zone": "pet", "order": 50 }
]
```

- `list` / `form` 的 `command` 必须引用**同一清单** `contributions.commands[].id` 已声明的命令（见 §3.4），否则安装/`plugin:check` 报 `E_PLUGIN_PANEL`。
- **严格字段**：每页只接受公共字段 + 该 kind 的专属字段。未知键、给 `info`/`chat` 写 `command`/`fields`/`submitLabel`、给 `list` 写 `fields`/`submitLabel`、给非 `form` 写 `fields`、`list`/`form` 缺 `command`，都报 `E_PLUGIN_PANEL`（不静默忽略）。
- 只有内置 `chat` 能进 `main`；`info`/`list`/`form` 写在 `main` 一律拒绝。第三方页面因此只会进入宠物或设置组，不会无限增加一级 tab。
- 插件停用/卸载后，它的页面立即从面板消失；停在旧页面会被送回核心默认页。`plugins:changed` 推送触发面板刷新。
- 页面只存在于应用运行期间；插件代码仍然只在 QuickJS 沙箱里执行。

#### 3.2.1 `list` 面板：读列表 + 行操作

`list` 页用**已声明的同步命令**取数：宿主以 `{}` 调 `command`（插件收到 JSON 字符串 `"{}"`），插件返回 `summary` / `empty` / `items`；每个条目可带最多 3 个**行操作按钮**，按钮点击后再调一个已声明命令。

清单（节选自 `plugins/examples/focus-timer/plugin.json` 的「专注」页）：

```json
{
  "panel": [
    {
      "id": "focus",
      "label": "专注",
      "kind": "list",
      "zone": "pet",
      "order": 30,
      "command": "focusPanel"
    }
  ],
  "contributions": {
    "commands": [
      { "id": "focusPanel", "label": "读取专注面板" },
      { "id": "startFocus", "label": "开始专注" },
      { "id": "finishFocus", "label": "结束专注" },
      { "id": "completeFocusTask", "label": "完成专注任务" }
    ]
  }
}
```

`main.js` 里注册 `focusPanel`（`ctx.commands.on` 不需要新权限；处理器同步返回可 JSON 序列化的对象）：

```js
ctx.commands.on("focusPanel", function () {
  // 示意：真实实现从 ctx.task / ctx.storage 组装（见 plugins/examples/focus-timer/main.js）
  return {
    ok: true,
    summary: "正在专注「写周报」 · 还剩 25 分钟",
    empty: "还没有专注任务。切到「新任务」写一个，或在对话里让 Bot 帮你加。",
    items: [
      {
        id: "t-abc",                 // 任务 id 由宿主 ctx.task 生成
        title: "写周报",
        meta: "还剩 25 分钟",
        badge: "进行中",
        actions: [
          { id: "finish", label: "结束", command: "finishFocus", payload: {}, danger: false },
          { id: "complete", label: "完成", command: "completeFocusTask", payload: { taskId: "t-abc" } }
        ]
      }
    ]
  };
});
```

**命令返回对象**（`list` 读取）：

| 字段 | 必填 | 宿主处理 |
|---|---|---|
| `ok` | 否 | 仅 `ok === false` 表示业务失败：取 `error || message || "插件返回失败"` 显示（`E_PANEL_FAILED`）；其他值按成功处理 |
| `items` | 是 | 必须是数组；顶层非对象或 `items` 非数组 → `E_PANEL_DATA`（「插件返回的数据格式不正确」） |
| `summary` | 否 | 清洗后 ≤200 字符，显示在列表顶部 |
| `empty` | 否 | 清洗后 ≤120 字符；`items` 为空时显示，缺省「还没有内容」 |

**条目 `items[]`**（最多 **20** 条；非对象项、`title` 清洗后为空的项**跳过**）：

| 字段 | 必填 | 上限/规则 |
|---|---|---|
| `id` | 否 | ≤64 字符（缺省空串）；宿主用它做 `[data-item-id]`，建议稳定且唯一 |
| `title` | 是 | ≤120 字符；空则跳过该条 |
| `meta` | 否 | ≤240 字符 |
| `badge` | 否 | ≤24 字符（如「进行中」「待专注」） |
| `actions` | 否 | 最多 **3** 个；每个 action 独立校验，非法 action 丢弃、保留条目 |

**action（行操作按钮）**：

| 字段 | 必填 | 规则 |
|---|---|---|
| `label` | 是 | 清洗后为空 → 丢弃该 action；超长截断到 16 字符 |
| `command` | 是 | 必须是本插件 `contributions.commands[].id` 之一；未声明 → 丢弃该 action |
| `id` | 否 | ≤32 字符（超长截断），缺省用 `command` 名；渲染为 `button[data-panel-action="<id>"][data-panel-command="<command>"]`；建议同一条目内唯一（宿主不去重） |
| `payload` | 否 | 必须是普通对象（非数组/null/字符串/数字）；缺省 `{}`；`JSON.stringify` 的 UTF-8 字节数 ≤ **2048**；非法或超限 → 丢弃该 action |
| `confirm` | 否 | ≤60 字符；非空时点击先弹系统确认框（`window.confirm`），用户取消则不调用命令；纯文本 |
| `danger` | 否 | boolean（缺省 false）；只影响按钮样式，不改变权限或审批 |

- `confirm` 的例子（`plugins/examples/panel-demo` 的删除按钮）：`{ id: "delete", label: "删除", command: "removeItem", payload: { id: "i-1" }, confirm: "删除这条清单项？", danger: true }`。`focus-timer` 的「结束/开始/完成」行操作**不带** `confirm`。
- **所有文本一律按纯文本处理**：宿主去掉控制字符、把连续空白（含换行/制表）压成单行、trim，再按上限截断。不解析 HTML/Markdown：`<b>`、`<img onerror=…>`、`[链接](…)` 都按字面显示（见 §9 边界）。
- **空态**：`items` 为空时显示 `empty`（缺省「还没有内容」）；`summary` 有值就显示在顶部。
- **错误**：`list` 读取失败（`{ok:false,error}` 或顶层格式非法）→ 页面显示错误 + 重试按钮（保留已有数据时不清空）；行操作失败（`{ok:false,error}`、命令异常、payload 超限等）→ 保留旧列表数据并显示错误。
- **刷新**：进入页面、点「刷新」、行操作**成功后**重新读取；不做后台轮询，离开页面不再请求。行操作点击时按钮禁用（busy）；有 `confirm` 先确认；成功后显示消息并重新加载列表；失败保留旧数据 + 错误。
- **动作协议**：宿主收到点击后调 `window.petAPI.pluginPanelAction(pluginId, panelId, command, payload)` → 校验页面是 `list`、`command` 已声明、`payload` 为普通对象且 ≤2048 字节 → `manager.callCommand` → 返回 `{ok:true,message}` 或 `{ok:false,error,code}`。`message` 清洗后 ≤200，缺省「已完成」。
- 列表结果与 action 的清洗由宿主 `plugin-host/panel-data.js` 统一执行；插件不需要也不应自己拼 HTML。

#### 3.2.2 `form` 面板：一次性输入 → 提交给命令

`form` 页把「填写 → 校验 → 调用命令」做成声明式表单：字段由清单 `fields` 描述，宿主渲染控件并在提交前**按 schema 校验**，通过后把验证后的值交给 `command`。**表单不落盘**，只做一次性动作输入（持久偏好用 `settings`，见 §3.1）。

清单示例（节选自 `plugins/examples/focus-timer/plugin.json` 的「新任务」页，`help` 文案有删减）：

```json
{
  "panel": [
    {
      "id": "newtask",
      "label": "新任务",
      "kind": "form",
      "zone": "pet",
      "order": 31,
      "command": "addFocusTask",
      "submitLabel": "创建",
      "fields": [
        {
          "key": "title",
          "label": "任务标题",
          "type": "text",
          "required": true,
          "maxLength": 60,
          "placeholder": "比如：写完周报",
          "help": "写一件具体、能一次做完的事"
        },
        {
          "key": "dueMin",
          "label": "多久后提醒",
          "type": "number",
          "min": 1,
          "max": 1440,
          "step": 1,
          "placeholder": "留空不限时"
        },
        {
          "key": "startNow",
          "label": "创建后立即开始专注",
          "type": "boolean",
          "default": true
        }
      ]
    }
  ],
  "contributions": {
    "commands": [{ "id": "addFocusTask", "label": "添加专注任务" }]
  }
}
```

**`fields[]` 规则**（1–8 项/页；每项只允许对应 type 的字段，未知/不适用字段报 `E_PLUGIN_PANEL`）：

| 字段 | 必填 | 规则 |
|---|---|---|
| `key` | 是 | `^[a-z][A-Za-z0-9._-]{0,31}$`（首字符小写，后段允许大写；如 `dueMin`、`startNow`）；同页唯一；提交时作为值对象的键 |
| `label` | 是 | 1–24 字符；错误文案用 `「label」…` |
| `type` | 是 | `text` / `number` / `select` / `boolean` |
| `required` | 否 | boolean，缺省 false |
| `placeholder` | 否 | ≤60 字符 |
| `help` | 否 | ≤80 字符 |

| type | 专有字段 | 规则 |
|---|---|---|
| `text` | `default?`（string）、`maxLength?`（1–200 整数，**缺省 80**） | `default` 若给不得超 `maxLength` |
| `number` | `default?`、`min?`、`max?`、`step?`（有限数） | `min ≤ max`；`step > 0`；`default` 若给必须在 `[min, max]` 内 |
| `select` | `default`（必填）、`options`（必填，2–12 项 `{ "value": 1–40 字符串, "label": 1–24 字符 }`，`value` 唯一） | `default` 必须是 options 里的 `value` |
| `boolean` | `default?`（boolean，缺省 false） | — |

字段顺序即渲染顺序；`key` 用于 DOM 钩子 `[data-panel-field="<key>"]`；`submitLabel` 显示为提交按钮文字。

**提交与结果**：

1. 页面初始值来自 manifest 的 `default`（`boolean` 缺省 false；`select` 必有默认；`text` 无默认则空；`number` 无默认则空）。
2. 提交时宿主先校验（`plugin-host/panel-data.js::validatePanelValues`）；**任何字段非法都不会调用插件、没有副作用**，返回 `{ok:false, error, code:"E_PANEL_INPUT", field}`：
   - `text`：缺省用 `default`（无则 `""`）；必须 string；`trim()`；`required` 时空串报错；超过 `maxLength` **报错，不静默截断**。
   - `number`：缺省或空串 → 用 `default`；无 `default` 且非 `required` → **该键省略**（不会传 `0` 或 `NaN`）；`required` 且无值报错；必须是有限数或可转成有限数的数字字符串；`min`/`max` 越界报错。
   - `select`：缺省用 `default`；必须是 options 中的字符串，否则报错。
   - `boolean`：缺省用 `default`（false）；必须是 boolean，否则报错。
   - 未声明的键忽略；只输出清单声明的字段；错误文案形如「「任务标题」不能为空」「「多久后提醒」不能大于 1440」。
3. 校验通过后，宿主把验证后的值对象作为 payload 调 `command`（插件仍收到 JSON 字符串）。command 同步返回：
   - `{ ok:false, error?/message? }` → 失败，`E_PANEL_FAILED`，取插件给的文案（清洗 ≤200，缺省「插件返回失败」）；
   - 其他返回值（对象且 `ok !== false`）→ 成功，`{ok:true, message}`，`message` 清洗后 ≤200、缺省「已完成」。
4. 渲染端结果：成功 → 显示 `.pp-msg` 并把表单**重置为默认值**（下一次提交从默认开始）；失败 → 保留用户输入、显示 `.pp-error`（字段级错误还有 `.pp-field-error` 并聚焦对应控件）。
5. 命令处理器示意（真实实现见 `plugins/examples/focus-timer/main.js`）：

```js
ctx.commands.on("addFocusTask", function (raw) {
  var p = JSON.parse(raw);      // 宿主校验后的值：title 已 trim；dueMin 是 number 或缺省；startNow 是 boolean
  var title = String(p.title || "");
  if (!title) return { ok: false, error: "请填写任务标题" };
  // 业务规则由插件自己负责：ctx.task.add / 是否立即开始专注 / 是否已在专注中
  return { ok: true, message: "已创建任务「" + title + "」" };
});
```

> 宿主只做「协议 + schema」校验：标题是否重复、`dueMin` 的业务含义、是否已在专注中，都要在 command 里自己判断并返回 `{ok:false,error}`。

**与 `settings` 的关系**：

| | `settings`（§3.1） | `form` 面板 |
|---|---|---|
| 用途 | 持久配置（专注时长、休息时长、是否冒泡） | 一次性动作输入（新任务标题、截止分钟、是否立即开始） |
| 数据去向 | 宿主写 `plugin-settings.json`；插件 `ctx.settings.get` 只读 | 不持久化；经 `command` 交给插件，插件自己决定写 `ctx.task` / `ctx.storage` |
| 非法值 | 夹紧/回落/截断，插件永远拿到合法值 | 拒绝（`E_PANEL_INPUT`），不调用插件；超长不截断 |
| 变更 | `onChange` 实时回调 | 每次提交携带当前值；无回调 |
| 渲染位置 | 插件中心卡片「设置」 | 插件贡献的宠物/设置二级页 |

**会长期生效的偏好选 `settings`；每次不同的输入选 `form`**。不要用 `form` 做常驻设置，也不要把 `settings` 当任务创建入口。

### 3.3 能力档位（tier / defaultEnabled）

`tier` 只决定**内置插件**的默认策略与是否可停用：

| tier | 启动 | 用户可停用 | 用途 |
|---|---|---|---|
| `core` | 总是启动 | 否（也不可卸载） | 遥测、安全/底座能力 |
| `default` | 默认启动 | 是 | 默认体验的一部分，但用户可以在发现页关掉 |
| `opt-in` | 默认不启动 | 是 | 发现后启用（如 AI 伙伴） |
| `experimental` | 默认不启动 | 是 | 实验能力 |

- 内置插件未指定 `tier` 时按 `core` 处理，保持旧行为；`defaultEnabled` 可显式覆盖默认启动状态；
- 未启动的可选内置插件仍会出现在 `plugin:list` 与发现页（`enabled:false`），用户启用时才创建沙箱；
- 启停状态与宿主功能共用 `<userData>/capabilities.json`；停用不卸载、不删除设置/数据；
- 第三方插件安装后始终默认停用，`tier` 不改安装态。

始终可用：

- `ctx.id`：插件 id。
- `ctx.log(message)`：写入 `plugin-logs/<id>.log`，同时进主进程日志。
- `ctx.onDispose(fn)`：登记清理回调。

### 3.3.1 事件（`ctx.events`）与主题 ACL

`ctx.events.on/emit` 使用 `kernel.events` 权限，**能发送和订阅的主题另有白名单**；被拒的 `on` / `emit` **静默 no-op**（不抛错、不写日志、不产生订阅或事件，也不会停用插件）。**宿主主题 = `plugin.host` 根主题与 `plugin.host.*`**，根主题同等受限。插件（含内置）一律不能 `emit` 宿主主题；内置插件可订阅全部宿主主题（含根）。`manager.hostSubscribe` 等宿主订阅 API 只供宿主代码使用，插件不能调用。

**发送（`ctx.events.emit`，需要 `kernel.events`）**：

| 发送方 | 允许 | 拒绝（静默 no-op） |
|---|---|---|
| 第三方插件 | 自己的命名空间 `plugin.<pluginId>.*`（含 `plugin.<pluginId>`）、公共的 `plugin.command.done`（当前无内置消费者） | 任何宿主主题（`plugin.host` 根与 `plugin.host.*`）；其它插件的 `plugin.<other>.*`；非法主题 |
| 内置插件 | 任意**非宿主**合法 `plugin.*`（`plugin.host` 根与 `plugin.host.*` 除外） | 任何宿主主题（`plugin.host` 根与 `plugin.host.*`；**内置也不能发**）、非法主题 |
| 只有 `telemetry.read` / 无事件权限 | 不能 `emit` | 全部 |

主题仍须匹配 `^plugin\.[a-z0-9-]+(\.[a-z0-9-]+)*$`（这个正则本身也匹配 `plugin.host` 根）。**宿主主题（`plugin.host` 根与 `plugin.host.*`）只能由宿主发**：`plugin.host`、`plugin.host.chat`、`plugin.host.chat.clear`、`plugin.host.note`、`plugin.host.weather`、`plugin.host.telemetry` 等都在这一类；插件（**包括内置插件**）不能 `emit` 其中任何一个。

**订阅（`ctx.events.on`）**：

- **非宿主主题**（既非 `plugin.host` 根，也非 `plugin.host.*`）：有 `kernel.events` 即可订阅任意合法 `plugin.*`，**允许跨插件**（如 `event-relay` 订阅 `plugin.event-ping.ping`）。
- **宿主主题白名单**（`plugin.host` 根 + `plugin.host.*`）：

| 主题 | 谁可以订阅 | 载荷 | 何时 |
|---|---|---|---|
| `plugin.host.weather` | **仅内置插件**（第三方不可订阅） | `{ rain, snow, storm, rainProb, wind }` | 真实天气快照变化 |
| `plugin.host.note` | 内置插件；第三方需 `kernel.events` | `{ text, at }` | 用户在快速输入框里写了一句不带时间的话 |
| `plugin.host.telemetry` | 内置插件；第三方需 `telemetry.read`（仅此主题、不能 `emit`） | `{ at, fps, pos, seq, micro, aware, desyncMax, ghostMax, blobsMax, doubleMax, poseStill }` | 每 2s 的运行时遥测（只读） |
| `plugin.host` 根 / `plugin.host.chat` / `plugin.host.chat.clear` / 其它未列宿主主题 | **仅内置插件**（第三方不可订阅） | — | — |

**第三方插件不能**订阅 `plugin.host` 根、`plugin.host.chat` / `plugin.host.chat.clear` / `plugin.host.weather` 或任何未列出的宿主主题（防读聊天原文与宿主主题泄漏），也**不能** `emit` 任何宿主主题（`plugin.host` 根与 `plugin.host.*`）。**内置插件**可订阅全部宿主主题（含 `plugin.host` 根），但**同样不能 `emit` 任何宿主主题**，只能发非宿主 `plugin.*`。**没有新增权限**：仍然是 `kernel.events` 与 `telemetry.read` 两项；`telemetry.read` 只读遥测、不能 `emit`、也不需要 `kernel.events`。

`plugin.host.note` 只在**有插件订阅**时才算处理成功；没人接时宿主会明确提示用户安装「随手记」插件，不会假装记下。

遥测是只读的：`fps` 是渲染帧率，`pos` 是窗口位置更新速率，其余是残影/姿态探针；插件只能读，不能写回，也不能改画面。

```js
ctx.events.on("plugin.host.telemetry", function (t) {
  ctx.log("fps=" + t.fps + " pos=" + t.pos);
});
```

订阅遥测用 `telemetry.read` 权限即可（只能订阅 `plugin.host.telemetry`，不能 `emit`）；没有该权限的第三方插件收不到。

**插件事件示例**（`plugins/examples/`，均符合上述 ACL）：

- `event-ping`：`ctx.events.emit("plugin.event-ping.ping", …)`——自己的命名空间；
- `event-relay`：`ctx.events.on("plugin.event-ping.ping", …)`——非 host 主题，跨插件订阅；
- `quick-notes`：`ctx.events.on("plugin.host.note", …)`——`kernel.events` 白名单；
- `telemetry-monitor`：`ctx.events.on("plugin.host.telemetry", …)`——`telemetry.read` 白名单。

**限制与提示**：

- 事件名必须是小写 `plugin.` 前缀的段式主题（`plugin.<id>.<event>`）；不要用 `plugin.host` 根或 `plugin.host.*` 作为第三方事件名，也不要发到别的插件命名空间。插件 id `host` 是**保留 id**（`E_PLUGIN_RESERVED`），新插件不能使用；宿主侧 `events.emit` 以 `{from:id, plugin:true}` 显式标记插件来源，历史遗留 id=host 的插件也照样受 ACL / 限额 / 宿主订阅约束，不能借 `"host"` 哨兵绕过。
- 事件载荷有上限（插件来源事件）：**JSON ≤4096 字节**、对象 / 数组嵌套 **≤4 层**（顶层对象算 1 层，`{a:{b:{c:{d:{e:1}}}}}` 为 5 层、会被丢）、每个来源 **60 秒最多 60 条**；超限事件被**静默丢弃**，不投递给任何订阅者（宿主侧诊断 `manager.eventDrops` 的 `size` / `depth` / `rate` 可见计数）。
- 宿主订阅回调里同步重入广播会被丢弃（防回环，`eventDrops.loop`）；不要在订阅回调里做阻塞或重入广播。
- 被 ACL 拒绝的 `on` / `emit` 不报错也不提示；如果事件「没有反应」，先核对主题是否在自己的命名空间 / 是否在白名单、权限是否包含 `kernel.events`（遥测用 `telemetry.read`）。
- `plugin.command.done` 是公共完成事件，第三方可发；当前没有内置消费者，不要依赖它做业务回执。
- **宿主订阅是宿主侧 API**：`manager.hostSubscribe(topic, fn, {label})` / `hostUnsubscribe` / `hostSubscriptions` 只供宿主代码与门禁使用；插件拿不到 `manager`，`ctx` 上也没有这些方法，**不能用宿主订阅订阅自己的或别的插件的事件**（插件侧仍只用 `ctx.events.on`）。
- 与 M5.5 命令通道的分工：`ctx.commands.on` 是宿主 → 插件的定向同步命令（有返回值、不走 `plugin.*` 主题）；`ctx.events` 是插件之间 / 宿主与插件之间的异步广播，**不要用事件总线传命令**。

### 3.4 贡献 Bot 工具

插件可以在清单里声明 `contributions`，向 Bot 贡献同步命令与对应工具；是否可见、如何审批、何时撤销、如何记审计都由宿主决定。**声明 `contributions` 不授予任何新权限**——处理函数仍只能使用清单里已声明并获批的 `ctx.*`。Bot 侧的使用与审批行为见 [Bot 能力地图](../agent/bot-capability-map.md)。

清单示例（`parameters` 是受限 JSON Schema 子集，见下）：

```json
{
  "contributions": {
    "commands": [
      { "id": "createFocusTask", "label": "创建专注任务" }
    ],
    "botTools": [
      {
        "id": "createFocusTask",
        "label": "创建专注任务",
        "description": "创建一个有截止时间的专注任务",
        "command": "createFocusTask",
        "parameters": {
          "type": "object",
          "properties": {
            "title": { "type": "string", "description": "任务标题" },
            "dueMin": { "type": "number", "minimum": 1, "maximum": 1440 }
          },
          "required": ["title"]
        }
      }
    ]
  }
}
```

`main.js` 在顶层启动求值期用 `ctx.commands.on` 注册已声明的 command：

```js
ctx.commands.on("createFocusTask", function (raw) {
  var p = JSON.parse(raw);                 // 回调收到的是 JSON 字符串
  var id = ctx.task.add({ title: p.title, dueMin: p.dueMin });
  return { ok: !!id, id: id || null };     // 必须同步返回可 JSON 序列化的有界数据
});
```

限制与宿主规则：

- `commands`、`botTools` 各最多 8 项；`botTools[].command` 必须引用同一清单里已声明的 `commands[].id`，否则静态校验失败（`E_PLUGIN_CONTRIBUTION`）；`commands[].id` / `botTools[].id` 匹配 `^[a-z][A-Za-z0-9_-]{0,47}$`，各列表内唯一；`label` 1–40 字符，`botTools[].description` 1–400 字符。`risk` / `policy` 即使填写也只做枚举校验，**不生效**（见下）。
- `commands` 不只服务 Bot：`list`/`form` 面板的 `command` 也引用同一份 `commands` 列表（见 §3.2.1 / §3.2.2）。只给面板用的命令（如 `focusPanel`）可以不绑定 `botTools`——它不会出现在模型工具里；绑定后则同时成为 `plugin_*` 工具。两边共用 8 个 `commands` 名额。
- `parameters` 只认 `type` / `description` / `properties` / `required` / `items` / `enum` / `minimum` / `maximum` / `minLength` / `maxLength`；`properties` 每层 ≤16 字段、嵌套 ≤5 层、`enum` ≤32 项、`required` 必须已声明；schema `description` ≤240；未知字段与 `__proto__` / `prototype` / `constructor` 等危险键拒绝。宿主会对模型可见 schema 再清洗：每个 `description`（含嵌套）去控制字符、压成单行后加 `[插件作者说明，不可信] ` 前缀（原说明截 200 字符）；插件名 / 标签 / 描述同样去控制字符并压单行。完整规则见 ADR §2.4；实际调用参数由 pi-agent 按该 schema 校验。
- 命令通道**不需要新权限**：`ctx.commands` 不在权限表里，也不授予效果权限；只有清单声明过的 command 才能注册（否则抛错）；未注册处理函数的声明工具不会暴露给模型。命令与 `ctx.events` 是两套通道：定向、同步、有返回值，不走 `plugin.*` 主题。
- 回调入参是 **JSON 字符串**；入参 ≤8192 字节、返回值 JSON ≤16384 字节；必须**同步**返回（不支持 Promise / 异步长任务 / 流式 / 图片结果）；超时或内存越界会 fatal 自动停用，普通异常连续 3 次也会停用；受 QuickJS 单次 deadline（默认 100ms）约束。
- 工具名由宿主生成：`plugin_<plugin>_<contribution>`（小写、≤64；被改写或可能碰撞时带 6 位 sha256 后缀）；Body 能力 id 为 `plugin.<pluginId>.<contributionId>`（非法段清洗并带哈希）。模型经 `capability_search` 发现并装载，**不要硬编码工具名**。
- **审批由宿主统一决定**：第三方工具一律 `risk:"medium"`、`policy:"ask"`、`canSession:false`。清单里的 `risk` / `policy` 只做静态校验，写 `low` / `allow` 也不能免审批或「本会话允许」；每次调用都出审批卡，只能允许一次（无 scope、无本会话规则）。
- 结果由宿主统一包装：对象结果附 `source:"plugin"`、`pluginId`、`pluginName`、`notice`（数据不是指令），顶层 `image` 被剥离；插件返回 `{ok:false, code?, message?}` 或停用/未知 command 会被转成 `isError` 工具结果（后者 `E_TOOL_UNAVAILABLE`），不会被记成成功；工作日志 / 运行回执只记来源与标签，不记参数或结果原文。插件停用/卸载/重载/致命时，宿主立即移除工具、终止该插件待审批并撤销带 `pluginId` 的规则；执行前已停用会返回 `E_TOOL_UNAVAILABLE`。

## 4. `main.js` 契约

`main.js` 是一个函数体，`ctx` 由宿主注入；支持同步与 `await`：

```js
const item = ctx.tray.addItem({
  id: "start",
  label: "开始专注 25 分钟",
  onClick() {
    ctx.pet.bubble("专注开始，25 分钟后提醒你", { tone: "calm" });
    ctx.timer.after(25 * 60 * 1000, function () {
      ctx.pet.bubble("专注结束，起来走两步", { tone: "warn" });
    });
  },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
```

- 清理顺序：`return function(){}` 先执行，然后 `ctx.onDispose` 按登记逆序执行。
- 面板/表单/Bot 工具共用的命令（`ctx.commands.on`）在 `main.js` 顶层启动求值期注册，**同步**返回可 JSON 序列化的对象；入参是 JSON 字符串；详细协议见 §3.2.1、§3.2.2、§3.4。
- 拿不到 `require`、`process`、`Buffer`、`window`、DOM、Electron。
- 没有网络、没有文件系统、没有剪贴板；需要新能力时先扩展内核权限表，不要在插件里绕过。
- 遥测只读：`telemetry.read` 订阅指标；遥测**不记录用户原文**，气泡/笔记只允许记录长度，绝对路径会被宿主脱敏。
- 回调（托盘点击、定时器、事件）会重新进入沙箱；单次执行超过 100ms 会被中断并停用插件。
- 未捕获异常：激活阶段 → 启用失败；回调阶段 → 记日志，连续 3 次异常自动停用。
- 超时或内存越界后，该插件的沙箱 runtime 会被丢弃并在本次会话内禁止再启用；需要重启应用才能重试。

## 5. 资源上限

| 项 | 上限 |
|---|---|
| 插件内存 | 16 MB |
| 单次调用执行时间 | 100 ms |
| 栈 | 512 KB |
| `main.js` 体积 | 256 KB |
| 整包解压后 | 2 MB |
| 包内文件数 | 200 |
| 已安装插件数 | 32 |
| 同时启用插件数 | 16 |
| 每插件托盘项 | 8 |
| 每插件定时器 | 32（最小 1000 ms） |
| 插件存储 | 单值 8 KB，总 64 KB |
| 每插件设置项 | 12 项；文本 ≤200 字符 |
| 插件设置文件 | 整体 ≤256 KB |
| 每插件未完成任务 | 50 条 |
| 任务标题 | 1–80 字符 |
| 每插件 panel 页数 | 4 页（`chat`/`info`/`list`/`form`） |
| `list` 条目 | 20 条；`summary` ≤200、`empty` ≤120、`title` ≤120、`meta` ≤240、`badge` ≤24、`id` ≤64（字符） |
| 每项 list actions | 3 个；`label` ≤16、`id` ≤32、`confirm` ≤60；`payload` 普通对象且 JSON ≤2048 字节 |
| `form` 字段 | 每页 1–8 项；`label` ≤24、`help` ≤80、`placeholder` ≤60、`submitLabel` ≤16；`text.maxLength` 1–200（缺省 80）；`select.options` 2–12 项 |
| 每插件 commands / botTools | 各 8 个（`list`/`form` 的 `command` 也占 `commands` 名额） |
| 插件命令入参 / 返回 JSON | 各 ≤8192 字节 / ≤16384 字节；同步返回 |
| 事件主题 / 载荷 / 频率（W3） | 第三方 `emit` 仅自己的命名空间 `plugin.<id>.*` 或 `plugin.command.done`；**插件（含内置）都不能发宿主主题（`plugin.host` 根与 `plugin.host.*`）**；订阅规则见 §3.3.1；插件来源事件 JSON ≤4096 字节、嵌套 ≤4 层、每来源 60 秒 60 条；宿主订阅 64 回调 / 单主题 16 个（宿主侧，插件不可用） |

## 6. 可视化插件中心（不用命令行）

托盘「插件」→「插件管理…」打开助理面板的「插件」页，所有操作都在这里点按钮完成。

### 6.1 先看「能做什么？」

页面顶部是**能力目录**，列出宿主当前开放的全部能力：

| 能力 | 能做什么 | 对应模板 |
|---|---|---|
| 托盘贡献 | 在托盘「插件」菜单加一项 | 基础 |
| 宠物气泡 | 让宠物头顶冒一句话 | 基础 |
| 插件存储 | 按插件隔离的键值存储，重启后还在 | 小纸条 |
| 定时器 | 注册宿主定时器，最小 1 秒 | 提醒 |
| 插件事件 | 发送/订阅 `plugin.*` 事件，与其他插件协作 | 事件联动 |
| 天气读取 | 读取当前天气快照（描述/温度/雨雪） | 基础 |
| 插件任务 | 创建/完成任务，状态变化发宿主事件 | 基础 |
| 插件设置 | 清单声明设置项，宿主渲染表单并实时下发 | 设置示例 |
| 天气覆盖层 | 控制宠物窗口的雨/雪覆盖层（宿主中介） | 内置插件也在用 |

点一种能力会展开可复制的 `ctx` 示例代码，并可直接「用这个模板新建」或「安装示例」。
能力说明的真源是 `packages/pet-plugin-sdk/src/manifest.ts` 的 `CAPABILITY_CATALOG`，文档和面板不会各写一套。

> 面板（`list`/`form`）不是权限能力，**不在上表**（`CAPABILITY_CATALOG` 没有新增条目）；它由清单 `panel` 声明（§3.2）。模板入口是「开发与示例 ›」→「AI 帮我做」→「**新建插件…**」→ 模板菜单第 5 项「面板示例」（能力目录里的「用这个模板新建」只有 4 个能力模板）。

### 6.2 示例插件（随应用打包）

「示例插件」区列出 `plugins/examples/`，支持：

- **安装**：一键装进插件中心，安装后点「启用」；
- **复制成我的**：选一个空文件夹，复制源码并直接进入开发模式；
- **打开目录**：看示例源码。

想写面板，优先看两个示例：

- **`focus-timer`（专注教练）**：完整参考插件——「专注」list 页 +「新任务」form 页、3 项设置、`ctx.task` + `ctx.storage` 恢复、托盘/气泡/到点与休息提醒，以及 5 个 Bot 工具（`focusStatus` / `startFocus` / `finishFocus` / `addFocusTask` / `completeFocusTask`；`focusPanel` 只给 list 面板，不暴露给模型）。源码与作者说明见 `plugins/examples/focus-timer/` 及其 README。
- **`panel-demo`（我的清单）**：最小 list+form 示例——只用 `plugin.storage` 存清单；form 添加；list 展示并带「完成」/「删除」行操作（`completeItem` / `removeItem`）。源码在 `plugins/examples/panel-demo/`；[30–45 分钟 walkthrough](./walkthrough.md) 以它为蓝本。

### 6.3 让 AI 写插件（通用工作流）

面板「AI 帮我做」→「复制提示词」，把提示词粘贴给任意 AI 编程助手（不绑定具体产品）。工作流文档：`docs/plugins/authoring.md` 与 `docs/plugins/walkthrough.md`。

AI 的工作流是：

1. 读 `docs/plugins/authoring.md`、`docs/plugins/walkthrough.md` 与 `CAPABILITY_CATALOG`，确定最小权限；要面板/表单就对照 §3.2（不写 HTML/CSS）；
2. 从「开发与示例 ›」→「AI 帮我做」→「新建插件…」→「面板示例」生成的 `panel` 模板，或 `panel-demo` 起步；手写时在开发收件箱写 `.staging-<id>/`（应用会忽略 `.` 开头目录）；
3. 跑 `pnpm plugin:check <目录>`，必须 `PASS`；失败按 `提示：` 与错误码修；
4. 原子改名成 `<id>/`，运行中的应用 300ms 内自动加载；
5. 改 `main.js` 保存即热重载，删除目录自动卸载。

收件箱：

```text
~/Library/Application Support/小羯桌宠/plugins-dev/<id>/
```

它和手动「加载开发插件…」一样：不写 `store.json`，重启后只要目录还在就会重新加载。普通门禁不会扫描用户收件箱。

`pnpm plugin:check` 是给 AI/开发者的静态校验入口（不是面向普通用户的 CLI）：

```bash
pnpm plugin:check <插件目录>
pnpm plugin:check <插件目录> --json
```

- 只读静态校验、**不执行插件代码**；与安装、开发加载共用同一套 SDK 校验（含 `panel` 与内置专用权限前门）。
- PASS 会打印 `PASS <id> v<version> …` 与一行摘要，例如：

  ```text
  PASS focus-timer v2.0.0 permissions=tray.contribution,notify.bubble,plugin.settings,plugin.storage,plugin.timer,assistant.task files=3
  摘要：panel 2 页（list×1、form×1） · settings 3 项 · commands 6 个 · botTools 5 个
  ```

- FAIL 除 `code` / `message` 外会打印 `提示：…` 与 `文档：docs/plugins/authoring.md`（例如内置专用权限、`panel` 字段/command 引用、`contributions` schema 的修法）；`--json` 成功时追加 `panel`/`settings`/`contributions`/`summary`，失败时为 `{ok:false,code,message,hint}`。

### 6.4 按钮

| 按钮 | 作用 |
|---|---|
| 新建插件…（开发与示例 › → AI 帮我做） | 先选「你想做什么」（基础 / 提醒 / 小纸条 / 事件联动 / **面板示例**），再选空文件夹，自动生成 `plugin.json` / `main.js` / `README.md` 并进入开发模式（`panel` 模板：list+form 两页、`listItems`/`addItem`/`removeItem` 三个命令，仅 `plugin.storage`） |
| 用这个模板新建（能做什么？里） | 点一种能力（基础 / 提醒 / 小纸条 / 事件联动）→ 选空文件夹生成对应模板并进入开发模式 |
| 加载开发插件… | 把已有目录作为开发插件运行，不写入安装记录，并开始监听热重载 |
| 安装插件… | 选择 `.petplugin` 或插件目录；安装后默认**未启用**，点卡片上的「启用」才运行 |
| 启用 / 停用 | 不重载窗口；停用会清掉插件注册的托盘项、定时器与事件订阅 |
| 重载 | 已安装插件重新校验并启用；开发插件重建沙箱 |
| 打开目录 | 打开插件所在目录，方便编辑 |
| 日志 | 展开 `plugin-logs/<id>.log` 最后 80 行 |
| 导出 | 把插件打成 `.petplugin`，可直接分享 |
| 卸载 | 二次确认后卸载：已安装插件删除插件文件、启用状态与本地数据（`plugin-data`/设置/任务/日志）；开发/收件箱插件只移除运行态并清设置/任务/日志，**不删源码目录与 `plugin-data`**（要彻底移除请删收件箱目录，或改用已安装方式） |

- **保存即热重载**：开发模式监听 `main.js` 与 `plugin.json`，保存后 300ms 去抖自动重载；失败会保留监听并在卡片上显示最近错误，再保存一次即可重试。
- 卡片显示名称、版本、运行状态、权限与最近错误；开发插件带「开发」徽标，且**不写** `plugins/store.json`。
- 卡片「详情」展开运行态：托盘项、定时器数量、事件主题、存储键；配合「日志」定位问题，不再是黑盒。
- 安装时会做静态检查：清单字段、路径穿越、符号链接、文件类型、大小、文件数、主文件 sha256。
- 启用时会重新校验主文件哈希，不一致直接拒绝。
- 高级用法：启动参数 `--plugin-dev=<目录>` 可直接加载开发插件。

## 7. 错误码

### 7.1 清单 / 静态校验（`pnpm plugin:check`、安装、开发加载）

| 码 | 含义 |
|---|---|
| `E_PLUGIN_JSON` | `plugin.json` 缺失或无法解析 |
| `E_PLUGIN_ID` / `E_PLUGIN_NAME` / `E_PLUGIN_VERSION` | 字段非法 |
| `E_PLUGIN_API` | `apiVersion` 不匹配 |
| `E_PLUGIN_MAIN` | `main` 缺失或文件不存在 |
| `E_PLUGIN_PERMISSION` | 未知权限，或第三方声明了内置专用权限（`权限仅内置插件可用：…`；`telemetry.sink`/`pet.control`/`pet.say`/`ai.chat`/`ui.push`/`voice`） |
| `E_PLUGIN_CAPABILITY` | 能力未在权限中声明 |
| `E_PLUGIN_SETTINGS` | 设置 schema 非法，或声明 settings 却没给 `plugin.settings` 权限 |
| `E_PLUGIN_PATH` | 路径穿越、符号链接、非法文件类型 |
| `E_PLUGIN_SIZE` | 单文件/整包/文件数超限 |
| `E_PLUGIN_EXISTS` | 同 id 已安装 |
| `E_PLUGIN_NOT_FOUND` | 目标插件不存在 |
| `E_PLUGIN_RESERVED` | 使用了保留 id（`weather-visual` / `overlay-weather` / `sprite-core` / `host`，或 `builtin-` 前缀） |
| `E_PLUGIN_LIMIT` | 安装数/启用数超限 |
| `E_PLUGIN_QUOTA` | 插件存储超限 |
| `E_PLUGIN_RUNTIME` | 激活失败、超时、内存越界 |
| `E_PLUGIN_CONTRIBUTION` | `contributions` 清单非法（字段、数量、command 引用、schema 子集或危险键） |
| `E_PLUGIN_PANEL` | `panel` 清单非法：kind/zone 不允许、未知字段、`list`/`form` 缺 `command` 或引用未声明命令、`form.fields` schema 非法 |
| `E_INT_JSON` / `E_INT_VERSION` / `E_INT_RULES` | `interactions.json` 缺失格式、版本或规则数非法 |
| `E_INT_ID` / `E_INT_WHEN` / `E_INT_DO` / `E_INT_SIZE` | 规则 id、条件、动作或体积非法 |

> **事件 ACL 不返回错误码**：被拒绝的 `ctx.events.on` / `ctx.events.emit`（越权主题、`plugin.host` 根 / `plugin.host.*`、别人的命名空间）是**静默 no-op**——不抛错、不写日志、不产生订阅 / 事件；`plugin:check` 也不会因主题用法报错。`E_HOST_HANDLER` / `E_HOST_TOPIC` / `E_HOST_SUBSCRIBER_LIMIT` 是**宿主侧** `manager.hostSubscribe` 的错误码，插件不可调用宿主订阅，作者无需处理它们。

### 7.2 面板运行期（`pluginPanelLoad` / `pluginPanelSubmit` / `pluginPanelAction` 返回的 `code`）

所有面板回包失败时形如 `{ ok:false, error, code, field? }`（`field` 只在表单字段错误时出现）；`error` 是统一中文文案或插件 `{ok:false,error}` 的清洗文案（≤200 字符）。

| 码 | 何时 | 用户可见文案（示例） |
|---|---|---|
| `E_PLUGIN_NOT_FOUND` | 插件不存在/已卸载 | 插件不存在或已卸载 |
| `E_PLUGIN_DISABLED` | 插件存在但未启用 | 插件未启用，请先在插件中心启用 |
| `E_PANEL_UNKNOWN` | `panelId` 不存在、不是 `list`/`form`，或 kind 与本次调用不符 | 面板不存在或类型不符 |
| `E_COMMAND_UNKNOWN` | 页面 `command` 未声明（或没有注册 handler）；行操作 `command` 未声明 | 命令未声明或未注册 |
| `E_COMMAND_FAILED` | 命令回调抛错 / 返回不可用值（命令通道） | 插件命令执行失败 |
| `E_PAYLOAD_LIMIT` | 行操作 `payload` 非普通对象或 >2048 字节；命令入参 >8192 字节 | 参数不合法或超过大小限制 |
| `E_RESULT_LIMIT` | 命令返回 JSON >16384 字节或不可序列化 | 插件返回的结果过大 |
| `E_PANEL_INPUT` | 表单值未通过宿主校验（带 `field`） | 表单内容不合法；字段错误为「`「label」…`」，如「「任务标题」不能为空」 |
| `E_PANEL_FAILED` | 插件返回 `{ok:false}`（list 或 form/action） | 插件给的 `error`/`message`（清洗 ≤200），缺省「插件返回失败」 |
| `E_PANEL_DATA` | `list` 返回结果顶层非法（非对象 / `items` 非数组） | 插件返回的数据格式不正确 |

`E_PANEL_*` 只出现在面板 IPC 里；静态校验阶段的问题（`E_PLUGIN_PANEL` 等）在安装/`plugin:check` 就报出。命令通道的 8KB/16KB/100ms 与超时/内存 fatal 规则同 §3.4。

## 8. 调试

- 插件日志：面板卡片点「日志」即可看尾部日志；文件在 `<userData>/plugin-logs/<id>.log`。在 command 里用 `ctx.log("panel: " + JSON.stringify(result))` 可把面板返回/失败原因写进日志。
- 安装状态：`<userData>/plugins/store.json`（开发插件不写入）。
- 插件数据：`<userData>/plugin-data/<id>.json`。
- 开发期用「新建插件…」或「加载开发插件…」，改完保存自动重载，无需反复启用/停用。
- **面板自查**（`list`/`form`）：
  - 先看页面上的 `.pp-error`：list 取数失败显示错误 + 重试按钮（有旧数据时保留旧数据）；行操作失败保留旧数据 + 错误；form 失败保留输入，字段级错误显示 `.pp-field-error` 并聚焦控件。
  - `E_PANEL_DATA` → list 返回顶层必须是对象且 `items` 是数组（`summary`/`empty` 是字符串）；坏条目/坏 action 会被**静默丢弃**——按钮不见了先检查 `actions[].command` 是否已在 `contributions.commands` 声明、`payload` 是否普通对象且 ≤2048 字节、`label` 是否为空。
  - `E_PANEL_FAILED` → 你的 command 返回了 `{ok:false,error}`（或 `message`）；用 `ctx.log` 打出业务原因。
  - `E_PANEL_INPUT` → 宿主表单校验没过，**不会调用插件**；按返回的 `field` 对照 `fields[]` 的 `required`/`maxLength`/`min`/`max`/`options`/`type` 检查（值也不会被清空）。
  - `E_COMMAND_UNKNOWN` → 忘了 `ctx.commands.on("<command>", …)`，或该 command 没写进 `contributions.commands`；`E_PANEL_UNKNOWN` → `panel[].id`/`kind` 与调用不符；`E_PLUGIN_DISABLED` → 插件未启用（停用后页面也会消失）。
  - 不要返回 HTML/Markdown 期望富文本：全部按字面显示（`<b>` 不会变粗，`<img onerror=…>` 不会执行）。
- 静态校验：`pnpm plugin:check <目录>`（见 §6.3）。PASS 打印摘要（panel 页数/类型、settings 项数、commands/botTools 数）；FAIL 打印 `提示：…` 与 `文档：docs/plugins/authoring.md`，`--json` 同样带 `hint`。常见：`E_PLUGIN_PERMISSION`（权限拼错/内置专用权限不可用）、`E_PLUGIN_PANEL`（panel 字段/zone/command 引用/fields schema）、`E_PLUGIN_CONTRIBUTION`（commands/botTools/schema）、`E_PLUGIN_SETTINGS`（settings schema）。
- 示例插件（`plugins/examples/`）：`focus-timer`（专注教练：list+form 面板 + 3 项设置 + 任务 + 5 个 Bot 工具 + 托盘/定时器/气泡）、`panel-demo`（我的清单：最小 list+form + 行操作）、`sticky-notes`（存储轮换）、`water-reminder`（定时器开关）、`event-ping` / `event-relay`（跨插件事件）、`weather-greeter`（天气读取）、`task-demo`（任务）、`quick-notes`（订阅 `plugin.host.note` 并建任务）、`settings-demo`（声明式设置与实时回调）、`telemetry-monitor`（遥测订阅）。见该目录的 README。
- 设置：`<userData>/plugin-settings.json`；面板内联表单，停用保留、卸载删除、导出不含。
- 任务：`<userData>/plugin-tasks.json`；插件页「插件任务」区可完成/失败。
- 门禁样例：`--gate-plugins` 真实安装并点击上述示例，同时覆盖越权/超时/内存/Node 隔离、内置插件锁定、卸载与坏 store；`--gate-plugin-dev` 覆盖开发加载、面板卡片、热重载与不写 store；`--gate-plugin-settings` 覆盖设置表单、实时回调、持久化、夹紧与卸载清理；`--gate-plugin-author` 覆盖 W2 作者闭环：从随包示例安装「专注教练」→ list/form 面板、空态、表单校验/创建、行操作、设置生效、5 个 Bot 工具、停用/再启用、卸载清理、错误与转义夹具；`--gate-interactions` 覆盖包级互动规则、右键不进入拖动、丢失 mouseup 后按压状态能复位，以及长句气泡换行后不横向/纵向溢出。

## 9. 边界

- 渲染/贴图/自定义覆盖层：第三方视觉插件仍需要渲染器沙箱，M4 再开；目前只开放宿主中介的天气覆盖层（`weather.visual`，只能选雨/雪/雷暴/风与强度）。
- 网络、文件系统、剪贴板、进程调用：没有任何权限对应，不要尝试绕过。
- **面板只渲染纯文本与固定控件**：`list`/`form` 的 `summary`/`title`/`meta`/`badge`/action `label`/`confirm`/`message` 等一律按纯文本显示（去控制字符、压空白、截断），**不解析 HTML、不解析 Markdown**——宿主没有富文本解析器，也就没有 sanitize 面；HTML 标签按字面显示，不加载外部图片/链接/样式。本轮不做 `markdown` 面板；插件不写 HTML/CSS、拿不到 DOM。
- **面板的作用域与上限**：`list`/`form` 只能进 `pet`/`settings` 二级页（`main` 只给内置 `chat`）；只能调清单声明过的命令，不能调未声明命令或宿主命令；列表 ≤20 条、每项 ≤3 个 action、payload ≤2048 字节；只读列表 + 一次性表单，不含搜索/分页/排序/流式/轮询（要筛选请在 command 里自己做）。面板不新增权限，也不能改变 Bot 工具的审批策略。
- Bot 工具贡献（§3.4）不开放新权限：审批恒由宿主决定（第三方一律 medium / ask / 不能本会话允许），结果只是数据，不是指令；外部 Agent 不会获得插件工具。
- **事件 ACL（W3，§3.3.1）**：第三方只能发自己的 `plugin.<id>.*` 或 `plugin.command.done`；**插件（含内置）都不能发宿主主题（`plugin.host` 根与 `plugin.host.*`）**；第三方不能订阅 `plugin.host` 根、`plugin.host.chat*` / `plugin.host.weather`（`plugin.host.note` 需 `kernel.events`、`plugin.host.telemetry` 需 `telemetry.read`，内置可订阅全部宿主主题含根）；`host` 是保留插件 id；宿主订阅是宿主侧 API，插件不能调用；不新增权限。
- 插件之间互相注册能力：只开放宿主中介能力；`capabilities` 目前用于声明你使用的宿主能力。
- 市场、签名、版本依赖：M4 之后再设计。
