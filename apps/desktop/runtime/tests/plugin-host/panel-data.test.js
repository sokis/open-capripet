"use strict";
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  PANEL_LIMITS,
  PANEL_ERROR_TEXT,
  panelErrorText,
  panelFailure,
  cleanText,
  clipText,
  isPlainObject,
  jsonBytes,
  declaredCommandIds,
  validatePanelValues,
  normalizeListResult,
  normalizeCommandResult,
  normalizeActionPayload,
} = require("../../src/plugin-host/panel-data.js");

describe("面板表单值校验 validatePanelValues", () => {
  const fields = [
    { key: "title", label: "标题", type: "text", required: true, maxLength: 60, default: "默认标题" },
    { key: "note", label: "备注", type: "text", default: "hello" },
    { key: "dueMin", label: "时长", type: "number", min: 1, max: 1440, step: 1, default: 25 },
    { key: "ratio", label: "比例", type: "number", min: 0, max: 1, default: 0.5 },
    { key: "mode", label: "模式", type: "select", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], default: "a" },
    { key: "cheer", label: "提示音", type: "boolean", default: true },
    { key: "quiet", label: "静音", type: "boolean" },
    { key: "opt", label: "可选数", type: "number", min: 0, max: 10 },
  ];

  it("缺省用 manifest 默认值；未知键忽略；可选 number 无默认时省略", () => {
    const r = validatePanelValues(fields, {});
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.values, {
      title: "默认标题",
      note: "hello",
      dueMin: 25,
      ratio: 0.5,
      mode: "a",
      cheer: true,
      quiet: false,
    });
    assert.equal(Object.hasOwn(r.values, "opt"), false, "可选 number 无默认值应省略");

    const withUnknown = validatePanelValues(fields, { title: "A", nope: "x", __proto__x: 1 });
    assert.equal(withUnknown.ok, true);
    assert.equal(Object.hasOwn(withUnknown.values, "nope"), false, "未知键忽略");
    assert.equal(Object.hasOwn(withUnknown.values, "title"), true);
  });

  it("text：trim；required 空串报错；非 string 报错；超 maxLength 报错且不截断", () => {
    assert.equal(validatePanelValues(fields, { title: "  写周报  " }).values.title, "写周报");

    const empty = validatePanelValues(fields, { title: "   " });
    assert.equal(empty.ok, false);
    assert.equal(empty.field, "title");
    assert.match(empty.error, /^「标题」/);

    const nonString = validatePanelValues(fields, { title: 123 });
    assert.equal(nonString.ok, false);
    assert.equal(nonString.field, "title");

    const tooLong = validatePanelValues(fields, { title: "x".repeat(61) });
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.field, "title");
    assert.match(tooLong.error, /60/);
    // 不静默截断：边界值本身合法。
    const atLimit = validatePanelValues(fields, { title: "x".repeat(60) });
    assert.equal(atLimit.ok, true);
    assert.equal(atLimit.values.title.length, 60);
  });

  it("text：maxLength 缺省 80（仅允许 1–200 的合法值）", () => {
    const plain = [{ key: "note", label: "备注", type: "text" }];
    assert.equal(validatePanelValues(plain, { note: "x".repeat(80) }).ok, true);
    const over = validatePanelValues(plain, { note: "x".repeat(81) });
    assert.equal(over.ok, false);
    assert.match(over.error, /80/);
    assert.equal(over.field, "note");

    const weird = [{ key: "note", label: "备注", type: "text", maxLength: 999 }];
    const r = validatePanelValues(weird, { note: "x".repeat(81) });
    assert.equal(r.ok, false, "非法 maxLength 回退缺省 80");
  });

  it("number：缺省/空串用 default；数字字符串可转；边界/类型报错；required 无值报错", () => {
    // 空串 → default
    assert.equal(validatePanelValues(fields, { title: "T", dueMin: "" }).values.dueMin, 25);
    assert.equal(validatePanelValues(fields, { title: "T", dueMin: null }).values.dueMin, 25);
    // 数字字符串 → number
    const asString = validatePanelValues(fields, { title: "T", dueMin: "45" });
    assert.equal(asString.ok, true);
    assert.equal(asString.values.dueMin, 45);
    // 非整数也可（step 不参与宿主机校验）
    assert.equal(validatePanelValues(fields, { title: "T", ratio: "0.25" }).values.ratio, 0.25);

    const low = validatePanelValues(fields, { title: "T", dueMin: 0 });
    assert.equal(low.ok, false);
    assert.equal(low.field, "dueMin");
    assert.match(low.error, /^「时长」/);
    assert.match(low.error, /1/);

    const high = validatePanelValues(fields, { title: "T", dueMin: 1441 });
    assert.equal(high.ok, false);
    assert.equal(high.field, "dueMin");

    // 边界值合法
    assert.equal(validatePanelValues(fields, { title: "T", dueMin: 1 }).values.dueMin, 1);
    assert.equal(validatePanelValues(fields, { title: "T", dueMin: 1440 }).values.dueMin, 1440);
    assert.equal(validatePanelValues(fields, { title: "T", ratio: 0 }).values.ratio, 0);
    assert.equal(validatePanelValues(fields, { title: "T", ratio: 1 }).values.ratio, 1);

    for (const bad of ["abc", "1abc", true, {}, Infinity, NaN]) {
      const r = validatePanelValues(fields, { title: "T", dueMin: bad });
      assert.equal(r.ok, false, `dueMin=${String(bad)} 应被拒`);
      assert.equal(r.field, "dueMin");
    }

    // 可选 number：空串/缺省 → 省略；非法字符串仍报错。
    const optional = validatePanelValues(fields, { title: "T", opt: "" });
    assert.equal(optional.ok, true);
    assert.equal(Object.hasOwn(optional.values, "opt"), false);
    const optionalBad = validatePanelValues(fields, { title: "T", opt: "abc" });
    assert.equal(optionalBad.ok, false);
    assert.equal(optionalBad.field, "opt");
  });

  it("number：required 且无 default 时无值报错；默认值参与 min/max 检查", () => {
    const requiredField = [{ key: "count", label: "数量", type: "number", required: true, min: 1, max: 5 }];
    const missing = validatePanelValues(requiredField, {});
    assert.equal(missing.ok, false);
    assert.equal(missing.field, "count");
    assert.match(missing.error, /^「数量」/);

    assert.equal(validatePanelValues(requiredField, { count: "" }).ok, false);
    assert.equal(validatePanelValues(requiredField, { count: "3.5" }).values.count, 3.5);
    assert.equal(validatePanelValues(requiredField, { count: 1 }).ok, true);
    assert.equal(validatePanelValues(requiredField, { count: 6 }).ok, false);
    assert.equal(validatePanelValues(requiredField, { count: 0 }).ok, false);

    const badDefault = [{ key: "n", label: "数", type: "number", default: 9, min: 1, max: 5 }];
    assert.equal(validatePanelValues(badDefault, {}).ok, false, "越界默认值不能放行");
  });

  it("select：缺省用 default；必须是 options 中 string，否则报错", () => {
    assert.equal(validatePanelValues(fields, { title: "T" }).values.mode, "a");
    assert.equal(validatePanelValues(fields, { title: "T", mode: "b" }).values.mode, "b");
    for (const bad of ["c", "", 1, null, true, ["a"]]) {
      const r = validatePanelValues(fields, { title: "T", mode: bad });
      assert.equal(r.ok, false, `mode=${String(bad)} 应被拒`);
      assert.equal(r.field, "mode");
      assert.match(r.error, /^「模式」/);
    }
  });

  it("boolean：缺省用 default（无则 false）；必须是 boolean", () => {
    const defaults = validatePanelValues(fields, { title: "T" });
    assert.equal(defaults.values.cheer, true);
    assert.equal(defaults.values.quiet, false);

    const chosen = validatePanelValues(fields, { title: "T", cheer: false, quiet: true });
    assert.equal(chosen.values.cheer, false);
    assert.equal(chosen.values.quiet, true);

    for (const bad of ["true", "false", 1, 0, null, {}]) {
      const r = validatePanelValues(fields, { title: "T", cheer: bad });
      assert.equal(r.ok, false, `cheer=${String(bad)} 应被拒`);
      assert.equal(r.field, "cheer");
      assert.match(r.error, /^「提示音」/);
    }
  });

  it("raw 不是普通对象直接拒绝（无 field）", () => {
    for (const raw of [null, undefined, [], "x", 42, new Date()]) {
      const r = validatePanelValues(fields, raw);
      assert.equal(r.ok, false);
      assert.equal(r.field, undefined);
      assert.equal(typeof r.error, "string");
      assert.ok(r.error.length > 0);
    }
  });

  it("只返回已声明字段，且不修改输入对象", () => {
    const raw = { title: " A ", extra: 1 };
    const snapshot = JSON.stringify(raw);
    const r = validatePanelValues(fields, raw);
    assert.equal(r.ok, true);
    assert.deepEqual(Object.keys(r.values).sort(), ["cheer", "dueMin", "mode", "note", "quiet", "ratio", "title"].sort());
    assert.equal(JSON.stringify(raw), snapshot);
  });
});

describe("面板 list 结果归一化 normalizeListResult", () => {
  const commands = ["startFocus", "finishFocus", "completeFocusTask"];
  const baseItem = (extra = {}) => ({ id: "t-1", title: "写周报", meta: "还剩 25 分钟", badge: "进行中", ...extra });

  it("插件返回 ok:false → E_PANEL_FAILED，error 优先 / message 次之 / 默认文案；清洗 ≤200", () => {
    assert.deepEqual(
      normalizeListResult({ ok: false, error: "  出错了\u0007  " }, commands),
      { ok: false, error: "出错了", code: "E_PANEL_FAILED" },
    );
    assert.deepEqual(
      normalizeListResult({ ok: false, message: "message 兜底" }, commands),
      { ok: false, error: "message 兜底", code: "E_PANEL_FAILED" },
    );
    assert.deepEqual(
      normalizeListResult({ ok: false }, commands),
      { ok: false, error: "插件返回失败", code: "E_PANEL_FAILED" },
    );
    const long = normalizeListResult({ ok: false, error: "<b>" + "x".repeat(400) + "</b>" }, commands);
    assert.equal(long.ok, false);
    assert.equal(long.error.length, 200, "失败文案 ≤200");
    assert.match(long.error, /^<b>x+/, "HTML 当纯文本，不解析");
  });

  it("格式非法 → E_PANEL_DATA（非对象 / items 非数组 / ok:false 且缺 items）", () => {
    for (const bad of [null, undefined, "x", 1, [], { ok: true }, { items: "nope" }, { items: null }, { data: [] }]) {
      const r = normalizeListResult(bad, commands);
      assert.equal(r.ok, false, `${JSON.stringify(bad)} 应判非法`);
      assert.equal(r.code, "E_PANEL_DATA");
      assert.equal(r.error, "插件返回的数据格式不正确");
    }
  });

  it("正常结果：summary/empty 清洗；item 字段与空项过滤；未知字段丢弃", () => {
    const r = normalizeListResult({
      ok: true,
      summary: " 正在专注「写周报」\t· 还剩 25 分钟 ",
      empty: "还没有内容",
      secret: "不应下发",
      items: [
        null,
        "str",
        42,
        { id: "no-title", title: "   " },
        { title: 123 },
        baseItem({ extra: "drop-me", title: "  写周报  " }),
      ],
    }, commands);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.panel.summary, "正在专注「写周报」 · 还剩 25 分钟");
    assert.deepEqual(r.panel.empty, "还没有内容");
    assert.equal(r.panel.items.length, 1);
    assert.deepEqual(r.panel.items[0], {
      id: "t-1", title: "写周报", meta: "还剩 25 分钟", badge: "进行中", actions: [],
    });
    assert.equal(Object.hasOwn(r.panel, "secret"), false);
    assert.equal(Object.hasOwn(r.panel.items[0], "extra"), false);
  });

  it("HTML 当纯文本：不剥离、不解析、不改变标签文本", () => {
    const html = "<img src=x onerror=alert(1)>";
    const r = normalizeListResult({
      ok: true,
      summary: html,
      empty: "<script>alert(2)</script>",
      items: [{ id: "<b>", title: html, meta: "<i>meta</i>", badge: "<u>b</u>" }],
    }, commands);
    assert.equal(r.ok, true);
    assert.equal(r.panel.summary, html);
    assert.equal(r.panel.empty, "<script>alert(2)</script>");
    assert.equal(r.panel.items[0].title, html);
    assert.equal(r.panel.items[0].meta, "<i>meta</i>");
    assert.equal(r.panel.items[0].badge, "<u>b</u>");
    assert.equal(r.panel.items[0].id, "<b>");
  });

  it("文本超限按上限截断；控制字符去除、空白压缩", () => {
    const r = normalizeListResult({
      ok: true,
      summary: "s".repeat(250),
      empty: "e".repeat(150),
      items: [{
        id: "i".repeat(80),
        title: "t".repeat(150),
        meta: "m".repeat(300),
        badge: "b".repeat(40),
      }],
    }, commands);
    assert.equal(r.panel.summary.length, PANEL_LIMITS.summary);
    assert.equal(r.panel.empty.length, PANEL_LIMITS.empty);
    assert.equal(r.panel.items[0].id.length, PANEL_LIMITS.id);
    assert.equal(r.panel.items[0].title.length, PANEL_LIMITS.title);
    assert.equal(r.panel.items[0].meta.length, PANEL_LIMITS.meta);
    assert.equal(r.panel.items[0].badge.length, PANEL_LIMITS.badge);

    const cleaned = normalizeListResult({
      ok: true,
      summary: "a\u0000b\u0007c   d\n\ne",
      items: [{ id: "  x  ", title: "t\u0001", meta: "\t m \n", badge: "  b  " }],
    }, commands);
    assert.equal(cleaned.panel.summary, "abc d e");
    assert.equal(cleaned.panel.items[0].title, "t");
    assert.equal(cleaned.panel.items[0].meta, "m");
    assert.equal(cleaned.panel.items[0].badge, "b");
    assert.equal(cleaned.panel.items[0].id, "x");
  });

  it("items 最多 20 条（先过滤非法项再取满 20）", () => {
    const items = [];
    for (let i = 0; i < 25; i++) items.push({ id: `i${i}`, title: `标题${i}` });
    const r = normalizeListResult({ ok: true, items }, commands);
    assert.equal(r.panel.items.length, 20);
    assert.equal(r.panel.items[0].id, "i0");
    assert.equal(r.panel.items[19].id, "i19");

    const mixed = [null, { title: "" }, ...Array.from({ length: 24 }, (_, i) => ({ id: `k${i}`, title: `T${i}` }))];
    const r2 = normalizeListResult({ ok: true, items: mixed }, commands);
    assert.equal(r2.panel.items.length, 20);
    assert.equal(r2.panel.items[0].id, "k0");
  });

  it("action：合法项字段齐全；id 缺省用命令名；payload 缺省 {}；danger 缺省 false", () => {
    const r = normalizeListResult({
      ok: true,
      items: [baseItem({
        actions: [{
          label: "开始", command: "startFocus", payload: { taskId: "t-1" },
        }],
      })],
    }, commands);
    assert.deepEqual(r.panel.items[0].actions, [{
      id: "startFocus",
      label: "开始",
      command: "startFocus",
      payload: { taskId: "t-1" },
      confirm: "",
      danger: false,
    }]);
  });

  it("action：未声明 / 缺失 command 丢弃；条目保留；其余合法 action 不受影响", () => {
    const r = normalizeListResult({
      ok: true,
      items: [baseItem({
        actions: [
          { id: "evil", label: "越权", command: "undeclaredCommand", payload: {} },
          { label: "空命令", command: "" },
          { label: "非命令", command: 7 },
          { id: "finish", label: "结束", command: "finishFocus", confirm: "结束当前专注？", danger: true },
          null,
          "x",
        ],
      })],
    }, commands);
    assert.equal(r.panel.items.length, 1, "非法 action 不应丢掉整条 item");
    assert.equal(r.panel.items[0].actions.length, 1);
    assert.equal(r.panel.items[0].actions[0].id, "finish");
    assert.equal(r.panel.items[0].actions[0].command, "finishFocus");
    assert.equal(r.panel.items[0].actions[0].confirm, "结束当前专注？");
    assert.equal(r.panel.items[0].actions[0].danger, true);
  });

  it("action：payload 非普通对象 / JSON 超 2048 字节 → 丢弃；边界 2048 字节保留", () => {
    const okPayload = { blob: "x".repeat(2037) };
    assert.equal(jsonBytes(okPayload), 2048, "测试夹具应刚好 2048 字节");
    const overPayload = { blob: "x".repeat(2038) };
    assert.equal(jsonBytes(overPayload), 2049);

    const r = normalizeListResult({
      ok: true,
      items: [baseItem({
        actions: [
          { label: "数组", command: "startFocus", payload: [1, 2] },
          { label: "字符串", command: "startFocus", payload: "x" },
          { label: "数字", command: "startFocus", payload: 1 },
          { label: "null", command: "startFocus", payload: null },
          { label: "过大", command: "startFocus", payload: overPayload },
          { label: "刚好", command: "finishFocus", payload: okPayload },
          { label: "缺省", command: "completeFocusTask" },
        ],
      })],
    }, commands);
    const ids = r.panel.items[0].actions.map((a) => a.label);
    assert.deepEqual(ids, ["刚好", "缺省"]);
    assert.deepEqual(r.panel.items[0].actions[0].payload, okPayload);
    assert.deepEqual(r.panel.items[0].actions[1].payload, {});
  });

  it("action：最多保留 3 个；label 空/非字符串丢弃；label/id/confirm 超长截断；danger 仅接受 true", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ label: `动作${i}`, command: "startFocus" }));
    const r = normalizeListResult({
      ok: true,
      items: [baseItem({
        actions: [
          { label: "   ", command: "startFocus" },
          { label: 123, command: "startFocus" },
          ...many,
          { label: "x".repeat(30), command: "startFocus", id: "i".repeat(50), confirm: "c".repeat(90), danger: "yes" },
        ],
      })],
    }, commands);
    assert.equal(r.panel.items[0].actions.length, 3, "actions 上限 3");
    assert.deepEqual(r.panel.items[0].actions.map((a) => a.label), ["动作0", "动作1", "动作2"]);

    const bounded = normalizeListResult({
      ok: true,
      items: [baseItem({
        actions: [{
          label: "l".repeat(40), id: "i".repeat(50), command: "startFocus",
          confirm: "c".repeat(90), danger: "yes",
        }],
      })],
    }, commands);
    const a = bounded.panel.items[0].actions[0];
    assert.equal(a.label.length, PANEL_LIMITS.actionLabel);
    assert.equal(a.id.length, PANEL_LIMITS.actionId);
    assert.equal(a.confirm.length, PANEL_LIMITS.confirm);
    assert.equal(a.danger, false, "非 boolean true 的 danger 视为 false");
    assert.equal(a.id.startsWith("i"), true);
  });

  it("action：payload 按原样透传（不做深拷贝改写）；commandIds 也接受 Set", () => {
    const payload = { taskId: "t-1", nested: { n: 1 } };
    const r = normalizeListResult({
      ok: true,
      items: [baseItem({ actions: [{ label: "完成", command: "completeFocusTask", payload }] })],
    }, new Set(commands));
    assert.equal(r.panel.items[0].actions.length, 1);
    assert.deepEqual(r.panel.items[0].actions[0].payload, payload);

    const empty = normalizeListResult({ ok: true, items: [baseItem()] }, []);
    assert.deepEqual(empty.panel, { summary: "", empty: "", items: [baseItem()].map((it) => ({
      id: it.id, title: it.title, meta: it.meta, badge: it.badge, actions: [],
    })) });
  });
});

describe("面板命令结果归一化 normalizeCommandResult", () => {
  it("成功：message 清洗 ≤200；缺省/非对象 → 已完成", () => {
    assert.deepEqual(normalizeCommandResult({ ok: true, message: " 已创建「写周报」 " }), { ok: true, message: "已创建「写周报」" });
    assert.deepEqual(normalizeCommandResult({ ok: true, message: "x".repeat(300) }), { ok: true, message: "x".repeat(200) });
    assert.deepEqual(normalizeCommandResult({ ok: true, message: "a\u0007b\n c" }), { ok: true, message: "ab c" });
    assert.deepEqual(normalizeCommandResult({ ok: true }), { ok: true, message: "已完成" });
    assert.deepEqual(normalizeCommandResult({}), { ok: true, message: "已完成" });
    assert.deepEqual(normalizeCommandResult(null), { ok: true, message: "已完成" });
    assert.deepEqual(normalizeCommandResult("raw"), { ok: true, message: "已完成" });
    assert.deepEqual(normalizeCommandResult({ message: "   " }), { ok: true, message: "已完成" });
  });

  it("失败：ok:false → E_PANEL_FAILED；error 优先 / message 次之 / 默认；HTML 当文本；≤200", () => {
    assert.deepEqual(
      normalizeCommandResult({ ok: false, error: "当前没有进行中的专注" }),
      { ok: false, error: "当前没有进行中的专注", code: "E_PANEL_FAILED" },
    );
    assert.deepEqual(
      normalizeCommandResult({ ok: false, message: "插件侧消息" }),
      { ok: false, error: "插件侧消息", code: "E_PANEL_FAILED" },
    );
    assert.deepEqual(
      normalizeCommandResult({ ok: false }),
      { ok: false, error: "插件返回失败", code: "E_PANEL_FAILED" },
    );
    const html = normalizeCommandResult({ ok: false, error: "<script>alert(1)</script>" });
    assert.equal(html.ok, false);
    assert.equal(html.error, "<script>alert(1)</script>");
    const long = normalizeCommandResult({ ok: false, error: "e".repeat(500) });
    assert.equal(long.error.length, 200);
  });
});

describe("面板 action payload 校验与错误文案", () => {
  it("normalizeActionPayload：缺省 {}；普通对象且 ≤2048 字节；否则 E_PAYLOAD_LIMIT", () => {
    assert.deepEqual(normalizeActionPayload(undefined), { ok: true, payload: {} });
    assert.deepEqual(normalizeActionPayload({}), { ok: true, payload: {} });
    assert.deepEqual(normalizeActionPayload({ taskId: "t-1" }), { ok: true, payload: { taskId: "t-1" } });

    const exact = { blob: "x".repeat(2037) };
    assert.equal(jsonBytes(exact), 2048);
    assert.equal(normalizeActionPayload(exact).ok, true);
    assert.equal(normalizeActionPayload({ blob: "x".repeat(2038) }).ok, false);

    for (const bad of [null, [], "x", 1, true, new Date()]) {
      const r = normalizeActionPayload(bad);
      assert.equal(r.ok, false, `payload=${String(bad)} 应被拒`);
      assert.equal(r.code, "E_PAYLOAD_LIMIT");
      assert.equal(typeof r.error, "string");
    }
  });

  it("panelErrorText 覆盖全部契约错误码；未知码有兜底", () => {
    const codes = [
      "E_PLUGIN_NOT_FOUND", "E_PLUGIN_DISABLED", "E_PANEL_UNKNOWN", "E_COMMAND_UNKNOWN",
      "E_COMMAND_FAILED", "E_PAYLOAD_LIMIT", "E_RESULT_LIMIT", "E_PANEL_INPUT",
      "E_PANEL_FAILED", "E_PANEL_DATA",
    ];
    for (const code of codes) {
      assert.equal(typeof PANEL_ERROR_TEXT[code], "string", `${code} 应有文案`);
      assert.ok(panelErrorText(code).length > 0, `${code} 文案不能为空`);
    }
    assert.ok(panelErrorText("E_SOMETHING_ELSE").length > 0);
    assert.equal(panelErrorText("E_PANEL_FAILED"), "插件返回失败");
  });

  it("panelFailure 统一回包：error 可覆盖、field 可选、code 保留", () => {
    assert.deepEqual(panelFailure("E_PANEL_DATA"), {
      ok: false, error: "插件返回的数据格式不正确", code: "E_PANEL_DATA",
    });
    assert.deepEqual(panelFailure("E_PANEL_INPUT", { error: "「标题」不能为空", field: "title" }), {
      ok: false, error: "「标题」不能为空", code: "E_PANEL_INPUT", field: "title",
    });
    assert.equal(Object.hasOwn(panelFailure("E_PANEL_INPUT", { field: "" }), "field"), false);
  });
});

describe("文本与命令工具", () => {
  it("cleanText/clipText：控制字符删除、空白压缩、HTML 原样、按码点截断", () => {
    assert.equal(cleanText("  a\u0000b\t c\n\n d\u007f  "), "ab c d");
    assert.equal(cleanText("<b>hi</b>"), "<b>hi</b>");
    assert.equal(cleanText(123), "");
    assert.equal(clipText("abcdef", 3), "abc");
    assert.equal(clipText("  abc  ", 10), "abc");
    assert.equal(clipText("😀😀😀", 2), "😀", "不劈开代理对");
    assert.ok(clipText("😀😀😀", 2).length <= 2);
    // max 落在代理对中间：应停在上一个完整码点，而不是留半个代理（长度 120 但 isWellFormed=false）。
    assert.equal(clipText("a".repeat(119) + "😀" + "b".repeat(10), 120), "a".repeat(119));
    assert.equal(clipText("a".repeat(118) + "😀" + "b", 120), "a".repeat(118) + "😀");
    assert.equal(clipText("abc", 0), "");
    assert.equal(clipText("abc", undefined), "");
  });

  it("isPlainObject / jsonBytes / declaredCommandIds", () => {
    assert.equal(isPlainObject({}), true);
    assert.equal(isPlainObject(Object.create(null)), true);
    assert.equal(isPlainObject([]), false);
    assert.equal(isPlainObject(null), false);
    assert.equal(isPlainObject(new Date()), false);
    assert.equal(jsonBytes({ a: 1 }), 7);
    assert.equal(jsonBytes(undefined), null);
    const loop = {};
    loop.self = loop;
    assert.equal(jsonBytes(loop), null);

    assert.deepEqual(declaredCommandIds({
      commands: [{ id: "a" }, { id: "a" }, null, { id: 1 }, { id: "b" }],
    }), ["a", "b"]);
    assert.deepEqual(declaredCommandIds({}), []);
    assert.deepEqual(declaredCommandIds(null), []);
  });
});
