// 喝水提醒：演示 plugin.timer —— 开启后 45 分钟提醒一次，可手动暂停。
var timerId = 0;
var on = false;

function label() {
  return on ? "喝水提醒：开（点击暂停）" : "喝水提醒：关（点击开启）";
}

function schedule() {
  timerId = ctx.timer.after(45 * 60 * 1000, function () {
    timerId = 0;
    on = false;
    ctx.tray.updateItem("toggle", { label: label() });
    ctx.pet.bubble("该喝水了", { tone: "warn" });
  });
}

var item = ctx.tray.addItem({
  id: "toggle",
  label: label(),
  onClick() {
    if (on) {
      if (timerId) ctx.timer.clear(timerId);
      timerId = 0;
      on = false;
      ctx.pet.bubble("喝水提醒已暂停", { tone: "calm" });
    } else {
      on = true;
      schedule();
      ctx.pet.bubble("每 45 分钟提醒你喝水", { tone: "calm" });
    }
    ctx.tray.updateItem("toggle", { label: label() });
  },
});
ctx.onDispose(function () {
  if (timerId) ctx.timer.clear(timerId);
  ctx.tray.removeItem(item.id);
});
