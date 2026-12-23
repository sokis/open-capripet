// gates/companion.js — Companion Harness 门禁（M3）：Thread 跨天跟进 / 频控 / 免打扰 / 清理 / 持久化。
// 走真实宿主路径：assistant.tick → thread-cards → 现有卡片队列 → showCard → 卡片动作 → memory；
// 不拿纯函数替代（policy / working-set 的细节在单测）。假时钟只改 assistant.now（memory / worklog 跟它走）。
"use strict";
const { gateCtx } = require("./context.js");

function runCompanionGate() {
  const checks = {};
  const mark = (name, ok, detail) => {
    checks[name] = !!ok;
    gateCtx().log(`[gate] COMPANION ${name} ${ok ? "PASS" : "FAIL"} ${detail || ""}`);
  };

  setTimeout(async () => {
    const { assistant, pluginManager, wait, log, finishGate, path, telemetrySnapshot } = gateCtx();
    try {
      // 能力：记忆 + AI 伙伴都要开（默认轻量档是关的）。
      const cap = pluginManager && pluginManager.capabilityStore;
      if (cap) cap.set("pet.memory", true);
      if (pluginManager) await pluginManager.setEnabled("ai-companion", true);
      await wait(300);
      assistant.stop();
      const mem = assistant.memory;
      const policy = require(path.join(process.env.PET_RUNTIME_ROOT, "companion", "policy.js"));
      const routes = policy.routeUser({ text: "今天好累啊，陪我聊会儿" });
      const routeAct = policy.routeUser({ text: "过来一下" });
      mark("route-chat", routes.kind === "chat" && routes.toolFamily === "none", `${routes.kind}/${routes.toolFamily}`);
      mark("route-act", routeAct.kind === "act" && routeAct.toolFamily === "pet", `${routeAct.kind}/${routeAct.toolFamily}`);

      const realNow = assistant.now;
      const saved = {
        quietHours: assistant.settings.quietHours, quiet: assistant.settings.quiet,
        autoScene: assistant.settings.autoScene, sceneState: assistant.sceneState,
      };
      let fake = Date.parse("2026-12-20T10:00:00+08:00");
      assistant.now = () => new Date(fake);
      assistant.settings.quietHours = [];
      assistant.settings.quiet = false;
      assistant.settings.autoScene = false;
      assistant.sceneState = { ...assistant.sceneState, scene: "home", since: fake, scores: {} };
      assistant.cardQueue.length = 0;
      assistant.lastCardAt = 0;
      // 默认 6 条提醒规则 / 2 个内置日程在假时钟（2026-12）下会按「已过很久」触发，先把它们清空，
      // 否则它们会占掉 20s 卡片节流，让 Thread 卡被 pump 压住、断言失真。
      assistant.items = [];
      assistant.fired = {};
      assistant.events = [];
      assistant.userRules = [];
      assistant.cfg = { ...assistant.cfg, reminderRules: [] };
      const tickAt = (ms) => { fake = ms; assistant.tick(); };
      const cardsOf = (threadId) => assistant.debug().items.filter((x) => x.threadId === threadId);
      const threadOf = (id) => mem.threads().find((x) => x.id === id);
      const resetAttention = () => {
        const st = mem._state();
        st.attention = { quietUntil: 0, lastFollowUpAt: 0, followUpDay: "", followUpCount: 0 };
      };
      assistant._threadHoldReason = null;

      // ---- 1) 跨天汇报：到点才问；展示才算跟进；done 之后不再问 ----
      tickAt(fake);
      const day2 = Date.parse("2026-12-21T15:00:00+08:00");
      const a = mem.addThread({ text: "明天下午的汇报", followUpAt: day2, source: "manual" });
      mark("thread-add", a.ok && !!a.thread, a.ok ? a.thread.id : a.error);
      const bad = mem.addThread({ text: "时间不对", followUpAt: NaN });
      mark("thread-time-rejected", bad.ok === false && bad.error === "E_THREAD_TIME", bad.error);
      tickAt(Date.parse("2026-12-21T09:30:00+08:00"));
      mark("no-early-follow-up", cardsOf(a.thread.id).length === 0, `n=${cardsOf(a.thread.id).length}`);
      tickAt(day2 + 30000);
      const c1 = cardsOf(a.thread.id)[0];
      mark("due-shows-card", !!c1 && !!c1.shownAt && c1.pet === "greet" && String(c1.body).includes("后来怎么样"), c1 ? c1.id : "MISSING");
      const th1 = threadOf(a.thread.id);
      mark("follow-up-recorded", !!th1 && th1.lastFollowUpAt === fake && mem.attention().followUpCount === 1,
        `last=${th1 && th1.lastFollowUpAt} count=${mem.attention().followUpCount}`);
      mark("brief-attention", assistant.brief().attention && typeof assistant.brief().attention.quietUntil === "number");
      const done1 = assistant.act(c1.id, "done");
      mark("done-syncs-thread", done1.ok && threadOf(a.thread.id).status === "completed", threadOf(a.thread.id).status);
      const again = assistant.act(c1.id, "done");
      mark("done-idempotent", again.ok === false, again.error || "ok?");
      tickAt(day2 + 20 * 60000);
      mark("no-repeat-after-done", !cardsOf(a.thread.id).some((x) => !x.shownAt), "no pending re-ask");

      // ---- 2) gap 30min：太近的第二次跟进先压住，过 gap 再展示 ----
      const b = mem.addThread({ text: "周报发了没", followUpAt: fake + 60000 });
      mark("thread-b-add", b.ok, b.ok ? b.thread.id : b.error);
      tickAt(fake + 60000);
      mark("gap-holds", cardsOf(b.thread.id).length === 0, "held");
      tickAt(day2 + 31 * 60000);
      const c2 = cardsOf(b.thread.id)[0];
      mark("follow-up-after-gap", !!c2 && !!c2.shownAt && mem.attention().followUpCount === 2, c2 ? "shown" : "missing");

      // ---- 3) snooze：同一张卡唤醒，不生成第二张，不重复计日上限 ----
      const sn = assistant.act(c2.id, "snooze", 10);
      mark("snooze-ok", sn.ok && sn.item.status === "snoozed", sn.item ? sn.item.status : sn.error);
      tickAt(fake + 5 * 60000);
      mark("snooze-not-early", cardsOf(b.thread.id)[0].shownAt === c2.shownAt, "still asleep");
      tickAt(fake + 7 * 60000);
      const afterWake = cardsOf(b.thread.id);
      mark("snooze-wakes-same-card", afterWake.length === 1 && afterWake[0].id === c2.id && afterWake[0].shownAt === fake,
        `n=${afterWake.length} shownAt=${afterWake[0] && afterWake[0].shownAt}`);
      mark("snooze-no-recount", mem.attention().followUpCount === 2, `count=${mem.attention().followUpCount}`);
      assistant.act(c2.id, "dismiss");
      mark("dismiss-syncs-thread", threadOf(b.thread.id).status === "dismissed", threadOf(b.thread.id).status);

      // ---- 4) 每日上限 2 次：第 3 件到点被压住；次日恢复；24h 宽限不补发 ----
      resetAttention();
      tickAt(day2 + 60 * 60000);
      const c = mem.addThread({ text: "明天的会议", followUpAt: fake + 60000 });
      const d = mem.addThread({ text: "另一个后续", followUpAt: fake + 120000 });
      mark("thread-cd-add", c.ok && d.ok);
      tickAt(fake + 70000);
      const cShown = cardsOf(c.thread.id)[0];
      mark("daily-first-shown", !!cShown && !!cShown.shownAt && mem.attention().followUpCount === 1);
      tickAt(fake + 31 * 60000);
      mark("daily-second-shown", !!cardsOf(d.thread.id)[0] && mem.attention().followUpCount === 2, `count=${mem.attention().followUpCount}`);
      resetAttention();
      mem._state().attention.followUpCount = 2;
      mem._state().attention.followUpDay = "2026-12-21";
      mem._state().attention.lastFollowUpAt = fake - 40 * 60000;
      const e = mem.addThread({ text: "第三件", followUpAt: fake + 60000 });
      tickAt(fake + 61000);
      mark("daily-cap-holds", cardsOf(e.thread.id).length === 0, "held");
      // 次日：日上限清零、gap 已过 → 第三件能问
      tickAt(Date.parse("2026-12-22T10:00:00+08:00"));
      mark("next-day-resumes", !!cardsOf(e.thread.id)[0] && !!cardsOf(e.thread.id)[0].shownAt, "day3 shown");
      // 从未展示、超过 24h 宽限 → expired，不集中补发
      const g = mem.addThread({ text: "过期不补", followUpAt: fake + 3600000 });
      tickAt(Date.parse("2026-12-23T12:00:00+08:00"));
      mark("grace-expires-unshown", threadOf(g.thread.id).status === "expired" && cardsOf(g.thread.id).length === 0,
        threadOf(g.thread.id).status);

      // ---- 5) 临时免打扰：quiet 期间不跟进；到期恢复；resume 立即恢复 ----
      resetAttention();
      tickAt(Date.parse("2026-12-24T10:00:00+08:00"));
      const quietUntil = fake + 2 * 3600000;
      const qs = mem.setQuiet(quietUntil);
      mark("quiet-set", qs.ok && qs.attention.quietUntil === quietUntil, `until=${qs.attention && qs.attention.quietUntil}`);
      const h = mem.addThread({ text: "安静期间的事", followUpAt: fake + 60000 });
      tickAt(fake + 61000);
      mark("quiet-holds", cardsOf(h.thread.id).length === 0, "held");
      tickAt(quietUntil + 1000);
      mark("quiet-expires-resumes", !!cardsOf(h.thread.id)[0] && !!cardsOf(h.thread.id)[0].shownAt, "resumed");
      const q2 = mem.setQuiet(fake + 3600000);
      mark("quiet-set-2", q2.ok);
      mem.clearQuiet();
      mark("quiet-resume-immediate", mem.attention().quietUntil === 0);

      // ---- 6) 对话中（chatBusy）不抢戏 ----
      resetAttention();
      const j = mem.addThread({ text: "对话中的事", followUpAt: fake + 60000 });
      const busy0 = assistant.ctx.chatBusy;
      assistant.ctx.chatBusy = () => true;
      tickAt(fake + 61000);
      mark("chat-busy-holds", cardsOf(j.thread.id).length === 0, "held");
      assistant.ctx.chatBusy = busy0 || (() => false);
      tickAt(fake + 61000);
      mark("chat-busy-clears", !!cardsOf(j.thread.id)[0] && !!cardsOf(j.thread.id)[0].shownAt, "shown");
      assistant.act(cardsOf(j.thread.id)[0].id, "dismiss");

      // ---- 7) 记忆关闭：停新候选 + 移除未终结 Thread 卡片（存储保留） ----
      resetAttention();
      const k = mem.addThread({ text: "关记忆前的事", followUpAt: fake + 60000 });
      tickAt(fake + 61000);
      mark("pre-off-shown", !!cardsOf(k.thread.id)[0]);
      const fe0 = assistant.featureEnabled;
      assistant.featureEnabled = () => false;
      tickAt(fake + 62000);
      mark("memory-off-removes-cards", cardsOf(k.thread.id).length === 0 && !!threadOf(k.thread.id),
        `cards=${cardsOf(k.thread.id).length} stored=${!!threadOf(k.thread.id)}`);
      assistant.featureEnabled = fe0;
      resetAttention();
      const k2 = mem.addThread({ text: "记忆重新开启后的事", followUpAt: fake + 63000 });
      tickAt(fake + 64000);
      mark("memory-on-resumes", !!cardsOf(k2.thread.id)[0] && !!cardsOf(k2.thread.id)[0].shownAt, "new candidate back");

      // ---- 8) 删除 / 清空：正文从卡片与 recall 消失（隐私扫描） ----
      resetAttention();
      const SECRET = "TOP_SECRET_HARNESS_7f3a";
      const secretThread = mem.addThread({ text: SECRET + " 的秘密事项", followUpAt: fake + 90000 });
      tickAt(fake + 91000);
      const secretCard = cardsOf(secretThread.thread.id)[0];
      mark("secret-shown", !!secretCard && String(secretCard.body).includes(SECRET), "card has text");
      mem.removeThread(secretThread.thread.id);
      mark("removed-card-gone", cardsOf(secretThread.thread.id).length === 0, "card removed");
      const { buildRecall } = require(path.join(process.env.PET_RUNTIME_ROOT, "companion", "recall.js"));
      const rc = buildRecall({ memory: mem.statePublic(), jobs: [], worklog: [], query: SECRET, now: fake });
      mark("removed-not-recalled", !JSON.stringify(rc).includes(SECRET), "recall clean");
      mark("removed-not-in-log", !JSON.stringify(assistant.worklog.list(200)).includes(SECRET), "worklog clean");
      mark("removed-not-in-telemetry", !JSON.stringify(telemetrySnapshot ? telemetrySnapshot() : {}).includes(SECRET), "telemetry clean");
      // ---- 9) 持久化：重新从磁盘读回的 Thread 状态一致（含 lastFollowUpAt） ----
      const { createMemory } = require(path.join(process.env.PET_RUNTIME_ROOT, "companion", "memory.js"));
      const reloaded = createMemory({ dir: path.dirname(mem.file), now: () => new Date(fake) });
      const persisted = reloaded.threads();
      mark("reload-persists-threads", Array.isArray(persisted) && persisted.some((t) => t.text === "安静期间的事" && t.lastFollowUpAt > 0),
        `n=${persisted.length}`);
      mark("reload-version-3", require(path.join(process.env.PET_RUNTIME_ROOT, "companion", "memory.js")).VERSION === 3);

      // ---- 10) 清空记忆：关联 Thread 卡片（含正文）一起消失 ----
      const before = assistant.debug().items.length;
      mem.clear();
      mark("clear-removes-thread-cards", assistant.debug().items.filter((x) => x.threadId).length === 0, `before=${before}`);

      assistant.now = realNow;
      assistant.settings.quietHours = saved.quietHours;
      assistant.settings.quiet = saved.quiet;
      assistant.settings.autoScene = saved.autoScene;
      assistant.sceneState = saved.sceneState;

      const required = [
        "route-chat", "route-act", "thread-add", "thread-time-rejected", "no-early-follow-up",
        "due-shows-card", "follow-up-recorded", "brief-attention", "done-syncs-thread", "done-idempotent",
        "no-repeat-after-done", "thread-b-add", "gap-holds", "follow-up-after-gap", "snooze-ok",
        "snooze-not-early", "snooze-wakes-same-card", "snooze-no-recount", "dismiss-syncs-thread",
        "thread-cd-add", "daily-first-shown", "daily-second-shown", "daily-cap-holds", "next-day-resumes",
        "grace-expires-unshown", "quiet-set", "quiet-holds", "quiet-expires-resumes", "quiet-set-2",
        "quiet-resume-immediate", "chat-busy-holds", "chat-busy-clears", "pre-off-shown",
        "memory-off-removes-cards", "memory-on-resumes", "secret-shown", "removed-card-gone",
        "removed-not-recalled", "removed-not-in-log", "removed-not-in-telemetry", "clear-removes-thread-cards",
        "reload-persists-threads", "reload-version-3"
      ];
      const failed = required.filter((k) => !checks[k]);
      log(`[gate] COMPANION-GATE ${failed.length ? "FAIL" : "PASS"} ${failed.length ? failed.join(",") : "all"}`);
      finishGate(failed.length ? 1 : 0);
    } catch (err) {
      log(`[gate] COMPANION-GATE FAIL ${err && err.message ? err.message : err}`);
      finishGate(1);
    }
  }, 1200);
}

module.exports = { runCompanionGate };
