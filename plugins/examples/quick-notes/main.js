// 随手记：宿主把「没写时间的一句话」经 plugin.host.note 交过来，
// 插件把它变成一条稍后提醒的任务；托盘可切换提醒间隔。
var INTERVALS = [10, 30, 60];
var interval = Number(ctx.storage.get("intervalMin"));
if (INTERVALS.indexOf(interval) < 0) interval = 30;

function label() {
  return "随手记：" + interval + " 分钟后提醒（点击切换）";
}

var item = ctx.tray.addItem({
  id: "interval",
  label: label(),
  onClick() {
    interval = INTERVALS[(INTERVALS.indexOf(interval) + 1) % INTERVALS.length];
    ctx.storage.set("intervalMin", String(interval));
    ctx.tray.updateItem("interval", { label: label() });
    ctx.pet.bubble("随手记改成 " + interval + " 分钟后提醒", { tone: "calm" });
  },
});

ctx.events.on("plugin.host.note", function (raw) {
  var note = null;
  try { note = JSON.parse(raw); } catch (e) { return; }
  var text = note && note.text ? String(note.text).trim() : "";
  if (!text) return;
  // 一条笔记就是一条任务；完成/失败就是处理掉它。
  var id = ctx.task.add({ title: "回看：" + text.slice(0, 70), dueMin: interval });
  if (id) ctx.pet.bubble("记下了，" + interval + " 分钟后提醒你", { tone: "calm" });
  else ctx.pet.bubble("记下了，但未完成任务太多，先清一清", { tone: "warn" });
});

ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
