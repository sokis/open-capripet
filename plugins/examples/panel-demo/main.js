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
