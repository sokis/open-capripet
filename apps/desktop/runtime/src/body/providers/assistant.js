// body/providers/assistant.js — host assistant provider：待办 / 提醒 / 随手记 / 例程 / 技能等日常能力（静态声明，无 I/O）。
//
// 矩阵 §4.2：todo / reminder / note / pluginTask 覆盖 18 个助理族工具；
// routine / skill / automation / worklog / run.receipt 的工具 family 全是 null（all-only）。
// B1 第二波：routine / skill 补全管理工具，worklog / run.receipt / automation 提供只读查询。
// B1 第三波：assistant.rule / assistant.inbound / assistant.location / assistant.cardAction 改 agent 并挂工具。
"use strict";

const { defineProvider, tool } = require("./define.js");

module.exports = defineProvider({ id: "host.assistant", kind: "host", group: "assistant" }, [
  {
    id: "assistant.todo",
    label: "待办",
    summary: "用 todo_list 查看、todo_create 新建、并修改 / 完成 / 删除助理里的待办卡片；读取 digest 里的待办计数（只计数不标题）。",
    keywords: ["待办", "todo", "卡片", "任务"],
    kind: "agent",
    read: { digest: ["pending"] },
    tools: [
      tool("todo_create", "act", "assistant"),
      tool("todo_list", "read", "assistant"),
      tool("todo_update", "act", "assistant"),
      tool("todo_complete", "act", "assistant"),
      tool("todo_delete", "act", "assistant"),
    ],
  },
  {
    id: "assistant.pluginTask",
    label: "插件任务",
    summary: "用 plugin_task_list 读取插件任务（只列非 pack: 的插件任务），用 plugin_task_complete / plugin_task_fail 完成或标记失败；读取 digest 里的插件任务计数，不列宿主任务。",
    keywords: ["插件任务", "plugin task", "plugin_task_list", "plugin_task_complete", "plugin_task_fail"],
    kind: "agent",
    read: { digest: ["pending"] },
    tools: [
      tool("plugin_task_list", "read", "assistant"),
      tool("plugin_task_complete", "act", "assistant"),
      tool("plugin_task_fail", "act", "assistant"),
    ],
  },
  {
    id: "assistant.reminder",
    label: "提醒与日程",
    summary: "用自然语言建提醒，查看、修改或删除日程提醒；读取 digest 里的提醒计数。",
    keywords: ["提醒", "日程", "reminder", "闹钟"],
    kind: "agent",
    read: { digest: ["pending"] },
    tools: [
      tool("reminder_create", "act", "assistant"),
      tool("reminder_list", "read", "assistant"),
      tool("reminder_update", "act", "assistant"),
      tool("reminder_delete", "act", "assistant"),
    ],
  },
  {
    id: "assistant.note",
    label: "随手记",
    summary: "用 note_list 查看、note_create 新建、并修改 / 完成 / 删除本机的随手记；读取 digest 里的随手记计数。",
    keywords: ["随手记", "note", "笔记", "便签"],
    kind: "agent",
    read: { digest: ["pending"] },
    tools: [
      tool("note_create", "act", "assistant"),
      tool("note_list", "read", "assistant"),
      tool("note_update", "act", "assistant"),
      tool("note_complete", "act", "assistant"),
      tool("note_delete", "act", "assistant"),
    ],
  },
  {
    id: "assistant.rule",
    label: "自定义提醒规则",
    summary: "用 assistant_rule_list 查看你自定义的提醒规则（定点时间或间隔，最多 20 条）与默认规则摘要，用 assistant_rule_update 修改规则名称 / 内容 / 触发时间 / 重复日 / 场景 / 优先级 / 卡片动作 / 宠物等级（高风险，每次需用户确认，不可本会话允许）；新增与删除仍由用户在「设置 › 提醒规则」管理。",
    keywords: ["提醒规则", "自定义提醒", "提醒规则列表", "rules", "定点", "间隔", "assistant_rule_list", "assistant_rule_update"],
    kind: "agent",
    enabledBy: ["assistant.rules"],
    tools: [tool("assistant_rule_list", "read", null), tool("assistant_rule_update", "act", null)],
  },
  {
    id: "routine",
    label: "例程",
    summary: "用 routine_list 查看例程与最近任务，routine_create 新建一条定时例程，routine_update 修改名称 / 提示词 / 触发时间 / 预算 / 允许工具，routine_run 立即运行，routine_cancel 取消排队或运行中的任务；创建 / 修改 / 运行为高风险，每次需用户确认；取消为中风险，本会话可允许。",
    keywords: ["例程", "例程管理", "定时", "routine", "routine_list", "routine_update", "routine_run", "routine_cancel", "定时任务"],
    kind: "agent",
    tools: [
      tool("routine_create", "act", null),
      tool("routine_list", "read", null),
      tool("routine_update", "act", null),
      tool("routine_run", "act", null),
      tool("routine_cancel", "act", null),
    ],
  },
  {
    id: "skill",
    label: "技能模板",
    summary: "用 skill_list 查看本地技能模板，skill_create 把重复任务固化为说明 + 允许工具集，skill_update 修改名称 / 说明 / 允许工具，skill_use 用模板启动一次独立任务，skill_remove 删除模板；纯数据不执行代码，创建 / 修改 / 使用 / 删除为高风险，需用户确认。",
    keywords: ["技能", "技能模板", "skill", "skill_list", "skill_update", "skill_use", "skill_remove", "模板", "固化"],
    kind: "agent",
    tools: [
      tool("skill_create", "act", null),
      tool("skill_list", "read", null),
      tool("skill_update", "act", null),
      tool("skill_use", "act", null),
      tool("skill_remove", "act", null),
    ],
  },
  {
    id: "automation",
    label: "自动化触发器",
    summary: "用 automation_list 读取自动化触发器视图：支持的事件类型（webhook / mail / 场景 / 天气 / 任务到期等）、事件触发的任务与去重状态（只读，不含去重键原文）；不开放伪造事件或修改配置。",
    keywords: ["自动化", "自动化触发器", "触发器", "automation", "automation_list", "webhook", "事件触发"],
    kind: "agent",
    tools: [tool("automation_list", "read", null)],
  },
  {
    id: "worklog",
    label: "工作日志",
    summary: "用 worklog_list 查看「它做过什么」的工作日志（只读白名单字段：工具名、成败、耗时与固定标签；不记参数与原文，不含对话正文）。",
    keywords: ["工作日志", "worklog", "worklog_list", "做过什么"],
    kind: "agent",
    tools: [tool("worklog_list", "read", null)],
  },
  {
    id: "run.receipt",
    label: "运行回执",
    summary: "用 run_list 查看最近运行回执（路由、预算、用量与上下文概要，只读白名单；不含 prompt / 参数 / 正文原文）。",
    keywords: ["运行回执", "最近运行", "run_list", "runs", "receipt", "用量", "运行记录"],
    kind: "agent",
    tools: [tool("run_list", "read", null)],
  },
  {
    id: "assistant.inbound",
    label: "入站触发器（webhook / 邮件 / 投递）",
    summary: "用 inbound_status 只读查看入站触发器配置与状态：webhook / 邮件轮询 / 投递（filedrop）/ 通知 / 卡片上限 / 安静时段，以及是否已配置 webhook token（绝不含 token 原文）；不提供伪造入站或修改配置，配置仍由用户在高级设置里管理。",
    keywords: ["入站", "入站触发器", "inbound", "inbound_status", "webhook", "邮件", "filedrop", "投递"],
    kind: "agent",
    tools: [tool("inbound_status", "read", null)],
  },
  {
    id: "assistant.location",
    label: "天气位置",
    summary: "用 location_get 读取当前天气位置（名称 / 经纬度 / 时区，未配置则为 null），用 location_set 手动设置天气位置（高风险，每次需用户确认，不可本会话允许）；不提供自动定位、不改天气来源。",
    keywords: ["天气位置", "位置", "location", "location_get", "location_set", "城市", "定位", "经纬度"],
    kind: "agent",
    tools: [tool("location_get", "read", null), tool("location_set", "act", null)],
  },
  {
    id: "assistant.cardAction",
    label: "卡片动作（稍后 / 忽略 / 撤销）",
    summary: "用 card_action 对卡片执行稍后提醒（snooze，可带 1–720 分钟）、忽略（dismiss）或撤销（undo，可把已完成 / 已忽略的卡片恢复为待处理）；走统一卡片账本，不直接改卡片数据。",
    keywords: ["卡片动作", "稍后", "稍后提醒", "忽略", "撤销", "snooze", "dismiss", "undo", "card_action"],
    kind: "agent",
    tools: [tool("card_action", "act", null)],
  },
]);
