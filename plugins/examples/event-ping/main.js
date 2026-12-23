// 事件广播：演示 kernel.events 的发送端。
var item = ctx.tray.addItem({
  id: "ping",
  label: "广播一个 ping",
  onClick() {
    ctx.events.emit("plugin.event-ping.ping", { at: Date.now() });
  },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
