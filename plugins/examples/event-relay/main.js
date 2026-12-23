// 事件转发：演示 kernel.events 的订阅端，与 event-ping 跨插件协作。
ctx.events.on("plugin.event-ping.ping", function () {
  ctx.pet.bubble("收到 ping，转发成功", { tone: "curious" });
});
