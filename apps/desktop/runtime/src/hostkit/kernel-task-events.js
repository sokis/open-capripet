// hostkit/kernel-task-events.js — 任务事件走内核总线：内置 / 助理侧与插件共用同一套事件。
"use strict";

function wireTaskEvents(events, { gateLog = () => {}, ackTask = () => {} } = {}) {
  if (!events || typeof events.on !== "function") return 0;
  for (const topic of ["task.created", "task.completed", "task.failed"]) {
    events.on(topic, (p) => {
      gateLog(`[task] ${topic} ${(p && p.pluginId) || "-"}/${(p && p.id) || "-"} ${(p && p.title) || ""}`);
      if (topic === "task.completed") ackTask("done", p && p.title);
      if (topic === "task.failed") ackTask("failed", p && p.title);
    });
  }
  return 3;
}

module.exports = { wireTaskEvents };
