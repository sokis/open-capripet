# 我的清单（最小 list + form 示例 · v1.0.0）

W2 作者闭环的**最小**参考示例：只申请 `plugin.storage`，用 4 个 command 读写一份清单，
演示 `panel` 的 `list`（展示 + 行操作）与 `form`（一次性输入）两页如何配合。
适合作为自己写面板插件时的起点：`@xpet/pet-plugins` 的 `panel` 模板（`plugin:new` API 的 `panel` 模板 /
`scaffoldPlugin(dir, { template: "panel" })`）与它同构；当前直接从本示例「安装」或「复制成我的」起步即可。

## 安装与启用

1. 托盘菜单 →「插件」→「插件管理…」→「示例插件」找到「我的清单」→「安装」。
2. 第三方插件安装后默认停用，点「启用」。
3. 助手面板 →「宠物」出现二级页 **清单**、**添加**。

## 两个页面

| 页面 | 类型 | command | 说明 |
|---|---|---|---|
| 清单 | `list` | `listItems` | 展示全部条目（新的在前）；未完成项有「完成 / 删除」，已完成项只有「删除」 |
| 添加 | `form` | `addItem` | 字段：内容（text，必填，≤60 字）+ 标为重要（boolean，默认关） |

- 摘要：`共 N 条清单 · M 条待办`（全部完成时 `共 N 条清单 · 全部完成`；空清单 `清单还是空的，去「添加」写一条吧`）。
- 空态：`还没有内容。切到「添加」写一条吧。`
- 每项字段：`title`、`meta`（`重要 · 添加于 12-21 14:26` / `完成于 …`）、`badge`（`待办` / `重要` / `已完成`）、`actions`。
- 行操作：
  - `complete`（label「完成」，command `completeItem`，payload `{id}`）；
  - `delete`（label「删除」，command `removeItem`，payload `{id}`，`danger:true`，`confirm:"删除这条清单项？"` ——
    由渲染端 `window.confirm` 演示确认协议；取消不会调用命令）。
- 表单提交成功后宿主显示 `message`（`已添加「买牛奶」`）并把表单重置为默认值；失败保留输入并把焦点放回出错字段。
- 所有插件文本由宿主按纯文本渲染：`<b>`、`<img onerror=…>` 之类只会原样显示成文字，不会变成标签。

## 命令（全部同步返回 JSON 对象）

| command | 入参 | 返回 / 行为 |
|---|---|---|
| `listItems` | `{}` | `{ok:true,summary,empty,items}`；最多 20 条，新的在前 |
| `addItem` | `{title, important?}` | 标题去控制字符/压空白/trim；空 → `{ok:false,error:"请填写内容"}`；超过 60 字 → `内容不能超过 60 个字符`；满 20 条 → `清单已满 20 条，先删掉几条再添加`；成功 `{ok:true,message:"已添加「…」"}` |
| `completeItem` | `{id}` | 找到且未完成 → 标记完成 + `已完成「…」`；已完成 → `{ok:true,message:"「…」已经完成"}`；找不到 → `{ok:false,error:"找不到这条清单项"}` |
| `removeItem` | `{id}` | 删除并返回 `已删除「…」`；找不到 → `找不到这条清单项` |

没有 `botTools`（保持最小示例）；如果想让 Bot 也能添加，照 `focus-timer` 的 `contributions.botTools` 声明即可。

## 数据与上限

- 数据存在插件自己的 storage 键 `panel.items`（JSON 数组，插件隔离，宿主负责落盘/卸载清理）：
  `[{ id, title, important, done, at, doneAt }]`，新条目追加在末尾，展示时倒序。
- 上限 20 条、标题 60 字：单值存储上限 8KB，20 × 60 个中文字符的 JSON 约 7KB，留有余量；
  插件在写入前自行检查，宿主也会在超限时抛 `E_PLUGIN_QUOTA`，命令统一转成 `{ok:false,error}`。
- 读 storage 时再清洗一次：坏 JSON / 非数组回退为空清单；缺 id 或标题、非对象的项丢弃；标题压空白并按 60 字截断。
- 不加后台轮询：进入页面、点「刷新」、提交/行操作成功后宿主重新调用 `listItems`。

## 权限

| 权限 | 用途 |
|---|---|
| `plugin.storage` | `ctx.storage.get/set` 读写 `panel.items` |

`capabilities` 同为 `plugin.storage`。不需要托盘、气泡、定时器或网络；代码里没有 Node / DOM / `require`。

## 手动验收

1. `pnpm plugin:check plugins/examples/panel-demo` → `PASS`（`panel 2 页（list×1、form×1） · commands 4 个`）。
2. 安装并启用 → 宠物 → 清单：显示空态；切到「添加」，填「买牛奶」、勾「标为重要」→ 提交，提示 `已添加「买牛奶」`。
3. 回「清单」：条目带「重要」徽标与「重要 · 添加于 …」；有「完成 / 删除」两个按钮。
4. 点「完成」→ 徽标变「已完成」、只留「删除」，摘要待办数减一；点「删除」→ 弹确认，取消不变，确认后条目消失。
5. 不填内容提交、或填 61 个字提交 → 宿主拒绝并显示字段错误，清单不新增；
6. 停用再启用 → 清单仍在；卸载 → 清单数据随 `plugin-data` 一起清掉。

## 已知限制

- 只演示单份清单：没有多清单、排序、编辑/撤销、截止时间；完成后不会自动消失，需手动删除。
- 最多 20 条、标题 60 字（单值 8KB 存储上限的安全取值）。
- 删除确认用 `window.confirm`（由渲染端统一处理 `confirm` 字段）；`complete` 无确认。
- 所有文本纯文本展示，不支持 Markdown/HTML；没有 Bot 工具、托盘或气泡。
- 插件不主动感知外部变化：storage 只由本插件命令写入，页面刷新后重新读取。
