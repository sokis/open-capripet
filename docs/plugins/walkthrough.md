# 30–45 分钟写出你的第一个 list + form 插件（「我的清单」walkthrough）

这是一份面向**第一次写小羯桌宠第三方插件**的外部作者的分步练习。不写 HTML/CSS，也不碰 Node/DOM：你用声明式面板的 `list`（只读列表 + 行操作）与 `form`（一次性输入表单）两种页面，做出一个能**添加 / 完成 / 删除**的「我的清单」插件，把它装进正在运行的小羯桌宠，再改一处代码看它热重载。

- **预计用时**：30–45 分钟（写清单 5 分钟、写 `main.js` 15–20 分钟、校验 3 分钟、加载验收 8 分钟、热重载 3 分钟；熟悉后 15 分钟能做完）。
- **前置**：仓库已 `pnpm install`（能跑 `pnpm plugin:check`）；小羯桌宠已构建并在运行（`pnpm app:start` 或打开 `小羯桌宠.app`）；一个文本编辑器。
- **你会得到**：开发收件箱里 `my-list/` 下的 `plugin.json` + `main.js`；助理面板「宠物」里的「清单」「添加」两个二级页。
- **配套资料**：[插件作者指南](./authoring.md)（§3.2 / §3.2.1 / §3.2.2、§6.3、§7、§8）与 `plugins/examples/panel-demo/`（成品，与本文代码同构）。
- **不想手敲？** 本文代码与 `plugins/examples/panel-demo/` 等价（只把 `id` 改成 `my-list`、`author` 改成「你」）。也可以直接在插件中心「示例插件」里安装 `panel-demo`，或在「开发与示例 ›」→「AI 帮我做」→「新建插件…」→ 选「面板示例」生成 3 命令（`listItems`/`addItem`/`removeItem`）的模板再改。

## 0. 路线图

- [ ] 1. 打开插件中心与开发收件箱（3 分钟）
- [ ] 2. 写 `plugin.json`（5 分钟）
- [ ] 3. 写 `main.js`（15–20 分钟）
- [ ] 4. `pnpm plugin:check` 静态校验（3 分钟）
- [ ] 5. 加载 / 启用（2 分钟）
- [ ] 6. 打开面板操作（5 分钟）
- [ ] 7. 改一处，看热重载（3 分钟）
- [ ] 8. 常见错误与验收清单（5 分钟）

## 1. 打开插件中心与开发收件箱（约 3 分钟）

### 1.1 打开插件中心

两种方式任选：

- **菜单栏小羯图标 →「插件」→「插件管理…」**（直接打开助理面板的「插件」页）；或
- 助理面板 → 底部「宠物」→ 页面里的「打开插件管理与开发」。

「插件」页的一级页是「我的插件」（你装过的第三方插件）、「内置插件」与「插件任务」；「我的插件」小节标题右侧的 **「开发与示例 ›」** 里是：

- **能做什么？** —— 能力目录（每种能力的示例代码与模板）；
- **示例插件** —— `focus-timer`（专注教练，完整参考插件）与 `panel-demo`（我的清单，最小 list+form 示例）等，可「安装」「复制成我的」「打开目录」；
- **AI 帮我做** —— 「新建插件…」（模板菜单：基础 / 提醒 / 小纸条 / 事件联动 / 面板示例）、「复制提示词」「打开收件箱」「加载开发插件…」。

先花一分钟建立参照物：点「开发与示例 ›」→ 示例插件里找到 **「我的清单」**（`panel-demo`）→「打开目录」看看源码；或者直接在仓库根运行 `pnpm plugin:check plugins/examples/panel-demo` 看它通过。这篇文章写的 `my-list` 与它同构（多了/少了都不对——只差 `id` 与 `author`）。

### 1.2 准备开发收件箱

开发收件箱在（macOS）：

```text
~/Library/Application Support/小羯桌宠/plugins-dev/
```

- 在插件中心点「打开收件箱」会直接用 Finder 打开它；也可以自己 `mkdir -p`。
- 应用**启动时**扫描它；运行中 `fs.watch` 会自动加载新目录、改文件后自动重载、删目录自动卸载。
- 收件箱里的插件**不写** `plugins/store.json`；重启后只要目录还在就会重新加载。
- 收件箱里以 `.` 开头的目录（如 `.staging-my-list`）会被忽略——**先在这里写，校验通过后再原子改名**，应用就不会加载到半成品。

在终端里准备一个暂存目录：

```bash
mkdir -p "$HOME/Library/Application Support/小羯桌宠/plugins-dev/.staging-my-list"
cd "$HOME/Library/Application Support/小羯桌宠/plugins-dev/.staging-my-list"
```

目录结构（最终）：

```text
my-list/
  plugin.json     必填，清单
  main.js         必填，插件代码
  README.md       可选（本文不写）
```

> 只允许 `.json` / `.js` / `.md` / `.txt` / `.png` 文件，不允许符号链接；`main.js` ≤256KB、整包 ≤2MB、≤200 个文件。

## 2. 写 `plugin.json`（约 5 分钟）

在 `.staging-my-list/` 里新建 `plugin.json`，整段复制：

```json
{
  "kind": "plugin",
  "id": "my-list",
  "name": "我的清单",
  "version": "1.0.0",
  "apiVersion": 1,
  "main": "main.js",
  "author": "你",
  "description": "最小 list + form 面板示例：用 plugin.storage 记住自己的清单，支持添加、完成与删除。",
  "capabilities": [
    "plugin.storage"
  ],
  "permissions": [
    "plugin.storage"
  ],
  "panel": [
    {
      "id": "list",
      "label": "清单",
      "kind": "list",
      "zone": "pet",
      "order": 60,
      "command": "listItems"
    },
    {
      "id": "add",
      "label": "添加",
      "kind": "form",
      "zone": "pet",
      "order": 61,
      "command": "addItem",
      "submitLabel": "添加",
      "fields": [
        {
          "key": "title",
          "label": "内容",
          "type": "text",
          "required": true,
          "maxLength": 60,
          "placeholder": "比如：买牛奶",
          "help": "写一件小事，最多 60 个字"
        },
        {
          "key": "important",
          "label": "标为重要",
          "type": "boolean",
          "default": false,
          "help": "重要项会带「重要」徽标"
        }
      ]
    }
  ],
  "contributions": {
    "commands": [
      {
        "id": "listItems",
        "label": "读取清单"
      },
      {
        "id": "addItem",
        "label": "添加清单项"
      },
      {
        "id": "completeItem",
        "label": "完成清单项"
      },
      {
        "id": "removeItem",
        "label": "删除清单项"
      }
    ]
  }
}
```

这份清单在说什么（对应 [authoring.md](./authoring.md) §2 / §3.2）：

| 字段 | 这里的作用 |
|---|---|
| `id: "my-list"` | 插件唯一 id（`^[a-z0-9][a-z0-9-]{1,31}$`）。示例插件 `panel-demo` 已占用它自己的 id，所以我们改叫 `my-list` |
| `permissions` / `capabilities` | 只申请 `plugin.storage`；`capabilities` 必须是 `permissions` 的子集（这里相同）。没有托盘、气泡、定时器、网络 |
| `panel[0]` | 「清单」页：`kind: "list"`、`zone: "pet"`（放在助理面板「宠物」组）、`command: "listItems"`（读取列表要调的命令） |
| `panel[1]` | 「添加」页：`kind: "form"`、`command: "addItem"`（提交表单要调的命令）、`submitLabel: "添加"`、`fields` 两个字段：`title`（文本，必填，≤60 字）与 `important`（布尔，默认关） |
| `contributions.commands` | 4 个已声明命令：`listItems`（读列表）、`addItem`（表单提交）、`completeItem` / `removeItem`（行操作）。**页面里的 `command` 和行操作 `actions[].command` 都必须在这份列表里声明** |

几条硬规则，写错会被静态校验拒绝（`E_PLUGIN_PANEL`），不会静默忽略：

- `panel` 最多 4 页；`list`/`form` **只能**放 `pet` 或 `settings`（`main` 只允许内置 `chat`，第三方写 `main` 一律拒绝）。
- 每页只接受公共字段 `id/label/kind/zone/order` + 该 kind 的专属字段：`list` 只多一个 `command`；`form` 多 `command`/`fields`/`submitLabel`；`info`/`chat` 不能带这些。多写不认识的键 → `E_PLUGIN_PANEL`。
- `form.fields` 每页 1–8 项，每项只允许对应 type 的字段；`key` 用 `^[a-z][A-Za-z0-9._-]{0,31}$`（如 `important`），同页唯一。
- 没有 `botTools`：这 4 个命令只给面板用，**不会**出现在 Bot 工具里。想让 Bot 也能添加，照 `focus-timer` 的 `contributions.botTools` 加即可（见 authoring §3.4）。

## 3. 写 `main.js`（约 15–20 分钟）

在 `.staging-my-list/` 里新建 `main.js`，整段复制（与 `plugins/examples/panel-demo/main.js` 逐字一致）：

```js
// 我的清单 1.0.0 —— 最小 list + form 面板示例（W2 作者闭环）。
// 只申请 plugin.storage：两个命令读写「我的清单」，list 页展示 + 完成/删除行操作，form 页添加一项。
// QuickJS 沙箱：没有 require / DOM / Node / setTimeout；所有命令同步返回可 JSON 序列化的纯对象。
var KEY = "panel.items";
var MAX_ITEMS = 20;      // 单值存储上限 8KB：20 条 × 最长 60 字标题留足余量
var MAX_TITLE = 60;      // 与 form 字段 maxLength 一致
var idSeq = 0;

function now() {
  return Date.now();
}

/** 去控制字符、压空白、trim；标题上限在调用处单独判断，避免静默截断。 */
function normalizeTitle(raw) {
  var s = raw === null || raw === undefined ? "" : String(raw);
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

function pad2(n) {
  return n < 10 ? "0" + n : String(n);
}

function formatAt(ts) {
  var d = new Date(ts);
  if (isNaN(d.getTime())) return "刚刚";
  return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

/** 读 storage 并清洗：坏 JSON / 非数组 / 缺 id 或标题的项直接丢弃，只信自己写下的形状。 */
function loadItems() {
  var raw;
  try {
    raw = ctx.storage.get(KEY);
  } catch (e) {
    return [];
  }
  if (!raw) return [];
  var arr;
  try {
    arr = JSON.parse(raw);
  } catch (e) {
    return [];
  }
  if (!Array.isArray(arr)) return [];
  var out = [];
  for (var i = 0; i < arr.length && out.length < MAX_ITEMS; i++) {
    var it = arr[i];
    if (!it || typeof it !== "object") continue;
    var id = typeof it.id === "string" ? it.id.slice(0, 48) : "";
    var title = normalizeTitle(it.title);
    if (title.length > MAX_TITLE) title = title.slice(0, MAX_TITLE);
    if (!id || !title) continue;
    var at = typeof it.at === "number" && isFinite(it.at) ? it.at : now();
    var done = it.done === true;
    var doneAt = typeof it.doneAt === "number" && isFinite(it.doneAt) ? it.doneAt : at;
    out.push({
      id: id,
      title: title,
      important: it.important === true,
      done: done,
      at: at,
      doneAt: doneAt
    });
  }
  return out;
}

function saveItems(items) {
  try {
    ctx.storage.set(KEY, JSON.stringify(items));
    return true;
  } catch (e) {
    ctx.log("清单保存失败：" + String((e && e.message) || e));
    return false;
  }
}

function makeId(items) {
  for (var tries = 0; tries < 20; tries++) {
    idSeq += 1;
    var id = "i-" + now().toString(36) + "-" + idSeq.toString(36);
    var clash = false;
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === id) {
        clash = true;
        break;
      }
    }
    if (!clash) return id;
  }
  return "i-" + now().toString(36) + "-x" + (idSeq + 1).toString(36);
}

function findItem(items, id) {
  if (!id) return null;
  for (var i = 0; i < items.length; i++) {
    if (items[i].id === id) return items[i];
  }
  return null;
}

// ---------- list 读取 ----------

function actionsFor(it) {
  var actions = [];
  if (!it.done) {
    actions.push({ id: "complete", label: "完成", command: "completeItem", payload: { id: it.id }, danger: false });
  }
  actions.push({
    id: "delete",
    label: "删除",
    command: "removeItem",
    payload: { id: it.id },
    confirm: "删除这条清单项？",
    danger: true
  });
  return actions;
}

function buildList() {
  var items = loadItems();
  var pending = 0;
  for (var i = 0; i < items.length; i++) {
    if (!items[i].done) pending += 1;
  }
  var rows = [];
  // 新添加的排前面；最多 20 条（与存储上限一致）。
  for (var j = items.length - 1; j >= 0 && rows.length < MAX_ITEMS; j--) {
    var it = items[j];
    rows.push({
      id: it.id,
      title: it.title,
      meta: (it.important ? "重要 · " : "") + (it.done ? "完成于 " + formatAt(it.doneAt) : "添加于 " + formatAt(it.at)),
      badge: it.done ? "已完成" : (it.important ? "重要" : "待办"),
      actions: actionsFor(it)
    });
  }
  var summary;
  if (!items.length) summary = "清单还是空的，去「添加」写一条吧";
  else if (!pending) summary = "共 " + items.length + " 条清单 · 全部完成";
  else summary = "共 " + items.length + " 条清单 · " + pending + " 条待办";
  return {
    ok: true,
    summary: summary,
    empty: "还没有内容。切到「添加」写一条吧。",
    items: rows
  };
}

// ---------- 写命令：添加 / 完成 / 删除 ----------

function addItem(p) {
  var title = normalizeTitle(p.title);
  if (!title) return { ok: false, error: "请填写内容" };
  if (title.length > MAX_TITLE) return { ok: false, error: "内容不能超过 " + MAX_TITLE + " 个字符" };

  var items = loadItems();
  if (items.length >= MAX_ITEMS) return { ok: false, error: "清单已满 " + MAX_ITEMS + " 条，先删掉几条再添加" };

  var item = {
    id: makeId(items),
    title: title,
    important: p.important === true,
    done: false,
    at: now(),
    doneAt: 0
  };
  items.push(item);
  if (!saveItems(items)) return { ok: false, error: "保存失败：存储空间不足，先删掉几条再试" };
  return { ok: true, message: "已添加「" + title + "」" };
}

function completeItem(p) {
  var id = typeof p.id === "string" ? p.id.trim() : "";
  var items = loadItems();
  var item = findItem(items, id);
  if (!item) return { ok: false, error: "找不到这条清单项" };
  if (item.done) return { ok: true, message: "「" + item.title + "」已经完成" };
  item.done = true;
  item.doneAt = now();
  if (!saveItems(items)) return { ok: false, error: "保存失败：存储空间不足，先删掉几条再试" };
  return { ok: true, message: "已完成「" + item.title + "」" };
}

function removeItem(p) {
  var id = typeof p.id === "string" ? p.id.trim() : "";
  var items = loadItems();
  var index = -1;
  for (var i = 0; i < items.length; i++) {
    if (items[i].id === id) {
      index = i;
      break;
    }
  }
  if (index < 0) return { ok: false, error: "找不到这条清单项" };
  var title = items[index].title;
  items.splice(index, 1);
  if (!saveItems(items)) return { ok: false, error: "保存失败：存储空间不足，先删掉几条再试" };
  return { ok: true, message: "已删除「" + title + "」" };
}

// ---------- 命令注册（全部同步返回纯对象） ----------

function registerCommand(name, handler) {
  ctx.commands.on(name, function (raw) {
    var payload = {};
    if (typeof raw === "string" && raw) {
      try {
        payload = JSON.parse(raw);
      } catch (e) {
        payload = {};
      }
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) payload = {};
    try {
      var out = handler(payload);
      return out && typeof out === "object" ? out : { ok: false, error: "操作失败" };
    } catch (e) {
      ctx.log("命令 " + name + " 异常：" + String((e && e.message) || e));
      return { ok: false, error: "操作失败：" + String((e && e.message) || e) };
    }
  });
}

registerCommand("listItems", function () { return buildList(); });
registerCommand("addItem", function (p) { return addItem(p); });
registerCommand("completeItem", function (p) { return completeItem(p); });
registerCommand("removeItem", function (p) { return removeItem(p); });
```

第一次读可能觉得长，抓住 4 件事就够了：

1. **沙箱里有什么**：QuickJS 沙箱里没有 `require`、`process`、`Buffer`、`DOM`、`setTimeout`、网络、文件系统。你只能用清单里已获批的 `ctx.*`：这里只有 `ctx.storage`（`get`/`set`）、`ctx.commands`（`on`）、`ctx.log`（写插件日志）。命令处理器在顶层用 `ctx.commands.on("名字", fn)` 注册，**同步**返回一个可 JSON 序列化的纯对象；入参是 **JSON 字符串**（自己 `JSON.parse`）。
2. **数据放哪儿**：整份清单存在插件自己的 storage 键 `panel.items` 里（JSON 数组），每项 `{ id, title, important, done, at, doneAt }`。上限 20 条、标题 60 字：单值存储上限 8KB，20 × 60 个中文的 JSON 约 7KB，留有余量。`loadItems()` 读的时候会再清洗一次（坏 JSON / 非数组回退为空；缺 id 或标题的项丢弃）。
3. **`listItems` 返回什么**：`{ ok:true, summary, empty, items }`。`items` 倒序（新的在前），每条带 `id/title/meta/badge` 与最多 3 个 `actions`：
   - 未完成项有「完成」（`id: "complete"`，`command: "completeItem"`，`payload: { id }`）与「删除」（`id: "delete"`，`command: "removeItem"`，`payload: { id }`，`confirm: "删除这条清单项？"`，`danger: true`）；
   - 已完成项只留「删除」；`confirm` 由宿主用 `window.confirm` 弹确认，取消不会调命令；`danger` 只影响按钮样式。
4. **`addItem` 是 form 的命令**：宿主先按 `fields` 校验（必填、≤60 字、布尔类型），通过后把值作为 JSON 字符串交给你。成功返回 `{ ok:true, message:"已添加「…」" }`（渲染端显示消息并重置表单）；业务失败返回 `{ ok:false, error:"…" }`（渲染端保留输入并显示错误）。`completeItem` / `removeItem` 是行操作命令，返回结构相同。

> 一个命令的最小骨架长这样（不是要你另写一份，只是帮你看清协议）：
>
> ```js
> ctx.commands.on("listItems", function () {
>   return { ok: true, items: [{ id: "i-1", title: "买牛奶", actions: [] }] };
> });
> ctx.commands.on("addItem", function (raw) {
>   var p = JSON.parse(raw);            // 宿主校验过的值
>   return { ok: true, message: "已添加「" + p.title + "」" };
> });
> ```
>
> 返回 `{ ok:false, error }` 表示业务失败；**顶层不合法**（不是对象、`items` 不是数组）会被宿主判成 `E_PANEL_DATA`；`items` 里的坏条目/坏 action 会被宿主静默丢弃，不会让整页报错。

## 4. 静态校验（约 3 分钟）

在**仓库根**运行（注意路径有空格，要加引号）：

```bash
pnpm plugin:check "$HOME/Library/Application Support/小羯桌宠/plugins-dev/.staging-my-list"
```

期望输出（退出码 0）：

```text
PASS my-list v1.0.0 permissions=plugin.storage files=2
摘要：panel 2 页（list×1、form×1） · settings 0 项 · commands 4 个 · botTools 0 个
  main.js
  plugin.json
```

- 它只做**静态校验、不执行你的代码**：查清单、文件类型/大小/路径、`panel` 与 `fields` schema、`command` 引用等（作者指南 §7.1）。运行期问题（数据形状、业务失败）会在面板里显示，见 §8。
- 失败时输出 `FAIL <code> <message>` + `提示：…` + `文档：docs/plugins/authoring.md`，按提示改即可；例如：

  ```text
  FAIL E_PLUGIN_PANEL panel[1].command：command 未在 contributions.commands 中声明：addItemx
  提示：检查 panel：kind 只能是 chat/info/list/form，zone 只能是 pet/settings（chat 仅限内置插件且只在 main）；list/form 的 command 必须引用 contributions.commands 里已声明的 id；form 还必须带 1–8 个合法 fields（key 首字符小写、可含大写字母/数字/._-，同页唯一），list 不能带 fields/submitLabel，字段类型与默认值要匹配。
  文档：docs/plugins/authoring.md
  ```

- 机器可读：`pnpm plugin:check "<目录>" --json`。成功时返回 `ok/id/name/version/permissions/files/dir/panel/settings/contributions/summary`；失败时返回 `{ ok:false, code, message, hint }`。

校验 `PASS` 后投放——**同目录内原子改名**（`.` 开头的暂存目录被忽略，改完才会被应用看到）：

```bash
mv "$HOME/Library/Application Support/小羯桌宠/plugins-dev/.staging-my-list" \
   "$HOME/Library/Application Support/小羯桌宠/plugins-dev/my-list"
```

- 应用正在运行：`fs.watch` 会在约 300ms 内自动加载。
- 应用没开着：下次启动自动加载。
- 不想用终端投放：把目录改好名后，在插件中心「开发与示例 ›」→「AI 帮我做」→「加载开发插件…」选这个文件夹（同样不写 `store.json`）。

## 5. 加载并启用（约 2 分钟）

改名后等 1 秒左右，看插件中心：

- 一级页「我的插件」里出现卡片 **「我的清单」v1.0.0**，徽标是 **「AI 开发中」**（收件箱加载；手动「加载开发插件…」则是「开发中」）——开发/收件箱插件加载即运行；如果徽标是「已停」，点卡片上的「启用」。
- 卡片应显示权限 `plugin.storage`、无「最近错误」；「更多」→「详情」能看到运行态（托盘项/定时器/事件/存储键）；「更多」→「日志」看 `plugin-logs/my-list.log`。
- 打开助理面板（菜单栏「打开助理面板」）→ 底部 **「宠物」** → 二级页里出现 **「清单」** 与 **「添加」**（排在内置二级页后面）。没有出现？见 §8。

> 收件箱/开发插件不写 `plugins/store.json`，重启后目录还在就还会加载。卡片「更多」→「卸载」会停掉运行态并清掉该插件的设置、插件任务与日志，但**不会删除收件箱里的源码目录**（目录还在 → 下次收件箱扫描/重启会再加载）；要彻底移除请直接删掉收件箱目录。清单数据在 `<userData>/plugin-data/my-list.json`，删目录不会清它，可手动删。

## 6. 打开面板操作（约 5 分钟）

按下面顺序点一遍，每一步都对照预期结果（这也是验收清单）：

1. **打开「清单」**：显示空态 `还没有内容。切到「添加」写一条吧。` 与摘要 `清单还是空的，去「添加」写一条吧`，右上角有「刷新」按钮；没有条目，也没有报错。
2. **切到「添加」**：看到「内容」输入框（占位 `比如：买牛奶`）、「标为重要」复选框（默认未勾）、按钮 **「添加」**。
3. **不填内容直接点「添加」**：宿主拒绝——字段下方显示 `「内容」不能为空`，焦点回到输入框；切回「清单」仍是空态（**表单非法不会调用插件，没有副作用**；返回码是 `E_PANEL_INPUT`）。
4. **填「买牛奶」、勾上「标为重要」→ 点「添加」**：看到成功消息 `已添加「买牛奶」`；表单重置（内容清空、复选框回到默认）。切回「清单」：出现条目（新的在前）——徽标 `重要`，说明 `重要 · 添加于 MM-DD HH:mm`，按钮「完成」「删除」；摘要 `共 1 条清单 · 1 条待办`。
5. **点「完成」**：提示 `已完成「买牛奶」`，列表自动刷新——徽标 `已完成`，说明变成 `完成于 …`，只剩「删除」按钮，摘要 `共 1 条清单 · 全部完成`。
6. **点「删除」**：先弹确认框 `删除这条清单项？`；点取消 → 什么都不变（不会调用命令）；再点一次并确定 → 提示 `已删除「买牛奶」`，条目消失、回到空态。
7. **再加两条、试试刷新**：回「添加」加两条（其中一条勾「重要」），回「清单」点右上角「刷新」——列表重新读取并保持数据；页面不会后台轮询，也不会自己变。

**背后发生了什么**（对照 authoring §3.2.1 / §3.2.2 的协议）：

```text
打开「清单」   → window.petAPI.pluginPanelLoad("my-list","list")
                → IPC plugin:panelLoad → 插件命令 listItems → 宿主清洗 → {summary,empty,items}
点「添加」     → window.petAPI.pluginPanelSubmit("my-list","add", values)
                → 宿主先校验 fields → 插件命令 addItem → {ok:true,message}
点行内按钮     → window.petAPI.pluginPanelAction("my-list","list", command, payload)
                → 宿主校验 command 已声明 / payload 合法 → completeItem 或 removeItem
```

所有文本由宿主用 `textContent` 渲染：`<b>买牛奶</b>` 之类只会按字面显示，不会变粗，也不会执行脚本——你不需要、也不能返回 HTML/Markdown。

## 7. 改一处，看热重载（约 3 分钟）

开发模式监听 `main.js` 与 `plugin.json`：保存后约 300ms 去抖自动重载，失败会保留监听并在卡片上显示最近错误，再保存一次即可重试。

1. 改 `main.js` 里 `buildList()` 的 `empty` 文案：把
   `"还没有内容。切到「添加」写一条吧。"` 改成 `"清单空空的，先去「添加」写一条。"`，保存。
2. 等约 1 秒（卡片状态不变即为重载成功；若 `main.js` 有语法/运行错误，卡片会显示「最近错误」并保留监听，修好保存会再次自动重载）。回到「清单」页点一下 **「刷新」**（或切到「添加」再切回「清单」）——空态文案变成新的；之前添加的条目仍在（storage 没被清）。
   > 热重载不会替你自动重拉列表：宿主只在进入页面 / 点刷新 / 操作成功时取数，不轮询、也不因为任意 `plugins:changed`（比如任务增删）清掉缓存，避免把你正在填的表单或者成功消息冲掉。切页重进或点刷新即可。
3. 再改 `plugin.json` 里「添加」页的 `submitLabel`：`"添加"` → `"记下来"`，保存。等重载后回到「添加」——按钮文字自动变成「记下来」（**`plugin.json` 的面板定义变了，宿主会作废旧页面缓存并重建；未提交的输入会回到默认值**）。改回 `"添加"` 保存即可。
4. 顺手在 `addItem` 里加一行 `ctx.log("added: " + title);`，保存后完成一次添加，在插件卡「更多」→「日志」里能看到这行（`ctx.log` 写入 `plugin-logs/my-list.log`，卡片「日志」展示最后 80 行）。

热重载/停用/卸载的边界，记住三条：

- 改 `main.js` 保存 = 重建沙箱、重新执行 `main.js`（`ctx.timer` / 托盘项重新注册，storage / 任务 / 设置保留）。
- 停用 = 页面消失、`pluginPanel*` 返回 `E_PLUGIN_DISABLED`、命令不可调；任务、storage、设置保留。
- 卸载/清理 = **已安装插件**（从 `.petplugin` 或目录装进插件库的那种）卸载会清掉插件目录、`plugins/store.json` 条目、`plugin-data/my-list.json`（你的清单就存这里）、设置、任务与日志；**收件箱里的开发插件**「卸载」只移除运行态并清设置/任务/日志，**不删源码目录，也不删 `plugin-data`**——要彻底移除，删掉收件箱目录即可，数据文件可手动删。

## 8. 常见错误与验收清单

### 8.1 常见错误速查

| 现象 / 报错 | 原因 | 处理 |
|---|---|---|
| `plugin:check`：`E_PLUGIN_JSON` | `plugin.json` 不是合法 JSON | 检查逗号/引号，用编辑器格式化后再跑 |
| `E_PLUGIN_ID` / `E_PLUGIN_NAME` | id 不合 `^[a-z0-9][a-z0-9-]{1,31}$` 或用了保留 id；name 不在 1–64 字符 | 换 id/改 name |
| `E_PLUGIN_PERMISSION` | 权限拼错，或写了**内置专用**权限（`telemetry.sink`/`pet.control`/`pet.say`/`ai.chat`/`ui.push`/`voice`） | 第三方不能用内置专用权限；这里只需要 `plugin.storage` |
| `E_PLUGIN_CAPABILITY` | `capabilities` 里有项不在 `permissions` | 两处保持一致，或 `capabilities` 只列子集 |
| `E_PLUGIN_PANEL` | `panel`/`fields` 不合法：kind 写错、zone 写了 `main`、`list`/`form` 缺 `command` 或引用了未声明命令、`form` 字段缺 `label`/`type`、`default` 不在 `options`、多了不认识的键 | 对照 §2 的字段表和 `提示：` 逐项改；`command` 必须在 `contributions.commands` 里声明 |
| `E_PLUGIN_CONTRIBUTION` | `contributions` 不合法（commands/botTools 数量、id、引用、schema） | 看 `提示：`；`commands` 最多 8 个 |
| `E_PLUGIN_PATH` / `E_PLUGIN_SIZE` | 目录里有符号链接/未知扩展名/太大 | 只留 `.json/.js/.md/.txt/.png`；`main.js` ≤256KB、整包 ≤2MB、≤200 文件 |
| 插件中心没有「我的清单」 | 目录还在 `.staging-…`、id 写错、应用没在跑 | 改名后等 1 秒；`刷新`；看是否还在 `.staging-`；用「加载开发插件…」选目录 |
| 卡片有「最近错误」/ 启用失败 | 激活阶段抛错（语法错、顶层逻辑错）或权限/命令问题 | 点「更多」→「日志」；按错误改 `main.js` 保存自动重试 |
| 宠物里没有「清单」「添加」 | 插件没启用；或 `panel` 没通过校验/写到了错误 zone | 看卡片是否「AI 开发中」/「运行中」；确认 `enabled`；`plugin:check` 必须 PASS |
| 清单页显示错误 + 重试 | `E_COMMAND_UNKNOWN`：忘了 `ctx.commands.on("listItems", …)` 或 `listItems` 未在 `contributions.commands` 声明；`E_PANEL_DATA`：`listItems` 返回不是对象或 `items` 不是数组；`E_PANEL_FAILED`：返回了 `{ok:false,error}` | 对照 `main.js` 的 `registerCommand("listItems", …)` 与 `buildList()`；在命令里 `ctx.log(JSON.stringify(...))` 看日志；点「重试」/「刷新」 |
| 按钮少了 / 点了没反应 | 该 action 被宿主丢弃：`command` 未声明、`label` 为空、`payload` 不是普通对象或 JSON 超过 2048 字节 | 对照 `actionsFor()`、authoring §3.2.1 的 action 表；每项最多 3 个 action |
| 点「添加」报「「内容」不能为空」/「不能超过 60 个字符」 | 宿主表单校验（`E_PANEL_INPUT`）拒绝了 | 这是预期行为：填内容、别超 60 字；表单输入会保留，焦点回到字段 |
| 点「添加」后出现 `.pp-error`（如 `已满 20 条`） | 插件的 `addItem` 返回了 `{ok:false,error}`（`E_PANEL_FAILED`） | 按提示删几条再试；输入会保留 |
| 删除没弹确认 | action 的 `confirm` 没写或为空 | `confirm: "删除这条清单项？"`（≤60 字符）；`danger` 只管样式 |
| 改了 `main.js` 保存后列表没变 | 热重载不会自动重拉列表 | 点「刷新」或切走再切回；看日志确认已重载；改 `plugin.json` 的面板定义会自动重建页面 |
| 面板显示 `插件未启用，请先在插件中心启用`（`E_PLUGIN_DISABLED`） | 插件被停用了 | 重新启用；停用会移除页面，停在旧页会回核心默认页 |

### 8.2 验收清单

全部打勾即完成：

- [ ] `pnpm plugin:check "<收件箱>/.staging-my-list"` 输出 `PASS` + `摘要：panel 2 页（list×1、form×1） · settings 0 项 · commands 4 个 · botTools 0 个`。
- [ ] 改名投放后，插件中心「我的插件」出现「我的清单」v1.0.0，徽标「AI 开发中」/「开发中」，无最近错误。
- [ ] 助理面板 →「宠物」→ 出现「清单」「添加」两个二级页。
- [ ] 「清单」首载：空态 `还没有内容。切到「添加」写一条吧。`；摘要 `清单还是空的，去「添加」写一条吧`；有「刷新」按钮。
- [ ] 「添加」页：`[data-panel-field="title"]` 输入框、`important` 复选框、「添加」提交按钮都可操作。
- [ ] 空内容提交被拒绝（`「内容」不能为空`）且不新增条目；填「买牛奶」+ 勾「标为重要」提交 → 提示 `已添加「买牛奶」`、表单重置。
- [ ] 「清单」出现条目：`重要` 徽标、`重要 · 添加于 …`、按钮「完成」「删除」；摘要 `共 1 条清单 · 1 条待办`。
- [ ] 点「完成」→ 徽标 `已完成`、只剩「删除」、摘要 `共 1 条清单 · 全部完成`。
- [ ] 点「删除」→ 弹 `删除这条清单项？`；取消不变，确定后提示 `已删除「买牛奶」` 并回到空态。
- [ ] 切走再切回「清单」/ 点「刷新」→ 重新读取；停用再启用 → 清单仍在；把收件箱目录改名/删掉 → 页面消失（运行态卸载）；清单数据在 `plugin-data/my-list.json`（手动删才会清）。
- [ ] 改 `main.js` 的 `empty` 文案保存 → 热重载后刷新 / 切页看到新文案；改 `plugin.json` 的 `submitLabel` 保存 → 按钮文字自动更新。
- [ ] 列表文本里写 `<b>x</b>` 或 `<img onerror=…>` → 按字面显示，不会变成标签/执行脚本。

### 8.3 接下来

- 给清单加 **Bot 工具**：照 `focus-timer` 的 `contributions.botTools` 声明（`botTools[].command` 引用已声明命令），并给 `addFocusTask` 这类命令加 `parameters`；见 [authoring.md](./authoring.md) §3.4。
- 加 **持久设置**（如默认时长）：用 `settings[]` + `plugin.settings` 权限，别塞进 `form`；见 authoring §3.1 与 §3.2.2 的对比表。
- 看完整参考插件：`plugins/examples/focus-timer/`（专注教练：list + form + 3 项设置 + `ctx.task` + storage 恢复 + 5 个 Bot 工具 + 托盘/气泡/定时器）及其 README。
- 改 `plugin.json` 的 `panel` 试试更多形态：`info` 说明页、`form` 的 `select`/`number` 字段（`min`/`max`/`step`）、`actions[].confirm`、每页 `order` 排序。
