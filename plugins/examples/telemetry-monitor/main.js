// 只读遥测示例：订阅 plugin.host.telemetry，点托盘项查看最近一次数据。
let last = null;

const item = ctx.tray.addItem({
  id: "telemetry",
  label: "运行状态：等待遥测",
  onClick() {
    if (last) {
      ctx.pet.bubble("fps " + last.fps + " · 搬窗 " + last.pos + "/s", { tone: "calm" });
    } else {
      ctx.pet.bubble("还没收到遥测数据", { tone: "calm" });
    }
  },
});

ctx.events.on("plugin.host.telemetry", function (t) {
  last = t || null;
});

ctx.onDispose(function () {
  ctx.tray.removeItem(item.id);
});
