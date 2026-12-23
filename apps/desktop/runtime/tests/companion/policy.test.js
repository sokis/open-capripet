"use strict";
// companion/policy 单测：三档路由固定案例 + 探测函数 + quietNow + followUpGate 全部原因码边界。
// 可用 POLICY_FILE 环境变量指向另一份实现做差异比对（默认测 src 版本）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const policy = require(process.env.POLICY_FILE || "../../src/companion/policy.js");

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const GAP = 30 * 60 * 1000;
const NOW = new Date(2026, 11, 20, 15, 0, 0, 0).getTime();
const at = (h, m = 0) => new Date(2026, 11, 20, h, m, 0, 0).getTime();
const localDay = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const baseThread = (over = {}) => ({ id: "t1", status: "open", followUpAt: NOW, lastFollowUpAt: 0, ...over });
const baseAttention = (over = {}) => ({ quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0, ...over });
const gate = (over = {}) => policy.followUpGate({
  now: NOW, thread: baseThread(), attention: baseAttention(), settings: {}, sceneQuiet: 0, chatBusy: false, ...over,
});

function assertRoute(text, kind, family) {
  const s = policy.routeUser({ text });
  assert.equal(s.kind, kind, `kind: ${text}`);
  assert.equal(s.toolFamily, family, `family: ${text}`);
  assert.equal(s.maxToolCalls, kind === "chat" ? 0 : kind === "task" ? 3 : 1, `maxToolCalls: ${text}`);
  assert.equal(s.reply, kind === "act" ? "receipt" : "model", `reply: ${text}`);
  assert.equal(s.inputBudgetTokens, kind === "chat" ? 3500 : kind === "task" ? 6000 : 4000, `budget: ${text}`);
  return s;
}
function assertReason(text, reasonCode, kind, family, opts) {
  const s = policy.routeUser({ text, ...(opts || {}) });
  assert.equal(s.kind, kind, `kind: ${text}`);
  assert.equal(s.toolFamily, family, `family: ${text}`);
  assert.equal(s.reasonCode, reasonCode, `reasonCode: ${text}`);
  return s;
}

describe("policy：工具族", () => {
  it("TOOL_FAMILIES 六族齐全，名册与契约 §2.1 一致", () => {
    assert.deepEqual(Object.keys(policy.TOOL_FAMILIES).sort(), ["all", "assistant", "memory", "none", "pet", "workspace"]);
    const sorted = (a) => [...a].slice().sort();
    assert.deepEqual(sorted(policy.TOOL_FAMILIES.none), []);
    assert.deepEqual(sorted(policy.TOOL_FAMILIES.pet), sorted(["pet_move", "pet_follow", "pet_wander", "pet_pose", "pet_interact", "pet_say", "pet_query", "pet_play_action", "pet_story", "pet_extensions", "pet_setting", "pet_scene", "pet_mood", "pet_extension_toggle"]));
    assert.deepEqual(sorted(policy.TOOL_FAMILIES.memory), sorted(["bot_remember", "bot_add_rule", "bot_thread", "bot_attention"]));
    assert.deepEqual(sorted(policy.TOOL_FAMILIES.workspace), sorted(["workspace_list", "workspace_read", "workspace_write", "user_folder_list", "user_folder_read", "user_pick_image", "screen_capture"]));
    assert.deepEqual(sorted(policy.TOOL_FAMILIES.assistant), sorted(["reminder_create", "reminder_list", "reminder_update", "reminder_delete", "todo_list", "todo_update", "todo_complete", "todo_delete", "note_list", "note_update", "note_complete", "note_delete", "assistant_setting", "todo_create", "note_create", "plugin_task_list", "plugin_task_complete", "plugin_task_fail"]));
    assert.equal(policy.TOOL_FAMILIES.all, null);
  });

  it("familyToolNames：已知族给数组，none 给 []，all 与未知族给 null", () => {
    assert.deepEqual(policy.familyToolNames("none"), []);
    assert.deepEqual([...policy.familyToolNames("pet")].sort(), [...policy.TOOL_FAMILIES.pet].sort());
    assert.deepEqual([...policy.familyToolNames("assistant")].sort(), [...policy.TOOL_FAMILIES.assistant].sort());
    assert.equal(policy.familyToolNames("all"), null);
    assert.equal(policy.familyToolNames("bogus"), null);
    assert.equal(policy.familyToolNames(undefined), null);
  });

  it("familyToolNames 返回副本，改返回值不会污染 TOOL_FAMILIES", () => {
    const names = policy.familyToolNames("pet");
    names.push("hacked");
    assert.equal(policy.TOOL_FAMILIES.pet.includes("hacked"), false);
  });

  it("skill_create / routine_create / open_url 只在 all（不在任何小族）", () => {
    const allSmall = ["pet", "memory", "workspace", "assistant"].flatMap((f) => policy.familyToolNames(f));
    for (const t of ["skill_create", "routine_create", "open_url"]) assert.equal(allSmall.includes(t), false, t);
  });
});

describe("policy：routeUser 固定案例（设计 §5.2 路由表）", () => {
  it("闲聊 / 安慰 / 知识问答 → chat + none，直接回复", () => {
    for (const t of ["今天好累啊", "讲个笑话", "为什么天空是蓝的"]) {
      const s = assertRoute(t, "chat", "none");
      assert.equal(s.reasonCode, "user.chat", t);
    }
  });

  it("移动 / 跟随 / 漫游 / 姿态 / 互动 → act + pet", () => {
    for (const t of ["过来一下", "跟着我", "别跟了", "转个圈", "打个招呼", "你到桌面顶部曲", "左上角", "去顶部", "你到桌面顶部去", "回到角落"]) {
      const s = assertRoute(t, "act", "pet");
      assert.equal(s.reasonCode, "user.pet.act", t);
    }
  });

  it("「演示一下移动 / 移动一下给我看」→ act + pet（否则 chat 工具面没有 pet_move）", () => {
    for (const t of ["演示一下移动", "演示移动", "你演示一下怎么移动", "移动一下给我看看", "你移动一下"]) {
      const s = assertRoute(t, "act", "pet");
      assert.equal(s.reasonCode, "user.pet.act", t);
    }
    // 「移动文件」是工作区任务，不抢成宠物动作。
    for (const t of ["移动文件", "移动文件夹到桌面", "演示一下移动文件"]) {
      assert.equal(policy.isPetRequest(t), false, t);
    }
  });

  it("B0.3 route hint：点播目录动作（放一下海底冲浪 / 播个舞蹈）→ act + pet 预取族（含 pet_play_action）", () => {
    for (const t of ["放一下海底冲浪", "播个舞蹈", "来一段表演"]) {
      const s = assertRoute(t, "act", "pet");
      assert.equal(s.reasonCode, "user.pet.act", t);
    }
    assert.equal(policy.TOOL_FAMILIES.pet.includes("pet_play_action"), true);
  });

  it("安静 → act + memory，reasonCode user.attention.quiet", () => {
    for (const t of ["先别催我了", "两小时后再说，别打扰我"]) {
      const s = assertRoute(t, "act", "memory");
      assert.equal(s.reasonCode, "user.attention.quiet", t);
    }
  });

  it("恢复主动关心 → act + memory，reasonCode user.attention.resume", () => {
    const s = assertRoute("可以继续关心我了", "act", "memory");
    assert.equal(s.reasonCode, "user.attention.resume");
  });

  it("明确跟进指令 → act + memory（thread add），且不被 assistant 的提醒词抢走", () => {
    for (const t of ["明天下午有汇报，之后问问我", "把 xxx 记一下，之后提醒我"]) {
      const s = assertRoute(t, "act", "memory");
      assert.equal(s.reasonCode, "user.thread.add", t);
    }
  });

  it("明确关闭 / 完成跟进 → act + memory（thread close）", () => {
    const s = assertRoute("那件事不用再问了", "act", "memory");
    assert.equal(s.reasonCode, "user.thread.close");
  });

  it("助理单步：提醒 / 待办 / 笔记 → act + assistant", () => {
    for (const t of ["明天早上九点提醒我开会", "帮我加一条明天交水费的待办", "帮我记个笔记：明天买牛奶"]) {
      const s = assertRoute(t, "act", "assistant");
      assert.equal(s.reasonCode, "user.assistant.act", t);
    }
  });

  it("助理多步（含 顺便 / 然后）→ task + assistant", () => {
    for (const t of ["帮我把刚才说的整理成待办，顺便提醒我明早看", "帮我加个待办，然后提醒我明天看"]) {
      const s = assertRoute(t, "task", "assistant");
      assert.equal(s.reasonCode, "user.assistant.task", t);
    }
  });

  it("文件 / 图片 / 截屏 → task + workspace", () => {
    for (const t of ["帮我看看桌面上那份文件写了什么", "帮我把这张图片读一下", "帮我截屏看看屏幕"]) {
      const s = assertRoute(t, "task", "workspace");
      assert.equal(s.reasonCode, "user.workspace.task", t);
    }
  });

  it("网页 / 链接 / 例程 / 技能 → task + all", () => {
    for (const t of ["帮我打开这个网页看看", "帮我打开链接 https://example.com", "帮我建一个每天喝水的例程", "把这个流程保存成技能"]) {
      const s = assertRoute(t, "task", "all");
      assert.equal(s.reasonCode, "user.task.default", t);
    }
  });

  it("有工具线索但类别不确定 → task + all（含糊多步兜底）", () => {
    for (const t of ["帮我查一下上次那个东西的进度", "记住我喜欢喝咖啡", "帮我把这个安排一下"]) {
      const s = assertRoute(t, "task", "all");
      assert.equal(s.reasonCode, "user.task.default", t);
    }
  });

  it("普通对话负例：不能被工具线索误伤成 task/act", () => {
    for (const t of ["晚安", "明天见", "每天都很累", "回头见", "谢谢提醒", "你提醒我了", "我作业完成了"]) {
      const s = assertRoute(t, "chat", "none");
      assert.equal(s.reasonCode, "user.chat", t);
    }
  });
});

describe("policy：routeUser 开关与优先级", () => {
  it("toolsEnabled=false → chat/none/0/model/3500，reasonCode tools.off", () => {
    for (const t of ["过来一下", "明天早上九点提醒我开会", "先别催我了"]) {
      const s = policy.routeUser({ text: t, toolsEnabled: false });
      assert.deepEqual(s, { kind: "chat", toolFamily: "none", maxToolCalls: 0, reply: "model", inputBudgetTokens: 3500, reasonCode: "tools.off" }, t);
    }
  });

  it("toolsEnabled=false 优先于 memoryEnabled=false（第 1 步先命中）", () => {
    const s = policy.routeUser({ text: "先别催我了", toolsEnabled: false, memoryEnabled: false });
    assert.equal(s.reasonCode, "tools.off");
  });

  it("memoryEnabled=false 时 memory 类意图 → chat/none，reasonCode memory.off", () => {
    for (const t of ["先别催我了", "可以继续关心我了", "明天下午有汇报，之后问问我", "那件事不用再问了"]) {
      const s = policy.routeUser({ text: t, memoryEnabled: false });
      assert.equal(s.kind, "chat", t);
      assert.equal(s.toolFamily, "none", t);
      assert.equal(s.reasonCode, "memory.off", t);
      assert.equal(s.maxToolCalls, 0, t);
      assert.equal(s.reply, "model", t);
      assert.equal(s.inputBudgetTokens, 3500, t);
    }
  });

  it("memoryEnabled=false 不影响宠物 / 助理 / 普通对话路由", () => {
    let s = policy.routeUser({ text: "过来一下", memoryEnabled: false });
    assert.equal(s.kind, "act"); assert.equal(s.toolFamily, "pet"); assert.equal(s.reasonCode, "user.pet.act");
    s = policy.routeUser({ text: "明天早上九点提醒我开会", memoryEnabled: false });
    assert.equal(s.kind, "act"); assert.equal(s.toolFamily, "assistant");
    s = policy.routeUser({ text: "今天好累啊", memoryEnabled: false });
    assert.equal(s.kind, "chat"); assert.equal(s.reasonCode, "user.chat");
  });

  it("默认 toolsEnabled/memoryEnabled 为 true；RunSpec 只有契约的 6 个字段", () => {
    const s = policy.routeUser({ text: "过来一下" });
    assert.deepEqual(Object.keys(s).sort(), ["inputBudgetTokens", "kind", "maxToolCalls", "reasonCode", "reply", "toolFamily"]);
    assert.equal(s.kind, "act");
    const s2 = policy.routeUser({ text: "先别催我了", memoryEnabled: true, toolsEnabled: true });
    assert.equal(s2.reasonCode, "user.attention.quiet");
  });
});

describe("policy：探测函数", () => {
  it("attentionOf：quiet / resume / null", () => {
    assert.equal(policy.attentionOf("先别催我了"), "quiet");
    assert.equal(policy.attentionOf("两小时后再说，别打扰我"), "quiet");
    assert.equal(policy.attentionOf("可以继续关心我了"), "resume");
    assert.equal(policy.attentionOf("恢复主动关心"), "resume");
    assert.equal(policy.attentionOf("那件事不用再问了"), null);
    assert.equal(policy.attentionOf("别跟了"), null);
    assert.equal(policy.attentionOf("明天早上九点提醒我开会"), null);
    assert.equal(policy.attentionOf("今天好累啊"), null);
  });

  it("isThreadAddRequest：明确跟进为 true；提醒/关闭/安静为 false", () => {
    assert.equal(policy.isThreadAddRequest("明天下午有汇报，之后问问我"), true);
    assert.equal(policy.isThreadAddRequest("把 xxx 记一下，之后提醒我"), true);
    assert.equal(policy.isThreadAddRequest("记得明天问我考试怎么样"), true);
    for (const t of ["明天早上九点提醒我开会", "那件事不用再问了", "先别催我了", "今天好累啊"]) {
      assert.equal(policy.isThreadAddRequest(t), false, t);
    }
  });

  it("isThreadCloseRequest：明确关闭为 true；安静/跟进/闲聊为 false", () => {
    assert.equal(policy.isThreadCloseRequest("那件事不用再问了"), true);
    assert.equal(policy.isThreadCloseRequest("这件事已经完成了"), true);
    assert.equal(policy.isThreadCloseRequest("已经搞定了"), true);
    for (const t of ["先别催我了", "明天下午有汇报，之后问问我", "别跟了", "今天好累啊"]) {
      assert.equal(policy.isThreadCloseRequest(t), false, t);
    }
  });

  it("isPetRequest：宠物动作 5 例为 true，普通对话/提醒/关闭为 false", () => {
    for (const t of ["过来一下", "跟着我", "别跟了", "转个圈", "打个招呼"]) assert.equal(policy.isPetRequest(t), true, t);
    for (const t of ["今天好累啊", "为什么天空是蓝的", "明天早上九点提醒我开会", "那件事不用再问了"]) assert.equal(policy.isPetRequest(t), false, t);
  });

  it("isAssistantRequest：提醒 / 待办 / 笔记为 true；普通对话为 false", () => {
    for (const t of ["明天早上九点提醒我开会", "帮我加一条明天交水费的待办", "帮我记个笔记：明天买牛奶", "帮我把刚才说的整理成待办，顺便提醒我明早看"]) {
      assert.equal(policy.isAssistantRequest(t), true, t);
    }
    for (const t of ["今天好累啊", "转个圈", "那件事不用再问了"]) assert.equal(policy.isAssistantRequest(t), false, t);
  });

  it("isWorkspaceRequest：文件 / 图片 / 截屏为 true；普通对话为 false", () => {
    assert.equal(policy.isWorkspaceRequest("帮我看看桌面上那份文件写了什么"), true);
    assert.equal(policy.isWorkspaceRequest("帮我把这张图片读一下"), true);
    assert.equal(policy.isWorkspaceRequest("帮我截屏看看屏幕"), true);
    for (const t of ["今天好累啊", "转个圈", "为什么天空是蓝的"]) assert.equal(policy.isWorkspaceRequest(t), false, t);
  });

  it("hasToolCue：有工具线索为 true；三句普通闲聊为 false", () => {
    assert.equal(policy.hasToolCue("帮我查一下明天北京天气"), true);
    assert.equal(policy.hasToolCue("帮我看看这个怎么办"), true);
    for (const t of ["今天好累啊", "讲个笑话", "为什么天空是蓝的"]) assert.equal(policy.hasToolCue(t), false, t);
  });
});

describe("policy：quietNow 与 assistant/reminders.js 同语义", () => {
  it("同日时段 [9,17)：9 点含，17 点不含，8:59 / 16:59 边界", () => {
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 9, 0), [9, 17]), true);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 16, 59), [9, 17]), true);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 17, 0), [9, 17]), false);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 8, 59), [9, 17]), false);
  });

  it("跨夜时段 [22,7)：22 点含，7 点不含，6:59 / 21:59 边界", () => {
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 22, 0), [22, 7]), true);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 0, 0), [22, 7]), true);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 6, 59), [22, 7]), true);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 7, 0), [22, 7]), false);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 21, 59), [22, 7]), false);
    assert.equal(policy.quietNow(new Date(2026, 11, 20, 12, 0), [22, 7]), false);
  });

  it("缺省 / 非法 hours → false；接受 Date 与 ms 数字", () => {
    const d = new Date(2026, 11, 20, 12, 0);
    assert.equal(policy.quietNow(d, undefined), false);
    assert.equal(policy.quietNow(d, [9]), false);
    assert.equal(policy.quietNow(d, [1, 2, 3]), false);
    assert.equal(policy.quietNow(d, null), false);
    assert.equal(policy.quietNow(d.getTime(), [11, 13]), true);
  });
});

describe("policy：followUpGate 全部原因码与边界", () => {
  it("基线：open + 到期 + 无阻断 → {ok:true}", () => {
    assert.deepEqual(gate(), { ok: true });
  });

  it("not-open：非 open 状态 / 缺 thread", () => {
    for (const status of ["completed", "dismissed", "expired"]) {
      assert.equal(gate({ thread: baseThread({ status }) }).reason, "not-open", status);
    }
    assert.equal(gate({ thread: null }).reason, "not-open");
    assert.equal(gate({ thread: undefined }).reason, "not-open");
  });

  it("not-due 边界：followUpAt=now 可以，now+1 不行", () => {
    assert.equal(gate({ thread: baseThread({ followUpAt: NOW }) }).ok, true);
    assert.equal(gate({ thread: baseThread({ followUpAt: NOW + 1 }) }).reason, "not-due");
  });

  it("already-followed：lastFollowUpAt>0 阻断；=0 可通过", () => {
    assert.equal(gate({ thread: baseThread({ lastFollowUpAt: 1 }) }).reason, "already-followed");
    assert.equal(gate({ thread: baseThread({ lastFollowUpAt: NOW }) }).reason, "already-followed");
    assert.equal(gate({ thread: baseThread({ lastFollowUpAt: 0 }) }).ok, true);
  });

  it("expired 边界：now-followUpAt == GRACE 仍可；> GRACE 过期", () => {
    assert.equal(gate({ thread: baseThread({ followUpAt: NOW - DAY }) }).ok, true);
    assert.equal(gate({ thread: baseThread({ followUpAt: NOW - DAY - 1 }) }).reason, "expired");
  });

  it("assistant-disabled：settings.enabled===false（其余仍可）", () => {
    assert.equal(gate({ settings: { enabled: false } }).reason, "assistant-disabled");
    assert.equal(gate({ settings: { enabled: true } }).ok, true);
    assert.equal(gate({ settings: {} }).ok, true);
  });

  it("reminders-off：settings.reminders===false", () => {
    assert.equal(gate({ settings: { reminders: false } }).reason, "reminders-off");
    assert.equal(gate({ settings: { reminders: true } }).ok, true);
  });

  it("quiet-mode：settings.quiet===true", () => {
    assert.equal(gate({ settings: { quiet: true } }).reason, "quiet-mode");
    assert.equal(gate({ settings: { quiet: false } }).ok, true);
  });

  it("quiet-hours：按 quietNow 语义的边界", () => {
    const due = baseThread({ followUpAt: at(0) });
    assert.equal(gate({ now: at(9), thread: due, settings: { quietHours: [9, 17] } }).reason, "quiet-hours");
    assert.equal(gate({ now: at(16, 59), thread: due, settings: { quietHours: [9, 17] } }).reason, "quiet-hours");
    assert.equal(gate({ now: at(17), thread: due, settings: { quietHours: [9, 17] } }).ok, true);
    assert.equal(gate({ now: at(8, 59), thread: due, settings: { quietHours: [9, 17] } }).ok, true);
    assert.equal(gate({ now: at(23), thread: due, settings: { quietHours: [22, 7] } }).reason, "quiet-hours");
    assert.equal(gate({ now: at(7), thread: due, settings: { quietHours: [22, 7] } }).ok, true);
    assert.equal(gate({ now: at(21, 59), thread: due, settings: { quietHours: [22, 7] } }).ok, true);
    assert.equal(gate({ now: at(23), thread: due, settings: {} }).ok, true);
  });

  it("scene-rest / scene-low-interrupt：sceneQuiet >=2 / >=1 的边界", () => {
    assert.equal(gate({ sceneQuiet: 2 }).reason, "scene-rest");
    assert.equal(gate({ sceneQuiet: 1 }).reason, "scene-low-interrupt");
    assert.equal(gate({ sceneQuiet: 1.9 }).reason, "scene-low-interrupt");
    assert.equal(gate({ sceneQuiet: 0.9 }).ok, true);
    assert.equal(gate({ sceneQuiet: 0 }).ok, true);
    assert.equal(gate({ sceneQuiet: undefined }).ok, true);
  });

  it("chat-busy：对话中不发跟进", () => {
    assert.equal(gate({ chatBusy: true }).reason, "chat-busy");
    assert.equal(gate({ chatBusy: false }).ok, true);
    assert.equal(gate({ chatBusy: undefined }).ok, true);
  });

  it("临时免打扰 attention.quietUntil > now 阻断（= now 已到期可通过）", () => {
    assert.equal(gate({ attention: baseAttention({ quietUntil: NOW + 1 }) }).reason, "quiet-mode");
    assert.equal(gate({ attention: baseAttention({ quietUntil: NOW }) }).ok, true);
    assert.equal(gate({ attention: baseAttention({ quietUntil: NOW - 1 }) }).ok, true);
  });

  it("gap 边界：now-lastFollowUpAt < GAP 阻断；== GAP 通过；=0 不阻断", () => {
    assert.equal(gate({ attention: baseAttention({ lastFollowUpAt: NOW - GAP + 1 }) }).reason, "gap");
    assert.equal(gate({ attention: baseAttention({ lastFollowUpAt: NOW - GAP }) }).ok, true);
    assert.equal(gate({ attention: baseAttention({ lastFollowUpAt: NOW - 1 }) }).reason, "gap");
    assert.equal(gate({ attention: baseAttention({ lastFollowUpAt: 0 }) }).ok, true);
  });

  it("daily-cap 边界：同日 count>=2 阻断；count=1 或跨日可通过", () => {
    const today = localDay(NOW);
    assert.equal(gate({ attention: baseAttention({ followUpDay: today, followUpCount: 2 }) }).reason, "daily-cap");
    assert.equal(gate({ attention: baseAttention({ followUpDay: today, followUpCount: 1 }) }).ok, true);
    assert.equal(gate({ attention: baseAttention({ followUpDay: localDay(NOW - DAY), followUpCount: 2 }) }).ok, true);
    assert.equal(gate({ attention: baseAttention({ followUpDay: today, followUpCount: 0 }) }).ok, true);
  });

  it("顺序：not-open → not-due → already-followed → expired → enabled → reminders → quiet → hours → scene → busy → attention → gap → cap", () => {
    assert.equal(gate({ thread: baseThread({ status: "completed", followUpAt: NOW + 1, lastFollowUpAt: 5 }), settings: { enabled: false } }).reason, "not-open");
    assert.equal(gate({ thread: baseThread({ followUpAt: NOW + 1, lastFollowUpAt: 5 }) }).reason, "not-due");
    assert.equal(gate({ thread: baseThread({ followUpAt: NOW - DAY - 1, lastFollowUpAt: 1 }) }).reason, "already-followed");
    assert.equal(gate({ thread: baseThread({ followUpAt: NOW - DAY - 1 }), settings: { enabled: false } }).reason, "expired");
    assert.equal(gate({ settings: { enabled: false, reminders: false, quiet: true } }).reason, "assistant-disabled");
    assert.equal(gate({ settings: { reminders: false, quiet: true } }).reason, "reminders-off");
    assert.equal(gate({ settings: { quiet: true, quietHours: [0, 24] } }).reason, "quiet-mode");
    assert.equal(gate({ settings: { quietHours: [14, 16] }, sceneQuiet: 2 }).reason, "quiet-hours");
    assert.equal(gate({ sceneQuiet: 2, chatBusy: true }).reason, "scene-rest");
    assert.equal(gate({ sceneQuiet: 1, chatBusy: true }).reason, "scene-low-interrupt");
    assert.equal(gate({ chatBusy: true, attention: baseAttention({ quietUntil: NOW + 1 }) }).reason, "chat-busy");
    assert.equal(gate({ attention: baseAttention({ quietUntil: NOW + 1, lastFollowUpAt: NOW - 1 }) }).reason, "quiet-mode");
    assert.equal(gate({ attention: baseAttention({ lastFollowUpAt: NOW - 1, followUpDay: localDay(NOW), followUpCount: 2 }) }).reason, "gap");
  });

  it("13 个原因码全部可达：reason 集合与契约一致", () => {
    const reasons = new Set([
      gate({ thread: baseThread({ status: "completed" }) }).reason,
      gate({ thread: baseThread({ followUpAt: NOW + 1 }) }).reason,
      gate({ thread: baseThread({ lastFollowUpAt: 1 }) }).reason,
      gate({ thread: baseThread({ followUpAt: NOW - DAY - 1 }) }).reason,
      gate({ settings: { enabled: false } }).reason,
      gate({ settings: { reminders: false } }).reason,
      gate({ settings: { quiet: true } }).reason,
      gate({ settings: { quietHours: [14, 16] } }).reason,
      gate({ sceneQuiet: 2 }).reason,
      gate({ sceneQuiet: 1 }).reason,
      gate({ chatBusy: true }).reason,
      gate({ attention: baseAttention({ quietUntil: NOW + 1 }) }).reason,
      gate({ attention: baseAttention({ lastFollowUpAt: NOW - 1 }) }).reason,
      gate({ attention: baseAttention({ followUpDay: localDay(NOW), followUpCount: 2 }) }).reason,
    ]);
    assert.deepEqual([...reasons].sort(), [
      "already-followed", "assistant-disabled", "chat-busy", "daily-cap", "expired", "gap", "not-due", "not-open",
      "quiet-hours", "quiet-mode", "reminders-off", "scene-low-interrupt", "scene-rest",
    ]);
  });

  it("同一天已展示过的 Thread 再 tick 不会二次候选（already-followed）", () => {
    const afterShown = baseThread({ lastFollowUpAt: NOW });
    assert.equal(gate({ thread: afterShown, attention: baseAttention({ lastFollowUpAt: NOW, followUpDay: localDay(NOW), followUpCount: 1 }) }).reason, "already-followed");
  });
});
