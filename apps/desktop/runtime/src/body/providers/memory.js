// body/providers/memory.js — host memory provider：长期记忆提议 / 后续事项（Thread）/ 事实清单边界（静态声明，无 I/O）。
"use strict";

const { defineProvider, tool } = require("./define.js");

module.exports = defineProvider({ id: "host.memory", kind: "host", group: "memory" }, [
  {
    id: "memory",
    label: "长期记忆（提议）",
    summary: "提议记住一条事实 / 偏好（bot_remember）或约定（bot_add_rule）：只是提议，用户确认后才会保存，绝不能声称已经记住或已经写入。",
    keywords: ["记忆", "记住", "约定", "memory", "remember"],
    kind: "agent",
    enabledBy: ["pet.memory"],
    tools: [
      tool("bot_remember", "act", "memory"),
      tool("bot_add_rule", "act", "memory"),
    ],
  },
  {
    id: "memory.thread",
    label: "后续事项（Thread）",
    summary: "管理「之后想再问问的事」：add / propose / complete / dismiss，并读取未完成与到期的 Thread 计数。",
    keywords: ["后续事项", "thread", "之后问我", "跟进"],
    kind: "agent",
    enabledBy: ["pet.memory"],
    read: { digest: ["threads"] },
    tools: [tool("bot_thread", "act", "memory")],
  },
  {
    id: "memory.detail",
    label: "记忆事实清单编辑",
    summary: "事实 / 约定清单的增删改只在面板「宠物 › 记忆」由用户完成；Bot 只能经 bot_remember / bot_add_rule 提议。",
    keywords: ["记忆清单", "事实", "约定", "编辑"],
    kind: "not-applicable",
    notApplicable: [{ action: "直接增删改记忆事实 / 约定", reason: "只有用户经面板「宠物 › 记忆」能编辑；Bot 只能提议，用户确认后才落盘" }],
  },
]);
