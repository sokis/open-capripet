// 小纸条：演示 plugin.storage —— 每次点击轮换一张，并记住下一次的位置。
var NOTES = [
  "先做最重要的那一件。",
  "喝口水，再继续。",
  "休息不是偷懒，是续航。",
  "把大任务拆小，先走一步。",
];

function nextIndex() {
  var n = parseInt(ctx.storage.get("next"), 10);
  if (isNaN(n)) return 0;
  return ((n % NOTES.length) + NOTES.length) % NOTES.length;
}

var item = ctx.tray.addItem({
  id: "pick",
  label: "抽一张小纸条",
  onClick() {
    var i = nextIndex();
    ctx.pet.bubble(NOTES[i], { tone: "calm" });
    ctx.storage.set("next", String(i + 1));
  },
});
ctx.onDispose(function () { ctx.tray.removeItem(item.id); });
