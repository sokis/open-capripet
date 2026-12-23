// companion/policy.js — 陪伴 Harness 的纯函数路由与主动跟进准入（零 I/O）。
//
// routeUser：一条用户消息 → RunSpec（chat / act / task 三档 + 工具族 + 预算 + reasonCode）。
// followUpGate：到期的 Thread 在真正展示前逐道过门，命中即返回原因码。
// 原则：先命中确定性规则；不确定时进 task+all（保留能力），不强行快速化。
"use strict";

const { buildInitialBodySnapshot } = require("../body/snapshot.js");
const { deriveToolFamilies } = require("../body/families.js");
const {
  FOLLOW_UP_GRACE_MS,
  FOLLOW_UP_GAP_MS,
  MAX_FOLLOW_UPS_PER_DAY,
  dayKey,
} = require("./threads.js");

const CHAT_INPUT_BUDGET_TOKENS = 3500;
const ACT_INPUT_BUDGET_TOKENS = 4000;
const TASK_INPUT_BUDGET_TOKENS = 6000;

// 工具族：只决定「模型看到哪些工具」，不授予权限；all=null 表示当前能力门控后的全部工具。
const TOOL_FAMILIES = { none: [], ...deriveToolFamilies(buildInitialBodySnapshot()), all: null };

/** 工具族 → 名字数组；all / 未知族返回 null（按「全部可用工具」处理）。 */
function familyToolNames(family) {
  const names = TOOL_FAMILIES[family];
  return Array.isArray(names) ? names.slice() : null;
}

function textOf(value) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function anyMatch(text, list) {
  for (const re of list) {
    if (re.test(text)) return true;
  }
  return false;
}

// ---------- 注意力安静 / 恢复（先看 resume，避免「不用安静了」被 quiet 抢走） ----------
const ATTENTION_RESUME_PATTERNS = [
  /(恢复|继续|接着|重新|可以再|可以继续|能继续).{0,8}(关心|提醒|催|问我|问问我|找我|跟进|主动)/,
  /(不用|不必|别|不要).{0,4}(再)?(安静|免打扰|勿扰|静音)(了|啦|吧)?/,
  /(取消|解除|关掉|关闭).{0,4}(临时)?(免打扰|安静|勿扰|静音)/,
  /(可以|能|欢迎|请).{0,4}(提醒|关心|催|问我|找我|跟进)(我)?了/,
];

const ATTENTION_QUIET_PATTERNS = [
  /(别|不要|不用|别再|不要再|请别|先别|暂别|暂时别|不用再).{0,6}(催|打扰|烦|提醒我|提醒一下|找我|关心我|叫我|喊我|管我|念叨|理我|打断我|吵我|弹提醒|推提醒)/,
  // 「不要问我，直接写」是让模型别追问，不是临时免打扰——只认句尾的「别问我了」。
  /(别|不要|不用|请别|先别|别再|不要再).{0,4}问我(了|啦|吧)?[。！!…\s]*$/,
  /(别|不要|不用|请别).{0,3}(再)?(提醒|催)(了|吧|啦)?[。！!…\s]*$/,
  /(别|不要|不用|请别).{0,4}(跟我说话|和我说话)/,
  /(让我|我想|想先|想|需要|要|先|去).{0,4}(安静|静一静|清静)/,
  /(安静|静一静|清静)(一下|一会儿|一会|会儿|点|阵子|阵)/,
  /^(安静|安静点|安静一下|静一静|消停会|消停一会|消停一下)[。！!…\s]*$/,
  /(免打扰|勿扰模式|勿扰|静音模式)/,
  /(暂停|停止|取消|关掉|关闭|停掉).{0,6}(主动关心|关心|提醒|跟进|催我|主动行为|主动)/,
  /(晚点|晚些|等会|等一会|过会|过一会儿|过会儿|待会|待会儿|一会儿|稍后|两小时后|一小时后|半小时后|明天|改天|回头|下周|过两天|过几天).{0,8}(再说|再聊|再问|再提醒|再找我|再关心|吧)/,
  /(不想|不要|不愿).{0,4}(被打扰|被催|被烦|被提醒|被找)/,
];

/** 安静/恢复探测：返回 "quiet" | "resume" | null。 */
function attentionOf(text) {
  const t = textOf(text);
  if (!t) return null;
  if (anyMatch(t, ATTENTION_RESUME_PATTERNS)) return "resume";
  if (anyMatch(t, ATTENTION_QUIET_PATTERNS)) return "quiet";
  return null;
}

// ---------- 后续事项：明确 add / 明确 close ----------
const FOLLOW_UP_MARK = "(?:之后|以后|到时候|回头|过两天|过几天|过阵子|过段时间|改天|下次|下星期|下周|下个月|晚些时候|等.{0,12}(?:后|完))";
const FOLLOW_UP_ASK = "(?:问我|问问|问一下|追问|跟进|提醒我|提醒一下|催我|关心我)";

const THREAD_ADD_PATTERNS = [
  new RegExp(`${FOLLOW_UP_MARK}.{0,10}${FOLLOW_UP_ASK}`),
  new RegExp(`${FOLLOW_UP_ASK}.{0,10}${FOLLOW_UP_MARK}`),
  /完(?:了|之后|以后|后)?.{0,8}(?:问我|问问|问一下|提醒我|跟进)/,
  /记得.{0,14}(?:问我|问问|问一下|追问|跟进)/,
  /提醒我.{0,4}(?:问问|问一下|问我)/,
  /别忘了.{0,14}(?:问我|问问|问一下|追问|跟进|之后|以后|到时候)/,
  /(?:明天|后天|明早|今晚).{0,10}(?:问我|问问|问一下|追问|跟进)/,
];

/** 明确要求「之后问起 / 到时候提醒」：act+memory，bot_thread add。 */
function isThreadAddRequest(text) {
  const t = textOf(text);
  if (!t) return false;
  // 「以后别提醒我了」是安静，不是要建后续事项。
  if (anyMatch(t, ATTENTION_QUIET_PATTERNS)) return false;
  return anyMatch(t, THREAD_ADD_PATTERNS);
}

const THREAD_CLOSE_PATTERNS = [
  /(?:那件事|那件|那个事|那个|这件事|这个事|这个|之前那|刚才那).{0,10}(?:不用|别|不要|无需|不必|取消).{0,4}(?:再)?(?:问|追问|跟进|提醒|提|管|操心|惦记)/,
  /(?:不用|别|不要|无需|不必|取消).{0,4}(?:再)?(?:问|追问|跟进|提醒|提|管|操心|惦记).{0,8}(?:那件事|那件|那个事|那个|这件事|这个事|这个)/,
  /(?:那件事|那件|那个事|这件事|这个事|那个|这个).{0,10}(?:完成|搞定|结束|解决|办完|处理完|弄完|翻篇|了结|算了|过去了|不用管了|不用了)(?:了|啦|吧)?/,
  /^(?:那件事|这件事|那个|这个|它|都|已经|早就|终于|总算|全部|事情|一切)?(?:都|已经|早就|终于|总算是|算是)?(?:完成|搞定|结束|解决|办完|处理完|弄完|翻篇|了结)(?:了|啦|咯|吧)?[。！!…\s]*$/,
  /(?:那件事|这件事|那个|这个|以后|之后|现在|先|好了|行|那|就这样)?[，,]?(?:不用|别|不要|无需|不必)(?:再)?(?:问|追问|跟进|提醒|提|管)(?:了|啦|吧)?[。！!…\s]*$/,
];

/** 明确关闭 / 完成一件后续事项：act+memory，bot_thread complete/dismiss。 */
function isThreadCloseRequest(text) {
  const t = textOf(text);
  if (!t) return false;
  return anyMatch(t, THREAD_CLOSE_PATTERNS);
}

// ---------- 宠物动作 ----------
const PET_PATTERNS = [
  /(过来|过来一下|来一下|来这边|到这边|来我这儿|快过来)/,
  /(跟着我|跟随我|跟我来|跟紧我|跟上我|跟着|跟随|别跟了|别跟着|不跟了|取消跟随|别跟随)/,
  /(转个?圈|转圈|转圈圈)/,
  /(打个?招呼|打招呼|挥个?手|挥挥手|挥一下手)/,
  /(坐下|趴下|躺下|站好|站住|别动|停下|停一下|别走了|回来|回原位|走开|走远一点)/,
  /(跳一?下|跳个?舞|跳舞|卖个?萌|叫一声|说句话|说一句|睡觉|去睡|醒醒|醒来|摸摸头?|抱抱|蹭蹭|亲亲|举高高)/,
  /(逛逛|散步|溜达|遛弯|走一走|走两步|晃一晃|动一下|动一动)/,
  /(移动到|移到|走到|去那边|去那里|往左|往右|往上|往下|向左|向右|去左边|去右边|去角落|去桌角|去屏幕)/,
  // 用户常说的「演示一下移动 / 移动一下给我看」：没有目的地也属于宠物动作，不能落 chat 导致 pet_move 不在工具面。
  /(演示|示范|展示|表演).{0,12}(移动(?!文件|文件夹|图片)|走路|行走|走两步|跟随|动作|姿势)/,
  /(移动(?!文件|文件夹|图片)|走路|行走|走两步).{0,12}(给我看|看看|演示|示范|展示|试试)/,
  /(?:你|小羯|宠物).{0,4}(?:先|来|去|再)?(?:移动(?!文件|文件夹|图片)|走两步|动起来)/,
  // 目的地短语（B0.2 之前的最小补丁）：「你到桌面顶部去」「左上角」这类短句必须进 act+pet，而不是 chat。
  /(?:到|去|往|回|靠).{0,6}(?:顶部|底部|左上角|右上角|左下角|右下角|左边|右边|上方|下方|中间|角落|边缘|桌角|最上|最下)/,
  /^(?:顶部|底部|左上角|右上角|左下角|右下角|左边|右边|上方|下方|中间|角落|边缘|桌角)[。！!…\s]*$/,
  /(做个?动作|摆个?姿势|换(个|成)?(姿势|状态|动作)|播放(一下)?(动作|状态)|表演一?下)/,
  // B0.3 route hint：点播目录动作（例：放一下海底冲浪 / 播个舞蹈）走 act+pet 预取族；不是 gate（仍可 capability_search）。
  /(播放|播个|播一?下|播一?段|放一下|放个|放一?个|演一?下|演一?个|来一?段|来一?个).{0,12}(动作|表演|冲浪|跳舞|舞蹈|转圈|剧情|姿势)/,
];

function isPetRequest(text) {
  const t = textOf(text);
  if (!t) return false;
  return anyMatch(t, PET_PATTERNS);
}

// ---------- 助理（提醒 / 待办 / 笔记） ----------
const ASSISTANT_REMINDER_PATTERNS = [
  /提醒我(?!了)/,
  /提醒一下|提醒下/,
  /(设|定|建|加|创建|设置|安排|开|搞).{0,8}(提醒|闹钟)/,
  /(提醒|闹钟).{0,8}(开会|起床|吃药|喝水|交|看|做|买|吃|打卡|去|给|写|复习|考试|出门|吃饭|睡觉|打电话)/,
  /提醒事项/,
];
const ASSISTANT_TODO_RE = /(待办|to-?do|待办事项|任务清单|待做清单|待做|要做的事)/i;
const ASSISTANT_NOTE_RE = /(笔记|随手记|备忘录|便签)/;
const ASSISTANT_EDIT_PATTERNS = [
  /(删掉|删除|取消|改一下|改个?时间|改成|完成|标记|更新|查|看|列|读)(?:一下|看|出)?[^，。]{0,12}(提醒|待办|笔记|日程)/,
  /(提醒|待办|笔记|日程)[^，。]{0,8}(删掉|删除|取消|改一下|改个?时间|改成|完成|标记|更新)/,
];

function isAssistantRequest(text) {
  const t = textOf(text);
  if (!t) return false;
  return anyMatch(t, ASSISTANT_REMINDER_PATTERNS)
    || ASSISTANT_TODO_RE.test(t)
    || ASSISTANT_NOTE_RE.test(t)
    || anyMatch(t, ASSISTANT_EDIT_PATTERNS);
}

const MULTI_STEP_RE = /(然后|顺便|顺带|顺手|并且|同时|接着|另外|还有|以及|再)/;

// ---------- 工作区 / 网页·例程·技能 ----------
const WORKSPACE_RE = /(文件|文件夹|工作区|小桌子|目录|桌面上的|桌面上|读取|写入|保存|导出|截图|截屏|屏幕|图片|照片|图像|相册|选.{0,2}(?:张|个)?图)/;
const WEB_OR_AUTO_RE = /(网页|网址|链接|打开.{0,4}(?:网页|链接|网址)|https?:\/\/|例程|技能|定时任务|定时提醒|每天.{0,6}(?:自动|定时|跑)|自动.{0,4}跑|routine|skill)/i;

function isWorkspaceRequest(text) {
  const t = textOf(text);
  if (!t) return false;
  return WORKSPACE_RE.test(t);
}

// ---------- 兜底工具线索（类别不确定 → task+all） ----------
const TOOL_CUE_PATTERNS = [
  /(帮我|帮忙|帮个忙|替我|麻烦你|请你帮)/,
  /(查一下|查查|查一查|查询|搜一下|搜一搜|搜索|搜搜|找一下|找找|找一找|列一下|列出|列表)/,
  /(写一?[个份段篇首]?|编写|生成|整理|总结|归纳|翻译|算一下|计算|统计|对比|比较|分析|规划|策划|设计|改一下|修改|删掉|删除|创建|新建|设置|调整|发送|发给|发邮件|发消息|预约|预订|订票|买票|记录|安排)/,
  /(记住|记一下|记下来|记下|别忘了|记个)/,
  /(待办|笔记|日程|文件|文件夹|小桌子|图片|截屏|截图|网页|链接|例程|技能|搜索|打开|天气|新闻|汇率|股价|路线|导航|地图)/,
];

function hasToolCue(text) {
  const t = textOf(text);
  if (!t) return false;
  return anyMatch(t, TOOL_CUE_PATTERNS);
}

// ---------- RunSpec ----------
function makeSpec(kind, toolFamily, reasonCode) {
  const chat = kind === "chat";
  const task = kind === "task";
  return {
    kind,
    toolFamily,
    maxToolCalls: chat ? 0 : task ? 3 : 1,
    reply: kind === "act" ? "receipt" : "model",
    inputBudgetTokens: chat ? CHAT_INPUT_BUDGET_TOKENS : task ? TASK_INPUT_BUDGET_TOKENS : ACT_INPUT_BUDGET_TOKENS,
    reasonCode,
  };
}

function isMemoryIntent(text) {
  return attentionOf(text) !== null || isThreadAddRequest(text) || isThreadCloseRequest(text);
}

/**
 * 用户消息 → RunSpec。严格按契约 §2.2 的顺序，先命中先返回。
 * @param {{text?: string, toolsEnabled?: boolean, memoryEnabled?: boolean}} input
 */
function routeUser(input = {}) {
  const text = textOf(input && input.text);
  const toolsEnabled = input && input.toolsEnabled !== false;
  const memoryEnabled = input && input.memoryEnabled !== false;
  if (toolsEnabled === false) return makeSpec("chat", "none", "tools.off");
  if (memoryEnabled === false && isMemoryIntent(text)) return makeSpec("chat", "none", "memory.off");
  const att = attentionOf(text);
  if (att === "quiet") return makeSpec("act", "memory", "user.attention.quiet");
  if (att === "resume") return makeSpec("act", "memory", "user.attention.resume");
  if (isThreadAddRequest(text)) return makeSpec("act", "memory", "user.thread.add");
  if (isThreadCloseRequest(text)) return makeSpec("act", "memory", "user.thread.close");
  if (isPetRequest(text)) return makeSpec("act", "pet", "user.pet.act");
  if (isAssistantRequest(text)) {
    return MULTI_STEP_RE.test(text) ? makeSpec("task", "assistant", "user.assistant.task") : makeSpec("act", "assistant", "user.assistant.act");
  }
  if (isWorkspaceRequest(text)) {
    return WEB_OR_AUTO_RE.test(text) ? makeSpec("task", "all", "user.task.default") : makeSpec("task", "workspace", "user.workspace.task");
  }
  if (WEB_OR_AUTO_RE.test(text)) return makeSpec("task", "all", "user.task.default");
  if (hasToolCue(text)) return makeSpec("task", "all", "user.task.default");
  return makeSpec("chat", "none", "user.chat");
}

// ---------- 主动跟进准入 ----------
/** 与 assistant/reminders.js 同语义：a<b 时 [a,b)，否则跨夜 [a,24)∪[0,b)。 */
function quietNow(date, hours) {
  if (!Array.isArray(hours) || hours.length !== 2) return false;
  const d = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(d.getTime())) return false;
  const h = d.getHours();
  const [a, b] = hours;
  return a < b ? (h >= a && h < b) : (h >= a || h < b);
}

function denied(reason) {
  return { ok: false, reason };
}

/**
 * 到期 Thread 能不能真正展示：按契约 §2.3 的顺序逐道过门。
 * @param {{now?:number, thread?:any, attention?:any, settings?:any, sceneQuiet?:number, chatBusy?:boolean}} [input]
 * @returns {{ok:true}|{ok:false, reason:string}}
 */
function followUpGate(input = {}) {
  const i = input && typeof input === "object" ? input : {};
  const now = Number.isFinite(Number(i.now)) ? Number(i.now) : Date.now();
  const thread = i.thread && typeof i.thread === "object" ? i.thread : null;
  const attention = i.attention && typeof i.attention === "object" ? i.attention : {};
  const settings = i.settings && typeof i.settings === "object" ? i.settings : {};
  if (!thread || thread.status !== "open") return denied("not-open");
  const followUpAt = Number(thread.followUpAt);
  if (!Number.isFinite(followUpAt) || followUpAt > now) return denied("not-due");
  if (Number(thread.lastFollowUpAt) > 0) return denied("already-followed");
  if (now - followUpAt > FOLLOW_UP_GRACE_MS) return denied("expired");
  if (settings.enabled === false) return denied("assistant-disabled");
  if (settings.reminders === false) return denied("reminders-off");
  if (settings.quiet === true) return denied("quiet-mode");
  if (quietNow(new Date(now), settings.quietHours)) return denied("quiet-hours");
  const sceneQuiet = Number(i.sceneQuiet) || 0;
  if (sceneQuiet >= 2) return denied("scene-rest");
  if (sceneQuiet >= 1) return denied("scene-low-interrupt");
  if (i.chatBusy) return denied("chat-busy");
  if (Number(attention.quietUntil) > now) return denied("quiet-mode");
  const last = Number(attention.lastFollowUpAt) || 0;
  if (last > 0 && now - last < FOLLOW_UP_GAP_MS) return denied("gap");
  if (attention.followUpDay === dayKey(now) && Number(attention.followUpCount) >= MAX_FOLLOW_UPS_PER_DAY) return denied("daily-cap");
  return { ok: true };
}

module.exports = {
  TOOL_FAMILIES, familyToolNames, routeUser,
  attentionOf, isThreadAddRequest, isThreadCloseRequest, isPetRequest, isAssistantRequest,
  isWorkspaceRequest, hasToolCue, quietNow, followUpGate,
};
