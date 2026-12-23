"use strict";
// W3 M5.3 宿主订阅 + 事件 ACL 收窄：真实 PluginManager + 临时 dev 夹具（走 QuickJS 内核 ACL）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PluginManager } = require("../../src/plugin-host/manager.js");

const COMMANDS = [{ id: "emit", label: "发事件" }];

function makeManager(base, logs = []) {
  return new PluginManager({
    root: path.join(base, "plugins"), devInbox: false,
    log: (m) => logs.push(m), toast: () => {}, bubble: () => {}, rebuildTray: () => {},
  });
}

function writeEventsPlugin(base, id, main, permissions = ["kernel.events", "plugin.storage"]) {
  const dir = path.join(base, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    kind: "plugin", id, name: id, version: "1.0.0", apiVersion: 1, main: "main.js",
    capabilities: permissions, permissions,
    contributions: { commands: COMMANDS },
  }));
  fs.writeFileSync(path.join(dir, "main.js"), main);
  return dir;
}

/** 夹具：真沙箱里用 ctx.events.emit / ctx.events.on / ctx.storage；命令只做「把宿主给的 topic/payload 交给 ctx.events.emit」。 */
function emitMain(id, extra = "") {
  return `
    ctx.commands.on("emit", function (raw) {
      var p = JSON.parse(raw);
      ctx.events.emit(p.topic, p.payload);
      return { ok: true };
    });
    ctx.events.on("plugin.${id}.ping", function (raw) { ctx.storage.set("ping_seen", raw); });
    ${extra}
  `;
}

describe("M5.3 宿主订阅（manager.hostSubscribe/broadcast）", () => {
  it("真实 dev 插件 emit：来源/回调形状/eventLog；host 2 参旧行为；取消与幂等；插件主题旧订阅保留", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-host-events-"));
    const logs = [];
    const mgr = makeManager(base, logs);
    try {
      const id = "w3-events-demo";
      const dir = writeEventsPlugin(base, id, emitMain(id, `
        ctx.events.on("plugin.host.note", function (raw) { ctx.storage.set("note_seen", raw); });
        ctx.events.on("plugin.host.chat.clear", function () { ctx.storage.set("chat_leak", "1"); });
        ctx.events.on("plugin.host.chat", function () { ctx.storage.set("chat_leak", "1"); });
      `));
      const loaded = await mgr.loadDev(dir);
      assert.equal(loaded.ok, true, loaded.error);

      const got = [];
      const handler = (ev) => got.push(ev);
      const offPing = mgr.hostSubscribe(`plugin.${id}.ping`, handler, { label: "ping-watcher" });
      mgr.hostSubscribe("plugin.command.done", handler);
      mgr.hostSubscribe("plugin.other.ping", handler);
      assert.deepEqual(mgr.hostSubscriptions(), [
        { topic: "plugin.command.done", count: 1 },
        { topic: "plugin.other.ping", count: 1 },
        { topic: `plugin.${id}.ping`, count: 1 },
      ]);
      // hostSubscriptions 只暴露 topic/count；内部 label 截断 40。
      assert.equal(JSON.stringify(mgr.hostSubscriptions()).includes("ping-watcher"), false);
      assert.equal([...mgr.hostSubs.get(`plugin.${id}.ping`)][0].label, "ping-watcher");
      assert.equal(mgr.eventSubs.size > 0, true, "插件 ctx.events.on 仍登记到 eventSubs");

      // 1) 插件 emit 自己的命名空间 → 宿主订阅收到 {topic, source, at, payload}，插件旧订阅仍工作。
      assert.equal(mgr.callCommand(id, "emit", { topic: `plugin.${id}.ping`, payload: { n: 1 } }).ok, true);
      assert.equal(got.length, 1);
      assert.equal(got[0].topic, `plugin.${id}.ping`);
      assert.equal(got[0].source, id);
      assert.equal(typeof got[0].at, "number");
      assert.deepEqual(got[0].payload, { n: 1 });
      assert.equal(got[0].source, id, "来源必须来自 host-api 的 {from:id}，不是 host");
      assert.deepEqual(JSON.parse(mgr.loadStorage(id).get("ping_seen")), { n: 1 });
      assert.equal(mgr.eventLog.length, 1);
      assert.deepEqual(mgr.eventLog[0], {
        topic: `plugin.${id}.ping`, source: id, at: got[0].at,
        bytes: Buffer.byteLength(JSON.stringify({ n: 1 })),
      });

      // 2) 公共完成事件 plugin.command.done 允许第三方发，宿主订阅同样收到来源。
      assert.equal(mgr.callCommand(id, "emit", { topic: "plugin.command.done", payload: { ok: true, command: "ping" } }).ok, true);
      assert.equal(got.length, 2);
      assert.equal(got[1].topic, "plugin.command.done");
      assert.equal(got[1].source, id);
      assert.deepEqual(got[1].payload, { ok: true, command: "ping" });

      // 3) 第三方 emit 外部命名空间 / 宿主主题：内核 ACL 静默拒绝 → 宿主订阅与 eventLog 都不增加。
      assert.equal(mgr.callCommand(id, "emit", { topic: "plugin.other.ping", payload: { n: 9 } }).ok, true);
      assert.equal(mgr.callCommand(id, "emit", { topic: "plugin.host.chat", payload: { n: 9 } }).ok, true);
      assert.equal(got.length, 2);
      assert.equal(mgr.eventLog.length, 2);
      assert.equal(mgr.loadStorage(id).get("chat_leak"), undefined);

      // 4) 宿主 2 参 broadcast：旧行为不变 —— 只命中插件订阅，不命中宿主订阅、不写 eventLog，返回值=插件成功数。
      const legacy = mgr.broadcast(`plugin.${id}.ping`, { n: 2 });
      assert.equal(legacy, 1);
      assert.equal(got.length, 2);
      assert.deepEqual(JSON.parse(mgr.loadStorage(id).get("ping_seen")), { n: 2 });
      assert.equal(mgr.eventLog.length, 2);

      // 5) 直接带 {from} 的插件来源事件：插件订阅 + 宿主订阅都成功 → 返回 2。
      const both = mgr.broadcast(`plugin.${id}.ping`, { n: 3 }, { from: id });
      assert.equal(both, 2);
      assert.equal(got.length, 3);
      assert.equal(got[2].source, id);
      assert.equal(mgr.eventLog.length, 3);

      // 6) 宿主广播 host 主题：note 白名单可订；chat.clear 被内核 ACL 拒绝（不泄漏）。
      assert.equal(mgr.broadcast("plugin.host.note", { text: "W3 注记", at: 7 }), 1);
      assert.deepEqual(JSON.parse(mgr.loadStorage(id).get("note_seen")), { text: "W3 注记", at: 7 });
      assert.equal(mgr.broadcast("plugin.host.chat.clear", { at: 1 }), 0);
      assert.equal(mgr.loadStorage(id).get("chat_leak"), undefined);
      assert.equal(mgr.eventLog.length, 3, "宿主来源事件不写宿主订阅 eventLog");

      // 7) 返回的取消函数只取消本次订阅；重复调用幂等；取消后宿主不再收到，插件订阅仍工作。
      assert.equal(offPing(), true);
      assert.equal(offPing(), false);
      assert.equal(mgr.hostSubscriptions().some((s) => s.topic === `plugin.${id}.ping`), false);
      got.length = 0;
      mgr.callCommand(id, "emit", { topic: `plugin.${id}.ping`, payload: { n: 4 } });
      assert.equal(got.length, 0);
      assert.deepEqual(JSON.parse(mgr.loadStorage(id).get("ping_seen")), { n: 4 });
      // hostUnsubscribe 幂等
      assert.equal(mgr.hostUnsubscribe("plugin.command.done", handler), true);
      assert.equal(mgr.hostUnsubscribe("plugin.command.done", handler), false);

      // 8) 宿主订阅是宿主级：插件停用后订阅表保留（自然不再有该插件事件）。
      const topicsBeforeStop = mgr.hostSubscriptions();
      mgr.stopDev(id);
      assert.deepEqual(mgr.hostSubscriptions(), topicsBeforeStop);
      assert.equal(mgr.isRunning(id), false);
      assert.equal(mgr.broadcast(`plugin.${id}.ping`, { n: 5 }, { from: id }), 0);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("hostSubscribe 校验：E_HOST_HANDLER / E_HOST_TOPIC / 64 总上限 / 16 单主题上限；label 截断", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-host-sub-limit-"));
    const mgr = makeManager(base);
    try {
      const fn = () => {};
      // handler 先校验
      assert.throws(() => mgr.hostSubscribe("plugin.host.chat", "not-a-function"),
        (e) => e.code === "E_HOST_HANDLER");
      assert.throws(() => mgr.hostSubscribe("plugin.a.b"),
        (e) => e.code === "E_HOST_HANDLER");
      // topic：非法形状 / 宿主主题一律 E_HOST_TOPIC（含 plugin.host.* 白名单主题）
      for (const topic of [
        "plugin.host",
        "plugin.host.chat", "plugin.host.chat.clear", "plugin.host.note", "plugin.host.telemetry",
        "not-a-topic", "plugin.X.y", "plugin.x_y.z", "plugin..x", "", null, undefined, 42,
      ]) {
        assert.throws(() => mgr.hostSubscribe(topic, fn), (e) => e.code === "E_HOST_TOPIC", String(topic));
      }
      assert.equal(mgr.hostSubs.size, 0, "被拒的订阅不得留下登记");
      // 合法主题 + label 截断 40
      const off = mgr.hostSubscribe("plugin.a.b", fn, { label: "x".repeat(100) });
      const entry = [...mgr.hostSubs.get("plugin.a.b")][0];
      assert.equal(entry.label.length, 40);
      assert.deepEqual(mgr.hostSubscriptions(), [{ topic: "plugin.a.b", count: 1 }]);
      off();
      assert.equal(mgr.hostSubscriptions().length, 0);

      // 单主题 ≥16 → E_HOST_SUBSCRIBER_LIMIT
      const perTopicOffs = [];
      for (let i = 0; i < 16; i += 1) perTopicOffs.push(mgr.hostSubscribe("plugin.limit.topic", () => {}));
      assert.equal(mgr.hostSubscriptions().find((s) => s.topic === "plugin.limit.topic").count, 16);
      assert.throws(() => mgr.hostSubscribe("plugin.limit.topic", () => {}),
        (e) => e.code === "E_HOST_SUBSCRIBER_LIMIT");
      for (const cancel of perTopicOffs) cancel();
      assert.equal(mgr.hostSubscriptions().length, 0);

      // 总数 ≥64 → E_HOST_SUBSCRIBER_LIMIT（4 个主题各 16）
      const totalOffs = [];
      for (let t = 0; t < 4; t += 1) {
        for (let i = 0; i < 16; i += 1) totalOffs.push(mgr.hostSubscribe(`plugin.total.t${t}`, () => {}));
      }
      assert.equal(mgr.hostSubscriptions().reduce((n, s) => n + s.count, 0), 64);
      assert.throws(() => mgr.hostSubscribe("plugin.total.extra", () => {}),
        (e) => e.code === "E_HOST_SUBSCRIBER_LIMIT");
      assert.equal(mgr.hostSubscriptions().length, 4);
      // 取消一个后又能再订（上限按当前存活数计算）
      totalOffs[0]();
      assert.doesNotThrow(() => mgr.hostSubscribe("plugin.total.extra", () => {}));
      // 宿主订阅不进插件 eventSubs
      assert.equal(mgr.eventSubs.size, 0);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("id=host 防混淆：manifest 保留 'host'；遗留来源 {from:'host',plugin:true} 仍走限额/宿主订阅/eventLog；旧 2 参仍是宿主", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-host-id-host-"));
    const mgr = makeManager(base);
    try {
      // 1) 新插件不能叫 host：manifest 保留 id 从加载前门拒绝，无 dev 运行态。
      const dir = writeEventsPlugin(base, "host", emitMain("host"));
      const rejected = await mgr.loadDev(dir);
      assert.equal(rejected.ok, false, "id=host 的插件必须被保留 id 拒绝");
      assert.match(rejected.error || "", /保留|host/);
      assert.equal(mgr.dev.has("host"), false);
      assert.equal(mgr.isRunning("host"), false);

      // 2) 遗留 id=host 插件经 host-api emit 的形状 {from:"host", plugin:true}：
      //    from 仍可能是 "host"，但按插件来源处理 —— 触发宿主订阅、写 eventLog、受限额约束。
      const got = [];
      mgr.hostSubscribe("plugin.command.done", (ev) => got.push(ev));
      let pluginCalls = 0;
      mgr.eventSubs.set("plugin.command.done", new Set([{ pluginId: "host", fn: () => { pluginCalls += 1; } }]));
      const ret = mgr.broadcast("plugin.command.done", { ok: true }, { from: "host", plugin: true });
      assert.equal(ret, 2, "插件订阅 1 + 宿主订阅 1");
      assert.equal(pluginCalls, 1);
      assert.equal(got.length, 1);
      assert.equal(got[0].topic, "plugin.command.done");
      assert.equal(got[0].source, "host", "source 仍回显 from（遗留 id=host）");
      assert.deepEqual(got[0].payload, { ok: true });
      assert.equal(typeof got[0].at, "number");
      assert.equal(mgr.eventLog.length, 1);
      assert.equal(mgr.eventLog[0].source, "host");
      assert.equal(mgr.eventLog[0].bytes, Buffer.byteLength(JSON.stringify({ ok: true })));

      // 旧 2 参宿主调用仍等同于 from:"host"（无 plugin:true）：不命中宿主订阅、不写 eventLog。
      assert.equal(mgr.broadcast("plugin.command.done", { ok: true }), 1);
      assert.equal(got.length, 1);
      assert.equal(mgr.eventLog.length, 1);

      // 3) 限额照常：超 4096B / 深度 5 / 宿主主题（根与前缀）/ 非法 shape 都丢弃并计数。
      assert.equal(mgr.broadcast("plugin.command.done", { blob: "x".repeat(5000) }, { from: "host", plugin: true }), 0);
      assert.equal(mgr.eventDrops.size, 1);
      assert.equal(mgr.broadcast("plugin.command.done", { a: { b: { c: { d: { e: 1 } } } } }, { from: "host", plugin: true }), 0);
      assert.equal(mgr.eventDrops.depth, 1);
      assert.equal(mgr.broadcast("plugin.host", { root: 1 }, { from: "host", plugin: true }), 0);
      assert.equal(mgr.broadcast("plugin.host.chat", { leak: 1 }, { from: "host", plugin: true }), 0);
      assert.equal(mgr.eventDrops.acl, 2);
      assert.equal(got.length, 1);
      assert.equal(mgr.eventLog.length, 1);

      // 4) 该来源同样受 60 条/分钟滑动窗口限制：已接受 1 条 → 再接受 59 条后满，第 61 条起 rate++。
      for (let i = 0; i < 59; i += 1) {
        assert.equal(mgr.broadcast("plugin.command.done", { i }, { from: "host", plugin: true }), 2, `第 ${i + 2} 条应接受`);
      }
      assert.equal(mgr.eventRate.get("host").length, 60);
      assert.equal(mgr.eventDrops.rate, 0);
      assert.equal(mgr.broadcast("plugin.command.done", { i: 60 }, { from: "host", plugin: true }), 0);
      assert.equal(mgr.eventDrops.rate, 1);
      assert.equal(got.length, 60);
      assert.equal(mgr.eventLog.length, 20, "eventLog 仍只留最近 20 条");
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("broadcast 插件来源限额：ACL 双保险 / 4096B / 深度 4 / 回环 / 异常不炸 / 返回值 / emitDepth 旧护栏", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-host-bounds-"));
    const logs = [];
    const mgr = makeManager(base, logs);
    try {
      assert.deepEqual(Object.keys(mgr.eventDrops).sort(), ["acl", "depth", "loop", "rate", "size"]);
      const got = [];
      mgr.hostSubscribe("plugin.src.ev", (ev) => got.push(ev));
      let pluginCalls = 0;
      mgr.eventSubs.set("plugin.src.ev", new Set([{ pluginId: "p-src", fn: () => { pluginCalls += 1; } }]));

      // 宿主 2 参：只命中插件订阅，不命中宿主订阅/不记 eventLog。
      assert.equal(mgr.broadcast("plugin.src.ev", { ok: 1 }), 1);
      assert.equal(pluginCalls, 1);
      assert.equal(got.length, 0);
      assert.equal(mgr.eventLog.length, 0);

      // 插件订阅异常写日志不炸；另一插件订阅 + 宿主订阅成功 → 返回 2，eventLog 增 1。
      mgr.eventSubs.set("plugin.src.ev", new Set([
        { pluginId: "p-src", fn: () => { pluginCalls += 1; } },
        { pluginId: "p-src", fn: () => { throw new Error("boom"); } },
      ]));
      assert.equal(mgr.broadcast("plugin.src.ev", { ok: 2 }, { from: "p-src" }), 2);
      assert.equal(pluginCalls, 2);
      assert.equal(got.length, 1);
      assert.ok(logs.some((line) => line.includes("[plugin:p-src]") && line.includes("boom")),
        "插件订阅异常应写该插件日志");
      assert.equal(mgr.eventLog.length, 1);

      // 宿主订阅回调异常只 log，不向调用者抛，且不计成功数；eventLog 仅当宿主成功投递 ≥1 才记。
      mgr.hostSubscribe("plugin.src.boom", () => { throw new Error("host-boom"); });
      let goodCalls = 0;
      mgr.hostSubscribe("plugin.src.boom", () => { goodCalls += 1; });
      assert.equal(mgr.broadcast("plugin.src.boom", { x: 1 }, { from: "p-src" }), 1);
      assert.equal(goodCalls, 1);
      assert.ok(logs.some((line) => line.startsWith("[host-event]") && line.includes("host-boom")));
      assert.equal(mgr.eventLog.at(-1).topic, "plugin.src.boom");
      const logAfterBoom = mgr.eventLog.length;

      // ACL 双保险：插件来源的宿主主题 / 非 plugin 主题一律丢弃并计 acl（沙箱已先拦，manager 兜底）。
      assert.equal(mgr.broadcast("plugin.host.chat", { x: 1 }, { from: "p-src" }), 0);
      assert.equal(mgr.broadcast("plugin.host.note", { x: 1 }, { from: "p-src" }), 0);
      assert.equal(mgr.broadcast("not-a-topic", { x: 1 }, { from: "p-src" }), 0);
      assert.equal(mgr.eventDrops.acl, 3);
      assert.equal(mgr.eventLog.length, logAfterBoom);

      // 4096B 边界：恰好 4096 通过；4097 丢弃并计 size，不写 eventLog。
      const exact = { x: "a".repeat(4088) };
      assert.equal(Buffer.byteLength(JSON.stringify(exact)), 4096);
      assert.equal(mgr.broadcast("plugin.src.ev", exact, { from: "p-src" }), 2);
      const afterExact = mgr.eventLog.length;
      assert.equal(mgr.broadcast("plugin.src.ev", { x: "a".repeat(4089) }, { from: "p-src" }), 0);
      assert.equal(mgr.eventDrops.size, 1);
      assert.equal(mgr.eventLog.length, afterExact);

      // 深度：容器从 1 起算；深度 4 通过，深度 5 丢弃并计 depth。
      assert.equal(mgr.broadcast("plugin.src.ev", { a: { b: { c: { d: 1 } } } }, { from: "p-src" }), 2);
      assert.equal(mgr.broadcast("plugin.src.ev", { a: { b: { c: { d: { e: 1 } } } } }, { from: "p-src" }), 0);
      assert.equal(mgr.eventDrops.depth, 1);
      assert.equal(mgr.broadcast("plugin.src.ev", [1, [2, [3, [4]]]], { from: "p-src" }), 2);
      assert.equal(mgr.broadcast("plugin.src.ev", [1, [2, [3, [4, [5]]]]], { from: "p-src" }), 0);
      assert.equal(mgr.eventDrops.depth, 2);

      // 回环护栏：宿主回调内同步重入 broadcast 一律丢弃（return 0 + loop++），只投递一次。
      const loopCalls = [];
      mgr.hostSubscribe("plugin.src.loop", () => {
        loopCalls.push("outer");
        assert.equal(mgr.broadcast("plugin.host.loop", {}), 0);
        assert.equal(mgr.broadcast("plugin.src.loop", { again: 1 }, { from: "p-src" }), 0);
      });
      assert.equal(mgr.broadcast("plugin.src.loop", { n: 1 }, { from: "p-src" }), 1);
      assert.equal(loopCalls.length, 1);
      assert.equal(mgr.eventDrops.loop, 2);
      assert.equal(mgr.hostDispatching, false, "回环护栏必须在 finally 复位");
      assert.equal(mgr.eventLog.filter((e) => e.topic === "plugin.src.loop").length, 1);

      // emitDepth > 8 旧护栏保留：插件订阅内同步重入最多 9 层，之后返回 0。
      let deep = 0;
      mgr.eventSubs.set("plugin.src.deep", new Set([{
        pluginId: "p-src",
        fn: () => { deep += 1; mgr.broadcast("plugin.src.deep", { d: deep }, { from: "p-src" }); },
      }]));
      assert.equal(mgr.broadcast("plugin.src.deep", { d: 0 }, { from: "p-src" }), 1);
      assert.equal(deep, 9);
      assert.equal(mgr.emitDepth, 0);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("频率：每来源 60 秒滑动窗口 60 条，超限丢弃并计 eventDrops.rate；不同来源互不影响；eventLog 留最近 20", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-host-rate-"));
    const mgr = makeManager(base);
    try {
      const id = "w3-rate-demo";
      const dir = writeEventsPlugin(base, id, emitMain(id));
      assert.equal((await mgr.loadDev(dir)).ok, true);
      const seen = [];
      mgr.hostSubscribe(`plugin.${id}.ping`, (ev) => seen.push(ev));
      mgr.hostSubscribe("plugin.other.ping", (ev) => seen.push(ev));
      for (let i = 0; i < 65; i += 1) {
        const out = mgr.callCommand(id, "emit", { topic: `plugin.${id}.ping`, payload: { i, s: "x".repeat(i) } });
        assert.equal(out.ok, true, JSON.stringify(out));
      }
      assert.equal(seen.length, 60, "窗口内只接受 60 条");
      assert.equal(mgr.eventDrops.rate, 5);
      assert.equal(mgr.eventRate.get(id).length, 60);
      assert.equal(mgr.eventLog.length, 20, "eventLog 只留最近 20 条（旧→新）");
      const expected = Array.from({ length: 20 }, (_, k) => Buffer.byteLength(JSON.stringify({
        i: 40 + k, s: "x".repeat(40 + k),
      })));
      assert.deepEqual(mgr.eventLog.map((e) => e.bytes), expected, "保留的是 i=40..59 的最后 20 条");
      assert.equal(mgr.eventLog.every((e) => e.source === id && e.topic === `plugin.${id}.ping`), true);

      // 其他来源不受该来源的窗口影响
      const before = seen.length;
      assert.equal(mgr.broadcast("plugin.other.ping", { x: 1 }, { from: "another-source" }), 1);
      assert.equal(seen.length, before + 1);
      assert.equal(seen.at(-1).source, "another-source");

      // 滑动窗口：把该来源时间戳挪到 61 秒前 → 重新接受。
      const old = Date.now() - 61 * 1000;
      mgr.eventRate.set(id, mgr.eventRate.get(id).map(() => old));
      mgr.callCommand(id, "emit", { topic: `plugin.${id}.ping`, payload: { i: 65 } });
      assert.equal(seen.filter((e) => e.source === id).length, 61);
      assert.equal(mgr.eventRate.get(id).length, 1);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it("eventLog 仅宿主成功投递时记元数据（无 payload/≤20/旧→新）；eventDrops 累计；clearRuntime 不动宿主订阅", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-host-log-"));
    const mgr = makeManager(base);
    try {
      const calls = [];
      mgr.hostSubscribe("plugin.meta.ev", (ev) => calls.push(ev));
      // 没有宿主订阅 → 无投递 → 不记 eventLog
      assert.equal(mgr.broadcast("plugin.meta.nobody", { text: "SECRET_PAYLOAD" }, { from: "p-meta" }), 0);
      assert.equal(mgr.eventLog.length, 0);
      // 宿主订阅全抛错 → hostHandled=0 → 不记 eventLog，也不抛
      mgr.hostSubscribe("plugin.meta.bad", () => { throw new Error("nope"); });
      assert.equal(mgr.broadcast("plugin.meta.bad", { text: "SECRET_PAYLOAD" }, { from: "p-meta" }), 0);
      assert.equal(mgr.eventLog.length, 0);

      for (let i = 0; i < 25; i += 1) {
        assert.equal(mgr.broadcast("plugin.meta.ev", { text: "SECRET_PAYLOAD", i }, { from: "p-meta" }), 1);
      }
      assert.equal(calls.length, 25);
      assert.equal(mgr.eventLog.length, 20);
      assert.equal(JSON.stringify(mgr.eventLog).includes("SECRET_PAYLOAD"), false, "eventLog 仅元数据，不含 payload");
      mgr.eventLog.forEach((entry, k) => {
        assert.deepEqual(Object.keys(entry).sort(), ["at", "bytes", "source", "topic"]);
        assert.equal(entry.topic, "plugin.meta.ev");
        assert.equal(entry.source, "p-meta");
        assert.equal(typeof entry.at, "number");
        assert.equal(entry.bytes, Buffer.byteLength(JSON.stringify({ text: "SECRET_PAYLOAD", i: 5 + k })));
      });
      for (let i = 1; i < mgr.eventLog.length; i += 1) {
        assert.ok(mgr.eventLog[i].at >= mgr.eventLog[i - 1].at, "eventLog 旧→新");
      }

      // eventDrops 累计不重置；clearRuntime 不清宿主订阅、也不清诊断计数。
      assert.equal(mgr.broadcast("plugin.meta.ev", { blob: "x".repeat(5000) }, { from: "p-meta" }), 0);
      assert.equal(mgr.eventDrops.size, 1);
      mgr.clearRuntime("p-meta");
      assert.equal(mgr.eventDrops.size, 1);
      assert.deepEqual(mgr.hostSubscriptions(), [
        { topic: "plugin.meta.bad", count: 1 },
        { topic: "plugin.meta.ev", count: 1 },
      ]);
      assert.equal(mgr.broadcast("plugin.meta.ev", { i: 99 }, { from: "p-meta" }), 1);
      assert.equal(mgr.eventLog.length, 20);
      assert.equal(mgr.hostDispatching, false);
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("事件 ACL 接线（dev.js builtin / 第三方经真实沙箱）", () => {
  it("第三方 host 订阅与外部 emit 被拒；内置插件可订 host 主题并发任意非 host 主题；内置也不能 emit host", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "pet-host-acl-"));
    const mgr = makeManager(base);
    try {
      const mainFor = (id) => `
        ctx.events.on("plugin.host.chat", function (raw) { ctx.storage.set("chat_seen", raw); });
        ctx.events.on("plugin.host.weather", function (raw) { ctx.storage.set("weather_seen", raw); });
        ctx.events.on("plugin.host.note", function (raw) { ctx.storage.set("note_seen", raw); });
        ctx.events.on("plugin.other.ping", function (raw) { ctx.storage.set("other_seen", raw); });
        ctx.commands.on("emit", function (raw) {
          var p = JSON.parse(raw);
          ctx.events.emit(p.topic, p.payload);
          return { ok: true };
        });
        ctx.log("started:${id}");
      `;
      const thirdDir = writeEventsPlugin(base, "w3-third", mainFor("w3-third"));
      const builtinDir = writeEventsPlugin(base, "w3-builtin", mainFor("w3-builtin"));
      const thirdLoaded = await mgr.loadDev(thirdDir);
      assert.equal(thirdLoaded.ok, true, thirdLoaded.error);
      const builtinLoaded = await mgr.loadDev(builtinDir, { source: "builtin" });
      assert.equal(builtinLoaded.ok, true, builtinLoaded.error);
      assert.equal(mgr.list().find((p) => p.id === "w3-builtin").builtin, true);
      assert.equal(mgr.list().find((p) => p.id === "w3-third").builtin, false);

      const got = [];
      mgr.hostSubscribe("plugin.other.ping", (ev) => got.push(ev));
      mgr.hostSubscribe("plugin.w3-builtin.ping", (ev) => got.push(ev));

      // 宿主广播 host 主题：内置全部可订；第三方只允许 note。
      assert.equal(mgr.broadcast("plugin.host.chat", { id: "c1", text: "hi" }), 1);
      assert.deepEqual(JSON.parse(mgr.loadStorage("w3-builtin").get("chat_seen")), { id: "c1", text: "hi" });
      assert.equal(mgr.loadStorage("w3-third").get("chat_seen"), undefined);
      assert.equal(mgr.broadcast("plugin.host.weather", { rain: true }), 1);
      assert.deepEqual(JSON.parse(mgr.loadStorage("w3-builtin").get("weather_seen")), { rain: true });
      assert.equal(mgr.loadStorage("w3-third").get("weather_seen"), undefined);
      assert.equal(mgr.broadcast("plugin.host.note", { text: "n" }), 2);
      assert.equal(mgr.loadStorage("w3-third").get("note_seen"), JSON.stringify({ text: "n" }));
      assert.equal(mgr.loadStorage("w3-builtin").get("note_seen"), JSON.stringify({ text: "n" }));
      assert.equal(mgr.eventLog.length, 0, "宿主来源事件不写宿主订阅 eventLog");

      // 第三方 emit 外部命名空间：内核 ACL 拒绝 → 自己订阅与宿主订阅都收不到。
      mgr.callCommand("w3-third", "emit", { topic: "plugin.other.ping", payload: { from: "third" } });
      assert.equal(got.length, 0);
      assert.equal(mgr.loadStorage("w3-third").get("other_seen"), undefined);

      // 内置 emit 非 host 任意主题：放行 → 宿主订阅收到（source=builtin id），自己的订阅也收到。
      mgr.callCommand("w3-builtin", "emit", { topic: "plugin.other.ping", payload: { from: "builtin" } });
      assert.equal(got.length, 1);
      assert.equal(got[0].source, "w3-builtin");
      assert.deepEqual(got[0].payload, { from: "builtin" });
      assert.deepEqual(JSON.parse(mgr.loadStorage("w3-builtin").get("other_seen")), { from: "builtin" });
      assert.equal(mgr.eventLog.length, 1);

      // 第三方 / 内置 emit 宿主主题：内核一律拒绝（宿主主题只能宿主发）。
      mgr.callCommand("w3-third", "emit", { topic: "plugin.host.chat", payload: { leak: 1 } });
      mgr.callCommand("w3-builtin", "emit", { topic: "plugin.host.chat", payload: { leak: 2 } });
      assert.equal(got.length, 1);
      assert.equal(mgr.eventLog.length, 1);
      assert.equal(mgr.eventLog.some((e) => e.topic.startsWith("plugin.host.")), false);
      assert.deepEqual(JSON.parse(mgr.loadStorage("w3-builtin").get("chat_seen")), { id: "c1", text: "hi" });
    } finally {
      try { mgr.dispose(); } catch { /* ignore */ }
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
