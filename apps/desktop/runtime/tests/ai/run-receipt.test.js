"use strict";
// ai/run-receipt 单测：白名单、失败不冒充成功、真实参数/结果回执与时间格式化。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { RECEIPT_TOOLS, receiptFor, canReceipt } = require("../../src/ai/run-receipt.js");

const ok = (extra = {}) => ({ ok: true, ...extra });
const pad2 = (n) => String(n).padStart(2, "0");
const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const len = (s) => Array.from(s).length;

function assertReceipt(input, expected) {
  const got = receiptFor(input);
  assert.equal(got, expected);
  return got;
}

describe("run-receipt：白名单", () => {
  it("白名单是契约里的 8 个工具，且不含需要模型解释的工具", () => {
    const names = new Set(RECEIPT_TOOLS);
    assert.equal(names.size, 8);
    for (const t of ["pet_move", "pet_follow", "pet_wander", "pet_pose", "pet_interact", "bot_attention", "bot_thread", "reminder_create"]) {
      assert.equal(names.has(t), true, t);
    }
    for (const t of ["pet_say", "pet_query", "bot_remember", "workspace_read", "reminder_list", "todo_list", "note_list", "screen_capture", "open_url", "routine_create", "skill_create"]) {
      assert.equal(names.has(t), false, t);
    }
  });
});

describe("run-receipt：失败 / 非白名单 / 信息不足 → null", () => {
  it("isError → null（即便 details.ok 为 true）", () => {
    const args = { state: "cheer" };
    assert.equal(receiptFor({ tool: "pet_pose", args, details: ok(), isError: true }), null);
    assert.equal(receiptFor({ tool: "pet_move", args: {}, details: ok(), isError: true }), null);
    assert.equal(receiptFor({ tool: "bot_thread", args: { action: "complete" }, details: ok(), isError: true }), null);
  });

  it("details.ok === false → null（包括 true 以外的假值不走这条）", () => {
    assert.equal(receiptFor({ tool: "pet_move", args: {}, details: { ok: false } }), null);
    assert.equal(receiptFor({ tool: "bot_attention", args: { action: "resume" }, details: { ok: false } }), null);
    assert.equal(receiptFor({ tool: "pet_move", args: {}, details: { ok: false, code: "E_ARGS" } }), null);
  });

  it("非白名单工具即使成功也不给回执", () => {
    const detailCases = [
      ["workspace_read", { path: "a.txt" }, ok({ text: "hi" })],
      ["todo_list", {}, ok({ items: [] })],
      ["reminder_list", {}, ok({ events: [] })],
      ["note_list", {}, ok({ notes: [] })],
      ["pet_say", { text: "hi" }, ok()],
      ["pet_query", {}, ok({ state: "idle" })],
      ["screen_capture", {}, ok({ width: 100 })],
      ["open_url", { url: "https://example.com" }, ok()],
      ["bot_remember", { text: "x" }, ok({ pending: true, proposalId: "p1" })],
      ["unknown_tool", {}, ok()],
    ];
    for (const [tool, args, details] of detailCases) {
      assert.equal(receiptFor({ tool, args, details }), null, tool);
      assert.equal(canReceipt(tool, args, details), false, tool);
    }
  });

  it("details 缺失或不是对象 → null（结果信息不足）", () => {
    assert.equal(receiptFor({ tool: "pet_move", args: {}, details: null }), null);
    assert.equal(receiptFor({ tool: "pet_move", args: {} }), null);
    assert.equal(receiptFor({ tool: "pet_move", args: {}, details: "yes" }), null);
    assert.equal(receiptFor(null), null);
    assert.equal(receiptFor(), null);
  });

  it("canReceipt 忽略 isError（签名是 (tool, args, details)）", () => {
    assert.equal(canReceipt("pet_move", { x: 1, y: 2 }, ok()), true);
    assert.equal(canReceipt("pet_pose", {}, ok()), false);
    assert.equal(canReceipt("reminder_create", { text: "x" }, ok({ kind: "note" })), false);
    assert.equal(canReceipt("bot_thread", { action: "propose" }, ok({ pending: true, proposalId: "p1" })), false);
    assert.equal(canReceipt("pet_move", {}, { ok: false }), false);
  });
});

describe("run-receipt：宠物工具", () => {
  it("pet_move 固定回执", () => {
    assertReceipt({ tool: "pet_move", args: { x: 100, y: 200 }, details: ok() }, "好，往那边走了。");
  });

  it("pet_follow：on → 跟着你，off → 不跟啦", () => {
    assertReceipt({ tool: "pet_follow", args: { on: true, target: "cursor" }, details: ok() }, "好，跟着你。");
    assertReceipt({ tool: "pet_follow", args: { on: false }, details: ok() }, "好，不跟啦。");
    // 与 pets/drive.js 语义一致：只有 on===false 才算关闭，缺省 on 视为开启。
    assertReceipt({ tool: "pet_follow", args: { target: "cursor" }, details: ok() }, "好，跟着你。");
  });

  it("pet_wander：on → 自己逛逛，off → 先不乱走了", () => {
    assertReceipt({ tool: "pet_wander", args: { on: true }, details: ok() }, "好，自己逛逛。");
    assertReceipt({ tool: "pet_wander", args: { on: false }, details: ok() }, "好，先不乱走了。");
    assertReceipt({ tool: "pet_wander", args: { intensity: 0.5 }, details: ok() }, "好，自己逛逛。");
  });

  it("pet_pose 用真实 state；缺 state → null", () => {
    assertReceipt({ tool: "pet_pose", args: { state: "cheer" }, details: ok() }, "好，换成「cheer」了。");
    assertReceipt({ tool: "pet_pose", args: { state: "  idle  " }, details: ok() }, "好，换成「idle」了。");
    assert.equal(receiptFor({ tool: "pet_pose", args: {}, details: ok() }), null);
    assert.equal(receiptFor({ tool: "pet_pose", args: { state: "   " }, details: ok() }), null);
    assert.equal(receiptFor({ tool: "pet_pose", args: null, details: ok() }), null);
  });

  it("pet_pose 超长 state 截断后回执仍 ≤40 字", () => {
    const longState = "超长状态".repeat(10);
    const got = receiptFor({ tool: "pet_pose", args: { state: longState }, details: ok() });
    assert.ok(got);
    assert.ok(len(got) <= 40, `长度 ${len(got)}`);
    assert.match(got, /^好，换成「.*」了。$/);
  });

  it("pet_interact 读 enum：click / custom 各有短句，未知类型 → 通用「好呀。」", () => {
    const click = receiptFor({ tool: "pet_interact", args: { type: "click" }, details: ok() });
    const custom = receiptFor({ tool: "pet_interact", args: { type: "custom" }, details: ok() });
    assert.ok(click && custom);
    assert.notEqual(click, custom);
    assert.equal(receiptFor({ tool: "pet_interact", args: { type: "unknown" }, details: ok() }), "好呀。");
    assert.equal(receiptFor({ tool: "pet_interact", args: {}, details: ok() }), "好呀。");
  });
});

describe("run-receipt：bot_attention", () => {
  it("quiet 用 details.quietUntil 显示真实截止时间 HH:MM", () => {
    const until = new Date(2026, 11, 19, 15, 30, 0, 0).getTime();
    assertReceipt(
      { tool: "bot_attention", args: { action: "quiet" }, details: ok({ quietUntil: until }) },
      "好，到 15:30 之前不打扰你。"
    );
    const until2 = new Date(2026, 0, 2, 9, 5, 0, 0).getTime();
    assertReceipt(
      { tool: "bot_attention", args: { action: "quiet" }, details: ok({ quietUntil: until2 }) },
      "好，到 09:05 之前不打扰你。"
    );
  });

  it("quiet 的 quietUntil 缺失 / 0 / 非法 → null（不能声称已设好）", () => {
    assert.equal(receiptFor({ tool: "bot_attention", args: { action: "quiet" }, details: ok() }), null);
    assert.equal(receiptFor({ tool: "bot_attention", args: { action: "quiet" }, details: ok({ quietUntil: 0 }) }), null);
    assert.equal(receiptFor({ tool: "bot_attention", args: { action: "quiet" }, details: ok({ quietUntil: "not-a-time" }) }), null);
    assert.equal(receiptFor({ tool: "bot_attention", args: { action: "quiet" }, details: ok({ quietUntil: -1 }) }), null);
  });

  it("resume 固定回执；未知 action → null", () => {
    assertReceipt({ tool: "bot_attention", args: { action: "resume" }, details: ok({ quietUntil: 0 }) }, "好，我会继续关心你的。");
    assert.equal(receiptFor({ tool: "bot_attention", args: { action: "other" }, details: ok() }), null);
    assert.equal(receiptFor({ tool: "bot_attention", args: {}, details: ok() }), null);
  });
});

describe("run-receipt：bot_thread", () => {
  it("add 用 details.thread.followUpAt 显示真实日期时间", () => {
    const thread = { id: "t1", text: "汇报", followUpAt: "2026-12-20T15:00:00" };
    assertReceipt(
      { tool: "bot_thread", args: { action: "add", text: "汇报" }, details: ok({ thread }) },
      "记下了，12月20日 15:00 之后问问你。"
    );
    const zero = { id: "t2", text: "交稿", followUpAt: "2026-01-05T09:05:00" };
    assertReceipt(
      { tool: "bot_thread", args: { action: "add" }, details: ok({ thread: zero }) },
      "记下了，01月05日 09:05 之后问问你。"
    );
  });

  it("add 的时间可以是 ms 时间戳", () => {
    const at = new Date(2026, 11, 20, 15, 0, 0, 0).getTime();
    const thread = { id: "t1", text: "汇报", followUpAt: at };
    const got = receiptFor({ tool: "bot_thread", args: { action: "add" }, details: ok({ thread }) });
    assert.equal(got, `记下了，12月20日 ${hhmm(new Date(at))} 之后问问你。`);
  });

  it("add 缺 thread / followUpAt / 非法时间 → null", () => {
    assert.equal(receiptFor({ tool: "bot_thread", args: { action: "add" }, details: ok() }), null);
    assert.equal(receiptFor({ tool: "bot_thread", args: { action: "add" }, details: ok({ thread: { id: "t1" } }) }), null);
    assert.equal(receiptFor({ tool: "bot_thread", args: { action: "add" }, details: ok({ thread: { id: "t1", followUpAt: "明天" } }) }), null);
    assert.equal(receiptFor({ tool: "bot_thread", args: { action: "add" }, details: ok({ thread: null }) }), null);
  });

  it("complete / dismiss 固定回执，propose 必须交回模型解释 → null", () => {
    const thread = { id: "t1", text: "汇报" };
    assertReceipt({ tool: "bot_thread", args: { action: "complete", id: "t1" }, details: ok({ thread }) }, "好，这件事就翻篇了。");
    assertReceipt({ tool: "bot_thread", args: { action: "dismiss", id: "t1" }, details: ok({ thread }) }, "好，不再问了。");
    assert.equal(receiptFor({ tool: "bot_thread", args: { action: "propose" }, details: ok({ pending: true, proposalId: "p1" }) }), null);
    assert.equal(canReceipt("bot_thread", { action: "propose" }, ok({ pending: true, proposalId: "p1" })), false);
    assert.equal(receiptFor({ tool: "bot_thread", args: { action: "nope" }, details: ok() }), null);
    assert.equal(receiptFor({ tool: "bot_thread", args: {}, details: ok() }), null);
  });
});

describe("run-receipt：reminder_create", () => {
  it("details 顶层 at / iso / time 有真实时间 → 好，HH:MM 提醒你。", () => {
    assertReceipt({ tool: "reminder_create", args: { text: "开会" }, details: ok({ at: "2026-12-20T09:00:00" }) }, "好，09:00 提醒你。");
    assertReceipt({ tool: "reminder_create", args: { text: "开会" }, details: ok({ iso: "2026-12-20T21:30:00" }) }, "好，21:30 提醒你。");
    assertReceipt({ tool: "reminder_create", args: { text: "开会" }, details: ok({ time: "07:05" }) }, "好，07:05 提醒你。");
    const ms = new Date(2026, 11, 20, 18, 45, 0, 0).getTime();
    assertReceipt({ tool: "reminder_create", args: { text: "开会" }, details: ok({ at: ms }) }, "好，18:45 提醒你。");
  });

  it("bot/tools.js 的真实返回形状（event.at）也能回执", () => {
    const details = ok({ kind: "reminder", event: { id: "evt-1", title: "开会", at: "2026-12-20T09:00:00" }, pretty: "12-20 09:00" });
    assertReceipt({ tool: "reminder_create", args: { text: "明天九点提醒我开会" }, details }, "好，09:00 提醒你。");
  });

  it("没有真实提醒时间 → null（随手记 fallback / 空 event / 非法时间）", () => {
    assert.equal(receiptFor({ tool: "reminder_create", args: { text: "记一下" }, details: ok({ kind: "note", text: "记一下" }) }), null);
    assert.equal(receiptFor({ tool: "reminder_create", args: { text: "记一下" }, details: ok({ kind: "note", event: null }) }), null);
    assert.equal(receiptFor({ tool: "reminder_create", args: { text: "记一下" }, details: ok({ at: "" }) }), null);
    assert.equal(receiptFor({ tool: "reminder_create", args: { text: "记一下" }, details: ok({ at: "明天九点" }) }), null);
    assert.equal(receiptFor({ tool: "reminder_create", args: { text: "记一下" }, details: ok({ event: {} }) }), null);
  });

  it("at 无效但 iso 有效时继续找下一个可用时间", () => {
    const got = receiptFor({ tool: "reminder_create", args: { text: "开会" }, details: ok({ at: "", iso: "2026-12-20T09:00:00" }) });
    assert.equal(got, "好，09:00 提醒你。");
  });
});

describe("run-receipt：长度与形状", () => {
  it("所有成功回执 ≤40 字、非空、以句号结尾", () => {
    const inputs = [
      { tool: "pet_move", args: {}, details: ok() },
      { tool: "pet_follow", args: { on: true }, details: ok() },
      { tool: "pet_follow", args: { on: false }, details: ok() },
      { tool: "pet_wander", args: { on: true }, details: ok() },
      { tool: "pet_wander", args: { on: false }, details: ok() },
      { tool: "pet_pose", args: { state: "cheer" }, details: ok() },
      { tool: "pet_interact", args: { type: "click" }, details: ok() },
      { tool: "pet_interact", args: { type: "custom" }, details: ok() },
      { tool: "pet_interact", args: { type: "weird" }, details: ok() },
      { tool: "bot_attention", args: { action: "quiet" }, details: ok({ quietUntil: Date.now() + 3600000 }) },
      { tool: "bot_attention", args: { action: "resume" }, details: ok({ quietUntil: 0 }) },
      { tool: "bot_thread", args: { action: "add" }, details: ok({ thread: { followUpAt: "2026-12-20T15:00:00" } }) },
      { tool: "bot_thread", args: { action: "complete" }, details: ok({ thread: { id: "t1" } }) },
      { tool: "bot_thread", args: { action: "dismiss" }, details: ok({ thread: { id: "t1" } }) },
      { tool: "reminder_create", args: {}, details: ok({ at: "2026-12-20T09:00:00" }) },
    ];
    for (const input of inputs) {
      const got = receiptFor(input);
      assert.ok(got, input.tool);
      assert.ok(len(got) > 0 && len(got) <= 40, `${input.tool}: ${got} (${len(got)})`);
      assert.ok(got.endsWith("。"), got);
    }
  });

  it("回执不把用户原文/敏感参数拼进去（只带允许的时间/状态）", () => {
    const got = receiptFor({ tool: "bot_thread", args: { action: "add", text: "SECRET-正文" }, details: ok({ thread: { followUpAt: "2026-12-20T15:00:00", text: "SECRET-正文" } }) });
    assert.ok(got);
    assert.ok(!got.includes("SECRET"));
  });
});
