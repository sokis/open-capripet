// 任务演示：演示 assistant.task —— 创建任务后去插件页完成，宿主会发 task.completed。
var item = ctx.tray.addItem({
  id: "add",
  label: "加一个任务",
  onClick() {
    var id = ctx.task.add({ title: "站起来走两步", dueMin: 30 });
    ctx.pet.bubble(id ? "任务已创建，去插件页完成它" : "任务创建失败（标题为空或任务太多）",
      { tone: "calm" });
  },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
