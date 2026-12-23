// 天气问候：演示 weather.read —— 只拿描述/温度/雨雪，不碰位置与网络。
var item = ctx.tray.addItem({
  id: "weather",
  label: "今天天气",
  onClick() {
    var w = ctx.weather.current();
    if (!w) {
      ctx.pet.bubble("天气还没准备好，稍后再试", { tone: "curious" });
      return;
    }
    var text = w.desc + (w.temp == null ? "" : " " + w.temp + "°");
    ctx.pet.bubble(text, { tone: w.rain || w.snow ? "curious" : "calm" });
  },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
