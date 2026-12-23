const item = ctx.tray.addItem({
  id: "ping",
  label: "开发 ping",
  onClick() { ctx.pet.bubble("dev-pong"); },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
