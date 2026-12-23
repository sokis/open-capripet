// 设置示例：演示 plugin.settings —— 只读、实时、无需插件 UI。
function currentLabel() {
  return "间隔 " + ctx.settings.get("interval") + " · 阈值 " + ctx.settings.get("threshold");
}

var item = ctx.tray.addItem({
  id: "value",
  label: currentLabel(),
  onClick() {
    var quiet = ctx.settings.get("quiet");
    ctx.pet.bubble(quiet ? "设置示例：静默中" : "设置示例：" + currentLabel(), { tone: "calm" });
  },
});

ctx.settings.onChange(function () {
  ctx.tray.updateItem(item.id, { label: currentLabel() });
});

ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
